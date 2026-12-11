import 'server-only';

import { createHmac, randomBytes } from 'node:crypto';

import { z } from 'zod';

import { logger } from '@/lib/logger';
import type { SmsDeliveryChannel } from '@/shared/contracts/sms';

import {
  SMS_GATEWAY_LIST_PAGE,
  SMS_GATEWAY_RECIPIENT_FIELD,
  type SmsGateway,
  type SmsGatewayAddResult,
  SmsGatewayError,
  type SmsGatewayErrorKind,
  type SmsGatewayGroupInfo,
  type SmsGatewayMessage,
  type SmsGatewayMessagePage,
  type SmsGatewayMessageState,
  type SmsGatewayOptoutEntry,
  type SmsGatewayOptoutPage,
  type SmsSenderNumberInfo,
} from '../domain/sms-gateway';

/**
 * 솔라피 게이트웨이 — `SmsGateway` 계약의 실제 구현(직접 HTTP).
 *
 * **문서 기준 — 실측 전이다.** 요청 · 응답 모양은 solapi.com/developers 와 공식 SDK 의 응답 스키마에서
 * 읽었고 계정으로 불러 본 적이 없다(조사 문서 `.scratch/sms-channel/research/solapi-api.md`).
 * 계정이 열리면 계약 테스트의 픽스처(`tests/fixtures/solapi/api-fixtures.ts`)를 실제 응답으로 바꾸고
 * 아래 「문서로 못 닫은 것」을 확인해 고친다.
 *
 * 지키는 것:
 *  - **요청을 스스로 다시 보내지 않는다.** 멱등 키가 없어, 응답만 끊긴 요청을 다시 보내면 같은 문자가
 *    두 번 나간다(공식 SDK 는 연결 리셋 · 503 에 세 번 다시 보낸다 — 그래서 SDK 를 쓰지 않는다).
 *    다시 할지는 발송 잡의 단계 재시도가 정하고, 그때는 그룹을 조회해 없는 수신자만 넣는다.
 *  - 요청마다 타임아웃이 걸려 있다. 끊기면 `unavailable` 이다.
 *  - **요청 · 응답 본문을 로그 · 오류에 싣지 않는다.** 번호 · 본문 · 개인 링크가 거기 있다. 오류
 *    글자는 우리가 정한 문장만 쓰고(서버가 준 글자는 받은 번호를 되적을 수 있다), 로그에는 호출 이름 ·
 *    HTTP 상태 · 오류 이름 · 건수 · 걸린 시간만 남긴다.
 *  - 받은 방식은 여기서 정규화한다 — 서비스는 `channel` 만 본다.
 *
 * 문서로 못 닫은 것(티켓 23 실측):
 *  1. 한도 조회(`/quota/v1/me`)에 「남은 건수」 필드가 없다 — `quota`(현재 발송 한도) 하나뿐이라 그것을
 *     한도이자 남은 건수로 돌려준다. `quota` 가 하루 한도라면 오늘 이미 보낸 만큼 덜 막는다(넘치면
 *     솔라피가 그룹 전체를 접수 실패로 돌려주므로 반쯤 나가지는 않는다).
 *  2. 잔액 부족 · 하루 한도 초과가 그룹 발송 요청에 어떤 응답으로 오는가. 오류 이름(`NotEnoughBalance` ·
 *     `QuotaExceeded`)으로 읽었다. 200 + 그룹 상태 `FAILED` 로 오면 종류를 모르는 오류(`GroupFailed`)다.
 *  3. 메시지 넣기 응답의 줄에 `customFields` 가 실려 오는가. 없으면 넣은 순서로 맞춘다.
 *  4. RCS 가 LMS 로 대체된 메시지가 원래 메시지와 같은 레코드(`replacement: true`)인가 따로 생기는가.
 *     같은 레코드로 읽었다 — 따로 생긴다면 RCS 를 켜기 전에 이 파일의 조회를 고쳐야 한다.
 *  5. 080 목록 조회의 `limit` 상한(문서에 없다 — 500 을 보낸다) · 가격과 과금 합계의 부가세 포함 여부.
 *  6. 지워진 그룹(발송 요청 없이 24시간)을 조회 · 발송할 때의 응답. HTTP 404 로 읽어 `not_found` 로
 *     옮긴다 — 발송 잡이 그 묶음을 「접수 실패」로 닫는 재료다. 다른 상태(400 등)로 오면 닫히지 않고
 *     오류로 남아, 만든 지 하루가 넘은 뒤 「발송이 멈춤」으로 닫힌다.
 */

