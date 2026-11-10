/**
 * 문자 수신자 기록의 번호 파기 — 표식과 읽는 자리의 글자.
 *
 * 설문의 개인정보 보관기한이 지나면 파기 스윕(`sweep_expired_pii()`, 0160)이 `sms_recipients` 의
 * 번호 세 열을 바꾼다 — `phone_cipher` · `phone_mask` 는 표식 글자로, `phone_blind_index` 는 NULL 로.
 * 보낸 본문 · 상태 · 결과 · 번호를 꺼낸 열 이름은 남는다.
 *
 * 수신자 기록의 번호를 화면에 내는 자리(문자 회차 상세의 수신자 표 · 조사 대상 상세의 문자 기록)는
 * 가린 표시를 그대로 그리지 말고 `smsPhoneDisplay` 를 거친다 — 표식 원문 대신 「파기됨」이 보인다.
 * 암호문을 푸는 자리(발송 단계 · 가짜 발송기)는 표식을 풀지 못해 「번호를 읽지 못함」으로 닫는다.
 */

import { PII_REDACTED_MARKER, isPiiRedactedValue } from '@/lib/survey/pii-retention';

/** 파기 스윕이 번호 암호문 · 가린 표시 자리에 넣는 글자 — 응답 파기와 같은 표식이다(함수 하나가 넣는다). */
export const SMS_PHONE_REDACTED_MARKER = PII_REDACTED_MARKER;

/** 파기된 번호 칸에 보이는 글자 */
export const SMS_PHONE_REDACTED_LABEL = '파기됨';

/** 이 값(수신자 기록의 가린 표시 또는 암호문)이 파기 표식인가. */
export function isSmsPhoneRedacted(value: string | null | undefined): boolean {
  return isPiiRedactedValue(value);
}

export interface SmsPhoneDisplay {
  /** 번호 칸에 그릴 글자 — 가린 표시 · 「파기됨」 · 값이 없으면 줄표 */
  text: string;
  /** 보관기한이 지나 파기된 번호인가 — 화면이 흐린 글자로 가른다 */
  redacted: boolean;
}

/** 수신자 기록의 가린 표시(`phone_mask`)를 화면 글자로 푼다. */
export function smsPhoneDisplay(phoneMask: string | null | undefined): SmsPhoneDisplay {
  if (isSmsPhoneRedacted(phoneMask)) return { text: SMS_PHONE_REDACTED_LABEL, redacted: true };
  return { text: phoneMask || '—', redacted: false };
}
