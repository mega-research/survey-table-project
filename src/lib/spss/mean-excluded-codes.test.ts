import { describe, expect, it } from 'vitest';

import { generateSPSSColumns } from '@/lib/analytics/spss-excel-export';
import { resolveSpssUserMissing } from '@/lib/spss/mean-excluded-codes';
import type { Question } from '@/types/survey';

// ADR 0046 — 「평균에서 제외」 보기의 값 코드가 .sav 사용자 결측이 된다. 번호가 아니라 표시를 본다.

type Opt = { code: number; label: string; excluded?: boolean };

function radio(options: Opt[], overrides: Record<string, unknown> = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '만족도',
    required: false,
    order: 1,
    questionCode: 'Q1',
    options: options.map((o) => ({
      id: `o${o.code}`,
      label: o.label,
      value: String(o.code),
      spssNumericCode: o.code,
      ...(o.excluded ? { excludeFromMean: true } : {}),
    })),
    ...overrides,
  } as unknown as Question;
}

function missingOf(question: Question) {
  const column = generateSPSSColumns([question])[0]!;
  return resolveSpssUserMissing(column, question);
}

const FIVE_POINT: Opt[] = [1, 2, 3, 4, 5].map((n) => ({ code: n, label: `${n}점` }));

describe('resolveSpssUserMissing', () => {
  it('평균에서 제외한 보기의 값 코드를 낱값 결측으로 낸다', () => {
    const q = radio([...FIVE_POINT, { code: 99, label: '경험없음', excluded: true }]);
    expect(missingOf(q)).toEqual({ values: [99] });
  });

  it('해당없음·모름·무응답 97·98·99 를 모두 낸다', () => {
    const q = radio([
      ...FIVE_POINT,
      { code: 97, label: '해당없음', excluded: true },
      { code: 98, label: '모름', excluded: true },
      { code: 99, label: '무응답', excluded: true },
    ]);
    expect(missingOf(q)).toEqual({ values: [97, 98, 99] });
  });

  it('번호가 99 여도 표시가 없으면 결측이 아니다 — 원문 코드표의 99 기타', () => {
    const q = radio([...FIVE_POINT, { code: 99, label: '기타' }]);
    expect(missingOf(q)).toBeUndefined();
  });

  it('번호가 97~99 가 아니어도 표시가 있으면 결측이다 — 옛 설문의 해당없음 6', () => {
    const q = radio([...FIVE_POINT, { code: 6, label: '해당 분야 경험 없음', excluded: true }]);
    expect(missingOf(q)).toEqual({ values: [6] });
  });

  it('제외 코드가 넷 이상이고 그 사이에 정상 코드가 없으면 범위로 낸다', () => {
    const q = radio([
      ...FIVE_POINT,
      ...[96, 97, 98, 99].map((code) => ({ code, label: `특수${code}`, excluded: true })),
    ]);
    expect(missingOf(q)).toEqual({ low: 96, high: 99 });
  });

  it('범위가 정상 코드를 덮으면 범위 대신 작은 쪽 낱값 셋만 낸다', () => {
    const q = radio([
      { code: 1, label: '모름', excluded: true },
      { code: 2, label: '2점' },
      ...[97, 98, 99].map((code) => ({ code, label: `특수${code}`, excluded: true })),
    ]);
    expect(missingOf(q)).toEqual({ values: [1, 97, 98] });
  });

  it('표 안 단일 그룹(척도 표)의 제외 칸도 결측이다', () => {
    const q = {
      id: 'q2',
      type: 'radio',
      title: '척도 표',
      required: false,
      order: 1,
      questionCode: 'Q2',
      choiceGroups: [{ id: 'g1', groupKey: 'rad01', type: 'radio', label: '행1' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '행1',
          cells: [
            { id: 'c1', content: '1점', type: 'choice_opt', choiceGroupId: 'g1', spssNumericCode: 1 },
            { id: 'c2', content: '2점', type: 'choice_opt', choiceGroupId: 'g1', spssNumericCode: 2 },
            {
              id: 'c3',
              content: '미참여',
              type: 'choice_opt',
              choiceGroupId: 'g1',
              spssNumericCode: 99,
              excludeFromMean: true,
            },
          ],
        },
      ],
    } as unknown as Question;
    const column = generateSPSSColumns([q]).find((c) => c.type === 'choice-group')!;
    expect(resolveSpssUserMissing(column, q)).toEqual({ values: [99] });
  });

  it('복수 선택 보기 변수에는 결측을 걸지 않는다', () => {
    const q = radio([...FIVE_POINT, { code: 9, label: '모름', excluded: true }], {
      type: 'checkbox',
    });
    const columns = generateSPSSColumns([q]);
    expect(columns.every((c) => resolveSpssUserMissing(c, q) === undefined)).toBe(true);
  });
});
