/**
 * 발송 가능 판정 — 이 문자 회차를 지금 보낼 수 있는가(순수).
 *
 * 회차 만들기 · 사전 점검 · 대체 발송이 같은 함수를 쓴다. 지금은 **문자 발송 서비스가 연결됐는가**
 * 한 줄만 본다(PRD 「발송 가능 판정」 표의 둘째 · 셋째 줄). 야간 · 하루 한도 · 잔액은 같은 함수에
 * 재료와 결과 종류를 더해 넓힌다 — 호출부는 `kind` 로만 가른다.
 *
 * | 연결됨 | 실제 발송 |
 * | 연결 전 + 운영 + 실 파티션 | 막음 「문자 발송이 설정되지 않았습니다」 |
 * | 연결 전 + (운영의 테스트 모드 · 로컬 · staging) | 가짜 발송 |
 *
 * 운영에서 실 파티션을 가짜로 돌리지 않는 이유 — 실제 조사 대상에게 「보냄」이 찍히면 나간 줄 안다.
 */

export interface SmsSendAvailabilityInput {
  /** 문자 발송 서비스(솔라피) 키가 전부 있어 실제 게이트웨이를 쓸 수 있는가 */
  connected: boolean;
  /** 운영 배포인가(`VERCEL_ENV === 'production'`). 로컬 · staging(프리뷰)은 아니다 */
  isProduction: boolean;
  /** 테스트 파티션의 회차인가 */
  isTest: boolean;
}

export type SmsSendBlockReason = 'not_configured';

export type SmsSendAvailability =
  /** 실제로 나간다 */
  | { kind: 'real' }
  /** 가짜 발송 — 회차에 `simulated` 표식이 선다 */
  | { kind: 'simulated' }
  | { kind: 'blocked'; reason: SmsSendBlockReason };

export function decideSmsSendAvailability(input: SmsSendAvailabilityInput): SmsSendAvailability {
  if (input.connected) return { kind: 'real' };
  if (input.isProduction && !input.isTest) return { kind: 'blocked', reason: 'not_configured' };
  return { kind: 'simulated' };
}

/** 막힌 이유마다 담당자에게 보일 문구. */
export const SMS_SEND_BLOCK_MESSAGE: Record<SmsSendBlockReason, string> = {
  not_configured: '문자 발송이 설정되지 않았습니다',
};

/** 가짜 회차의 목록 · 상세 배너 */
export const SMS_SIMULATED_BANNER = '가짜 발송 — 실제로 나가지 않았습니다';
/** 가짜로 나갈 발송의 확인 창 문구 */
export const SMS_SIMULATED_CONFIRM_NOTICE = '가짜 발송 — 실제로 나가지 않습니다';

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
