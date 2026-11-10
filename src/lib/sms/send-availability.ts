/**
 * 발송 가능 판정 — 이 문자를 지금 보낼 수 있는가(순수).
 *
 * 회차 만들기 · 사전 점검 · 단건 발송 · 대체 발송이 같은 함수를 쓴다. 호출부는 `kind` 로만 가른다.
 * 재료를 읽는 얼굴은 서버의 `server/sms/services/send-availability` 하나다.
 *
 * 보는 순서(위에서 먼저 걸린 것이 이유가 된다):
 *
 * | 조건 | 결과 |
 * | --- | --- |
 * | 설문의 개인정보 보관기한이 지났다 | 막음 「개인정보 보관기한이 지나 문자를 보낼 수 없습니다」 — 가짜 · 대체 발송도 |
 * | 연결 전 + 운영 + 실 파티션 | 막음 「문자 발송이 설정되지 않았습니다」 |
 * | 연결 전 + (운영의 테스트 모드 · 로컬 · staging) | 가짜 발송 — 아래 줄을 보지 않는다 |
 * | 밤 9시 ~ 아침 8시(Asia/Seoul, 서버 시계) | 막음 「아침에 보내세요」. 대체 발송은 보류 |
 * | 한도 · 잔액 조회 실패 | 막음 「솔라피에 연결하지 못했습니다」. 대체 발송은 보류 |
 * | 인원 > 오늘 남은 한도 | 막음 「오늘은 N건까지」. 대체 발송은 보류 |
 * | 예상 비용(인원 × 단가) > 잔액 | 막음 「N원이 더 필요합니다」. 대체 발송은 보류 |
 * | 그 밖 | 실제 발송 + 예상 비용 · 잔액 · 남은 한도 |
 *
 * 운영에서 실 파티션을 가짜로 돌리지 않는 이유 — 실제 조사 대상에게 「보냄」이 찍히면 나간 줄 안다.
 * 가짜 발송은 아무에게도 가지 않으므로 야간 · 한도 · 잔액을 보지 않고 비용도 세지 않는다. 다만
 * 연결 전에도 확인 창의 네 경우를 눌러 볼 수 있게, 연습 표시(`enforceOnSimulated`)를 켜면 가짜
 * 발송에도 같은 줄을 건다 — 결과는 여전히 가짜 발송이다.
 *
 * 대체 발송(`purpose: 'fallback'`)은 풀릴 수 있는 사정(야간 · 한도 · 잔액 · 조회 실패 · 연결 끊김)에
 * 막히지 않고 **보류**(`held`)된다 — 표식을 남겨 두면 스위퍼가 다시 본다. 보관기한은 풀리지 않는
 * 사정이라 보류가 아니라 막음이다(대체 발송을 하지 않고 표식을 거둔다). 가짜 표식은 판정하지 않고
 * 부모 회차에서 물려받는다.
 */
import type { SmsSendBlockReason, SmsSendQuote } from '@/shared/contracts/sms-io';

/** 야간 창 — 이 시각(시, Asia/Seoul)부터 보내지 않는다 */
export const SMS_NIGHT_START_HOUR = 21;
/** 야간 창 — 이 시각(시, Asia/Seoul)부터 다시 보낸다 */
export const SMS_NIGHT_END_HOUR = 8;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 야간인가 — 밤 9시 ~ 아침 8시(Asia/Seoul). 반열림이다(21:00 은 막힘 · 08:00 은 통과).
 * 한국은 서머타임이 없어 UTC+9 고정으로 센다 — 서버의 시간대 설정과 무관하다.
 */
export function isSmsNightTime(now: Date): boolean {
  const hour = new Date(now.getTime() + KST_OFFSET_MS).getUTCHours();
  return hour >= SMS_NIGHT_START_HOUR || hour < SMS_NIGHT_END_HOUR;
}

/** 문자 발송 서비스에서 읽은 재료 — 오늘 남은 한도(건) · 잔액(원) · 한 통의 단가(원). */
export interface SmsSendFunds {
  quotaRemaining: number;
  quotaLimit: number;
  balance: number;
  unitPrice: number;
}

export type SmsSendPurpose = 'send' | 'fallback';

export interface SmsSendAvailabilityInput {
  /** 문자 발송 서비스(솔라피) 키가 전부 있어 실제 게이트웨이를 쓸 수 있는가 */
  connected: boolean;
  /** 운영 배포인가(`VERCEL_ENV === 'production'`). 로컬 · staging(프리뷰)은 아니다 */
  isProduction: boolean;
  /** 테스트 파티션의 회차인가 */
  isTest: boolean;
  /** 판정 시각 — 서버 시계 */
  now: Date;
  /** 설문의 개인정보 보관기한. null = 기한 없음 */
  piiRetentionUntil: Date | null;
  /** 보낼 인원. null = 아직 모른다(화면을 여는 때) — 한도 · 잔액을 보지 않는다 */
  recipientCount: number | null;
  /** 한도 · 잔액 · 단가. `'unavailable'` = 조회 실패, null = 조회하지 않음 */
  funds: SmsSendFunds | 'unavailable' | null;
  /** 누가 묻는가 — 빠지면 `'send'`(회차 만들기 · 사전 점검 · 단건) */
  purpose?: SmsSendPurpose;
  /** 대체 발송에서만 — 부모 회차의 가짜 표식 */
  inheritedSimulated?: boolean;
  /** 가짜 발송에도 야간 · 한도 · 잔액을 건다(연결 전 화면 확인용) */
  enforceOnSimulated?: boolean;
  /** 지금을 야간으로 본다(연결 전 화면 확인용) — 시각은 그대로라 보관기한 판정은 흔들리지 않는다 */
  forceNight?: boolean;
}

