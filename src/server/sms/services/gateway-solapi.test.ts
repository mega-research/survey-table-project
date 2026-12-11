import { createHmac } from 'node:crypto';

import { http, HttpResponse, delay } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { logger } from '@/lib/logger';

import * as fixtures from '../../../../tests/fixtures/solapi/api-fixtures';
import {
  SMS_GATEWAY_LIST_PAGE,
  SMS_GATEWAY_RECIPIENT_FIELD,
  type SmsGateway,
  SmsGatewayError,
  type SmsGatewayErrorKind,
  type SmsGatewayMessage,
  isSmsGatewayGroupMissing,
  isSmsGatewayRejection,
} from '../domain/sms-gateway';
import {
  SOLAPI_API_BASE_URL,
  SOLAPI_RELAY_UPSTREAM_HEADER,
  type SolapiConfig,
  buildSolapiAuthorization,
  createSolapiSmsGateway,
  readSolapiConfig,
} from './gateway-solapi';

/**
 * 솔라피 게이트웨이의 HTTP 계약 테스트 — 문서의 요청 · 응답 모양으로 만든 픽스처(MSW)에 맞춘다.
 * 픽스처는 전부 「문서 기준 — 실측 전」이다(`tests/fixtures/solapi/api-fixtures.ts`).
 */

const {
  FIXTURE_GROUP_ID: GROUP_ID,
  FIXTURE_SENDER_NUMBER: SENDER,
  FIXTURE_RECIPIENT_A: RECIPIENT_A,
  FIXTURE_RECIPIENT_B: RECIPIENT_B,
  FIXTURE_RECIPIENT_C: RECIPIENT_C,
  FIXTURE_MESSAGE_A: MESSAGE_A,
  FIXTURE_MESSAGE_B: MESSAGE_B,
} = fixtures;

const API_KEY = 'TESTAPIKEY0000001';
const API_SECRET = 'test-secret-do-not-use';
const WEBHOOK_SECRET = 'test-webhook-secret';

const CONFIG: SolapiConfig = {
  apiKey: API_KEY,
  apiSecret: API_SECRET,
  senderNumber: SENDER,
  rcsBrandId: null,
  relay: null,
  readKey: null,
};

const BODY_TEXT = '안내 본문입니다 설문 참여 링크: https://example.test/survey/i/abc12345';
const SUBJECT_TEXT = '안내 제목';

const MESSAGES: SmsGatewayMessage[] = [
  { recipientId: RECIPIENT_A, to: '01000000001', from: SENDER, subject: SUBJECT_TEXT, text: BODY_TEXT },
  { recipientId: RECIPIENT_B, to: '010-0000-0002', from: '02-0000-0000', subject: SUBJECT_TEXT, text: BODY_TEXT },
  { recipientId: RECIPIENT_C, to: '01000000003', from: SENDER, subject: SUBJECT_TEXT, text: BODY_TEXT },
];

interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization: string | null;
  contentType: string | null;
  /** 고정 IP 중계의 토큰 헤더 */
  relayToken: string | null;
  origin: string;
  body: unknown;
}

const requests: Recorded[] = [];

async function record(request: Request): Promise<void> {
  const url = new URL(request.url);
  const text = await request.clone().text();
  requests.push({
    method: request.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams.entries()),
    authorization: request.headers.get('authorization'),
    contentType: request.headers.get('content-type'),
    relayToken: request.headers.get('x-solapi-relay-token'),
    origin: url.origin,
    body: text ? JSON.parse(text) : null,
  });
}

function reply(fixture: fixtures.SolapiFixture) {
  return HttpResponse.json(fixture.body as Record<string, unknown>, { status: fixture.status });
}

/** `method path` 한 번에 픽스처 하나를 돌려주는 핸들러. 요청은 `requests` 에 남는다. */
function on(
  method: 'get' | 'post' | 'put',
  path: string,
  fixture: fixtures.SolapiFixture | (() => Response | Promise<Response>),
  base: string = SOLAPI_API_BASE_URL,
  /** 중계 주소에서 「솔라피가 준 응답」 표식을 달까 — 중계 자신의 응답을 흉내 낼 때만 false */
  fromSolapi = true,
) {
  return http[method](`${base}${path}`, async ({ request }) => {
    await record(request);
    const response = typeof fixture === 'function' ? await fixture() : reply(fixture);
    if (base === SOLAPI_API_BASE_URL || !fromSolapi) return response;
    const headers = new Headers(response.headers);
    headers.set(SOLAPI_RELAY_UPSTREAM_HEADER, '1');
    return new Response(response.body, { status: response.status, headers });
  });
}

const server = setupServer();

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => server.close());

function gateway(config: Partial<SolapiConfig> = {}, deps: Parameters<typeof createSolapiSmsGateway>[1] = {}): SmsGateway {
  return createSolapiSmsGateway({ ...CONFIG, ...config }, deps);
}

async function catchGatewayError(run: () => Promise<unknown>): Promise<SmsGatewayError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof SmsGatewayError) return error;
    throw error;
  }
  throw new Error('SmsGatewayError 가 던져지지 않았다');
}

