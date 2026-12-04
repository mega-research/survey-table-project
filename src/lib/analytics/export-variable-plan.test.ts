import { describe, expect, it } from 'vitest';

import { expandRepeatRows } from '@/lib/question/row-repeat';
import type {
  Question,
  QuestionCondition,
  QuestionGroup,
  QuestionOption,
  RowRepeatConfig,
  TableRow,
} from '@/types/survey';

import { EXPORT_ROW_EXCLUSIONS } from './export-exclusions';
import {
  EXPORT_VARIABLE_USES,
  type ExportVariablePlanInput,
  type ExportVariableUse,
  planExportVariables,
} from './export-variable-plan';
import { collectUsedRepeatCounts } from './row-repeat-usage';
import { bucketQuestions, planSplit } from './split-export';
import { collectUnusedColumnIds } from './unused-column-usage';

/**
 * 내보내기 변수 계획 — 쓰임 사이 변수 집합 관계 한 벌 (PRD `.scratch/export-variable-plan`).
 * 변수 **이름**과 집합 관계만 본다. 계획이 무엇을 불렀는지는 보지 않는다.
 */

const EXCLUDED_SURVEY_ID = Object.keys(EXPORT_ROW_EXCLUSIONS)[0]!;

const OPT = (value: string, label: string, extra: Partial<QuestionOption> = {}): QuestionOption => ({
  id: `o-${label}`,
  label,
  value,
  ...extra,
});

const langMatch = (value: string): QuestionCondition => ({
  id: `c-${value}`,
  sourceQuestionId: 'lang',
  conditionType: 'value-match',
  requiredValues: [value],
  logicType: 'AND',
});

const GROUPS: QuestionGroup[] = [
  { id: 'g-ko', surveyId: 's', name: 'ko', order: 1, displayCondition: { conditions: [langMatch('1')], logicType: 'AND' } },
  { id: 'g-zh', surveyId: 's', name: 'zh', order: 2, displayCondition: { conditions: [langMatch('2')], logicType: 'AND' } },
] as QuestionGroup[];

const repeatConfig: RowRepeatConfig = { enabled: true, templateRowIds: ['tpl'], maxRepeats: 4 };
let generated = 0;
const repeatRows = expandRepeatRows(
  [{ id: 'tpl', label: '성과', rowCode: 'P', cells: [{ id: 't1', type: 'input', content: '' }] }] as TableRow[],
  repeatConfig,
  () => `gen${++generated}`,
);

const input = (id: string) => ({ id, type: 'input', content: '' });

/** 견본 설문 — 행 반복 · 「안 쓰면 뺀다」 열 · 언어 묶음 둘 · 변동 확인 대상 · 등재 제외 표. 일부러 order 를 섞어 둔다. */
const QUESTIONS: Question[] = [
  {
    id: 'q-excl',
    type: 'table',
    title: '제외 표',
    required: false,
    order: 6,
    questionCode: 'Q3_2',
    tableColumns: [{ id: 'xc1', label: '값', columnCode: 'c1' }],
    tableRowsData: [
      { id: 'x10', label: '10', rowCode: 'r10', cells: [input('x10c')] },
      { id: 'x11', label: '11', rowCode: 'r11', cells: [input('x11c')] },
      { id: 'x12', label: '12', rowCode: 'r12', cells: [input('x12c')] },
    ],
  },
  { id: 'lang', type: 'radio', title: '언어', required: false, order: 0, questionCode: 'LANG', options: [OPT('1', '한국어', { locale: 'ko' }), OPT('2', '中文', { locale: 'zh' })] },
  { id: 'ko-q1', type: 'text', title: '이름', required: false, order: 1, groupId: 'g-ko', questionCode: 'Q1', isCustomSpssVarName: true },
  { id: 'zh-q1', type: 'text', title: '名字', required: false, order: 2, groupId: 'g-zh', questionCode: 'Q1', isCustomSpssVarName: true },
  { id: 'q-rep', type: 'table', title: '성과 표', required: false, order: 3, questionCode: 'QA1', tableColumns: [{ id: 'rc1', label: '내용', columnCode: 'c1' }], tableRowsData: repeatRows, rowRepeatConfig: repeatConfig },
  {
    id: 'q-omit',
    type: 'table',
    title: '생략 표',
    required: false,
    order: 4,
    questionCode: 'QB1',
    tableColumns: [
      { id: 'oc1', label: '필수', columnCode: 'c1' },
      { id: 'oc2', label: '기타', columnCode: 'c2', exportOmitIfUnused: true },
    ],
    tableRowsData: [{ id: 'or1', label: '행', rowCode: 'r1', cells: [input('or1a'), input('or1b')] }],
  },
  { id: 'q-basis', type: 'radio', title: '기준', required: false, order: 5, questionCode: 'Q5', options: [OPT('1', '가'), OPT('2', '나')] },
] as unknown as Question[];

