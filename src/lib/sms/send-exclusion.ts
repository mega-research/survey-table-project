/**
 * 문자 대상 제외 — 고른 조사 대상 한 명을 수신자로 넣는가, 빠지면 왜 빠지는가(순수).
 *
 * 발송 확인 창의 사전 점검과 회차 만들기가 **같은 판정**을 쓴다 — 확인 창이 보인 건수와 실제로
 * 만들어진 수신자가 갈리지 않는다. 판정의 재료(컨택 결과 · 번호 해석 · 치환한 글자)는 호출부
 * (`server/sms/services/recipient-plan`)가 읽어 넘긴다.
 *
 * 빠지는 이유는 하나만 붙인다. 순서는 사람의 뜻 → 번호 사정 → 글자 사정이다:
 *   컨택 결과 수신거부 → 부정적 컨택 결과 → (번호 판정의 네 가지) → 길이 초과
 * 메일 수신거부(`unsubscribed_at`)는 문자 대상을 빼지 않는다 — 채널마다 따로다.
 *
 * client-safe — 화면이 이유 글자를 같이 쓴다.
 */
import type { SmsExclusionCounts, SmsExclusionReason } from '@/shared/contracts/sms-io';

import { eucKrByteLength } from './euc-kr';
import { SMS_BODY_MAX_BYTES, SMS_TITLE_MAX_BYTES } from './message';
import type { SendNumberResolution } from './send-number';

export type { SmsExclusionCounts, SmsExclusionReason };

/** 발송 확인 창에 보이는 제외 이유 글자 — 적힌 순서가 화면 순서다. */
export const SMS_EXCLUSION_LABEL: Record<SmsExclusionReason, string> = {
  contact_refused: '컨택 결과 수신거부',
  negative_code: '부정적 컨택 결과',
  missing: '번호 없음',
  not_mobile: '휴대폰 번호 아님',
  opted_out: '수신거부 번호',
  dead: '없는 번호뿐',
  too_long: '길이 초과',
};

export const SMS_EXCLUSION_REASONS = Object.keys(SMS_EXCLUSION_LABEL) as SmsExclusionReason[];

export function emptySmsExclusionCounts(): SmsExclusionCounts {
  return {
    contact_refused: 0,
    negative_code: 0,
    missing: 0,
    not_mobile: 0,
    opted_out: 0,
    dead: 0,
    too_long: 0,
  };
}

export function totalSmsExclusions(counts: SmsExclusionCounts): number {
  return SMS_EXCLUSION_REASONS.reduce((sum, reason) => sum + counts[reason], 0);
}

/**
 * 한 통의 글자가 LMS 한도를 넘는가 — 제목 40byte · 최종 본문 2,000byte(EUC-KR).
 * **수신자에게 나갈 글자 그대로**(치환 뒤, 링크 줄 · 수신거부 문구 · 테스트 회차의 제목 머리까지
 * 붙은 것)를 넘긴다. 넘는 대상은 잘라 보내지 않고 뺀다.
 */
export function isSmsMessageTooLong(message: { title: string; body: string }): boolean {
  return (
    eucKrByteLength(message.title) > SMS_TITLE_MAX_BYTES ||
    eucKrByteLength(message.body) > SMS_BODY_MAX_BYTES
  );
}

export type SmsRecipientDecision =
  | { kind: 'send'; columnKey: string; number: string; title: string; body: string }
  | { kind: 'excluded'; reason: SmsExclusionReason };

/**
 * 조사 대상 한 명의 판정. 글자는 보낼 번호가 정해진 대상에 한해 만든다(`buildMessage`).
 */
export function decideSmsRecipient(input: {
  /** 최근 컨택 결과코드가 「수신거부」인가 */
  contactRefused: boolean;
  /** 부정적 컨택 결과(모집단에서 빠진 대상)를 받은 적이 있는가 */
  negativeCode: boolean;
  number: SendNumberResolution;
  buildMessage: () => { title: string; body: string };
}): SmsRecipientDecision {
  if (input.contactRefused) return { kind: 'excluded', reason: 'contact_refused' };
  if (input.negativeCode) return { kind: 'excluded', reason: 'negative_code' };
  if (input.number.kind !== 'send') return { kind: 'excluded', reason: input.number.kind };
  const message = input.buildMessage();
  if (isSmsMessageTooLong(message)) return { kind: 'excluded', reason: 'too_long' };
  return {
    kind: 'send',
    columnKey: input.number.columnKey,
    number: input.number.number,
    title: message.title,
    body: message.body,
  };
}