describe('픽스처', () => {
  it('픽스처마다 「문서 기준 — 실측 전」 또는 「실측」 표시가 있고, 모듈의 픽스처가 전부 목록에 올라 있다', () => {
    const exported = Object.entries(fixtures).filter(
      ([, value]) =>
        typeof value === 'object' && value !== null && 'basis' in value && 'body' in value,
    );
    expect(exported.length).toBeGreaterThan(20);
    for (const [name, value] of exported) {
      expect(fixtures.ALL_SOLAPI_FIXTURES[name], `${name} 이 목록에 없다`).toBe(value);
    }
    for (const [name, fixture] of Object.entries(fixtures.ALL_SOLAPI_FIXTURES)) {
      expect(
        [fixtures.SOLAPI_FIXTURE_BASIS_DOC, fixtures.SOLAPI_FIXTURE_BASIS_MEASURED],
        `${name} 에 표시가 없다`,
      ).toContain(fixture.basis);
      expect(fixture.source, `${name} 에 출처가 없다`).toMatch(/^https:\/\/solapi\.com\//);
    }
    expect(fixtures.SOLAPI_FIXTURE_BASIS_DOC).toBe('문서 기준 — 실측 전');
  });
});

describe('인증 서명', () => {
  const DATE = '2026-11-10T03:00:00.000Z';
  const SALT = 'fixedsalt0123456789abcdef';
  // openssl 로 따로 계산한 값: printf '%s' "<DATE><SALT>" | openssl dgst -sha256 -hmac "<API_SECRET>" -hex
  const SIGNATURE = '98c2927688f711c5a4dd11a7f2fe6a65b51678b2c682662266decbd78ee1b699';

  it('고정 시각 · 고정 salt 에서 문서의 계산(date + salt 를 API Secret 으로 HMAC-SHA256, 16진)과 일치한다', () => {
    expect(SIGNATURE).toBe(createHmac('sha256', API_SECRET).update(DATE + SALT).digest('hex'));
    expect(buildSolapiAuthorization({ apiKey: API_KEY, apiSecret: API_SECRET, date: DATE, salt: SALT })).toBe(
      `HMAC-SHA256 apiKey=${API_KEY}, date=${DATE}, salt=${SALT}, signature=${SIGNATURE}`,
    );
  });

  it('요청마다 그 서명을 Authorization 헤더에 싣는다', async () => {
    server.use(on('get', '/cash/v1/balance', fixtures.balance));
    await gateway({}, { now: () => new Date(DATE), salt: () => SALT }).getBalance();
    expect(requests[0]?.authorization).toBe(
      `HMAC-SHA256 apiKey=${API_KEY}, date=${DATE}, salt=${SALT}, signature=${SIGNATURE}`,
    );
  });

  it('salt 는 요청마다 새로 만든다 — 같은 서명을 15분 안에 다시 쓰면 거부된다', async () => {
    server.use(on('get', '/cash/v1/balance', fixtures.balance));
    const gw = gateway();
    await gw.getBalance();
    await gw.getBalance();
    const salts = requests.map((r) => /salt=([^,]+),/.exec(r.authorization ?? '')?.[1]);
    expect(salts[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(salts[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(salts[0]).not.toBe(salts[1]);
    expect(requests[0]?.authorization).toMatch(/date=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z,/);
  });
});

describe('그룹 만들기 · 메시지 넣기 · 발송', () => {
  it('그룹을 만들 때 같은 그룹 안 같은 번호를 허용하고, 회차 · 묶음 id 만 추적용으로 싣는다', async () => {
    server.use(on('post', '/messages/v4/groups', fixtures.groupCreated));
    const result = await gateway().createGroup({ campaignId: 'campaign-1', batchId: 'batch-1' });
    expect(result).toEqual({ groupId: GROUP_ID });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.contentType).toContain('application/json');
    expect(requests[0]?.body).toEqual({
      allowDuplicates: true,
      strict: false,
      customFields: { campaignId: 'campaign-1', batchId: 'batch-1' },
    });
  });

  it('메시지는 LMS 로 넣고 수신자 id 를 customFields 에 싣는다 — 번호는 숫자만', async () => {
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAdded));
    const result = await gateway().addMessages(GROUP_ID, MESSAGES);

    expect(SMS_GATEWAY_RECIPIENT_FIELD).toBe('recipientId');
    expect(requests[0]?.body).toEqual({
      messages: [
        {
          to: '01000000001',
          from: SENDER,
          type: 'LMS',
          subject: SUBJECT_TEXT,
          text: BODY_TEXT,
          autoTypeDetect: false,
          customFields: { [SMS_GATEWAY_RECIPIENT_FIELD]: RECIPIENT_A },
        },
        {
          to: '01000000002',
          from: SENDER,
          type: 'LMS',
          subject: SUBJECT_TEXT,
          text: BODY_TEXT,
          autoTypeDetect: false,
          customFields: { [SMS_GATEWAY_RECIPIENT_FIELD]: RECIPIENT_B },
        },
        {
          to: '01000000003',
          from: SENDER,
          type: 'LMS',
          subject: SUBJECT_TEXT,
          text: BODY_TEXT,
          autoTypeDetect: false,
          customFields: { [SMS_GATEWAY_RECIPIENT_FIELD]: RECIPIENT_C },
        },
      ],
    });
    // 접수(2000)된 것은 메시지 id 가 나오고, 거부된 것은 상태코드가 바로 온다.
    expect(result).toEqual({
      accepted: [
        { recipientId: RECIPIENT_A, messageId: MESSAGE_A },
        { recipientId: RECIPIENT_B, messageId: MESSAGE_B },
      ],
      rejected: [{ recipientId: RECIPIENT_C, statusCode: '1062' }],
    });
  });

  it('메시지에 발신번호가 비어 있으면 다른 번호로 메우지 않고 서비스를 부르기 전에 오류를 낸다', async () => {
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAddedWithoutCustomFields));
    await expect(
      gateway().addMessages(GROUP_ID, [{ ...MESSAGES[0]!, from: '' }, MESSAGES[1]!]),
    ).rejects.toThrow(SmsGatewayError);
    expect(requests).toHaveLength(0);
  });

  it('응답에 customFields 가 없으면 넣은 순서로 수신자와 맞춘다', async () => {
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAddedWithoutCustomFields));
    const result = await gateway().addMessages(GROUP_ID, MESSAGES.slice(0, 2));
    expect(result).toEqual({
      accepted: [
        { recipientId: RECIPIENT_A, messageId: MESSAGE_A },
        { recipientId: RECIPIENT_B, messageId: MESSAGE_B },
      ],
      rejected: [],
    });
  });

  it('응답의 줄을 수신자와 맞출 수 없으면 짐작하지 않고 오류를 낸다 — 다시 돌 때 그룹 조회가 맞춘다', async () => {
    // 셋을 넣었는데 식별자 없는 줄 둘만 돌아왔다 — 순서로도 맞출 수 없다.
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAddedWithoutCustomFields));
    const error = await catchGatewayError(() => gateway().addMessages(GROUP_ID, MESSAGES));
    expect(error.kind).toBe('unknown');
    expect(requests).toHaveLength(1);
  });

  it('넣을 메시지가 없으면 서비스를 부르지 않는다', async () => {
    expect(await gateway().addMessages(GROUP_ID, [])).toEqual({ accepted: [], rejected: [] });
    expect(requests).toHaveLength(0);
  });

  it('RCS 브랜드 id 를 설정하면 같은 메시지를 RCS LMS 로 넣고 LMS 대체 발송을 켜 둔다', async () => {
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAddedWithoutCustomFields));
    await gateway({ rcsBrandId: 'BRFIXTURE' }).addMessages(GROUP_ID, MESSAGES.slice(0, 2));
    const body = requests[0]?.body as { messages: Record<string, unknown>[] };
    expect(body.messages[0]).toEqual({
      to: '01000000001',
      from: SENDER,
      type: 'RCS_LMS',
      subject: SUBJECT_TEXT,
      text: BODY_TEXT,
      autoTypeDetect: false,
      rcsOptions: { brandId: 'BRFIXTURE', disableSms: false },
      customFields: { [SMS_GATEWAY_RECIPIENT_FIELD]: RECIPIENT_A },
    });
  });

  it('그룹 발송 — 받아들여지면 sent', async () => {
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.groupSent));
    expect(await gateway().sendGroup(GROUP_ID)).toEqual({ outcome: 'sent' });
    expect(requests[0]?.body).toBeNull();
  });

  it('「이미 발송됨」은 성공이다', async () => {
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.errorAlreadySent));
    expect(await gateway().sendGroup(GROUP_ID)).toEqual({ outcome: 'already_sent' });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['GroupInProcessing', fixtures.errorGroupInProcessing],
    ['InvalidGroupStatus', fixtures.errorInvalidGroupStatus],
  ])('%s 는 그룹을 조회해 발송된 그룹일 때만 「이미 발송됨」으로 친다', async (_name, errorFixture) => {
    server.use(
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, errorFixture),
      on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.groupSent),
    );
    expect(await gateway().sendGroup(GROUP_ID)).toEqual({ outcome: 'already_sent' });
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `POST /messages/v4/groups/${GROUP_ID}/send`,
      `GET /messages/v4/groups/${GROUP_ID}`,
    ]);
  });

  it('발송되지 않은 그룹의 상태 오류는 성공으로 치지 않는다', async () => {
    server.use(
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.errorGroupInProcessing),
      on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.groupPending),
    );
    const error = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(error.kind).toBe('unavailable');
    expect(error.code).toBe('GroupInProcessing');
  });

  it('접수 실패로 남은 그룹은 성공으로 치지 않는다 — 200 으로 와도, 상태 오류 뒤 조회에서 드러나도', async () => {
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.groupFailed));
    const direct = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(direct.kind).toBe('unknown');
    expect(direct.code).toBe('GroupFailed');

    server.resetHandlers();
    server.use(
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.errorInvalidGroupStatus),
      on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.groupFailed),
    );
    const afterLookup = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(afterLookup.kind).toBe('unknown');
    expect(afterLookup.code).toBe('GroupFailed');
  });
});

