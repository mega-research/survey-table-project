import { eq } from 'drizzle-orm';
import 'server-only';

import type { DbOrTx } from '@/db';
import { surveys } from '@/db/schema/surveys';
import { logger } from '@/lib/logger';
import {
  type SmsSendAvailability,
  type SmsSendAvailabilityInput,
  type SmsSendFunds,
  type SmsSendPurpose,
  decideSmsSendAvailability,
  isSmsNightTime,
  smsSendBlockMessage,
  smsSendNeedsFunds,
} from '@/lib/sms/send-availability';
import type { SmsSendCheck } from '@/shared/contracts/sms-io';

import { type SmsGateway, SmsGatewayError } from '../domain/sms-gateway';
import { getRealSmsGateway, isSmsProductionDeploy } from './gateway';
import { fakeSmsGateway, readFakeSmsPractice } from './gateway-fake';

/**
 * 발송 가능 판정의 서버 얼굴 — 재료(설문의 보관기한 · 연결 여부 · 서버 시계 · 한도 · 잔액 · 단가)를
 * 읽어 순수 판정(`lib/sms/send-availability`)에 넘긴다.
 *
 * **문자를 보내는 길은 전부 이 함수를 거친다** — 회차 만들기 · 사전 점검 · 다시 보내기 · 단건 발송
 * (`purpose` 생략) · 대체 발송(`purpose: 'fallback'` — `campaign-fallback` 의 `resolveSmsFallbackGate`).
 * 결과는 `kind` 로 가른다:
 *   real       실제로 나간다. `quote.estimatedCost` 를 회차의 예상 비용으로 적는다
 *   simulated  가짜 발송. 비용을 적지 않는다
 *   blocked    보내지 않는다(이유 · 문구는 `smsSendBlockMessage`). 대체 발송에서는 그 이유를
 *              `lib/sms/fallback-gate` 가 보류(표식을 남김) 또는 하지 않음(표식을 지움)으로 옮긴다
 *
 * 한도 · 잔액 조회는 외부 호출이다. 쓰기 트랜잭션 안에서 부를 때는 **트랜잭션 밖에서**
 * `preloadSmsSendFunds` 로 먼저 읽어 `funds` 로 넘긴다(잠금을 쥔 채 서비스를 기다리지 않는다).
 * `funds` 를 주지 않으면 필요할 때만 이 함수가 읽는다.
 *
 * 로그에는 오류 종류만 남긴다.
 */

/** 테스트가 갈아 끼우는 자리. */
export interface SmsSendAvailabilityDeps {
  /** 실제 게이트웨이 대신 쓸 구현 — 주면 「연결됨」으로 본다 */
  gateway?: SmsGateway;
  /** 판정 시각 — 안 주면 서버 시계 */
  now?: Date;
}

/** 한도 · 잔액 · 단가를 읽은 결과. `'unavailable'` = 조회 실패, null = 읽지 않음(필요 없음). */
export type SmsSendFundsLookup = SmsSendFunds | 'unavailable' | null;

interface SendContext {
  realGateway: SmsGateway | null;
  connected: boolean;
  isProduction: boolean;
  /** 가짜 발송에도 판정을 거는가 — 연결 전 · 운영 아님 · 연습 값이 있을 때만 */
  practice: boolean;
  /** 연습 값이 「지금을 야간으로」인가 */
  forceNight: boolean;
  now: Date;
}

function sendContext(deps: SmsSendAvailabilityDeps): SendContext {
  const realGateway = deps.gateway ?? getRealSmsGateway();
  const connected = realGateway !== null;
  const isProduction = isSmsProductionDeploy();
  const practiceValues = !connected && !isProduction ? readFakeSmsPractice() : null;
  return {
    realGateway,
    connected,
    isProduction,
    practice: practiceValues !== null,
    forceNight: practiceValues?.night === true,
    now: deps.now ?? new Date(),
  };
}

async function readFunds(gateway: SmsGateway): Promise<SmsSendFunds | 'unavailable'> {
  try {
    const [quota, balance, price] = await Promise.all([
      gateway.getDailyQuota(),
      gateway.getBalance(),
      gateway.getUnitPrice(),
    ]);
    // 첫 출시는 LMS 다. RCS 를 켜도 RCS LMS 와 LMS 의 단가가 같아(대체되면 LMS 요금) LMS 단가로 센다.
    return {
      quotaRemaining: quota.remaining,
      quotaLimit: quota.limit,
      balance: balance.balance,
      unitPrice: price.lms,
    };
  } catch (error) {
    logger.warn(
      {
        gatewayKind: gateway.kind,
        errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected',
      },
      '[sms-send] 한도 · 잔액 · 단가 조회 실패 — 발송을 막는다',
    );
    return 'unavailable';
  }
}

