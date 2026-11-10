import { describe, expect, it } from 'vitest';

import { PII_REDACTED_MARKER } from '@/lib/survey/pii-retention';

import {
  SMS_PHONE_REDACTED_LABEL,
  SMS_PHONE_REDACTED_MARKER,
  isSmsPhoneRedacted,
  smsPhoneDisplay,
} from './phone-redaction';

describe('문자 수신자 번호의 파기 표식', () => {
  it('표식은 응답 파기 스윕이 쓰는 표식과 같은 글자다 — 스윕 함수 하나가 두 자리에 같은 값을 넣는다', () => {
    expect(SMS_PHONE_REDACTED_MARKER).toBe(PII_REDACTED_MARKER);
    expect(SMS_PHONE_REDACTED_MARKER).toBe('[개인정보 파기됨]');
  });

  it('표식인 값만 파기된 번호로 본다', () => {
    expect(isSmsPhoneRedacted(SMS_PHONE_REDACTED_MARKER)).toBe(true);
    expect(isSmsPhoneRedacted('010-****-0001')).toBe(false);
    expect(isSmsPhoneRedacted('v1:abcd')).toBe(false);
    expect(isSmsPhoneRedacted('')).toBe(false);
    expect(isSmsPhoneRedacted(null)).toBe(false);
    expect(isSmsPhoneRedacted(undefined)).toBe(false);
  });
});

describe('smsPhoneDisplay — 수신자 기록의 가린 번호를 화면 글자로', () => {
  it('파기된 번호는 「파기됨」으로 보인다 — 표식 원문을 그대로 내지 않는다', () => {
    expect(smsPhoneDisplay(SMS_PHONE_REDACTED_MARKER)).toEqual({
      text: SMS_PHONE_REDACTED_LABEL,
      redacted: true,
    });
    expect(SMS_PHONE_REDACTED_LABEL).toBe('파기됨');
  });

  it('가린 표시는 그대로 보인다', () => {
    expect(smsPhoneDisplay('010-****-5678')).toEqual({ text: '010-****-5678', redacted: false });
  });

  it('값이 비면 줄표다', () => {
    expect(smsPhoneDisplay('')).toEqual({ text: '—', redacted: false });
    expect(smsPhoneDisplay(null)).toEqual({ text: '—', redacted: false });
  });
});
