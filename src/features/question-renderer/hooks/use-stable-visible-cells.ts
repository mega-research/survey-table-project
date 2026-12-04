import { useState } from 'react';

import type { VisibleCells } from '@/lib/survey/visible-cells';
import type { HeaderCell, TableRow } from '@/types/survey';

/**
 * 표 문항 화면의 「보이는 칸」 판정 결과를 배치가 같은 동안 같은 참조로 둔다.
 *
 * 판정은 응답에서 닫힌 범위를 파생하므로 칸 하나를 입력할 때마다 다시 돈다. 그때마다 새 행 · 칸 객체가 나오면
 * 가상화 본문의 행 메모 비교와 행별 시트의 조각 투영이 표 전체를 다시 만든다(Codex 4차 medium — 갈아 끼우기 전에는
 * 열린 수가 같으면 배치 행 참조가 그대로였다). 구조 입력(열 · 행 · 머리글 · 설정)이 같은 참조이고 배치(보이는 열 ·
 * 행 · 칸의 병합 · 숨김, 보이는 칸 · 행 · 숨은 그룹)가 같으면 이전 결과를 돌려준다. 칸의 글자 · 설정은 구조 입력에서
 * 오므로 구조 입력이 같으면 배치만 견주면 된다.
 */
export function useStableVisibleCells(next: VisibleCells, structure: readonly unknown[]): VisibleCells {
  const [kept, setKept] = useState({ value: next, structure });
  if (kept.value === next) return next;
  if (sameStructure(kept.structure, structure) && sameVisibleLayout(kept.value, next)) return kept.value;
  setKept({ value: next, structure });
  return next;
}

function sameStructure(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameIds(a: ReadonlySet<string> | null, b: ReadonlySet<string> | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

function sameRows(a: readonly TableRow[], b: readonly TableRow[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((row, i) => {
    const other = b[i]!;
    if (row.id !== other.id || row.cells.length !== other.cells.length) return false;
    return row.cells.every((cell, j) => {
      const o = other.cells[j]!;
      return (
        cell.id === o.id &&
        !!cell.isHidden === !!o.isHidden &&
        (cell.rowspan ?? 1) === (o.rowspan ?? 1) &&
        (cell.colspan ?? 1) === (o.colspan ?? 1) &&
        cell._isContinuation === o._isContinuation &&
        cell._gridRowSpanExtra === o._gridRowSpanExtra
      );
    });
  });
}

function sameHeaderGrid(a: HeaderCell[][] | undefined, b: HeaderCell[][] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((line, i) => {
    const other = b[i]!;
    return (
      line.length === other.length &&
      line.every(
        (cell, j) =>
          cell.id === other[j]!.id &&
          (cell.colspan ?? 1) === (other[j]!.colspan ?? 1) &&
          (cell.rowspan ?? 1) === (other[j]!.rowspan ?? 1),
      )
    );
  });
}

/** 화면이 그리는 배치가 같은가 — 열 · 행 · 칸의 병합 · 숨김, 보이는 칸 · 행 · 숨은 그룹 */
export function sameVisibleLayout(a: VisibleCells, b: VisibleCells): boolean {
  return (
    a.canHide === b.canHide &&
    a.columns.length === b.columns.length &&
    a.columns.every(
      (column, i) =>
        column.id === b.columns[i]!.id &&
        column.colspan === b.columns[i]!.colspan &&
        column.isHeaderHidden === b.columns[i]!.isHeaderHidden,
    ) &&
    sameHeaderGrid(a.headerGrid, b.headerGrid) &&
    sameRows(a.rows, b.rows) &&
    sameRows(a.columnRows, b.columnRows) &&
    sameIds(a.visibleCellIds, b.visibleCellIds) &&
    sameIds(a.shownRowIds, b.shownRowIds) &&
    sameIds(a.hiddenDynamicGroupIds, b.hiddenDynamicGroupIds)
  );
}
