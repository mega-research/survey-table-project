import { describe, expect, it } from 'vitest';

import type { ContactColumnDef, ContactColumnScheme } from '@/shared/contracts/contacts';

import {
  assignSmsOrder,
  canOrderSmsMobile,
  carryOverSmsOrder,
  resolveSmsMobileOrder,
  seedSmsOrder,
  validateSmsMobileOrder,
} from './sms-mobile-order';

function pii(
  key: string,
  order: number,
  piiType: NonNullable<ContactColumnDef['piiType']>,
  smsOrder?: number,
): ContactColumnDef {
  return {
    key,
    label: key,
    source: `pii.${key}`,
    order,
    piiType,
    ...(smsOrder != null ? { smsOrder } : {}),
  };
}

const mobile = (key: string, order: number, smsOrder?: number) => pii(key, order, 'mobile', smsOrder);
const phone = (key: string, order: number, smsOrder?: number) => pii(key, order, 'phone', smsOrder);

const attrs = (key: string, order: number): ContactColumnDef => ({
  key,
  label: key,
  source: `attrs.${key}`,
  order,
});

const scheme = (columns: ContactColumnDef[]): ContactColumnScheme => ({
  version: 1,
  headerRow: 1,
  columns,
});

describe('canOrderSmsMobile — 문자 발송 순서를 줄 수 있는 열', () => {
  it('휴대폰으로 암호화된 열만 된다 — 일반 전화 · 이메일 · 일반 명단 열은 안 된다', () => {
    expect(canOrderSmsMobile(mobile('담당자 휴대폰', 1))).toBe(true);
    expect(canOrderSmsMobile(phone('대표 전화', 2))).toBe(false);
    expect(canOrderSmsMobile(pii('e-mail', 3, 'email'))).toBe(false);
    expect(canOrderSmsMobile(attrs('휴대폰', 4))).toBe(false);
  });
});

describe('resolveSmsMobileOrder — 컬럼 설정 → 문자 발송 순서', () => {
  it('어느 열에도 순위가 없으면 null — 휴대폰 열 전부가 후보이고 열 키 오름차순이다', () => {
    expect(resolveSmsMobileOrder(scheme([mobile('대표 휴대폰', 1), mobile('담당 휴대폰', 2)]))).toBeNull();
    expect(resolveSmsMobileOrder(null)).toBeNull();
    expect(resolveSmsMobileOrder(undefined)).toBeNull();
    expect(resolveSmsMobileOrder({ columns: undefined as never })).toBeNull();
  });

  it('순위를 준 열만 순위 오름차순으로 돌려준다', () => {
    expect(
      resolveSmsMobileOrder(
        scheme([mobile('대표 휴대폰', 1), mobile('담당 휴대폰', 2, 1), mobile('담당 휴대폰__2', 3, 2)]),
      ),
    ).toEqual(['담당 휴대폰', '담당 휴대폰__2']);
  });

  it('순위 사이의 빈 번호는 무시하고, 같은 순위는 표시 순서가 앞선 열이 먼저다', () => {
    expect(
      resolveSmsMobileOrder(scheme([mobile('a', 1, 5), mobile('b', 2, 2), mobile('c', 3, 2)])),
    ).toEqual(['b', 'c', 'a']);
  });

  it('일반 전화 열에 순위가 들어 있어도 후보로 치지 않는다', () => {
    expect(resolveSmsMobileOrder(scheme([phone('대표 전화', 1, 1), mobile('휴대폰', 2, 2)]))).toEqual([
      '휴대폰',
    ]);
    expect(resolveSmsMobileOrder(scheme([phone('대표 전화', 1, 1), mobile('휴대폰', 2)]))).toBeNull();
  });

  it('잘못된 순위(0 · 소수 · 글자)는 버린다', () => {
    expect(
      resolveSmsMobileOrder(
        scheme([
          mobile('a', 1, 0),
          mobile('b', 2, 1.5),
          { ...mobile('c', 3), smsOrder: '1' as never },
          mobile('d', 4, 2),
        ]),
      ),
    ).toEqual(['d']);
  });

  it('메일 발송 주소 순서와 따로다 — mailOrder 는 문자 순서에 영향이 없다', () => {
    expect(
      resolveSmsMobileOrder(scheme([{ ...mobile('휴대폰', 1), mailOrder: 1 }, mobile('휴대폰2', 2)])),
    ).toBeNull();
  });
});

describe('validateSmsMobileOrder — 저장 전 검사', () => {
  it('순위가 없거나 올바르면 통과한다', () => {
    expect(validateSmsMobileOrder([mobile('a', 1), phone('b', 2), attrs('c', 3)])).toBeNull();
    expect(validateSmsMobileOrder([mobile('a', 1, 2), mobile('b', 2, 1)])).toBeNull();
  });

  it('일반 전화 열의 순위를 거부한다', () => {
    expect(validateSmsMobileOrder([phone('대표 전화', 1, 1)])).toBe(
      '문자 발송 순서는 휴대폰으로 암호화된 열에만 지정할 수 있습니다.',
    );
  });

  it('일반 명단 열 · 이메일 열의 순위를 거부한다', () => {
    expect(validateSmsMobileOrder([{ ...attrs('휴대폰', 1), smsOrder: 1 }])).toMatch(/휴대폰으로 암호화된 열에만/);
    expect(validateSmsMobileOrder([{ ...pii('e-mail', 1, 'email'), smsOrder: 1 }])).toMatch(
      /휴대폰으로 암호화된 열에만/,
    );
  });

  it('1 미만이거나 정수가 아닌 순위를 거부한다', () => {
    expect(validateSmsMobileOrder([mobile('a', 1, 0)])).toBe('문자 발송 순서는 1 이상의 정수여야 합니다.');
    expect(validateSmsMobileOrder([mobile('a', 1, 1.5)])).toBe('문자 발송 순서는 1 이상의 정수여야 합니다.');
  });

  it('같은 순위를 두 열에 주면 거부한다', () => {
    expect(validateSmsMobileOrder([mobile('a', 1, 1), mobile('b', 2, 1)])).toBe(
      '같은 문자 발송 순서를 여러 열에 지정할 수 없습니다.',
    );
  });
});