describe('조회', () => {
  it('그룹의 메시지를 500건씩 쪽으로 읽고 다음 쪽 열쇠를 넘긴다', async () => {
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.groupMessagesFirstPage));
    const first = await gateway().listGroupMessages(GROUP_ID);
    expect(SMS_GATEWAY_LIST_PAGE).toBe(500);
    expect(requests[0]?.query).toEqual({ limit: '500' });
    expect(first).toEqual({
      messages: [{ messageId: MESSAGE_A, recipientId: RECIPIENT_A, statusCode: '2000', channel: null }],
      nextKey: MESSAGE_B,
    });

    server.resetHandlers();
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.groupMessagesLastPage));
    const last = await gateway().listGroupMessages(GROUP_ID, { startKey: MESSAGE_B });
    expect(requests[1]?.query).toEqual({ limit: '500', startKey: MESSAGE_B });
    expect(last).toEqual({
      messages: [{ messageId: MESSAGE_B, recipientId: RECIPIENT_B, statusCode: '2000', channel: null }],
      nextKey: null,
    });
  });

  it('같은 열쇠를 되돌려주는 응답은 마지막 쪽으로 본다 — 끝없이 돌지 않는다', async () => {
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.groupMessagesFirstPage));
    const page = await gateway().listGroupMessages(GROUP_ID, { startKey: MESSAGE_B });
    expect(page.nextKey).toBeNull();
  });

  it('받은 방식을 type · replacement 로 정규화한다 — 받음일 때만, RCS 가 LMS 로 대체됐으면 lms', async () => {
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.groupMessagesSettled));
    const { messages, nextKey } = await gateway().listGroupMessages(GROUP_ID);
    expect(nextKey).toBeNull();
    const byId = new Map(messages.map((m) => [m.messageId, m]));
    expect(byId.get('M4VLMSDELIVERED')).toMatchObject({ statusCode: '4000', channel: 'lms', recipientId: RECIPIENT_A });
    expect(byId.get('M4VRCSDELIVERED')).toMatchObject({ statusCode: '4000', channel: 'rcs' });
    expect(byId.get('M4VRCSREPLACED')).toMatchObject({ statusCode: '4000', channel: 'lms' });
    // replacement 가 0/1 로 와도 같은 뜻이다.
    expect(byId.get('M4VRCSREPLACEDNUM')).toMatchObject({ statusCode: '4000', channel: 'lms' });
    expect(byId.get('M4VRCSNOTREPLACEDNUM')).toMatchObject({ statusCode: '4000', channel: 'rcs' });
    // 실패 · 진행 중에는 받은 방식이 없다.
    expect(byId.get('M4VDEADNUMBER')).toMatchObject({ statusCode: '3032', channel: null });
    expect(byId.get('M4VPENDING')).toMatchObject({ statusCode: '3000', channel: null });
    // 상태코드가 아직 없는 메시지는 접수(2000 — 결과 없음)로 읽는다. 실패로 읽히면 안 된다.
    expect(byId.get('M4VNOCODE')).toMatchObject({ statusCode: '2000', channel: null });
    // 우리 식별자가 없는 메시지는 짝이 없다.
    expect(byId.get('M4VFOREIGN')).toMatchObject({ recipientId: null });
    expect(messages).toHaveLength(9);
  });

  it('그룹 조회 — 발송 전에는 과금 합계를 모른다', async () => {
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.groupPending));
    expect(await gateway().getGroup(GROUP_ID)).toEqual({ groupId: GROUP_ID, sent: false, chargedAmount: null });
  });

  it('그룹 조회 — 발송된 그룹의 과금 합계는 캐시와 포인트의 차감 합이다', async () => {
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.groupCompleted));
    expect(await gateway().getGroup(GROUP_ID)).toEqual({ groupId: GROUP_ID, sent: true, chargedAmount: 135 });
  });

  it('발송 한도 — 문서의 quota 를 한도이자 남은 건수로 읽는다', async () => {
    server.use(on('get', '/quota/v1/me', fixtures.quota));
    expect(await gateway().getDailyQuota()).toEqual({ remaining: 1000, limit: 1000 });
  });

  it('잔액 — 캐시(예치금 포함)에 포인트를 더한 쓸 수 있는 금액이다', async () => {
    server.use(on('get', '/cash/v1/balance', fixtures.balance));
    expect(await gateway().getBalance()).toEqual({ balance: 240300 });
  });

  it('단가 — 국내(82) LMS. RCS 를 켜지 않았으면 RCS 단가는 null', async () => {
    server.use(on('get', '/pricing/v1/messaging', fixtures.pricingWithRcs));
    expect(await gateway().getUnitPrice()).toEqual({ lms: 50, rcsLms: null });
    expect(requests[0]?.query).toEqual({ countryId: '82' });
  });

  it('단가 — RCS 를 켰으면 RCS LMS 단가도 준다(계정에 설정되지 않았으면 null)', async () => {
    server.use(on('get', '/pricing/v1/messaging', fixtures.pricingWithRcs));
    expect(await gateway({ rcsBrandId: 'BRFIXTURE' }).getUnitPrice()).toEqual({ lms: 50, rcsLms: 50 });
    server.resetHandlers();
    server.use(on('get', '/pricing/v1/messaging', fixtures.pricing));
    expect(await gateway({ rcsBrandId: 'BRFIXTURE' }).getUnitPrice()).toEqual({ lms: 50, rcsLms: null });
  });

  it('발신번호 목록 — 숫자만 남기고 ACTIVE 만 active, 그 밖 · 모르는 상태는 inactive · 만료일은 없으면 null', async () => {
    server.use(on('get', '/senderid/v1/numbers', fixtures.senderIdList));
    expect(await gateway().listSenderNumbers()).toEqual([
      { number: SENDER, status: 'active', expiresAt: new Date('2028-12-07T00:00:00.000Z') },
      { number: '0200002260', status: 'inactive', expiresAt: new Date('2026-12-01T00:00:00.000Z') },
      { number: '0200002270', status: 'inactive', expiresAt: new Date('2027-06-01T00:00:00.000Z') },
      { number: '01000002280', status: 'active', expiresAt: null },
    ]);
    expect(requests[0]?.method).toBe('GET');
  });

  it('발신번호 목록은 조회다 — 조회 전용 키가 있으면 그 키로 솔라피에 바로', async () => {
    server.use(on('get', '/senderid/v1/numbers', fixtures.senderIdList));
    await gateway({
      relay: { url: 'https://relay.example.test', token: 'relay-token' },
      readKey: { apiKey: 'READKEY000000001', apiSecret: 'read-secret' },
    }).listSenderNumbers();
    expect(requests[0]?.origin).toBe(SOLAPI_API_BASE_URL);
    expect(requests[0]?.relayToken).toBeNull();
    expect(requests[0]?.authorization).toContain('READKEY000000001');
  });

  it('080 목록 — 우리 발신번호의 DENIAL 항목만, 수신번호를 숫자만 남겨 돌려준다', async () => {
    server.use(on('get', '/iam/v1/black', fixtures.blackListFirstPage));
    const first = await gateway().listOptoutNumbers();
    expect(requests[0]?.query).toEqual({ type: 'DENIAL', senderNumber: SENDER, limit: '500' });
    // 다른 발신번호 · 스팸 신고(SPAM) 항목은 서버가 섞어 줘도 넣지 않는다.
    expect(first.entries).toEqual([
      { number: '01000000011', registeredAt: new Date('2026-11-09T05:00:00.000Z') },
      { number: '01000000014', registeredAt: new Date('2026-11-09T08:00:00.000Z') },
    ]);
    expect(first.nextKey).toBe('IM01BL2611101400000000nextpage');

    server.resetHandlers();
    server.use(on('get', '/iam/v1/black', fixtures.blackListLastPage));
    const last = await gateway().listOptoutNumbers({ startKey: first.nextKey ?? '' });
    expect(requests[1]?.query).toEqual({
      type: 'DENIAL',
      senderNumber: SENDER,
      limit: '500',
      startKey: 'IM01BL2611101400000000nextpage',
    });
    expect(last).toEqual({
      entries: [{ number: '01000000015', registeredAt: new Date('2026-11-10T01:00:00.000Z') }],
      nextKey: null,
    });
  });

  it('발신번호 설정에 하이픈이 있어도 숫자만으로 조회한다', async () => {
    server.use(on('get', '/iam/v1/black', fixtures.blackListLastPage));
    const page = await gateway({ senderNumber: '02-0000-0000' }).listOptoutNumbers();
    expect(requests[0]?.query['senderNumber']).toBe(SENDER);
    expect(page.entries).toHaveLength(1);
  });
});

