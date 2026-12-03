import { describe, expect, it } from 'vitest';

import { expandRepeatRows } from '@/lib/question/row-repeat';
import type { Question, TableCell, TableRow } from '@/types/survey';
import { emptyBranchEvalCtx } from '@/utils/branch-eval';

import { collectExposedRowIds } from './exposed-rows';
import { q0, whenQ0Is1 } from '../../../../tests/helpers/hidden-cell-scenarios';

const text = (id: string): TableCell => ({ id, type: 'text', content: id });
const input = (id: string): TableCell => ({ id, type: 'input', content: '' });
const row = (id: string, more: Partial<TableRow> = {}): TableRow => ({
  id,
  label: id,
  cells: [text(`${id}-item`), input(`${id}-val`)],
  ...more,
});
const table = (parts: Partial<Question>): Question =>
  ({
    id: 'q1',
    type: 'table',
    title: '표',
    required: false,
    order: 1,
    tableColumns: [
      { id: 'c0', label: '항목' },
      { id: 'c1', label: '값' },
    ],
    ...parts,
  }) as Question;

const exposed = (question: Question, values: Record<string, unknown>, allResponses: Record<string, unknown> = {}) => {
  const responses = { ...allResponses, [question.id]: values };
  return collectExposedRowIds([question], responses, [q0, question], emptyBranchEvalCtx());
};

describe('노출된 행 — 분석 분모', () => {
  it('행 조건으로 숨은 행 · 고르지 않은 동적 행은 빠지고 고른 동적 행과 그 소계 행은 든다 (종전과 같다)', () => {
    const question = table({
      tableRowsData: [
        row('r0'),
        row('r1', { displayCondition: whenQ0Is1 }),
        row('d1', { dynamicGroupId: 'g' }),
        row('d2', { dynamicGroupId: 'g' }),
        row('s', { showWhenDynamicGroupId: 'g' }),
      ],
      dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
    });
    expect(exposed(question, { __selectedRowIds: ['d1'] })).toEqual(['r0', 'd1', 's']);
    expect(exposed(question, { __selectedRowIds: [] }, { q0: '1' })).toEqual(['r0', 'r1']);
  });

  it('D7 — 열지 않은 차례 행은 노출이 아니다. 값이 든 행까지는 노출이다', () => {
    const question = table({
      tableRowsData: [row('r0'), row('s1'), row('s2'), row('s3')],
      stagedRowsConfig: { enabled: true, rowIds: ['s1', 's2', 's3'], initialVisibleCount: 1 },
    });
    expect(exposed(question, {})).toEqual(['r0', 's1']);
    expect(exposed(question, { 's2-val': '3' })).toEqual(['r0', 's1', 's2']);
  });

  it('D7 — 열지 않은 반복 벌은 노출이 아니다. 「처음엔 접어 두기」의 비어 있는 첫 벌도 빠진다', () => {
    const config = { enabled: true, templateRowIds: ['b1'], maxRepeats: 2 };
    let n = 0;
    const rows = expandRepeatRows([row('r0'), row('b1')], config, () => `g${++n}`);
    const second = rows[2]!;
    expect(second.repeatIndex).toBe(2);
    const b2Value = second.cells[1]!.id;
    expect(exposed(table({ tableRowsData: rows, rowRepeatConfig: config }), {})).toEqual(['r0', 'b1']);
    expect(exposed(table({ tableRowsData: rows, rowRepeatConfig: config }), { [b2Value]: 'x' })).toEqual([
      'r0',
      'b1',
      second.id,
    ]);
    expect(
      exposed(table({ tableRowsData: rows, rowRepeatConfig: { ...config, startCollapsed: true } }), {}),
    ).toEqual(['r0']);
  });

  it('닫힌 차례 행에서 시작해 아래 행까지 세로 병합된 칸이 보이면 그 칸이 작성된 행도 노출이다 — 칸 통계 분모가 그 행을 본다', () => {
    // 분석은 칸을 작성된 행(s2)의 id 로 분모를 고른다. 화면은 X 를 r3 에 올려 그리므로 고르지 않은 응답자도 X 를 봤다.
    const question = table({
      tableRowsData: [
        row('r0'),
        row('s1'),
        { id: 's2', label: 's2', cells: [text('s2-item'), { id: 'X', type: 'checkbox', content: '', rowspan: 2 }] },
        { id: 'r3', label: 'r3', cells: [text('r3-item'), { id: 'X2', type: 'checkbox', content: '', isHidden: true }] },
      ],
      stagedRowsConfig: { enabled: true, rowIds: ['s1', 's2'], initialVisibleCount: 1 },
    });
    expect(exposed(question, {})).toEqual(['r0', 's1', 's2', 'r3']);
    expect(exposed(question, { X: true })).toEqual(['r0', 's1', 's2', 'r3']);
  });

  it('표 문항만 센다', () => {
    expect(collectExposedRowIds([q0], { q0: '1' }, [q0], emptyBranchEvalCtx())).toEqual([]);
  });
});
