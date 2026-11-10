import { describe, expect, it } from 'vitest';

import { pickFallbackNumber } from './fallback-number';

const cells = (...pairs: [string, string | null][]) =>
  pairs.map(([columnKey, value]) => ({ columnKey, value }));

describe('pickFallbackNumber — 없는 번호 다음에 보낼 번호', () => {
  it('쓴 열의 다음 순위 열 번호를 고른다', () => {
    const next = pickFallbackNumber({
      cells: cells(
        ['휴대폰1', '010-0000-1003'],
        ['휴대폰2', '010-0000-2001'],
        ['휴대폰3', '010-0000-3001'],
      ),
      usedColumnKey: '휴대폰1',
    });
    expect(next).toEqual({ columnKey: '휴대폰2', number: '01000002001' });
  });

  it('쓴 열보다 앞 순위 열로는 돌아가지 않는다', () => {
    const next = pickFallbackNumber({
      cells: cells(['휴대폰1', '010-0000-1001'], ['휴대폰2', '010-0000-2003']),
      usedColumnKey: '휴대폰2',
    });
    expect(next).toBeNull();
  });

  it('사슬에서 이미 보낸 번호는 건너뛴다 — 다른 열에 같은 번호가 적혀 있어도', () => {
    const tried = new Set(['01000001003']);
    const next = pickFallbackNumber({
      cells: cells(
        ['휴대폰1', '010-0000-1003'],
        ['휴대폰2', '01000001003'],
        ['휴대폰3', '010-0000-3001'],
      ),
      usedColumnKey: '휴대폰1',
      isTried: (number) => tried.has(number),
    });
    expect(next).toEqual({ columnKey: '휴대폰3', number: '01000003001' });
  });

  it('수신거부 번호 · 이 설문에서 없는 번호 · 휴대폰 번호가 아닌 칸 · 빈 칸 · 못 읽은 칸은 건너뛴다', () => {
    const next = pickFallbackNumber({
      cells: cells(
        ['a', '010-0000-1003'],
        ['b', '010-0000-9001'], // 수신거부 번호
        ['c', '010-0000-9003'], // 없는 번호
        ['d', '02-000-0000'],
        ['e', '  '],
        ['f', null],
        ['g', '010-0000-7001'],
      ),
      usedColumnKey: 'a',
      exclusions: {
        isOptedOut: (number) => number === '01000009001',
        isDead: (number) => number === '01000009003',
      },
    });
    expect(next).toEqual({ columnKey: 'g', number: '01000007001' });
  });

  it('보낼 수 있는 다음 번호가 없으면 null 이다', () => {
    expect(
      pickFallbackNumber({ cells: cells(['휴대폰1', '010-0000-1003']), usedColumnKey: '휴대폰1' }),
    ).toBeNull();
    expect(pickFallbackNumber({ cells: [], usedColumnKey: '휴대폰1' })).toBeNull();
  });

  it('쓴 열이 지금 순서에 없으면 처음부터 본다 — 이미 보낸 번호는 그래도 건너뛴다', () => {
    const tried = new Set(['01000001003']);
    const next = pickFallbackNumber({
      cells: cells(['휴대폰1', '010-0000-1003'], ['휴대폰2', '010-0000-2001']),
      usedColumnKey: '지워진 열',
      isTried: (number) => tried.has(number),
    });
    expect(next).toEqual({ columnKey: '휴대폰2', number: '01000002001' });
  });
});