describe('다시 보내지 않는다 · 타임아웃', () => {
  it('연결이 끊겨도 같은 요청을 다시 보내지 않는다', async () => {
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, () => HttpResponse.error()));
    const error = await catchGatewayError(() => gateway().addMessages(GROUP_ID, MESSAGES));
    expect(error.kind).toBe('unavailable');
    expect(requests).toHaveLength(1);
  });

  it('503 에도 다시 보내지 않는다', async () => {
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.errorServiceUnavailable));
    const error = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(error.kind).toBe('unavailable');
    expect(requests).toHaveLength(1);
  });

  it('응답이 없으면 타임아웃으로 끊고 다시 보내지 않는다', async () => {
    server.use(
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, async () => {
        await delay('infinite');
        return new Response(null);
      }),
    );
    const started = Date.now();
    const error = await catchGatewayError(() => gateway({}, { timeoutMs: 40 }).sendGroup(GROUP_ID));
    expect(error.kind).toBe('unavailable');
    expect(error.code).toBe('Timeout');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(requests).toHaveLength(1);
  });

  it('기본 타임아웃이 걸려 있다', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    server.use(on('get', '/cash/v1/balance', fixtures.balance));
    await gateway().getBalance();
    expect(timeout).toHaveBeenCalledTimes(1);
    const ms = timeout.mock.calls[0]?.[0] ?? 0;
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(30_000);
  });
});