export const SOLAPI_API_BASE_URL = 'https://api.solapi.com';

/** 요청 한 번의 기본 타임아웃 */
const SOLAPI_TIMEOUT_MS = 15_000;

/** 솔라피 설정 — env 에서 읽는다. */
export interface SolapiConfig {
  apiKey: string;
  apiSecret: string;
  /**
   * 옛 발신번호 env(`SOLAPI_SENDER_NUMBER`) — 숫자만, 없으면 null. **080 가져오기만 읽는다**(티켓 06 이
   * 모든 발신번호를 돌게 되면 걷는다). 회차의 발신번호는 DB(팀 발신번호 · 대표 발신번호)가 정하고
   * 메시지마다 `from` 으로 실려 온다 — 이 값으로 메우지 않는다.
   */
  senderNumber: string | null;
  /**
   * RCS 브랜드 id. **이 값 하나가 메시지 타입을 정한다** — 없으면 LMS(기본), 있으면 RCS LMS 로 넣고
   * RCS 를 못 받는 번호에는 솔라피가 LMS 로 대체 발송한다.
   */
  rcsBrandId: string | null;
  /**
   * 고정 IP 중계(Cloud Run + Cloud NAT, `workers/solapi-relay`). 솔라피는 발송 권한이 있는 키에 고정 공인 IP 를
   * 강제하는데 Vercel 은 나가는 IP 가 고정이 아니다 — 있으면 발송 키로 서명한 호출을 이 주소로 보낸다.
   * 중계는 키를 모르고 서명된 요청을 `api.solapi.com` 으로 넘기기만 한다. 없으면 솔라피로 바로(사무실 IP 시험).
   */
  relay: { url: string; token: string } | null;
  /**
   * 조회 전용 키(발송 권한 없음 — 허용 IP 를 비워 둘 수 있다). 있으면 조회는 이 키로 솔라피에 바로 가서
   * 중계가 멈춰도 발송 확인 창 · 결과 재조정이 돈다. 없으면 조회도 발송 키로(중계가 있으면 중계로).
   */
  readKey: { apiKey: string; apiSecret: string } | null;
}

/**
 * 실제 발송에 필요한 env 셋. 하나라도 빠지면 솔라피 구현은 선택되지 않는다. 발신번호는 env 가 아니라
 * DB 다(CONTEXT.md 「문자 발신번호」) — 번호가 없으면 회차를 만들 때 막힌다.
 */
export const SOLAPI_REQUIRED_ENV = ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_WEBHOOK_SECRET'] as const;

/** 메시지 타입을 바꾸는 설정 하나(선택) */
export const SOLAPI_RCS_BRAND_ENV = 'SOLAPI_RCS_BRAND_ID';

/** 고정 IP 중계 — 주소 · 토큰 짝(선택). 하나만 있으면 설정이 없는 것으로 본다. */
export const SOLAPI_RELAY_ENV = ['SOLAPI_RELAY_URL', 'SOLAPI_RELAY_TOKEN'] as const;

/** 조회 전용 키 — 키 · 시크릿 짝(선택). 하나만 있으면 설정이 없는 것으로 본다. */
export const SOLAPI_READ_KEY_ENV = ['SOLAPI_READ_API_KEY', 'SOLAPI_READ_API_SECRET'] as const;

/** 중계에 실어 보내는 토큰 헤더 — 중계(`workers/solapi-relay`)가 같은 이름을 본다. */
export const SOLAPI_RELAY_TOKEN_HEADER = 'x-solapi-relay-token';
/**
 * 중계가 「솔라피가 준 응답」에 다는 표식. 중계를 거친 오류에 이 표식이 없으면 중계 자신(또는 잘못된 주소)의
 * 응답이라 솔라피의 판정(그룹 없음 · 잔액 부족 …)으로 읽지 않고 연결 불가로 본다.
 */
