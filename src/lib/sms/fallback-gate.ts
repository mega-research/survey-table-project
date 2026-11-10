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
import type { SmsSendAvailability, SmsSendBlockReason } from './send-availability';

/** send 지금 낸다 · hold 표식을 남기고 나중에 다시 본다 · drop 보내지 않는다(표식을 지운다) */
export type SmsFallbackGate = 'send' | 'hold' | 'drop';

/** 발송이 막힌 이유마다 대체 발송을 어떻게 하는가. */
export const SMS_FALLBACK_ON_BLOCK: Record<SmsSendBlockReason, Exclude<SmsFallbackGate, 'send'>> = {
  // 연결 전(키 없음) — 키가 다시 들어오면 풀린다.
  not_configured: 'hold',
};

export function decideSmsFallbackGate(input: {
  /** 원래 회차가 가짜 발송인가 — 대체 회차는 그 표식을 물려받는다 */
  parentSimulated: boolean;
  /** 지금 이 파티션에서 보내면 어떻게 되는가 — 회차 만들기와 같은 판정의 결과 */
  availability: SmsSendAvailability;
}): SmsFallbackGate {
  // 가짜 회차의 대체 발송은 가짜 발송기로만 돈다 — 실제로 나가지 않으므로 막을 사정이 없다.
  if (input.parentSimulated) return 'send';
  const { availability } = input;
  if (availability.kind === 'real') return 'send';
  // 실제로 나간 회차인데 지금은 연결이 끊겼다 — 가짜로 흘려보내면 「보냄」이 거짓으로 찍힌다.
  if (availability.kind === 'simulated') return 'hold';
  return SMS_FALLBACK_ON_BLOCK[availability.reason];
}
