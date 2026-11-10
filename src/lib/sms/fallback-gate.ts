/**
 * 대체 발송을 지금 내는가 — 발송 가능 판정(`send-availability`)의 결과를 대체 발송의 말로 옮긴다(순수).
 *
 * 단체 · 단건은 막히면 담당자에게 문구를 보이고 끝이지만, 대체 발송은 사람이 보고 있지 않은 자리에서
 * 일어난다. 그래서 막힘을 둘로 가른다:
 *   - hold  풀릴 수 있는 사정 — 처리 대기 표식(`fallback_pending_at`)을 남겨 두고 스위퍼가 다시 본다
 *   - drop  풀리지 않는 사정 — 보내지 않기로 하고 표식을 지운다
 *
 * **이 파일은 판정을 만들지 않는다.** 무엇이 막히는가(연결 · 야간 · 하루 한도 · 잔액 …)는
 * `decideSmsSendAvailability` 가 정하고, 여기는 그 결과(`kind` · 막힌 이유)를 읽기만 한다.
 * 막힌 이유를 늘리면 아래 표(`SMS_FALLBACK_ON_BLOCK`)가 컴파일 오류로 그 이유의 자리를 묻는다.
 */
import {
  SMS_SEND_BLOCK_MESSAGE,
  type SmsSendAvailability,
  type SmsSendBlockReason,
} from './send-availability';

/** send 지금 낸다 · hold 표식을 남기고 나중에 다시 본다 · drop 보내지 않는다(표식을 지운다) */
export type SmsFallbackGate = 'send' | 'hold' | 'drop';

/** 발송이 막힌 이유마다 대체 발송을 어떻게 하는가. */
export const SMS_FALLBACK_ON_BLOCK: Record<SmsSendBlockReason, Exclude<SmsFallbackGate, 'send'>> = {
  // 연결 전(키 없음) — 키가 다시 들어오면 풀린다.
  not_configured: 'hold',
  // 밤 9시 ~ 아침 8시 — 아침에 풀린다.
  night: 'hold',
  // 한도 · 잔액을 조회하지 못했다 — 모르는 채 보내지 않고, 다음 점검이 다시 묻는다.
  gateway_unavailable: 'hold',
  // 오늘 남은 한도가 모자란다 — 한도가 초기화되면 풀린다.
  quota_exceeded: 'hold',
  // 잔액이 모자란다 — 충전하면 풀린다.
  insufficient_balance: 'hold',
  // 개인정보 보관기한이 지났다 — 풀리지 않는다. 보류가 아니라 하지 않는다.
  retention_expired: 'drop',
};

export function decideSmsFallbackGate(input: {
  /** 원래 회차가 가짜 발송인가 — 대체 회차는 그 표식을 물려받는다 */
  parentSimulated: boolean;
  /** 지금 보내면 어떻게 되는가 — 회차 만들기와 같은 판정의 결과(`purpose: 'fallback'`) */
  availability: SmsSendAvailability;
}): SmsFallbackGate {
  const { availability } = input;
  // 막힌 발송은 이유가 정한다 — 가짜 회차의 대체 발송도 보관기한이 지났으면 하지 않는다.
  if (availability.kind === 'blocked') return SMS_FALLBACK_ON_BLOCK[availability.reason];
  if (availability.kind === 'real') return 'send';
  // 가짜로 나간다 — 가짜 회차의 대체 발송이면 그대로 낸다. 실제로 나간 회차인데 가짜로만 보낼 수
  // 있다면(연결이 끊겼다) 가짜로 흘려보내지 않는다 — 「보냄」이 거짓으로 찍힌다.
  return input.parentSimulated ? 'send' : 'hold';
}

/** 대체 발송이 보류된 이유 — 회차 상세의 「보류」 줄에 붙인다 */
const SMS_FALLBACK_HOLD_REASON: Record<SmsSendBlockReason, string> = {
  not_configured: '문자 발송이 설정되지 않았습니다',
  night: '밤 9시부터 아침 8시까지는 보내지 않습니다',
  gateway_unavailable: '솔라피에 연결하지 못했습니다',
  quota_exceeded: '오늘 남은 발송 한도가 모자랍니다',
  insufficient_balance: '솔라피 잔액이 모자랍니다',
  retention_expired: '개인정보 보관기한이 지났습니다',
};

/**
 * 회차 상세의 다음 순위 발송 안내 — 처리 대기 표식이 남은 수신자가 있을 때만 글자가 있다.
 * 지금 판정이 보류면 「보류」와 이유를, 하지 않음이면 「중단」을, 보낼 수 있으면 곧 나간다는 것을 알린다
 * (표식은 웹훅만으로 정해진 없는 번호가 조회 확인을 기다리는 동안에도 남는다).
 */
export function smsFallbackPendingNotice(
  pendingCount: number,
  input: { parentSimulated: boolean; availability: SmsSendAvailability },
): string | null {
  if (pendingCount <= 0) return null;
  const head = `다음 순위 발송 ${pendingCount.toLocaleString('ko-KR')}건`;
  const gate = decideSmsFallbackGate(input);
  if (gate === 'send') return `${head} 대기 — 결과 확인이 끝나는 대로 보냅니다.`;
  const { availability } = input;
  if (gate === 'drop') {
    const why =
      availability.kind === 'blocked'
        ? SMS_SEND_BLOCK_MESSAGE[availability.reason]
        : '보낼 수 없습니다';
    return `${head} 중단 — ${why}.`;
  }
  const why =
    availability.kind === 'blocked'
      ? SMS_FALLBACK_HOLD_REASON[availability.reason]
      : SMS_FALLBACK_HOLD_REASON.not_configured;
  return `${head} 보류 — ${why}. 풀리면 자동으로 보냅니다.`;
}