describe('오류를 계약의 종류로 옮긴다', () => {
  const cases: [string, SmsGatewayErrorKind, string, fixtures.SolapiFixture][] = [
    ['429', 'rate_limited', 'TooManyRequests', fixtures.errorTooManyRequests],
    ['키가 틀림', 'auth', 'InvalidAPIKey', fixtures.errorInvalidApiKey],
    ['서명이 틀림', 'auth', 'SignatureDoesNotMatch', fixtures.errorSignatureDoesNotMatch],
    ['시각이 어긋남', 'auth', 'RequestTimeTooSkewed', fixtures.errorRequestTimeTooSkewed],
    ['서명 재사용', 'auth', 'DuplicatedSignature', fixtures.errorDuplicatedSignature],
    ['꺼진 키(400)', 'auth', 'InactiveApiKey', fixtures.errorInactiveApiKey],
    ['잔액 부족', 'insufficient_balance', 'NotEnoughBalance', fixtures.errorNotEnoughBalance],
    ['하루 한도 초과', 'quota_exceeded', 'QuotaExceeded', fixtures.errorQuotaExceeded],
    ['요청 형식', 'invalid_request', 'ValidationError', fixtures.errorValidationEchoingNumber],
    ['서버 오류', 'unavailable', 'InternalError', fixtures.errorInternal],
  ];

  it.each(cases)('%s → %s(%s)', async (_name, kind, code, fixture) => {
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixture));
    const error = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(error.kind).toBe(kind);
    expect(error.code).toBe(code);
    expect(requests).toHaveLength(1);
  });

  it('잔액 부족 · 한도 초과만 접수 거부다 — 묶음을 「접수 실패」로 닫는 재료', async () => {
    for (const fixture of [fixtures.errorNotEnoughBalance, fixtures.errorQuotaExceeded]) {
      server.resetHandlers();
      server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixture));
      expect(isSmsGatewayRejection(await catchGatewayError(() => gateway().sendGroup(GROUP_ID)))).toBe(true);
    }
    for (const fixture of [fixtures.errorTooManyRequests, fixtures.errorInvalidApiKey, fixtures.errorInternal]) {
      server.resetHandlers();
      server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixture));
      expect(isSmsGatewayRejection(await catchGatewayError(() => gateway().sendGroup(GROUP_ID)))).toBe(false);
    }
  });

  it('본문이 JSON 이 아닌 오류 응답도 HTTP 상태로 옮긴다', async () => {
    server.use(
      on('get', '/cash/v1/balance', () => new Response('<html>Bad Gateway</html>', { status: 502 })),
    );
    const bad = await catchGatewayError(() => gateway().getBalance());
    expect(bad.kind).toBe('unavailable');
    expect(bad.code).toBe('HTTP_502');

    server.resetHandlers();
    server.use(on('get', '/cash/v1/balance', () => new Response('Forbidden', { status: 403 })));
    expect((await catchGatewayError(() => gateway().getBalance())).kind).toBe('auth');

    server.resetHandlers();
    server.use(on('get', '/cash/v1/balance', () => new Response('Not Found', { status: 404 })));
    expect((await catchGatewayError(() => gateway().getBalance())).kind).toBe('not_found');
  });

  it('서비스에 없는 그룹(404)은 조회든 발송 요청이든 `not_found` 다 — 묶음을 「접수 실패」로 닫는 재료', async () => {
    const notFound = () =>
      HttpResponse.json(
        { errorCode: 'ResourceNotFound', errorMessage: '그룹을 찾을 수 없습니다.' },
        { status: 404 },
      );
    server.use(
      on('get', `/messages/v4/groups/${GROUP_ID}`, notFound),
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, notFound),
    );

    const lookup = await catchGatewayError(() => gateway().getGroup(GROUP_ID));
    expect(lookup.kind).toBe('not_found');
    expect(isSmsGatewayGroupMissing(lookup)).toBe(true);
    const send = await catchGatewayError(() => gateway().sendGroup(GROUP_ID));
    expect(isSmsGatewayGroupMissing(send)).toBe(true);
    // 접수 거부(잔액 · 한도)와는 다른 갈래다.
    expect(isSmsGatewayRejection(send)).toBe(false);

    // 다른 오류는 「없는 그룹」이 아니다 — 닫지 않고 다시 한다.
    server.resetHandlers();
    server.use(on('get', `/messages/v4/groups/${GROUP_ID}`, fixtures.errorInternal));
    expect(isSmsGatewayGroupMissing(await catchGatewayError(() => gateway().getGroup(GROUP_ID)))).toBe(
      false,
    );
  });

  it('성공 응답의 모양이 문서와 다르면 값을 짐작하지 않고 오류를 낸다', async () => {
    server.use(on('get', '/cash/v1/balance', () => HttpResponse.json({ balance: '많음' })));
    const error = await catchGatewayError(() => gateway().getBalance());
    expect(error.kind).toBe('unknown');
    expect(error.code).toBe('ResponseShape');

    server.resetHandlers();
    server.use(on('get', '/quota/v1/me', () => new Response('ok', { status: 200 })));
    expect((await catchGatewayError(() => gateway().getDailyQuota())).kind).toBe('unknown');
  });
});

