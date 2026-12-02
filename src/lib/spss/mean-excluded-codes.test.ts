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

  it('범위가 정상 코드를 덮으면 범위 하나와 낱값 하나로 정확히 낸다 — 99 를 버리지 않는다', () => {
    // 화면 평균은 1·97·98·99 를 모두 뺀다. 낱값 셋으로 자르면 99 가 SPSS 평균에 섞였다(Codex 리뷰).
    const q = radio([
      { code: 1, label: '모름', excluded: true },
      { code: 2, label: '2점' },
      ...[97, 98, 99].map((code) => ({ code, label: `특수${code}`, excluded: true })),
    ]);
    expect(missingOf(q)).toEqual({ low: 97, high: 99, value: 1 });
  });

  it('큰 쪽 하나를 낱값으로 빼야 담기는 집합도 정확히 낸다', () => {
    const q = radio([
      ...[1, 2, 3].map((code) => ({ code, label: `특수${code}`, excluded: true })),
      { code: 4, label: '4점' },
      { code: 5, label: '5점' },
      { code: 99, label: '무응답', excluded: true },
    ]);
    expect(missingOf(q)).toEqual({ low: 1, high: 3, value: 99 });
  });

  it('보기 소스 표의 라디오 칸은 보기 키(파일에 나가는 값)로 결측을 건다', () => {
    const q = {
      id: 'q9',
      type: 'radio',
      title: '보기 소스 표',
      required: false,
      order: 1,
      questionCode: 'Q9',
      tableColumns: [{ id: 'c1', label: '보기' }, { id: 'c2', label: '경험' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '행1',
          cells: [
            { id: 'opt1', content: '항목', type: 'choice_opt', spssNumericCode: 1 },
            {
              id: 'rc1',
              content: '',
              type: 'radio',
              cellCode: 'Q9_r1_c2',
              radioOptions: [
                { id: 'y', label: '있음', value: '1', spssNumericCode: 1 },
                { id: 'n', label: '경험없음', value: '99', spssNumericCode: 2, excludeFromMean: true },
              ],
            },
          ],
        },
      ],
    } as unknown as Question;
    const column = generateSPSSColumns([q]).find((c) => c.type === 'choice-table-cell');
    expect(column).toBeDefined();
    expect(resolveSpssUserMissing(column!, q)).toEqual({ values: [99] });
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

  it('언어판끼리 합친 열은 구성원 문항의 표시까지 본다', () => {
    const ko = radio([...FIVE_POINT, { code: 97, label: '해당없음', excluded: true }], {
      id: 'ko-q1',
      isCustomSpssVarName: true,
    });
    const en = radio(
      [
        ...FIVE_POINT,
        { code: 97, label: 'N/A', excluded: true },
        { code: 98, label: "Don't know", excluded: true },
      ],
      { id: 'en-q1', isCustomSpssVarName: true, order: 2 },
    );
    const questions = [ko, en];
    const locales = new Map([
      ['ko-q1', 'ko' as const],
      ['en-q1', 'en' as const],
    ]);
    const column = generateSPSSColumns(questions, { languageSetLocales: locales })[0]!;
    expect(column.languageMembers).toHaveLength(1);
    const byId = new Map(questions.map((q) => [q.id, q]));
    expect(resolveSpssUserMissing(column, ko, (id) => byId.get(id))).toEqual({ values: [97, 98] });
  });

  it('한 언어판에서 정상 코드인 번호는 다른 언어판이 제외로 표시해도 결측이 아니다', () => {
    const ko = radio([...FIVE_POINT, { code: 9, label: '9점' }], {
      id: 'ko-q1',
      isCustomSpssVarName: true,
    });
    const en = radio([...FIVE_POINT, { code: 9, label: "Don't know", excluded: true }], {
      id: 'en-q1',
      isCustomSpssVarName: true,
      order: 2,
    });
    const questions = [ko, en];
    const locales = new Map([
      ['ko-q1', 'ko' as const],
      ['en-q1', 'en' as const],
    ]);
    const column = generateSPSSColumns(questions, { languageSetLocales: locales })[0]!;
    const byId = new Map(questions.map((q) => [q.id, q]));
    expect(resolveSpssUserMissing(column, ko, (id) => byId.get(id))).toBeUndefined();
  });

  it('복수 선택 보기 변수에는 결측을 걸지 않는다', () => {
    const q = radio([...FIVE_POINT, { code: 9, label: '모름', excluded: true }], {
      type: 'checkbox',
    });
    const columns = generateSPSSColumns([q]);
    expect(columns.every((c) => resolveSpssUserMissing(c, q) === undefined)).toBe(true);
  });
});
