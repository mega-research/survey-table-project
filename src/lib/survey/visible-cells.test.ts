import { describe, expect, it } from 'vitest';

import type { Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import {
  HELPER,
  MECHANISMS,
  type Scenario,
  TARGET,
  type ValidatorCase,
  q0,
  whenQ0Is1,
} from '../../../tests/helpers/hidden-cell-scenarios';
import {
  type HiddenCellReason,
  STRUCTURAL_CELL_HIDERS,
  VALUE_DERIVED_CELL_HIDERS,
  type VisibleCells,
  resolveVisibleCells,
} from './visible-cells';

/**
 * 「보이는 칸」 판정 표 — 이 구조 · 이 응답이면 이 칸이 보인다 / 이 갈래로 빠진다.
 * 장치 시나리오는 차단 검증 표 · 화면 대조와 같은 `MECHANISMS` 다(장치 키 전부에 시나리오가 있어야 컴파일된다).
 */

const verdictOf = ({ question, values, allResponses }: Scenario): VisibleCells => {
  const verdict = resolveVisibleCells({
    question,
    response: values,
    allResponses: { ...allResponses, [question.id]: values },
    allQuestions: [q0, question],
  });
  if (!verdict) throw new Error('표 문항인데 판정이 없다');
  return verdict;
};

const text = (id: string, content = id): TableCell => ({ id, type: 'text', content });
const input = (id: string, more: Partial<TableCell> = {}): TableCell => ({
  id,
  type: 'input',
  content: '',
  ...more,
});
const table = (parts: Partial<Question>): Question =>
  ({ id: 'q1', type: 'table', title: '표', required: false, order: 1, ...parts }) as Question;
const twoColumns: TableColumn[] = [
  { id: 'c0', label: '항목' },
  { id: 'c1', label: '값' },
];

/** 보이는 칸과 빠진 칸이 작성된 칸 전부를 겹치지 않게 나눈다 — 격자와 집합이 같은 계산의 두 얼굴이다 */
function expectPartition(verdict: VisibleCells, question: Question) {
  const authored = (question.tableRowsData ?? []).flatMap((row) => row.cells.map((cell) => cell.id));
  const gridIds = verdict.rows.flatMap((row) => row.cells.filter((c) => !c.isHidden).map((c) => c.id));
  expect([...verdict.visibleCellIds].sort()).toEqual([...gridIds].sort());
  for (const id of verdict.visibleCellIds) expect(verdict.hiddenReasons.has(id)).toBe(false);
  expect([...verdict.visibleCellIds, ...verdict.hiddenReasons.keys()].sort()).toEqual([...authored].sort());
}

const plainCase: ValidatorCase = { name: '글자 입력', target: input(TARGET) };
const isValueDerived = (key: string) => Object.hasOwn(VALUE_DERIVED_CELL_HIDERS, key);

describe('장치마다 — 숨으면 갈래와 함께 빠지고 보이면 들어간다', () => {
  it('장치 어휘는 구조 넷 · 값 파생 셋이다', () => {
    expect(STRUCTURAL_CELL_HIDERS).toHaveLength(4);
    expect(Object.keys(VALUE_DERIVED_CELL_HIDERS).sort()).toEqual([
      'staged-columns',
      'staged-rows',
      'unopened-repeat-bundles',
    ]);
  });

  describe.each(Object.entries(MECHANISMS))('%s', (key, mechanism) => {
    const expected: HiddenCellReason = isValueDerived(key) ? 'value-derived' : 'structural';

    it(`숨었을 때 대상 칸은 「${expected}」로 빠지고, strip 은 구조 숨김만 지운다`, () => {
      const scenario = mechanism.build(plainCase, true);
      const verdict = verdictOf(scenario);
      expect(verdict.visibleCellIds.has(TARGET)).toBe(false);
      expect(verdict.hiddenReasons.get(TARGET)).toBe(expected);
      expect(verdict.structuralHiddenCellIds.has(TARGET)).toBe(expected === 'structural');
      expect(verdict.visibleCellIds.has(HELPER)).toBe(true);
      expectPartition(verdict, scenario.question);
    });

    it('보일 때 대상 칸이 들어간다', () => {
      const scenario = mechanism.build(plainCase, false);
      const verdict = verdictOf(scenario);
      expect(verdict.visibleCellIds.has(TARGET)).toBe(true);
      expect(verdict.structuralHiddenCellIds.size).toBe(0);
      expectPartition(verdict, scenario.question);
    });
  });
});

describe('Q10 — 병합 시작 칸이 숨거나 닫히면 덮여 있던 칸이 승격돼 보인다', () => {
  // A 가 c1·c2 를 덮고 덮인 B 는 필수 입력 칸으로 저작돼 있다(빌더 병합은 덮인 칸의 정의를 지우지 않는다)
  const rows: TableRow[] = [
    { id: 'r0', label: '앞', cells: [text('r0c0'), input('r0c1'), input('r0c2')] },
    {
      id: 'rm',
      label: '병합',
      cells: [text('rm0'), { ...text('A'), colspan: 2 }, input('B', { required: true, isHidden: true })],
    },
  ];
  const columns = (c1: Partial<TableColumn>): TableColumn[] => [
    { id: 'c0', label: '항목' },
    { id: 'c1', label: '가', ...c1 },
    { id: 'c2', label: '나' },
  ];

  it('열 조건이 거짓이면 A 는 구조로 숨고 B 가 보인다 — strip 은 B 를 지우지 않는다', () => {
    const scenario: Scenario = {
      question: table({ tableColumns: columns({ displayCondition: whenQ0Is1 }), tableRowsData: rows }),
      values: {},
      allResponses: {},
    };
    const verdict = verdictOf(scenario);
    expect(verdict.visibleCellIds.has('B')).toBe(true);
    expect(verdict.hiddenReasons.get('A')).toBe('structural');
    expect(verdict.structuralHiddenCellIds.has('B')).toBe(false);
    expectPartition(verdict, scenario.question);
  });

  it('열 조건이 참이면 B 는 병합에 덮여 빠진다', () => {
    const verdict = verdictOf({
      question: table({ tableColumns: columns({ displayCondition: whenQ0Is1 }), tableRowsData: rows }),
      values: {},
      allResponses: { q0: '1' },
    });
    expect(verdict.visibleCellIds.has('A')).toBe(true);
    expect(verdict.hiddenReasons.get('B')).toBe('merge-covered');
  });

  it('열 차례로 열기로 닫힌 시작 열은 승격하지 않는다 — A 는 값 파생으로 닫히고 B 는 덮인 채다', () => {
    const scenario: Scenario = {
      question: table({ tableColumns: columns({ revealStep: 2 }), tableRowsData: rows }),
      values: { r0c2: 'x' },
      allResponses: {},
    };
    const verdict = verdictOf(scenario);
    // 닫힌 열 단계는 「+」(화면 상태)로 언제든 다시 열려 B 를 덮는다 — 판정은 닫힌 열의 칸만 빼고 병합을 다시 투영하지 않는다
    expect(verdict.visibleCellIds.has('B')).toBe(false);
    expect(verdict.hiddenReasons.get('B')).toBe('merge-covered');
    expect(verdict.hiddenReasons.get('A')).toBe('value-derived');
    expect(verdict.hiddenReasons.get('r0c1')).toBe('value-derived');
    expect(verdict.structuralHiddenCellIds.size).toBe(0);
    expectPartition(verdict, scenario.question);
  });
});

describe('세로 병합의 시작 행이 숨으면 시작 칸이 첫 보이는 행으로 올라와 보인다', () => {
  it.each([
    ['행 조건', { displayCondition: whenQ0Is1 } as Partial<TableRow>, 'structural' as const],
  ])('%s', (_name, rowPart, reason) => {
    const scenario: Scenario = {
      question: table({
        tableColumns: twoColumns,
        tableRowsData: [
          { id: 'r1', label: '숨는 행', ...rowPart, cells: [text('r1c0'), input('V', { rowspan: 2 })] },
          { id: 'r2', label: '남는 행', cells: [text('r2c0'), input('V2', { isHidden: true })] },
        ],
      }),
      values: {},
      allResponses: {},
    };
    const verdict = verdictOf(scenario);
    expect(verdict.visibleCellIds.has('V')).toBe(true);
    expect(verdict.hiddenReasons.get('r1c0')).toBe(reason);
    expect(verdict.hiddenReasons.get('V2')).toBe('merge-covered');
    expectPartition(verdict, scenario.question);
  });

  it('행 차례로 열기로 닫힌 묶음 행에서 시작해도 같다', () => {
    const scenario: Scenario = {
      question: table({
        tableColumns: twoColumns,
        tableRowsData: [
          { id: 'r0', label: '앞', cells: [text('r0c0'), input('r0c1')] },
          { id: 's1', label: '묶음1', cells: [text('s1c0'), input('s1c1')] },
          { id: 's2', label: '묶음2', cells: [text('s2c0'), { ...text('M'), rowspan: 2 }] },
          { id: 'r3', label: '뒤', cells: [text('r3c0'), text('M2')] },
        ].map((row) => (row.id === 'r3' ? { ...row, cells: [row.cells[0]!, { ...row.cells[1]!, isHidden: true }] } : row)),
        stagedRowsConfig: { enabled: true, rowIds: ['s1', 's2'], initialVisibleCount: 1 },
      }),
      values: {},
      allResponses: {},
    };
    const verdict = verdictOf(scenario);
    expect(verdict.hiddenReasons.get('s2c0')).toBe('value-derived');
    expect(verdict.visibleCellIds.has('M')).toBe(true);
    expectPartition(verdict, scenario.question);
  });
});

describe('Problem 2 — 고른 동적 행이 전부 행 조건으로 숨은 그룹의 소계 행 (12/04 사용자 결정 — 화면에서도 숨긴다)', () => {
  const question = table({
    tableColumns: twoColumns,
    tableRowsData: [
      { id: 'r0', label: '앞', cells: [text('r0c0'), input('r0c1')] },
      { id: 'd1', label: '동적', dynamicGroupId: 'g', displayCondition: whenQ0Is1, cells: [text('d1c0'), input('d1c1')] },
      { id: 's', label: '소계', showWhenDynamicGroupId: 'g', cells: [text('sc0'), input('SUB')] },
    ],
    dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
  });

  it('화면 · 차단 검증 · strip 셋 다 소계 행을 숨은 칸으로 본다 — 저장 결과는 그대로다', () => {
    const verdict = verdictOf({ question, values: { __selectedRowIds: ['d1'] }, allResponses: {} });
    expect(verdict.visibleCellIds.has('SUB')).toBe(false);
    expect(verdict.hiddenReasons.get('SUB')).toBe('structural');
    expect(verdict.hiddenReasons.get('d1c1')).toBe('structural');
    expect(verdict.structuralHiddenCellIds.has('SUB')).toBe(true);
    expect(verdict.rows.map((row) => row.id)).toEqual(['r0']);
    expectPartition(verdict, question);
  });

  it('화면 호출(screenClosed)도 소계 행을 격자에 내지 않는다', () => {
    const verdict = resolveVisibleCells({
      question,
      response: { __selectedRowIds: ['d1'] },
      allResponses: { q1: { __selectedRowIds: ['d1'] } },
      allQuestions: [q0, question],
      screenClosed: { rowIds: new Set(), columnIds: new Set() },
    });
    expect(verdict?.rows.map((row) => row.id)).toEqual(['r0']);
    expect(verdict?.visibleCellIds.has('SUB')).toBe(false);
  });

  it('고른 행이 하나라도 보이면 셋 다 소계 행을 본다', () => {
    const verdict = verdictOf({ question, values: { __selectedRowIds: ['d1'] }, allResponses: { q0: '1' } });
    expect(verdict.visibleCellIds.has('SUB')).toBe(true);
    expect(verdict.structuralHiddenCellIds.size).toBe(0);
  });
});

describe('재료 · 문항 종류', () => {
  it('조건 재료가 없으면 행 · 열 조건은 참으로 본다(빌더 미리보기 · 검증 ctx 없음)', () => {
    const scenario = MECHANISMS['row-display-condition'].build(plainCase, true);
    const verdict = resolveVisibleCells({ question: scenario.question, response: scenario.values });
    expect(verdict?.visibleCellIds.has(TARGET)).toBe(true);
  });

  it('재료가 없어도 값 파생 숨김은 그대로 닫는다', () => {
    const scenario = MECHANISMS['staged-rows'].build(plainCase, true);
    const verdict = resolveVisibleCells({ question: scenario.question, response: scenario.values });
    expect(verdict?.hiddenReasons.get(TARGET)).toBe('value-derived');
  });

  it('숨김이 생길 수 없는 표는 구조 그대로이고 덮인 칸만 빠진다', () => {
    const question = table({
      tableColumns: twoColumns,
      tableRowsData: [{ id: 'r0', label: '앞', cells: [{ ...text('a'), colspan: 2 }, input('b', { isHidden: true })] }],
    });
    const verdict = resolveVisibleCells({ question, response: {} });
    expect(verdict?.canHide).toBe(false);
    expect(verdict?.rows).toBe(question.tableRowsData);
    expect([...(verdict?.visibleCellIds ?? [])]).toEqual(['a']);
    expect(verdict?.hiddenReasons.get('b')).toBe('merge-covered');
  });

  it('보기 소스 표는 동적 행 선택을 루트 사이드카에서 읽고 값 파생 숨김을 쓰지 않는다', () => {
    const question = {
      id: 'q2',
      type: 'radio',
      title: '보기 표',
      required: false,
      order: 2,
      optionsSource: 'table',
      tableColumns: twoColumns,
      tableRowsData: [
        { id: 'r0', label: '앞', cells: [text('r0c0'), { id: 'o0', type: 'choice_opt', content: '' }] },
        { id: 'd1', label: '동적', dynamicGroupId: 'g', cells: [text('d1c0'), { id: 'o1', type: 'choice_opt', content: '' }] },
      ],
      dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
      stagedRowsConfig: { enabled: true, rowIds: ['r0', 'd1'], initialVisibleCount: 1 },
    } as unknown as Question;
    const off = resolveVisibleCells({ question, response: undefined, allResponses: {}, allQuestions: [question] });
    expect(off?.hiddenReasons.get('o1')).toBe('structural');
    const on = resolveVisibleCells({
      question,
      response: undefined,
      allResponses: { __dynamicRowSelections__: { q2: ['d1'] } },
      allQuestions: [question],
    });
    expect(on?.visibleCellIds.has('o1')).toBe(true);
  });

  it('보기 소스 표의 소계 행은 렌더러(choice-table-response)처럼 행 조건을 통과한 고른 행만 센다', () => {
    const question = {
      id: 'q2',
      type: 'radio',
      title: '보기 표',
      required: false,
      order: 2,
      optionsSource: 'table',
      tableColumns: twoColumns,
      tableRowsData: [
        { id: 'r0', label: '앞', cells: [text('r0c0'), { id: 'o0', type: 'choice_opt', content: '' }] },
        {
          id: 'd1',
          label: '동적',
          dynamicGroupId: 'g',
          displayCondition: whenQ0Is1,
          cells: [text('d1c0'), { id: 'o1', type: 'choice_opt', content: '' }],
        },
        { id: 's', label: '소계', showWhenDynamicGroupId: 'g', cells: [text('sc0'), input('SUB')] },
      ],
      dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
    } as unknown as Question;
    const verdict = resolveVisibleCells({
      question,
      response: undefined,
      allResponses: { __dynamicRowSelections__: { q2: ['d1'] } },
      allQuestions: [q0, question],
    });
    expect(verdict?.visibleCellIds.has('SUB')).toBe(false);
    expect(verdict?.hiddenReasons.get('SUB')).toBe('structural');
  });

  it('표로 그리지 않는 문항은 판정이 없다', () => {
    expect(resolveVisibleCells({ question: q0, response: '1' })).toBeNull();
  });
});