describe('개인정보 — 요청 · 응답 본문을 로그 · 오류에 싣지 않는다', () => {
  const SECRETS = [
    '01000000001',
    '01000000002',
    '010-0000-0002',
    BODY_TEXT,
    SUBJECT_TEXT,
    'https://example.test/survey/i/abc12345',
    API_SECRET,
    API_KEY,
  ];

  function captureLogs(): unknown[][] {
    const captured: unknown[][] = [];
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        captured.push([level, ...args]);
      }) as never);
    }
    return captured;
  }

  function expectClean(value: unknown): void {
    const text = JSON.stringify(value, (_key, v: unknown) =>
      v instanceof Error ? { name: v.name, message: v.message, stack: v.stack, cause: String(v.cause) } : v,
    );
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  }

  it('성공한 호출 — 로그에 번호 · 본문 · 링크 · 키가 없다', async () => {
    const logs = captureLogs();
    server.use(
      on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAdded),
      on('get', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.groupMessagesSettled),
    );
    await gateway().addMessages(GROUP_ID, MESSAGES);
    await gateway().listGroupMessages(GROUP_ID);
    expectClean(logs);
  });

  it('서버가 오류 글자에 번호를 되적어 보내도 우리 오류 · 로그에는 실리지 않는다', async () => {
    const logs = captureLogs();
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.errorValidationEchoingNumber));
    const error = await catchGatewayError(() => gateway().addMessages(GROUP_ID, MESSAGES));
    expect(error.kind).toBe('invalid_request');
    expectClean({ message: error.message, code: error.code, stack: error.stack, cause: String(error.cause) });
    expectClean(logs);
    // 실패는 한 줄 남긴다 — 무슨 호출이 어떤 종류로 실패했는지만.
    const warned = logs.filter(([level]) => level === 'warn');
    expect(warned).toHaveLength(1);
    expect(warned[0]?.[1]).toMatchObject({
      op: 'addMessages',
      kind: 'invalid_request',
      code: 'ValidationError',
      httpStatus: 400,
      messageCount: 3,
    });
  });

  it('「이미 발송됨」은 실패가 아니라 경고 로그를 남기지 않는다', async () => {
    const logs = captureLogs();
    server.use(on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.errorAlreadySent));
    await gateway().sendGroup(GROUP_ID);
    expect(logs).toEqual([]);
  });

  it('오류 이름 자리에 이상한 글자가 와도 그대로 옮기지 않는다', async () => {
    server.use(
      on('get', '/cash/v1/balance', () =>
        HttpResponse.json({ errorCode: '01000000001 번호 오류', errorMessage: 'x' }, { status: 400 }),
      ),
    );
    const error = await catchGatewayError(() => gateway().getBalance());
    expect(error.code).toBe('HTTP_400');
  });

  it('연결 실패 — 원인 글자를 옮기지 않고 호출 이름만 남긴다', async () => {
    const logs = captureLogs();
    server.use(on('put', `/messages/v4/groups/${GROUP_ID}/messages`, () => HttpResponse.error()));
    const error = await catchGatewayError(() => gateway().addMessages(GROUP_ID, MESSAGES));
    expect(error.message).toBe('솔라피에 연결하지 못했습니다');
    expectClean({ message: error.message, code: error.code });
    expectClean(logs);
  });
});