// 막는 이유의 어휘 · 계산의 모양은 경계를 건너므로 계약(@/shared/contracts/sms-io)이 소유한다.
export type { SmsSendBlockReason, SmsSendQuote };

/** 대체 발송을 보류하는 이유 — 풀릴 수 있는 사정뿐이다(보관기한은 여기 없다) */
export type SmsSendHoldReason = Exclude<SmsSendBlockReason, 'retention_expired'>;

export type SmsSendAvailability =
  /** 실제로 나간다. `quote` 는 인원을 알 때만 */
  | { kind: 'real'; quote: SmsSendQuote | null }
  /** 가짜 발송 — 회차에 `simulated` 표식이 선다. `quote` 는 연습 표시를 켰을 때만(비용으로 적지 않는다) */
  | { kind: 'simulated'; quote: SmsSendQuote | null }
  | { kind: 'blocked'; reason: SmsSendBlockReason; quote: SmsSendQuote | null }
  /** 대체 발송 전용 — 지금은 보내지 않고 표식을 남겨 둔다 */
  | { kind: 'held'; reason: SmsSendHoldReason; quote: SmsSendQuote | null };

function stop(
  purpose: SmsSendPurpose,
  reason: SmsSendHoldReason,
  quote: SmsSendQuote | null,
): SmsSendAvailability {
  return purpose === 'fallback'
    ? { kind: 'held', reason, quote }
    : { kind: 'blocked', reason, quote };
}

/** 어느 발송기로 나가는가 — 연결과 파티션만 본다. */
function decideSendMode(
  input: SmsSendAvailabilityInput,
  purpose: SmsSendPurpose,
): 'real' | 'simulated' | SmsSendAvailability {
  if (purpose === 'fallback') {
    if (input.inheritedSimulated) return 'simulated';
    return input.connected ? 'real' : { kind: 'held', reason: 'not_configured', quote: null };
  }
  if (input.connected) return 'real';
  if (input.isProduction && !input.isTest) {
    return { kind: 'blocked', reason: 'not_configured', quote: null };
  }
  return 'simulated';
}

/**
 * 이 판정에 한도 · 잔액 · 단가가 필요한가 — 재료를 읽는 쪽이 서비스를 부를지 정한다.
 * 가짜 발송 · 인원을 모르는 때 · 이미 다른 이유로 멈춘 때에는 부르지 않는다.
 */
export function smsSendNeedsFunds(input: Omit<SmsSendAvailabilityInput, 'funds'>): boolean {
  const probe = decideSmsSendAvailability({ ...input, funds: 'unavailable' });
  return (
    (probe.kind === 'blocked' || probe.kind === 'held') && probe.reason === 'gateway_unavailable'
  );
}

export function decideSmsSendAvailability(input: SmsSendAvailabilityInput): SmsSendAvailability {
  const purpose = input.purpose ?? 'send';

  // 파기 스윕과 같은 경계다 — 기한 < 지금.
  if (input.piiRetentionUntil && input.piiRetentionUntil.getTime() < input.now.getTime()) {
    return { kind: 'blocked', reason: 'retention_expired', quote: null };
  }

  const mode = decideSendMode(input, purpose);
  if (typeof mode !== 'string') return mode;
  if (mode === 'simulated' && !input.enforceOnSimulated) return { kind: 'simulated', quote: null };

  if (input.forceNight || isSmsNightTime(input.now)) return stop(purpose, 'night', null);
  if (input.recipientCount === null) return { kind: mode, quote: null };
  if (input.funds === 'unavailable' || input.funds === null) {
    return stop(purpose, 'gateway_unavailable', null);
  }

  const quote: SmsSendQuote = {
    ...input.funds,
    recipientCount: input.recipientCount,
    estimatedCost: input.recipientCount * input.funds.unitPrice,
  };
  if (quote.recipientCount > quote.quotaRemaining) return stop(purpose, 'quota_exceeded', quote);
  if (quote.estimatedCost > quote.balance) return stop(purpose, 'insufficient_balance', quote);
  return { kind: mode, quote };
}

/** 막힌 이유마다 담당자에게 보일 기본 문구 — 숫자가 드는 이유는 `smsSendBlockMessage` 가 채운다. */
export const SMS_SEND_BLOCK_MESSAGE: Record<SmsSendBlockReason, string> = {
  not_configured: '문자 발송이 설정되지 않았습니다',
  retention_expired: '개인정보 보관기한이 지나 문자를 보낼 수 없습니다',
  night: '밤 9시부터 아침 8시까지는 문자를 보내지 않습니다. 아침에 보내세요',
  gateway_unavailable: '솔라피에 연결하지 못했습니다',
  quota_exceeded: '오늘 남은 발송 한도를 넘습니다',
  insufficient_balance: '솔라피 잔액이 모자랍니다',
};

