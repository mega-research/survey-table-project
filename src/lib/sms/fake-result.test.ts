import { describe, expect, it } from 'vitest';

import { fakeSmsResultForNumber } from './fake-result';
import { classifySmsStatusCode } from './result-classification';

describe('fakeSmsResultForNumber — 가짜 발송기의 끝자리 규칙', () => {
  it.each(['01000000000', '010-0000-0001', '01000000005', '01000000009'])(
    '%s 는 받음(RCS 로 받음)이다',
    (number) => {
      expect(fakeSmsResultForNumber(number)).toEqual({ statusCode: '4000', channel: 'rcs' });
    },
  );

  it('끝자리 2 는 LMS 로 받음이다', () => {
    expect(fakeSmsResultForNumber('010-0000-0002')).toEqual({ statusCode: '4000', channel: 'lms' });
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
});