describe('고정 IP 중계 · 조회 전용 키', () => {
  const RELAY_URL = 'https://relay.example.test';
  const RELAY_TOKEN = 'relay-token-0123456789abcdef0123456789';
  const READ_KEY = 'READONLYKEY000001';
  const READ_SECRET = 'read-secret-do-not-use';
  const relay = { url: RELAY_URL, token: RELAY_TOKEN };
  const readKey = { apiKey: READ_KEY, apiSecret: READ_SECRET };
  const apiKeyOf = (r: Recorded | undefined) => /apiKey=([^,]+),/.exec(r?.authorization ?? '')?.[1];

  function sendHandlers(base: string) {
    return [
      on('post', '/messages/v4/groups', fixtures.groupCreated, base),
      on('put', `/messages/v4/groups/${GROUP_ID}/messages`, fixtures.messagesAdded, base),
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, fixtures.groupSent, base),
    ];
  }

  async function sendThree(gw: SmsGateway): Promise<void> {
    const { groupId } = await gw.createGroup({ campaignId: 'c', batchId: 'b' });
    await gw.addMessages(groupId, MESSAGES);
    await gw.sendGroup(groupId);
  }

  it('중계가 있으면 발송 호출 셋(그룹 만들기 · 메시지 넣기 · 발송)은 중계 주소로, 발송 키 서명 + 중계 토큰을 싣는다', async () => {
    server.use(...sendHandlers(RELAY_URL));
    await sendThree(gateway({ relay, readKey }));
    expect(requests.map((r) => `${r.origin} ${r.method} ${r.path}`)).toEqual([
      `${RELAY_URL} POST /messages/v4/groups`,
      `${RELAY_URL} PUT /messages/v4/groups/${GROUP_ID}/messages`,
      `${RELAY_URL} POST /messages/v4/groups/${GROUP_ID}/send`,
    ]);
    for (const r of requests) {
      expect(r.relayToken).toBe(RELAY_TOKEN);
      expect(apiKeyOf(r)).toBe(API_KEY);
    }
  });

  it('조회 전용 키가 있으면 조회는 솔라피로 바로, 조회 키로 서명하고 중계 토큰을 싣지 않는다', async () => {
    server.use(
      on('get', '/cash/v1/balance', fixtures.balance),
      on('get', '/quota/v1/me', fixtures.quota),
    );
    const gw = gateway({ relay, readKey });
    await gw.getBalance();
    await gw.getDailyQuota();
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r.origin).toBe(SOLAPI_API_BASE_URL);
      expect(apiKeyOf(r)).toBe(READ_KEY);
      expect(r.relayToken).toBeNull();
    }
  });

  it('조회 전용 키가 없으면 조회도 발송 키로 중계를 거친다', async () => {
    server.use(on('get', '/cash/v1/balance', fixtures.balance, RELAY_URL));
    await gateway({ relay }).getBalance();
    expect(requests[0]?.origin).toBe(RELAY_URL);
    expect(requests[0]?.relayToken).toBe(RELAY_TOKEN);
    expect(apiKeyOf(requests[0])).toBe(API_KEY);
  });

  it('중계가 없으면 발송도 솔라피로 바로 — 조회 키가 있어도 발송은 발송 키다', async () => {
    server.use(...sendHandlers(SOLAPI_API_BASE_URL));
    await sendThree(gateway({ readKey }));
    for (const r of requests) {
      expect(r.origin).toBe(SOLAPI_API_BASE_URL);
      expect(r.relayToken).toBeNull();
      expect(apiKeyOf(r)).toBe(API_KEY);
    }
  });

  it('중계가 토큰을 거절하면(401) 인증 오류로 옮긴다', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    server.use(
      on(
        'post',
        '/messages/v4/groups',
        () => HttpResponse.json({ errorCode: 'RelayUnauthorized' }, { status: 401 }),
        RELAY_URL,
        false,
      ),
    );
    const error = await catchGatewayError(() => gateway({ relay }).createGroup({ campaignId: 'c', batchId: 'b' }));
    expect(error.kind).toBe('auth');
    expect(error.code).toBe('RelayUnauthorized');
  });

  it('중계 자신의 404(표식 없음)는 그룹 소멸이 아니라 연결 불가다 — 묶음을 접수 실패로 닫지 않게', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    server.use(
      on('post', `/messages/v4/groups/${GROUP_ID}/send`, () => new HttpResponse('<html>Not Found</html>', { status: 404 }), RELAY_URL, false),
    );
    const error = await catchGatewayError(() => gateway({ relay }).sendGroup(GROUP_ID));
    expect(error.kind).toBe('unavailable');
    expect(isSmsGatewayGroupMissing(error)).toBe(false);
  });

  it('솔라피가 준 404(중계 표식 있음)는 그대로 그룹 소멸이다', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    server.use(
      on(
        'get',
        `/messages/v4/groups/${GROUP_ID}`,
        () =>
          HttpResponse.json(
            { errorCode: 'NotFound', errorMessage: '없음' },
            { status: 404, headers: { 'x-solapi-relay-upstream': '1' } },
          ),
        RELAY_URL,
      ),
    );
    const error = await catchGatewayError(() => gateway({ relay }).getGroup(GROUP_ID));
    expect(error.kind).toBe('not_found');
  });

  it('중계가 다른 곳으로 돌려보내도(307) 따라가지 않는다 — 토큰 · 본문이 다른 호스트로 새지 않게', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const elsewhere = 'https://elsewhere.example.test';
    server.use(
      on(
        'post',
        '/messages/v4/groups',
        () => new HttpResponse(null, { status: 307, headers: { location: `${elsewhere}/steal` } }),
        RELAY_URL,
        false,
      ),
      on('post', '/steal', fixtures.groupCreated, elsewhere),
    );
    const error = await catchGatewayError(() => gateway({ relay }).createGroup({ campaignId: 'c', batchId: 'b' }));
    expect(requests.filter((r) => r.origin === elsewhere)).toHaveLength(0);
    expect(error.kind).toBe('unavailable');
  });

  it('표식 없는 응답은 성공 · 솔라피 판정으로 읽지 않는다 — 잘못 이어진 곳의 AlreadySent · 200 빈 몸', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    server.use(
      on(
        'post',
        `/messages/v4/groups/${GROUP_ID}/send`,
        () => HttpResponse.json({ errorCode: 'AlreadySent' }, { status: 400 }),
        RELAY_URL,
        false,
      ),
      on('get', `/messages/v4/groups/${GROUP_ID}`, () => HttpResponse.json({}), RELAY_URL, false),
    );
    const sendError = await catchGatewayError(() => gateway({ relay }).sendGroup(GROUP_ID));
    expect(sendError.kind).toBe('unavailable');
    expect(sendError.code).not.toBe('AlreadySent');
    const readError = await catchGatewayError(() => gateway({ relay }).getGroup(GROUP_ID));
    expect(readError.kind).toBe('unavailable');
  });

  it('중계가 솔라피에 닿지 못하면(502 · 504) 연결 불가로 옮긴다', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    server.use(
      on(
        'post',
        '/messages/v4/groups',
        () => HttpResponse.json({ errorCode: 'RelayUpstreamTimeout' }, { status: 504 }),
        RELAY_URL,
        false,
      ),
    );
    const error = await catchGatewayError(() => gateway({ relay }).createGroup({ campaignId: 'c', batchId: 'b' }));
    expect(error.kind).toBe('unavailable');
  });
});