const won = (n: number) => n.toLocaleString('ko-KR');

/** 막힌 이유의 문구 — 한도는 「오늘은 N건까지」, 잔액은 「N원이 더 필요합니다」. */
export function smsSendBlockMessage(block: {
  reason: SmsSendBlockReason;
  quote: SmsSendQuote | null;
}): string {
  if (block.reason === 'quota_exceeded' && block.quote) {
    return `오늘은 ${won(Math.max(0, block.quote.quotaRemaining))}건까지 보낼 수 있습니다`;
  }
  if (block.reason === 'insufficient_balance' && block.quote) {
    return `${won(block.quote.estimatedCost - block.quote.balance)}원이 더 필요합니다`;
  }
  return SMS_SEND_BLOCK_MESSAGE[block.reason];
}

/**
 * 막힌 문구 아래에 붙이는 한 줄 — 담당자가 무엇을 하면 되는가. 자동으로 나눠 보내거나 충전하지 않는다.
 */
export const SMS_SEND_BLOCK_HINT: Partial<Record<SmsSendBlockReason, string>> = {
  quota_exceeded: '자동으로 나눠 보내지 않습니다. 인원을 줄여 나눠 보내거나 내일 보내세요.',
  insufficient_balance: '자동으로 충전하지 않습니다. 솔라피에 충전한 뒤 다시 확인하세요.',
  gateway_unavailable: '잔액과 한도를 확인하지 못해 보내지 않습니다. 잠시 뒤 다시 확인하세요.',
};

/** 대체 발송이 보류된 이유 — 회차 상세의 「보류」 줄에 붙인다 */
const SMS_FALLBACK_HOLD_REASON: Record<SmsSendHoldReason, string> = {
  not_configured: '문자 발송이 설정되지 않았습니다',
  night: '밤 9시부터 아침 8시까지는 보내지 않습니다',
  gateway_unavailable: '솔라피에 연결하지 못했습니다',
  quota_exceeded: '오늘 남은 발송 한도가 모자랍니다',
  insufficient_balance: '솔라피 잔액이 모자랍니다',
};

/**
 * 회차 상세의 다음 순위 발송 안내 — 표식이 남은 수신자가 있을 때만 글자가 있다.
 * 지금 판정이 보류면 「보류」와 이유를, 보낼 수 있으면 곧 나간다는 것을, 보관기한이 지났으면
 * 보내지 않는다는 것을 알린다.
 */
export function smsFallbackPendingNotice(
  pendingCount: number,
  availability: SmsSendAvailability,
): string | null {
  if (pendingCount <= 0) return null;
  const head = `다음 순위 발송 ${pendingCount.toLocaleString('ko-KR')}건`;
  if (availability.kind === 'held') {
    return `${head} 보류 — ${SMS_FALLBACK_HOLD_REASON[availability.reason]}. 풀리면 자동으로 보냅니다.`;
  }
  if (availability.kind === 'blocked') {
    return `${head} 중단 — ${SMS_SEND_BLOCK_MESSAGE[availability.reason]}.`;
  }
  return `${head} 대기 — 결과 확인이 끝나는 대로 보냅니다.`;
}

/**
 * 화면을 열 때부터 막는 이유인가 — 기다려도 풀리지 않는 것(연결 전 · 보관기한).
 * 야간 · 한도 · 잔액 · 조회 실패는 발송 확인 창이 그때의 숫자와 함께 알린다.
 */
export function isStandingSmsSendBlock(reason: SmsSendBlockReason): boolean {
  return reason === 'not_configured' || reason === 'retention_expired';
}

/** 가짜 회차의 목록 · 상세 배너 */
export const SMS_SIMULATED_BANNER = '가짜 발송 — 실제로 나가지 않았습니다';
/** 가짜로 나갈 발송의 확인 창 문구 */
export const SMS_SIMULATED_CONFIRM_NOTICE = '가짜 발송 — 실제로 나가지 않습니다';
/** 테스트 회차가 실제로 나갈 때의 확인 창 문구 — 솔라피에는 무료 테스트가 없다 */
export const SMS_TEST_REAL_SEND_NOTICE = '실제로 발송되며 요금이 나갑니다';

/**
 * 문자 탭 머리 안내 — 문자 발송 서비스가 연결되기 전에만 붙는다.
 * 운영은 테스트 모드에서만 가짜로 돌고, 로컬 · staging 은 양쪽 파티션 다 가짜다.
 */
export function smsConnectionNotice(input: {
  connected: boolean;
  isProduction: boolean;
}): string | null {
  if (input.connected) return null;
  return input.isProduction
    ? '솔라피 연결 전 — 테스트 모드에서 가짜 발송만 됩니다'
    : '솔라피 연결 전 — 가짜 발송만 됩니다. 실제로 나가지 않습니다';
}
