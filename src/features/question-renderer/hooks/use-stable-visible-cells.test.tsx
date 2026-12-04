import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { resolveVisibleCells } from '@/lib/survey/visible-cells';
import type { Question, TableRow } from '@/types/survey';

import { useStableVisibleCells } from './use-stable-visible-cells';

const rows: TableRow[] = ['r0', 'r1', 'r2'].map((id) => ({
  id,
  label: id,
  cells: [
    { id: `${id}-label`, type: 'text', content: id },
    { id: `${id}-val`, type: 'input', content: '' },
  ],
}));
const question = {
  id: 'q1',
  type: 'table',
  title: '표',
  required: false,
  order: 1,
  tableColumns: [
    { id: 'c0', label: '항목' },
    { id: 'c1', label: '값' },
  ],
  tableRowsData: rows,
  stagedRowsConfig: { enabled: true, rowIds: ['r1', 'r2'], initialVisibleCount: 1 },
} as Question;

/** 화면이 부르는 모양 — 화면이 닫아 둔 범위는 판정의 파생과 같다(세션으로 연 것 없음) */
function screenVerdict(q: Question, response: Record<string, unknown>) {
  return resolveVisibleCells({
    question: q,
    response,
    screenClosed: { rowIds: new Set(['r2']), columnIds: new Set() },
  })!;
}

describe('useStableVisibleCells', () => {
  it('열린 범위가 그대로인 입력에는 이전 결과 참조를 돌려준다', () => {
    const structure = [question.tableColumns, rows];
    const { result, rerender } = renderHook(
      ({ response }) => useStableVisibleCells(screenVerdict(question, response), structure),
      { initialProps: { response: {} as Record<string, unknown> } },
    );
    const first = result.current;
    expect(first.visibleCellIds.has('r2-val')).toBe(false);

    rerender({ response: { 'r0-val': '가' } });
    expect(result.current).toBe(first);
    rerender({ response: { 'r0-val': '가나', 'r1-val': '1' } });
    expect(result.current).toBe(first);
  });

  it('배치가 바뀌면 새 결과를 돌려준다', () => {
    const structure = [question.tableColumns, rows];
    const { result, rerender } = renderHook(
      ({ q }) => useStableVisibleCells(resolveVisibleCells({ question: q, response: { 'r2-val': '1' } })!, structure),
      { initialProps: { q: { ...question, stagedRowsConfig: { ...question.stagedRowsConfig!, initialVisibleCount: 1 } } as Question } },
    );
    const first = result.current;
    // 값이 든 r2 까지 열린 배치 — 열 하나를 빼면 배치가 달라진다(구조 입력은 그대로 두어 배치 비교만 본다)
    expect(first.visibleCellIds.has('r2-val')).toBe(true);
    rerender({ q: { ...question, tableColumns: [{ id: 'c0', label: '항목' }], tableRowsData: rows } as Question });
    expect(result.current).not.toBe(first);
  });

  it('구조 입력이 바뀌면 배치가 같아도 새 결과를 돌려준다 — 칸 글자 · 설정은 구조에서 온다', () => {
    const { result, rerender } = renderHook(
      ({ structure }) => useStableVisibleCells(screenVerdict(question, {}), structure),
      { initialProps: { structure: [question.tableColumns, rows] as unknown[] } },
    );
    const first = result.current;
    rerender({ structure: [question.tableColumns, rows.map((row) => ({ ...row }))] });
    expect(result.current).not.toBe(first);
  });
});
