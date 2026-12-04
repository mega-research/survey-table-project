import type { ChoiceGroup, HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';
import { recalculateColspansForVisibleColumns } from '@/utils/table-merge-helpers';

import { resolveChoiceGroupMobileView } from './choice-group-mobile-view';
import { readOwnColumnHeaderName } from './scale-header-reading';

/**
 * 「행 단위 그룹 카드」의 보기 그룹 한 섹션을 **원본 표 조각**으로 그리기 위한 투영.
 *
 * 그룹을 켜면(`ChoiceGroup.mobileOriginalLine`) 세로 타일 대신 「행별 원본」과 같은 모양 —
 * 그 그룹이 선 열만 잘라 낸 원본 헤더 + 그 행의 보기 셀 — 을 원본 열 폭 그대로(가로 스크롤)
 * 그린다. 11점 척도처럼 보기가 많은 그룹이 타일 11장으로 길게 늘어지는 것을 막는 옵션이다
 * (기본 꺼짐, 기존 모양 유지). 헤더는 원본 헤더 그리드를 그룹 열로 클리핑한다 — 병합 셀은
 * 걸친 만큼만 남고, 그룹 밖 열만 덮는 셀은 빠진다.
 *
 * 척도 막대(`ChoiceGroup.mobileScaleBar`)를 그릴 수 없는 그룹의 폴백도 이 조각이다.
 *
 * 결과는 `MobileOriginalRowTable` 에 그대로 넘긴다 — 셀 렌더(선택 쓰기·상세기재)는 행별 원본과
 * 같은 호출부 렌더러가 맡는다.
 */

export interface ChoiceGroupOriginalLine {
  columns: TableColumn[];
  row: TableRow;
  headerGrid?: HeaderCell[][] | undefined;
  showColumnHeader: boolean;
}

export interface ProjectChoiceGroupOriginalLineInput {
  group: ChoiceGroup | undefined;
  /** 행의 셀과 인덱스가 맞는 열 — 표시 조건으로 걸러진 뒤의 열이어야 한다 */
  columns: readonly TableColumn[];
  headerGrid?: HeaderCell[][] | undefined;
  hideColumnLabels: boolean;
  row: TableRow;
  /** 그룹에 속한 이 행의 보기 셀(보이는 것만) */
  groupCells: readonly TableCell[];
}

/** 원본 조각으로 그릴 수 없으면 null — 호출부는 종전 세로 타일로 그린다. */
export function projectChoiceGroupOriginalLine(
  input: ProjectChoiceGroupOriginalLineInput,
): ChoiceGroupOriginalLine | null {
  if (resolveChoiceGroupMobileView(input.group) === 'tiles') return null;
  return projectChoiceCellsOriginalLine(input);
}

/**
 * 보기 칸들이 선 열만 잘라 낸 원본 한 줄 — **그룹의 보기 모양을 묻지 않는다.** 그룹의 설정으로 고른 원본 한
 * 줄은 `projectChoiceGroupOriginalLine` 이고, 이쪽은 그룹 없는 섹션이 막대를 못 그렸을 때의 폴백이 쓴다
 * (choice-group-section-view — 그룹이 없어 보기 모양 설정도 없다). 조각을 못 만들면 null.
 */
export function projectChoiceCellsOriginalLine(
  input: Omit<ProjectChoiceGroupOriginalLineInput, 'group'>,
): ChoiceGroupOriginalLine | null {
  const { columns, row, groupCells } = input;
  if (groupCells.length === 0) return null;

  const colIndices = groupCells.map((cell) => row.cells.findIndex((c) => c.id === cell.id));
  if (colIndices.some((index) => index < 0 || !columns[index])) return null;

  return projectOriginalColumnPiece({
    columns,
    headerGrid: input.headerGrid,
    hideColumnLabels: input.hideColumnLabels,
    row,
    columnIds: new Set(colIndices.map((index) => columns[index]!.id)),
  });
}

export interface ProjectOriginalColumnPieceInput {
  /** 행의 셀과 인덱스가 맞는 열 */
  columns: readonly TableColumn[];
  headerGrid?: HeaderCell[][] | undefined;
  hideColumnLabels: boolean;
  row: TableRow;
  /** 조각에 남길 열 */
  columnIds: ReadonlySet<string>;
}

/**
 * 행 하나를 일부 열만 잘라 낸 원본 표 조각 — 헤더는 그 열로 클리핑한다(병합 셀은 걸친 만큼만,
 * 밖의 열만 덮는 셀은 빠진다). 원본 한 줄과 「행별 척도」의 막대 아닌 부분이 쓴다.
 */
export function projectOriginalColumnPiece(
  input: ProjectOriginalColumnPieceInput,
): ChoiceGroupOriginalLine | null {
  const projected = recalculateColspansForVisibleColumns(
    [...input.columns],
    [input.row],
    new Set(input.columnIds),
    input.headerGrid,
  );
  const projectedRow = projected.rows[0];
  if (!projectedRow) return null;

  // 행 병합(rowspan)은 조각 안에서 의미가 없다 — 한 행짜리 표다
  const cells = projectedRow.cells.map((cell) => {
    const next = { ...cell };
    delete next.rowspan;
    return next;
  });
  const headerGrid = (projected.headerGrid ?? []).filter((headerRow) => headerRow.length > 0);
  const hasColumnLabel = projected.columns.some(
    (column) => !column.isHeaderHidden && column.label.trim() !== '',
  );
  const showColumnHeader = headerGrid.length > 0 || (!input.hideColumnLabels && hasColumnLabel);

  return {
    columns: projected.columns,
    row: { ...projectedRow, cells },
    ...(headerGrid.length > 0 ? { headerGrid } : {}),
    showColumnHeader,
  };
}

export interface WideTextInputField {
  cell: TableCell;
  /** 입력칸 위에 둘 글자 — 그 열만 덮는 머리 이름. 머리를 숨긴 조각이거나 이름이 없으면 빈 글자 */
  label: string;
}

/**
 * 넓은 화면의 행 단위 배치에서 원본 표 조각 대신 「라벨 + 넓은 입력칸」으로 풀어 그릴 칸들 — 조각의 칸이
 * **전부 글자 입력칸**일 때만 돌려주고 아니면 null 이다(호출부는 조각 그대로 그린다).
 *
 * 척도 슬라이더 옆의 서술형 칸(「개선 의견」)이 원본 열 폭(200px 안팎)에 갇혀 긴 답이 잘려 보이던 것을
 * 푼다. 형식 있는 입력(숫자·전화번호 등)은 폭이 곧 뜻이라 넓히지 않고, 글자 칸·보기 칸이 섞인 조각도
 * 표의 짜임이 뜻이라 조각으로 둔다.
 */
export function resolveWideTextInputFields(
  piece: ChoiceGroupOriginalLine,
): WideTextInputField[] | null {
  const cells = piece.row.cells.filter((cell) => !cell.isHidden && !cell._isContinuation);
  if (cells.length === 0) return null;
  const allFreeText = cells.every(
    (cell) => cell.type === 'input' && (cell.inputType === undefined || cell.inputType === 'text'),
  );
  if (!allFreeText) return null;
  return cells.map((cell) => {
    const index = piece.row.cells.indexOf(cell);
    const label = piece.showColumnHeader
      ? (readOwnColumnHeaderName({ columns: piece.columns, headerGrid: piece.headerGrid, index }) ??
        '')
      : '';
    return { cell, label };
  });
}