export const SOLAPI_RELAY_UPSTREAM_HEADER = 'x-solapi-relay-upstream';

function digitsOf(value: string | null | undefined): string {
  return (value ?? '').replace(/[^0-9]/g, '');
}

function envValue(env: Record<string, string | undefined>, key: string): string {
  return (env[key] ?? '').trim();
}

/**
 * env 에서 설정을 읽는다. 셋이 다 있어야 한다 — 웹훅 secret 은 이 구현이 쓰지 않지만, 결과를 받을 길
 * 없이 발송만 열리면 안 되므로 같이 본다. 하나라도 비었으면 null(가짜 발송 또는 막음).
 */
export function readSolapiConfig(
  env: Record<string, string | undefined> = process.env,
): SolapiConfig | null {
  for (const key of SOLAPI_REQUIRED_ENV) {
    if (envValue(env, key) === '') return null;
  }
  const senderNumber = digitsOf(envValue(env, 'SOLAPI_SENDER_NUMBER')) || null;

  // 짝 설정은 반쪽이면 「연결 전」 — 조용히 솔라피로 바로 가서 403 을 받는 대신 화면 머리에 드러난다.
  const relayUrl = envValue(env, 'SOLAPI_RELAY_URL').replace(/\/+$/, '');
  const relayToken = envValue(env, 'SOLAPI_RELAY_TOKEN');
  if ((relayUrl === '') !== (relayToken === '')) return null;
  if (relayUrl !== '' && !isHttpsUrl(relayUrl)) return null;
  const readApiKey = envValue(env, 'SOLAPI_READ_API_KEY');
  const readApiSecret = envValue(env, 'SOLAPI_READ_API_SECRET');
  if ((readApiKey === '') !== (readApiSecret === '')) return null;

  return {
    apiKey: envValue(env, 'SOLAPI_API_KEY'),
    apiSecret: envValue(env, 'SOLAPI_API_SECRET'),
    senderNumber,
    rcsBrandId: envValue(env, SOLAPI_RCS_BRAND_ENV) || null,
    relay: relayUrl === '' ? null : { url: relayUrl, token: relayToken },
    readKey: readApiKey === '' ? null : { apiKey: readApiKey, apiSecret: readApiSecret },
  };
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Authorization 헤더 — `date + salt` 를 API Secret 으로 HMAC-SHA256 한 16진 글자.
 * 같은 서명은 15분 안에 다시 쓸 수 없고(재생 방지), 시각은 서버와 ±15분 안이어야 한다.
 */
export function buildSolapiAuthorization(input: {
  apiKey: string;
  apiSecret: string;
  /** ISO 8601 */
  date: string;
  /** 12~64byte, 요청마다 새로 */
  salt: string;
}): string {
  const signature = createHmac('sha256', input.apiSecret)
    .update(input.date + input.salt)
    .digest('hex');
  return `HMAC-SHA256 apiKey=${input.apiKey}, date=${input.date}, salt=${input.salt}, signature=${signature}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 응답 모양 — 읽는 필드만. 나머지는 버린다(번호 · 본문이 든 필드를 붙들지 않는다).
// ─────────────────────────────────────────────────────────────────────────────

const cashSchema = z.object({ sum: z.number() }).nullish();

const groupSchema = z.object({
  groupId: z.string().min(1),
  status: z.string().nullish(),
  dateSent: z.string().nullish(),
  balance: cashSchema,
  point: cashSchema,
});
type SolapiGroup = z.infer<typeof groupSchema>;

const statusCodeSchema = z.union([z.string(), z.number()]).transform(String);
const customFieldsSchema = z.record(z.string(), z.unknown()).nullish();

const addResultSchema = z.object({
  resultList: z.array(
    z.object({
      messageId: z.string().nullish(),
      statusCode: statusCodeSchema,
      customFields: customFieldsSchema,
    }),
  ),
});

const storedMessageSchema = z.object({
  messageId: z.string().nullish(),
  type: z.string().nullish(),
  statusCode: statusCodeSchema.nullish(),
  // 서버가 boolean 과 0/1 을 섞어 준다(SDK 가 같은 정규화를 한다).
  replacement: z.union([z.boolean(), z.number()]).nullish(),
  customFields: customFieldsSchema,
});
type SolapiStoredMessage = z.infer<typeof storedMessageSchema>;

const messageListSchema = z.object({
  nextKey: z.string().nullish(),
  messageList: z.record(z.string(), storedMessageSchema).nullish(),
});

const quotaSchema = z.object({ quota: z.number() });
const balanceSchema = z.object({ balance: z.number(), point: z.number().nullish() });
const pricingSchema = z.object({ lms: z.number(), rcs_lms: z.number().nullish() });

const senderIdListSchema = z.object({
  senderIds: z.array(
    z.object({
      phoneNumber: z.string(),
      status: z.string().nullish(),
      expireAt: z.string().nullish(),
    }),
  ),
});

const blackListSchema = z.object({
  nextKey: z.string().nullish(),
  blackList: z.array(
    z.object({
      type: z.string().nullish(),
      senderNumber: z.string().nullish(),
      recipientNumber: z.string().nullish(),
      dateCreated: z.string().nullish(),
    }),
  ),
});

// ─────────────────────────────────────────────────────────────────────────────
// 오류 옮기기
// ─────────────────────────────────────────────────────────────────────────────

/** 종류마다 정해 둔 문장 — 로그 · 화면에 실려도 되는 글자만. */
const ERROR_MESSAGE: Record<SmsGatewayErrorKind, string> = {
  insufficient_balance: '솔라피 잔액이 부족합니다',
  quota_exceeded: '솔라피 하루 발송 한도를 넘었습니다',
  auth: '솔라피 인증에 실패했습니다',
  rate_limited: '솔라피 호출이 잠시 제한되었습니다',
  unavailable: '솔라피에 연결하지 못했습니다',
  invalid_request: '솔라피가 요청을 거부했습니다',
  not_found: '솔라피에 없는 자원입니다',
  unknown: '솔라피 응답을 읽지 못했습니다',
};

/** 오류 이름 → 종류. HTTP 상태보다 먼저 본다(꺼진 키는 400 으로 온다). */
const ERROR_KIND_BY_CODE = new Map<string, SmsGatewayErrorKind>([
  ['NotEnoughBalance', 'insufficient_balance'],
  ['QuotaExceeded', 'quota_exceeded'],
  ['TooManyRequests', 'rate_limited'],
  ['InvalidAPIKey', 'auth'],
  ['SignatureDoesNotMatch', 'auth'],
  ['RequestTimeTooSkewed', 'auth'],
  ['DuplicatedSignature', 'auth'],
  ['InactiveApiKey', 'auth'],
  ['Unauthorized', 'auth'],
  ['Forbidden', 'auth'],
  // 그룹이 처리 중이다 — 잠시 뒤 다시 하면 될 수 있다.
  ['GroupInProcessing', 'unavailable'],
]);

function errorKindFor(status: number, code: string | null): SmsGatewayErrorKind {
  const byCode = code ? ERROR_KIND_BY_CODE.get(code) : undefined;
  if (byCode) return byCode;
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'insufficient_balance';
  if (status === 408 || status >= 500) return 'unavailable';
  // 없는 자원 — 발송 요청 없이 24시간이 지나 지워진 그룹을 조회 · 발송하면 여기로 온다.
  if (status === 404) return 'not_found';
  if (status >= 400) return 'invalid_request';
  return 'unknown';
}

/** 서버가 준 오류 이름을 그대로 옮겨도 되는가 — 이름 모양(영문 · 숫자)일 때만. */
function safeErrorCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,59}$/.test(value) ? value : null;
}

function gatewayError(kind: SmsGatewayErrorKind, code: string): SmsGatewayError {
  return new SmsGatewayError(kind, ERROR_MESSAGE[kind], code);
}

// ─────────────────────────────────────────────────────────────────────────────
// 정규화
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_ACCEPTED = '2000';
const STATUS_DELIVERED = '4000';

/**
 * 받은 방식 — 결과가 받음(4000)일 때만 정한다.
 *   SMS · LMS · MMS → lms / RCS 계열 → rcs, 단 대체 발송됐으면(`replacement`) lms / 그 밖 → 모름
 */
function channelOf(message: SolapiStoredMessage, statusCode: string): SmsDeliveryChannel | null {
  if (statusCode !== STATUS_DELIVERED) return null;
  const type = (message.type ?? '').toUpperCase();
  if (type === 'SMS' || type === 'LMS' || type === 'MMS') return 'lms';
  if (type.startsWith('RCS_')) {
    return message.replacement === true || message.replacement === 1 ? 'lms' : 'rcs';
  }
  return null;
}

function recipientIdOf(customFields: Record<string, unknown> | null | undefined): string | null {
  const value = customFields?.[SMS_GATEWAY_RECIPIENT_FIELD];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** 발송 요청이 받아들여진 그룹인가. */
function isGroupSent(group: SolapiGroup): boolean {
  const status = (group.status ?? '').toUpperCase();
  return status === 'SENDING' || status === 'COMPLETE' || Boolean(group.dateSent);
}

function isGroupFailed(group: SolapiGroup): boolean {
  return (group.status ?? '').toUpperCase() === 'FAILED';
}

// ─────────────────────────────────────────────────────────────────────────────
// 구현
// ─────────────────────────────────────────────────────────────────────────────

/** 테스트가 시각 · salt · 타임아웃을 고정하는 자리. */
export interface SolapiGatewayDeps {
  now?: () => Date;
  salt?: () => string;
  timeoutMs?: number;
}

interface RequestOptions {
  /** 로그에 남는 호출 이름 */
  op: string;
  /**
   * 발송(그룹 만들기 · 메시지 넣기 · 발송)인가 조회인가 — 키와 경로가 갈린다. 발송은 언제나 발송 키이고 중계가
   * 있으면 중계로, 조회는 조회 전용 키가 있으면 그 키로 솔라피에 바로 간다(`SolapiConfig.relay` · `readKey`).
   */
  kind: 'send' | 'read';
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  /** 로그에 같이 남길 건수(번호 · 본문 아님) */
  messageCount?: number;
  /** 실패가 아닌 것으로 다루는 오류 이름 — 경고 로그를 남기지 않는다 */
  expectedCodes?: readonly string[];
}

export function createSolapiSmsGateway(config: SolapiConfig, deps: SolapiGatewayDeps = {}): SmsGateway {
  const now = deps.now ?? (() => new Date());
  const salt = deps.salt ?? (() => randomBytes(16).toString('hex'));
  const timeoutMs = deps.timeoutMs ?? SOLAPI_TIMEOUT_MS;
  const sender = digitsOf(config.senderNumber);
  const rcsOn = config.rcsBrandId !== null && config.rcsBrandId !== '';

  function fail(
    options: RequestOptions,
    error: SmsGatewayError,
    httpStatus: number | null,
    startedAt: number,
  ): SmsGatewayError {
    if (error.code !== null && options.expectedCodes?.includes(error.code)) return error;
    logger.warn(
      {
        op: options.op,
        via: routeOf(options.kind).relay ? 'relay' : 'direct',
        kind: error.kind,
        code: error.code,
        httpStatus,
        ms: Date.now() - startedAt,
        ...(options.messageCount === undefined ? {} : { messageCount: options.messageCount }),
      },
      '[solapi] 요청 실패',
    );
    return error;
  }

  /** 요청 한 번. 실패해도 다시 보내지 않는다. */
  /** 이 호출의 키와 나갈 길. */
  function routeOf(kind: RequestOptions['kind']): {
    key: { apiKey: string; apiSecret: string };
    relay: SolapiConfig['relay'];
  } {
    if (kind === 'read' && config.readKey) return { key: config.readKey, relay: null };
    return { key: { apiKey: config.apiKey, apiSecret: config.apiSecret }, relay: config.relay };
  }

  async function request<T>(options: RequestOptions, schema: z.ZodType<T>): Promise<T> {
    const route = routeOf(options.kind);
    const url = new URL(options.path, route.relay ? `${route.relay.url}/` : SOLAPI_API_BASE_URL);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const startedAt = Date.now();

    const headers: Record<string, string> = {
      Authorization: buildSolapiAuthorization({
        apiKey: route.key.apiKey,
        apiSecret: route.key.apiSecret,
        date: now().toISOString(),
        salt: salt(),
      }),
      'Content-Type': 'application/json',
    };
    if (route.relay) headers[SOLAPI_RELAY_TOKEN_HEADER] = route.relay.token;

    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method,
        headers,
        body: options.body === undefined ? null : JSON.stringify(options.body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
        // 돌려보내기를 따라가지 않는다 — 307 · 308 은 토큰 · 본문(번호 · 글자)을 그대로 다른 호스트로 옮긴다
        redirect: 'error',
      });
    } catch (cause) {
      // 원인 글자는 옮기지 않는다 — 이름으로 타임아웃인지만 가른다.
      const name = cause instanceof Error ? cause.name : '';
      const code = name === 'TimeoutError' || name === 'AbortError' ? 'Timeout' : 'NetworkError';
      throw fail(options, gatewayError('unavailable', code), null, startedAt);
    }

    let parsed: unknown;
    let readable = true;
    try {
      const text = await response.text();
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      readable = false;
    }

    // 중계를 거쳤는데 솔라피 표식이 없으면 중계 자신(또는 잘못 이어진 곳)의 응답이다 — 성공이든 오류든 솔라피의
    // 판정으로 읽지 않는다. 그 몸의 AlreadySent 가 「발송됨」이, 200 빈 몸이 「빈 목록」이 되면 안 된다.
    if (route.relay !== null && response.headers.get(SOLAPI_RELAY_UPSTREAM_HEADER) !== '1') {
      const relayCode =
        readable && typeof parsed === 'object' && parsed !== null
          ? safeErrorCode((parsed as { errorCode?: unknown }).errorCode)
          : null;
      const kind = response.status === 401 || response.status === 403 ? 'auth' : 'unavailable';
      throw fail(
        options,
        gatewayError(kind, relayCode?.startsWith('Relay') ? relayCode : `RELAY_HTTP_${response.status}`),
        response.status,
        startedAt,
      );
    }

    if (!response.ok) {
      const code =
        (readable && typeof parsed === 'object' && parsed !== null
          ? safeErrorCode((parsed as { errorCode?: unknown }).errorCode)
          : null) ?? null;
      const kind = errorKindFor(response.status, code);
      throw fail(options, gatewayError(kind, code ?? `HTTP_${response.status}`), response.status, startedAt);
    }

    const result = readable ? schema.safeParse(parsed) : null;
    if (!result || !result.success) {
      throw fail(options, gatewayError('unknown', 'ResponseShape'), response.status, startedAt);
    }
    return result.data;
  }

  function groupPath(groupId: string, tail = ''): string {
    return `/messages/v4/groups/${encodeURIComponent(groupId)}${tail}`;
  }

  async function fetchGroup(groupId: string): Promise<SolapiGroup> {
    return request({ op: 'getGroup', kind: 'read', method: 'GET', path: groupPath(groupId) }, groupSchema);
  }

  function toPayload(message: SmsGatewayMessage) {
    return {
      to: digitsOf(message.to),
      from: digitsOf(message.from),
      type: rcsOn ? 'RCS_LMS' : 'LMS',
      subject: message.subject,
      text: message.text,
      // 타입은 우리가 정한다 — 길이로 SMS 가 되지 않게.
      autoTypeDetect: false,
      ...(rcsOn ? { rcsOptions: { brandId: config.rcsBrandId, disableSms: false } } : {}),
      customFields: { [SMS_GATEWAY_RECIPIENT_FIELD]: message.recipientId },
    };
  }

  return {
    kind: 'solapi',

    async createGroup({ campaignId, batchId }) {
      const group = await request(
        {
          op: 'createGroup',
          kind: 'send',
          method: 'POST',
          path: '/messages/v4/groups',
          body: {
            // 테스트 대상 여럿이 같은 번호를 쓴다 — 같은 그룹 안 같은 번호를 거르지 않게 한다.
            // 그래서 「같은 수신자를 두 번 넣지 않는다」는 넣기 전 그룹 조회(발송 단계)만이 지킨다.
            allowDuplicates: true,
            // 명단 값에 든 EUC-KR 밖 글자는 솔라피가 지우고 보낸다(템플릿만 우리가 막는다).
            strict: false,
            customFields: { campaignId, batchId },
          },
        },
        groupSchema,
      );
      return { groupId: group.groupId };
    },

    async addMessages(groupId, messages): Promise<SmsGatewayAddResult> {
      if (messages.length === 0) return { accepted: [], rejected: [] };
      // 발신번호는 회차가 정한다 — 비어 있으면 다른 번호로 메우지 않는다(조용히 엉뚱한 번호로 나가지 않게).
      // 실제 회차는 번호 없이 만들어지지 않으므로 여기 닿으면 우리 쪽 결함이다.
      if (messages.some((m) => digitsOf(m.from) === '')) {
        logger.warn({ op: 'addMessages', messageCount: messages.length }, 'sms gateway: message without sender number');
        throw gatewayError('invalid_request', 'MissingSenderNumber');
      }
      const options: RequestOptions = {
        op: 'addMessages',
        kind: 'send',
        method: 'PUT',
        path: groupPath(groupId, '/messages'),
        body: { messages: messages.map(toPayload) },
        messageCount: messages.length,
      };
      const startedAt = Date.now();
      const { resultList } = await request(options, addResultSchema);

      // 줄마다 수신자를 찾는다 — 되돌아온 식별자가 먼저, 없으면 넣은 순서(줄 수가 같을 때만).
      const known = new Set(messages.map((m) => m.recipientId));
      const sameLength = resultList.length === messages.length;
      const result: SmsGatewayAddResult = { accepted: [], rejected: [] };
      const seen = new Set<string>();
      for (const [index, row] of resultList.entries()) {
        const recipientId = recipientIdOf(row.customFields) ?? (sameLength ? messages[index]?.recipientId : undefined);
        if (recipientId === undefined || !known.has(recipientId) || seen.has(recipientId)) {
          throw fail(options, gatewayError('unknown', 'AddResultMismatch'), 200, startedAt);
        }
        seen.add(recipientId);
        if (row.statusCode === STATUS_ACCEPTED && row.messageId) {
          result.accepted.push({ recipientId, messageId: row.messageId });
        } else {
          result.rejected.push({ recipientId, statusCode: row.statusCode });
        }
      }
      // 돌아오지 않은 수신자가 있으면 들어갔는지 알 수 없다 — 그룹 조회로 맞추게 오류로 올린다.
      if (seen.size !== messages.length) {
        throw fail(options, gatewayError('unknown', 'AddResultMismatch'), 200, startedAt);
      }
      return result;
    },

    async sendGroup(groupId) {
      const options: RequestOptions = {
        op: 'sendGroup',
        kind: 'send',
        method: 'POST',
        path: groupPath(groupId, '/send'),
        // 「이미 발송됨」은 성공이다.
        expectedCodes: ['AlreadySent'],
      };
      let group: SolapiGroup;
      try {
        group = await request(options, groupSchema);
      } catch (error) {
        if (!(error instanceof SmsGatewayError)) throw error;
        if (error.code === 'AlreadySent') return { outcome: 'already_sent' };
        if (error.code !== 'GroupInProcessing' && error.code !== 'InvalidGroupStatus') throw error;
        // 발송 전(PENDING)이 아닌 그룹이라는 뜻이다. 실제로 발송된 그룹인지 조회로 확인한다.
        const current = await fetchGroup(groupId);
        if (isGroupSent(current)) return { outcome: 'already_sent' };
        if (isGroupFailed(current)) throw fail(options, gatewayError('unknown', 'GroupFailed'), 200, Date.now());
        throw error;
      }
      if (isGroupFailed(group)) throw fail(options, gatewayError('unknown', 'GroupFailed'), 200, Date.now());
      return { outcome: 'sent' };
    },

    async listGroupMessages(groupId, opts): Promise<SmsGatewayMessagePage> {
      const page = await request(
        {
          op: 'listGroupMessages',
          kind: 'read',
          method: 'GET',
          path: groupPath(groupId, '/messages'),
          query: { limit: String(SMS_GATEWAY_LIST_PAGE), startKey: opts?.startKey || undefined },
        },
        messageListSchema,
      );
      const messages: SmsGatewayMessageState[] = Object.entries(page.messageList ?? {}).map(
        ([key, message]) => {
          // 상태코드가 아직 없는 메시지는 접수(결과 없음)다 — 빈 글자로 넘기면 실패로 분류된다.
          const statusCode = message.statusCode || STATUS_ACCEPTED;
          return {
            messageId: message.messageId || key,
            recipientId: recipientIdOf(message.customFields),
            statusCode,
            channel: channelOf(message, statusCode),
          };
        },
      );
      // 같은 열쇠가 되돌아오면 더 읽을 쪽이 없는 것으로 본다(끝없이 도는 것을 막는다).
      const nextKey = page.nextKey && page.nextKey !== opts?.startKey ? page.nextKey : null;
      return { messages, nextKey };
    },

    async getGroup(groupId): Promise<SmsGatewayGroupInfo> {
      const group = await fetchGroup(groupId);
      const sent = isGroupSent(group);
      // 과금 합계 = 캐시 차감 합 + 포인트 차감 합(환급을 뺀 값). 발송 전에는 뜻이 없다.
      const chargedAmount =
        sent && (group.balance || group.point) ? (group.balance?.sum ?? 0) + (group.point?.sum ?? 0) : null;
      return { groupId: group.groupId, sent, chargedAmount };
    },

    async getDailyQuota() {
      const { quota } = await request(
        { op: 'getDailyQuota', kind: 'read', method: 'GET', path: '/quota/v1/me' },
        quotaSchema,
      );
      // 문서에 「남은 건수」 필드가 없다 — 파일 머리 「문서로 못 닫은 것」 1.
      return { remaining: quota, limit: quota };
    },

    async getBalance() {
      const { balance, point } = await request(
        { op: 'getBalance', kind: 'read', method: 'GET', path: '/cash/v1/balance' },
        balanceSchema,
      );
      // 발송은 포인트 → 캐시 순으로 차감된다. 쓸 수 있는 금액은 둘의 합이다.
      return { balance: balance + (point ?? 0) };
    },

    async getUnitPrice() {
      const price = await request(
        {
          op: 'getUnitPrice',
          kind: 'read',
          method: 'GET',
          path: '/pricing/v1/messaging',
          query: { countryId: '82' },
        },
        pricingSchema,
      );
      return { lms: price.lms, rcsLms: rcsOn ? (price.rcs_lms ?? null) : null };
    },

    async listSenderNumbers(): Promise<SmsSenderNumberInfo[]> {
      const { senderIds } = await request(
        { op: 'listSenderNumbers', kind: 'read', method: 'GET', path: '/senderid/v1/numbers' },
        senderIdListSchema,
      );
      const result: SmsSenderNumberInfo[] = [];
      for (const item of senderIds) {
        const number = digitsOf(item.phoneNumber);
        if (number === '') continue;
        const expiresAt = item.expireAt ? new Date(item.expireAt) : null;
        result.push({
          number,
          // ACTIVE 만 쓸 수 있다 — 모르는 상태도 넓히지 않고 쓸 수 없는 쪽으로.
          status: (item.status ?? '').toUpperCase() === 'ACTIVE' ? 'active' : 'inactive',
          expiresAt: expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
        });
      }
      return result;
    },

    async listOptoutNumbers(opts): Promise<SmsGatewayOptoutPage> {
      const page = await request(
        {
          op: 'listOptoutNumbers',
          kind: 'read',
          method: 'GET',
          path: '/iam/v1/black',
          query: {
            type: 'DENIAL',
            senderNumber: sender,
            limit: String(SMS_GATEWAY_LIST_PAGE),
            startKey: opts?.startKey || undefined,
          },
        },
        blackListSchema,
      );
      // 우리 발신번호의 080(DENIAL) 항목만 — 서버가 조건을 무시하고 다른 항목을 섞어 줘도 넣지 않는다.
      const entries: SmsGatewayOptoutEntry[] = [];
      for (const item of page.blackList) {
        if ((item.type ?? '').toUpperCase() !== 'DENIAL') continue;
        if (digitsOf(item.senderNumber) !== sender) continue;
        const number = digitsOf(item.recipientNumber);
        if (number === '') continue;
        const registeredAt = new Date(item.dateCreated ?? '');
        entries.push({
          number,
          registeredAt: Number.isNaN(registeredAt.getTime()) ? now() : registeredAt,
        });
      }
      const nextKey = page.nextKey && page.nextKey !== opts?.startKey ? page.nextKey : null;
      return { entries, nextKey };
    },
  };
}