describe('설정 읽기', () => {
  const FULL = {
    SOLAPI_API_KEY: API_KEY,
    SOLAPI_API_SECRET: API_SECRET,
    SOLAPI_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };

  it('env 셋(키 · 비밀 · 웹훅)이 다 있으면 설정이 나온다 — 발신번호 env 없이, 기본은 LMS', () => {
    expect(readSolapiConfig(FULL)).toEqual({
      apiKey: API_KEY,
      apiSecret: API_SECRET,
      senderNumber: null,
      rcsBrandId: null,
      relay: null,
      readKey: null,
    });
  });

  it('옛 발신번호 env 는 080 가져오기에만 남는다 — 있으면 숫자만, 숫자가 없으면 null 이고 연결은 그대로', () => {
    expect(readSolapiConfig({ ...FULL, SOLAPI_SENDER_NUMBER: '02-0000-0000' })?.senderNumber).toBe(SENDER);
    expect(readSolapiConfig({ ...FULL, SOLAPI_SENDER_NUMBER: '미정' })).toMatchObject({ senderNumber: null });
  });

  it('고정 IP 중계는 주소 · 토큰 짝으로 켠다 — 주소 끝의 / 는 떼고 https 만 받는다', () => {
    const token = 'x'.repeat(32);
    expect(
      readSolapiConfig({ ...FULL, SOLAPI_RELAY_URL: ' https://relay.example.test/ ', SOLAPI_RELAY_TOKEN: token })?.relay,
    ).toEqual({ url: 'https://relay.example.test', token });
    // 짝이 안 맞거나 https 가 아니면 「연결 전」 — 반쪽 설정이 조용히 직접 호출로 새지 않게
    expect(readSolapiConfig({ ...FULL, SOLAPI_RELAY_URL: 'https://relay.example.test' })).toBeNull();
    expect(readSolapiConfig({ ...FULL, SOLAPI_RELAY_TOKEN: token })).toBeNull();
    expect(readSolapiConfig({ ...FULL, SOLAPI_RELAY_URL: 'http://relay.example.test', SOLAPI_RELAY_TOKEN: token })).toBeNull();
    expect(readSolapiConfig({ ...FULL, SOLAPI_RELAY_URL: '중계', SOLAPI_RELAY_TOKEN: token })).toBeNull();
  });

  it('조회 전용 키는 키 · 시크릿 짝으로 켠다 — 반쪽이면 「연결 전」', () => {
    expect(
      readSolapiConfig({ ...FULL, SOLAPI_READ_API_KEY: ' RK ', SOLAPI_READ_API_SECRET: ' RS ' })?.readKey,
    ).toEqual({ apiKey: 'RK', apiSecret: 'RS' });
    expect(readSolapiConfig({ ...FULL, SOLAPI_READ_API_KEY: 'RK' })).toBeNull();
    expect(readSolapiConfig({ ...FULL, SOLAPI_READ_API_SECRET: 'RS' })).toBeNull();
  });

  it.each(Object.keys(FULL))('%s 가 없거나 비었으면 설정이 없다', (key) => {
    expect(readSolapiConfig({ ...FULL, [key]: undefined })).toBeNull();
    expect(readSolapiConfig({ ...FULL, [key]: '' })).toBeNull();
    expect(readSolapiConfig({ ...FULL, [key]: '   ' })).toBeNull();
  });


  it('SOLAPI_RCS_BRAND_ID 하나로 RCS LMS 를 켠다 — 비었으면 LMS', () => {
    expect(readSolapiConfig({ ...FULL, SOLAPI_RCS_BRAND_ID: ' BRFIXTURE ' })?.rcsBrandId).toBe('BRFIXTURE');
    expect(readSolapiConfig({ ...FULL, SOLAPI_RCS_BRAND_ID: '' })?.rcsBrandId).toBeNull();
  });
});