/**
 * 한도 · 잔액 · 단가를 미리 읽는다 — 쓰기 트랜잭션을 열기 **전에** 부른다.
 * 읽을 필요가 없으면(연결 전의 가짜 발송 · 야간) 서비스를 부르지 않고 null 을 돌려준다.
 */
export async function preloadSmsSendFunds(
  deps: SmsSendAvailabilityDeps = {},
): Promise<SmsSendFundsLookup> {
  const ctx = sendContext(deps);
  if (ctx.forceNight || isSmsNightTime(ctx.now)) return null;
  if (ctx.realGateway) return readFunds(ctx.realGateway);
  return ctx.practice ? readFunds(fakeSmsGateway) : null;
}

/**
 * 솔라피에서 쓸 수 있는(ACTIVE) 발신번호들을 미리 읽는다 — 쓰기 트랜잭션을 열기 **전에** 부른다
 * (판정은 `lib/sms/sender-number`, 재료는 `sender-numbers.ts`). null 이면 확인하지 않고 저장된 번호를
 * 그대로 쓴다: 연결 전(물을 곳이 없다) · 야간(어차피 막힌다 — 한도 · 잔액처럼 묻지 않는다) · 조회 실패(D10).
 */
export async function preloadSmsActiveSenders(
  deps: SmsSendAvailabilityDeps = {},
): Promise<ReadonlySet<string> | null> {
  const ctx = sendContext(deps);
  if (!ctx.realGateway) return null;
  if (ctx.forceNight || isSmsNightTime(ctx.now)) return null;
  try {
    const numbers = await ctx.realGateway.listSenderNumbers();
    return new Set(numbers.filter((n) => n.status === 'active').map((n) => n.number));
  } catch (error) {
    logger.warn(
      {
        gatewayKind: ctx.realGateway.kind,
        errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected',
      },
      '[sms-sender] 솔라피 발신번호 목록 조회 실패 — 저장된 번호를 확인 없이 쓴다',
    );
    return null;
  }
}

export interface ResolveSmsSendAvailabilityInput {
  surveyId: string;
  /** 회차의 파티션 */
  isTest: boolean;
  /** 보낼 인원. null = 아직 모른다 — 한도 · 잔액을 보지 않는다(연결 · 보관기한 · 야간만) */
  recipientCount: number | null;
  /** 빠지면 `'send'`. 대체 발송은 `'fallback'` — 가짜 표식을 부모 회차에서 물려받는다 */
  purpose?: SmsSendPurpose;
  /** 대체 발송에서만 — 부모 회차의 `simulated` */
  inheritedSimulated?: boolean;
  /** 미리 읽어 둔 한도 · 잔액(`preloadSmsSendFunds`). 안 주면 필요할 때 여기서 읽는다 */
  funds?: SmsSendFundsLookup;
}

export async function resolveSmsSendAvailability(
  executor: DbOrTx,
  input: ResolveSmsSendAvailabilityInput,
  deps: SmsSendAvailabilityDeps = {},
): Promise<SmsSendAvailability> {
  const ctx = sendContext(deps);
  const [survey] = await executor
    .select({ piiRetentionUntil: surveys.piiRetentionUntil })
    .from(surveys)
    .where(eq(surveys.id, input.surveyId))
    .limit(1);

  const base: Omit<SmsSendAvailabilityInput, 'funds'> = {
    connected: ctx.connected,
    isProduction: ctx.isProduction,
    isTest: input.isTest,
    now: ctx.now,
    piiRetentionUntil: survey?.piiRetentionUntil ?? null,
    recipientCount: input.recipientCount,
    enforceOnSimulated: ctx.practice,
    forceNight: ctx.forceNight,
    ...(input.purpose ? { purpose: input.purpose } : {}),
    ...(input.inheritedSimulated !== undefined
      ? { inheritedSimulated: input.inheritedSimulated }
      : {}),
  };

  let funds: SmsSendFundsLookup = input.funds ?? null;
  if (input.funds === undefined && smsSendNeedsFunds(base)) {
    // 실제로 나갈 발송은 실제 게이트웨이에, 연습 중인 가짜 발송은 가짜 발송기에 묻는다.
    const real = input.inheritedSimulated ? null : ctx.realGateway;
    funds = await readFunds(real ?? fakeSmsGateway);
  }
  return decideSmsSendAvailability({ ...base, funds });
}

/** 판정을 화면이 그리는 모양으로 — 발송 확인 창. */
export function toSmsSendCheck(availability: SmsSendAvailability): SmsSendCheck {
  if (availability.kind === 'blocked') {
    return {
      kind: 'blocked',
      blockReason: availability.reason,
      blockMessage: smsSendBlockMessage(availability),
      quote: availability.quote,
    };
  }
  return {
    kind: availability.kind,
    blockReason: null,
    blockMessage: null,
    quote: availability.quote,
  };
}