const firstBundleCell = repeatRows.find((r) => r.repeatIndex === 1)!.cells[0]!.id;
/** 반복 첫 벌만 쓰고, 생략 열은 아무도 안 채웠다 */
const ROWS = [
  { questionResponses: { 'ko-q1': '가', 'q-rep': { [firstBundleCell]: '성과1' }, 'q-omit': { or1a: '값' }, 'q-basis': '1' } },
];
const CHANGE_CONFIRM = new Set(['q-basis']);

const RAW_LIKE = ['raw', 'rawSplit', 'splitPreview', 'sps'] as const;

function names(use: ExportVariableUse, surveyId: string | null = 's', facts?: unknown): string[] {
  return planExportVariables({
    use,
    surveyId,
    questions: QUESTIONS,
    groups: GROUPS,
    facts: facts ?? { changeConfirmQuestionIds: CHANGE_CONFIRM, columnUsage: { kind: 'rows', rows: ROWS } },
  } as unknown as ExportVariablePlanInput<ExportVariableUse>).columns.map((c) => c.spssVarName);
}

const isSubset = (sub: readonly string[], sup: readonly string[]) => {
  const all = new Set(sup);
  return sub.filter((n) => !all.has(n));
};

describe('내보내기 변수 계획 — 쓰임 사이 관계', () => {
  it('Raw · 분할 · 분할 미리보기 · .sps 는 같은 사실에서 같은 변수를 낸다', () => {
    const raw = names('raw');
    for (const use of RAW_LIKE) expect(names(use)).toEqual(raw);
    // 견본이 실제로 줄였는지 — 뒤쪽 벌 · 생략 열 · 언어판 하나가 빠졌다
    expect(raw.length).toBeLessThan(names('structureCount').length);
  });

  it('.sav 는 같은 행을 받으면 Raw 와 같은 변수를 낸다(범위가 다른 것은 로더의 몫이다)', () => {
    expect(names('sav')).toEqual(names('raw'));
  });

  it('사용 벌 · 안 쓴 열을 행으로 판정한 결과와 판정을 받은 결과가 같다', () => {
    const prepared = planExportVariables({ use: 'structureCount', surveyId: 's', questions: QUESTIONS }).questions;
    const judged = {
      kind: 'judged',
      usedRepeatCounts: collectUsedRepeatCounts(prepared, ROWS),
      unusedColumnIds: collectUnusedColumnIds(prepared, ROWS),
    } as const;
    expect(names('raw', 's', { changeConfirmQuestionIds: CHANGE_CONFIRM, columnUsage: judged })).toEqual(names('raw'));
  });

  it('판정 포기(gaveUp)는 줄이지 않은 전 열이다', () => {
    const gaveUp = names('raw', 's', { changeConfirmQuestionIds: CHANGE_CONFIRM, columnUsage: { kind: 'gaveUp' } });
    expect(gaveUp.length).toBeGreaterThan(names('raw').length);
    expect(isSubset(names('raw'), gaveUp)).toEqual([]);
  });

  it('발행 검사는 사실이 무엇이든 모든 내보내기 형식의 상위 집합이다 · 구조 점검의 게이트 열과 같다', () => {
    const gate = names('publishGate');
    const factsVariants = [
      { changeConfirmQuestionIds: CHANGE_CONFIRM, columnUsage: { kind: 'rows', rows: ROWS } },
      { changeConfirmQuestionIds: new Set(QUESTIONS.map((q) => q.id)), columnUsage: { kind: 'gaveUp' } },
      { changeConfirmQuestionIds: new Set(), columnUsage: { kind: 'rows', rows: [] } },
    ];
    for (const use of [...RAW_LIKE, 'sav'] as const) {
      for (const facts of factsVariants) expect(isSubset(names(use, 's', facts), gate)).toEqual([]);
    }
    expect(names('structureGate')).toEqual(gate);
  });

  it('survey:vars 는 구조 전체 — Raw 에서 변동 확인 열을 뺀 것을 모두 담는다', () => {
    const rawWithoutChg = names('raw').filter((n) => !n.endsWith('_CHG'));
    expect(names('raw').some((n) => n.endsWith('_CHG'))).toBe(true);
    expect(isSubset(rawWithoutChg, names('structureVariables'))).toEqual([]);
  });

  it('되읽기의 이름은 Raw 의 이름을 모두 담는다(언어 묶음으로 합친 열의 이름은 두 문항에 그대로 남는다)', () => {
    const priorPlan = planExportVariables({ use: 'priorImport', surveyId: 's', questions: QUESTIONS });
    expect(isSubset(names('raw'), priorPlan.columns.map((c) => c.spssVarName))).toEqual([]);
    // 합치지 않으므로 같은 이름이 두 문항에 있다 — 되읽기가 「되읽지 못한 변수명」으로 보고하는 재료
    expect(priorPlan.columns.filter((c) => c.spssVarName === 'Q1').map((c) => c.questionId)).toEqual(['ko-q1', 'zh-q1']);
  });

  it('등재된 설문에서는 제외 행의 변수가 어느 쓰임에도 없고, 설문 id 가 없으면 제외가 없다(Q11)', () => {
    const withRow = names('structureCount', null);
    const excludedNames = withRow.filter((n) => !names('structureCount', EXCLUDED_SURVEY_ID).includes(n));
    expect(excludedNames.length).toBeGreaterThan(0);
    for (const use of Object.keys(EXPORT_VARIABLE_USES) as ExportVariableUse[]) {
      if (!EXPORT_VARIABLE_USES[use].rowExclusions) continue;
      const got = names(use, EXCLUDED_SURVEY_ID);
      expect(got.filter((n) => excludedNames.includes(n)), use).toEqual([]);
    }
  });

  it('분할 계획을 계획의 옵션으로 세면 시트별 변수 수 = 그 버킷의 계획 열 수 · 최대 = 미리보기가 세는 집합 안', () => {
    const plan = planExportVariables({
      use: 'splitPreview',
      surveyId: 's',
      questions: QUESTIONS,
      groups: GROUPS,
      facts: { changeConfirmQuestionIds: CHANGE_CONFIRM, columnUsage: { kind: 'rows', rows: ROWS } },
    });
    const split = planSplit(plan.questions, 'q-basis', {}, plan.options);
    expect(split.common).toBe(plan.columnsFor(bucketQuestions(plan.questions, 'q-basis', 'common')).length);
    for (const sheet of split.sheets) {
      expect(sheet.vars).toBe(plan.columnsFor(bucketQuestions(plan.questions, 'q-basis', sheet.token)).length);
    }
  });

  it('준비된 문항은 order 오름차순이다', () => {
    const plan = planExportVariables({ use: 'structureCount', surveyId: 's', questions: QUESTIONS });
    expect(plan.questions.map((q) => q.order)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('쓰임이 요구하는 사실 없이 부르면 드러난다', () => {
    // @ts-expect-error — raw 는 facts 가 필수다
    expect(() => planExportVariables({ use: 'raw', surveyId: 's', questions: QUESTIONS, groups: GROUPS }).columns).toThrow(
      /changeConfirmQuestionIds/,
    );
    expect(() =>
      planExportVariables({
        use: 'raw',
        surveyId: 's',
        questions: QUESTIONS,
        groups: GROUPS,
        // @ts-expect-error — columnUsage 도 필수다
        facts: { changeConfirmQuestionIds: CHANGE_CONFIRM },
      }),
    ).toThrow(/columnUsage/);
  });
});
