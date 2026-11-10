import { describe, expect, it } from 'vitest';

import { smsFailureCategoryValues } from '@/shared/contracts/sms';

import {
  SMS_DEAD_NUMBER_CODES,
  SMS_FAILURE_CATEGORY_LABEL,
  classifySmsStatusCode,
} from './result-classification';

describe('classifySmsStatusCode — 솔라피 상태코드 분류(뼈대)', () => {
  it.each(['2000', '3000'])('%s 는 아직 결과가 없다', (code) => {
    expect(classifySmsStatusCode(code)).toEqual({ kind: 'pending' });
  });

  it('4000 은 받음이다', () => {
    expect(classifySmsStatusCode('4000')).toEqual({ kind: 'delivered' });
  });

  it.each(['3010', '3031', '3032', '3050'])('%s 는 없는 번호다', (code) => {
    expect(classifySmsStatusCode(code)).toEqual({ kind: 'failed', category: 'dead_number' });
  });

  it('없는 번호 코드는 넷뿐이다', () => {
    expect([...SMS_DEAD_NUMBER_CODES].sort()).toEqual(['3010', '3031', '3032', '3050']);
  });

  it('3040 은 시간초과다 — 없는 번호가 아니다', () => {
    expect(classifySmsStatusCode('3040')).toEqual({ kind: 'failed', category: 'timeout' });
  });

  it.each(['3059', '3113', '9999', ''])('표에 없는 코드 %s 는 우리 쪽 문제로 둔다', (code) => {
    expect(classifySmsStatusCode(code)).toEqual({ kind: 'failed', category: 'platform' });
  });

  it('실패 분류마다 화면 글자가 있다', () => {
    expect(Object.keys(SMS_FAILURE_CATEGORY_LABEL).sort()).toEqual([...smsFailureCategoryValues].sort());
  });
});