describe('assignSmsOrder — 컬럼 설정에서 순위 바꾸기', () => {
  it('비어 있는 순위는 그대로 배정한다', () => {
    const next = assignSmsOrder([mobile('a', 1), mobile('b', 2)], 1, 1);
    expect(next.map((c) => c.smsOrder)).toEqual([undefined, 1]);
  });

  it('이미 쓰인 순위를 고르면 두 열의 순위를 맞바꾼다', () => {
    const next = assignSmsOrder([mobile('a', 1, 1), mobile('b', 2, 2)], 1, 1);
    expect(next.map((c) => c.smsOrder)).toEqual([2, 1]);
  });

  it('순위가 없던 열이 남의 순위를 가져가면 그 열은 순위를 잃는다', () => {
    const next = assignSmsOrder([mobile('a', 1, 1), mobile('b', 2)], 1, 1);
    expect(next.map((c) => c.smsOrder)).toEqual([undefined, 1]);
    expect('smsOrder' in next[0]!).toBe(false);
  });

  it('null 이면 순위를 지우고 필드를 남기지 않는다', () => {
    const next = assignSmsOrder([mobile('a', 1, 1), mobile('b', 2, 2)], 0, null);
    expect('smsOrder' in next[0]!).toBe(false);
    expect(next[1]!.smsOrder).toBe(2);
  });

  it('메일 발송 주소 순서는 건드리지 않는다', () => {
    const next = assignSmsOrder([{ ...mobile('a', 1), mailOrder: 3 }], 0, 1);
    expect(next[0]).toMatchObject({ mailOrder: 3, smsOrder: 1 });
  });
});

describe('carryOverSmsOrder — 교체 업로드 뒤 순위 잇기', () => {
  it('열 이름이 같은 휴대폰 열에 이전 순위를 이어 붙인다', () => {
    const previous = scheme([mobile('대표 휴대폰', 1, 2), mobile('담당 휴대폰', 2, 1)]);
    const next = scheme([mobile('담당 휴대폰', 1), mobile('대표 휴대폰', 2), mobile('새 휴대폰', 3)]);
    expect(carryOverSmsOrder(next, previous).columns.map((c) => [c.key, c.smsOrder])).toEqual([
      ['담당 휴대폰', 1],
      ['대표 휴대폰', 2],
      ['새 휴대폰', undefined],
    ]);
  });

  it('새 파일에서 휴대폰 열이 아니게 된 열에는 붙이지 않는다', () => {
    const previous = scheme([mobile('연락처', 1, 1)]);
    const next = scheme([phone('연락처', 1), attrs('비고', 2)]);
    expect(carryOverSmsOrder(next, previous).columns.every((c) => c.smsOrder === undefined)).toBe(true);
  });

  it('이전 스킴이 없거나 순위가 없으면 그대로 돌려준다', () => {
    const next = scheme([mobile('a', 1)]);
    expect(carryOverSmsOrder(next, null)).toBe(next);
    expect(carryOverSmsOrder(next, scheme([mobile('a', 1)]))).toBe(next);
  });
});

describe('seedSmsOrder — 처음 만든 스킴에 순위를 미리 채우기', () => {
  it('휴대폰 열이 둘 이상이고 순위가 하나도 없으면 표시 순서대로 1순위부터 채운다', () => {
    const next = scheme([attrs('이름', 1), mobile('휴대폰2', 3), mobile('휴대폰1', 2), phone('대표 전화', 4)]);
    expect(seedSmsOrder(next).columns.map((c) => [c.key, c.smsOrder])).toEqual([
      ['이름', undefined],
      ['휴대폰2', 2],
      ['휴대폰1', 1],
      ['대표 전화', undefined],
    ]);
  });

  it('이미 순위가 있는 스킴(교체 업로드로 이어받은 순위)은 그대로 둔다', () => {
    const next = scheme([mobile('a', 1, 2), mobile('b', 2)]);
    expect(seedSmsOrder(next)).toBe(next);
  });

  it('휴대폰 열이 하나뿐이면 채우지 않는다 — 나중에 둘째 열이 붙어도 후보에서 빠지지 않게', () => {
    const next = scheme([mobile('a', 1), phone('b', 2)]);
    expect(seedSmsOrder(next)).toBe(next);
  });

  it('채운 순위는 저장 전 검사를 통과한다', () => {
    const seeded = seedSmsOrder(scheme([mobile('a', 1), mobile('b', 2), mobile('c', 3)]));
    expect(validateSmsMobileOrder(seeded.columns)).toBeNull();
    expect(resolveSmsMobileOrder(seeded)).toEqual(['a', 'b', 'c']);
  });
});
