import { describe, expect, it } from 'vitest';

import {
  isMobileNumber,
  maskPhoneNumber,
  normalizePhoneDigits,
  resolveSendNumber,
} from './send-number';

describe('isMobileNumber — 국내 휴대폰 번호 모양', () => {
  it.each(['010-0000-0001', '01000000001', ' 010 0000 0001 ', '011-000-0001', '016-0000-0001'])(
    '%s 는 휴대폰 번호다',
    (value) => {
      expect(isMobileNumber(value)).toBe(true);
    },
  );

  it.each(['02-000-0001', '031-000-0001', '080-500-4233', '010-0000-001', '010-0000-00012', '', '담당자 부재'])(
    '%s 는 휴대폰 번호가 아니다',
    (value) => {
      expect(isMobileNumber(value)).toBe(false);
    },
  );
});

describe('maskPhoneNumber — 가린 표시', () => {
  it('앞 식별번호와 끝 네 자리만 남긴다', () => {
    expect(maskPhoneNumber('010-0000-5678')).toBe('010-****-5678');
    expect(maskPhoneNumber('01000005678')).toBe('010-****-5678');
  });

  it('번호 모양이 아니면 빈 글자다', () => {
    expect(maskPhoneNumber('없음')).toBe('');
  });
});

describe('resolveSendNumber — 번호 판정', () => {
  it('넘겨받은 순서대로 보낼 수 있는 첫 칸을 쓰고 번호는 숫자만 남긴다', () => {
    expect(
      resolveSendNumber([
        { columnKey: '담당자 휴대폰', value: '010-0000-0001' },
        { columnKey: '대표자 휴대폰', value: '010-0000-0002' },
      ]),
    ).toEqual({ kind: 'send', columnKey: '담당자 휴대폰', number: '01000000001' });
  });

  it('첫 칸이 비었거나 복호화에 실패했으면 다음 칸으로 넘어간다', () => {
    expect(
      resolveSendNumber([
        { columnKey: 'a', value: null },
        { columnKey: 'b', value: '   ' },
        { columnKey: 'c', value: '010-0000-0003' },
      ]),
    ).toEqual({ kind: 'send', columnKey: 'c', number: '01000000003' });
  });

  it('후보 칸이 없거나 전부 비었으면 번호 없음이다', () => {
    expect(resolveSendNumber([])).toEqual({ kind: 'missing' });
    expect(resolveSendNumber([{ columnKey: 'a', value: '' }, { columnKey: 'b', value: null }])).toEqual({
      kind: 'missing',
    });
  });

  it('값은 있으나 휴대폰 번호 모양인 칸이 없으면 휴대폰 번호 아님이다', () => {
    expect(resolveSendNumber([{ columnKey: 'a', value: '02-000-0001' }])).toEqual({
      kind: 'not_mobile',
    });
  });

  it('휴대폰 번호 모양이 아닌 칸은 건너뛰고 다음 칸의 번호를 쓴다', () => {
    expect(
      resolveSendNumber([
        { columnKey: 'a', value: '02-000-0001' },
        { columnKey: 'b', value: '010-0000-0004' },
      ]),
    ).toEqual({ kind: 'send', columnKey: 'b', number: '01000000004' });
  });

  it('수신거부 번호는 건너뛰고 다음 순위 번호를 쓴다', () => {
    const isOptedOut = (number: string) => number === '01000000001';
    expect(
      resolveSendNumber(
        [
          { columnKey: 'a', value: '010-0000-0001' },
          { columnKey: 'b', value: '010-0000-0002' },
        ],
        { isOptedOut },
      ),
    ).toEqual({ kind: 'send', columnKey: 'b', number: '01000000002' });
  });

  it('없는 번호는 건너뛰고 다음 순위 번호를 쓴다', () => {
    const isDead = (number: string) => number === '01000000001';
    expect(
      resolveSendNumber(
        [
          { columnKey: 'a', value: '010-0000-0001' },
          { columnKey: 'b', value: '010-0000-0002' },
        ],
        { isDead },
      ),
    ).toEqual({ kind: 'send', columnKey: 'b', number: '01000000002' });
  });

  it('쓸 번호가 전부 없는 번호면 없는 번호뿐이다', () => {
    expect(
      resolveSendNumber([{ columnKey: 'a', value: '010-0000-0001' }], { isDead: () => true }),
    ).toEqual({ kind: 'dead' });
  });

  it('보낼 칸이 없을 때 이유는 수신거부 번호 > 없는 번호뿐 > 휴대폰 번호 아님 > 번호 없음 순이다', () => {
    const cells = [
      { columnKey: 'a', value: '02-000-0001' },
      { columnKey: 'b', value: '010-0000-0001' },
      { columnKey: 'c', value: '010-0000-0002' },
    ];
    expect(
      resolveSendNumber(cells, {
        isDead: (n) => n === '01000000001',
        isOptedOut: (n) => n === '01000000002',
      }),
    ).toEqual({ kind: 'opted_out' });
    expect(resolveSendNumber(cells, { isDead: () => true })).toEqual({ kind: 'dead' });
  });

  it('제외 판정에는 숫자만 남긴 번호가 넘어간다 — blind index 와 같은 정규화', () => {
    const seen: string[] = [];
    resolveSendNumber([{ columnKey: 'a', value: '010-0000-0001' }], {
      isOptedOut: (number) => {
        seen.push(number);
        return false;
      },
    });
    expect(seen).toEqual([normalizePhoneDigits('010-0000-0001')]);
  });
});
