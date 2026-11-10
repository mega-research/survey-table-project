import { describe, expect, it } from 'vitest';

import { FAKE_SMS_RESULT_GUIDE, fakeSmsResultForNumber } from './fake-result';
import { classifySmsStatusCode } from './result-classification';

describe('fakeSmsResultForNumber — 가짜 발송기의 끝자리 규칙', () => {
  // 첫 출시는 LMS 뿐이다 — 가짜 회차의 기본 결과도 「LMS 로 받음」이다.
  it.each(['01000000000', '010-0000-0001', '01000000005', '01000000009'])(
    '%s 는 LMS 로 받음이다(기본 결과)',
    (number) => {
      expect(fakeSmsResultForNumber(number)).toEqual({ statusCode: '4000', channel: 'lms' });
    },
  );

  it('끝자리 2 는 RCS 로 받음이다', () => {
    expect(fakeSmsResultForNumber('010-0000-0002')).toEqual({ statusCode: '4000', channel: 'rcs' });
  });

  it('끝자리 3 은 없는 번호다', () => {
    const result = fakeSmsResultForNumber('010-0000-0003');
    expect(result.channel).toBeNull();
    expect(classifySmsStatusCode(result.statusCode)).toEqual({
      kind: 'failed',
      category: 'dead_number',
    });
  });

  it('끝자리 4 는 시간초과다', () => {
    const result = fakeSmsResultForNumber('010-0000-0004');
    expect(result.channel).toBeNull();
    expect(classifySmsStatusCode(result.statusCode)).toEqual({ kind: 'failed', category: 'timeout' });
  });

  it('같은 번호는 늘 같은 결과다', () => {
    expect(fakeSmsResultForNumber('01000000003')).toEqual(fakeSmsResultForNumber('010-0000-0003'));
  });

  it('번호를 읽지 못해도(빈 글자) 기본 결과다', () => {
    expect(fakeSmsResultForNumber('')).toEqual({ statusCode: '4000', channel: 'lms' });
  });

  it('안내 글자가 규칙과 같은 말을 한다', () => {
    expect(FAKE_SMS_RESULT_GUIDE).toContain('2: RCS 로 받음');
    expect(FAKE_SMS_RESULT_GUIDE).toContain('3: 없는 번호');
    expect(FAKE_SMS_RESULT_GUIDE).toContain('4: 시간초과');
    expect(FAKE_SMS_RESULT_GUIDE).toContain('그 밖: LMS 로 받음');
  });
});
