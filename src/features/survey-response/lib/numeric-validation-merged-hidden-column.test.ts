import { describe, expect, it } from 'vitest';

import {
  collectNumericIssues,
  collectVisibleTableCells,
} from '@/features/survey-response/lib/numeric-validation';
import { collectVisibleTableCells as collectOptionTextVisibleCells } from '@/features/survey-response/lib/required-option-text-validation';
import type { Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import { q0, whenQ0Is1 } from '../../../../tests/helpers/hidden-cell-scenarios';

/**
 * 숨은 열(또는 닫힌 열 단계)에서 시작한 가로 병합 — 렌더러는 덮여 있던 칸 **자신**을 보이는 첫 연속 칸으로 승격해 그린다.
 * 빌더 병합은 덮인 칸의 정의를 지우지 않으므로, 그 칸이 응답 칸으로 저작돼 있으면 화면에 입력 칸이 선다. 검증이 원본의
 * 「덮인 칸」 표식만 보고 빼던 시절, 화면에 보이는 필수 칸이 비어도 「다음」이 막지 않았다(보이는 칸 스펙 6절 · 11/23 Q10 —
 * 재현되면 검증 대상에 넣는다). 열 위치로 빼던 자체 계산을 「보이는 칸」 판정으로 갈아 끼우며 맞췄다.
 */
const text = (id: string): TableCell => ({ id, type: 'text', content: id });
const input = (id: string, more: Partial<TableCell> = {}): TableCell => ({ id, type: 'input', content: '', ...more });

const rows: TableRow[] = [
  { id: 'r0', label: '앞', cells: [text('r0c0'), input('r0c1'), input('r0c2')] },
  {
    id: 'rm',
    label: '병합',
    cells: [text('rm0'), { ...text('A'), colspan: 2 }, input('B', { required: true, isHidden: true })],
  },
];
const question = (c1: Partial<TableColumn>): Question =>
  ({
    id: 'q1',
    type: 'table',
    title: '표',
    required: false,
    order: 1,
    tableColumns: [
      { id: 'c0', label: '항목' },
      { id: 'c1', label: '가', ...c1 },
      { id: 'c2', label: '나' },
    ],
    tableRowsData: rows,
  }) as Question;

const blocksOnB = (q: Question, values: Record<string, unknown>, allResponses: Record<string, unknown>) =>
  collectNumericIssues(q, values, {
    allResponses: { ...allResponses, [q.id]: values },
    allQuestions: [q0, q],
  }).some((issue) => issue.kind === 'required-cells' && issue.cellIds?.includes('B'));

describe('상세 기재 검사의 보이는 칸 — 호출자가 넘긴 집합', () => {
  it('넘긴 보이는 칸에 승격된 B 가 있으면 B 를 검사 대상에 넣는다 — 조건 재료 없이 다시 투영해 빼지 않는다', () => {
    const q = question({ displayCondition: whenQ0Is1 });
    const visible = new Set(['r0c1', 'r0c2', 'rm0', 'B']);
    expect(collectOptionTextVisibleCells(q, {}, { visibleCellIds: visible }).map((cell) => cell.id)).toContain('B');
  });
});

describe('숨은 열에서 시작한 가로 병합의 승격 칸', () => {
  it('열 조건이 거짓이면 승격된 필수 칸 B 가 검증 대상이고 비면 막는다', () => {
    const q = question({ displayCondition: whenQ0Is1 });
    const values = { r0c2: 'x' };
    const ctx = { allResponses: { [q.id]: values }, allQuestions: [q0, q] };
    expect(collectVisibleTableCells(q, values, ctx).map((cell) => cell.id)).toContain('B');
    expect(blocksOnB(q, values, {})).toBe(true);
    expect(blocksOnB(q, { ...values, B: '채움' }, {})).toBe(false);
  });

  it('열 조건이 참이면 B 는 병합에 덮여 검증하지 않는다', () => {
    expect(blocksOnB(question({ displayCondition: whenQ0Is1 }), { r0c2: 'x' }, { q0: '1' })).toBe(false);
  });

  it('열 차례로 열기로 닫힌 시작 열은 승격하지 않는다 — 「+」로 빈 단계를 열면 화면이 B 를 다시 덮어 고칠 자리가 없다', () => {
    // 열린 단계는 화면 상태(「+」)로 넓어질 수 있고 판정은 그것을 모른다. 승격 칸을 요구하면 「+」 뒤 화면에 없는 B 가
    // 「다음」을 막는다(Codex 1차 high). 열 조건(구조 숨김)은 화면 상태와 무관해 승격한다.
    const q = question({ revealStep: 2 });
    const values = { r0c2: 'x' };
    expect(blocksOnB(q, values, {})).toBe(false);
    const ctx = { allResponses: { [q.id]: values }, allQuestions: [q0, q] };
    expect(collectVisibleTableCells(q, values, ctx).map((cell) => cell.id)).not.toContain('A');
  });
});
