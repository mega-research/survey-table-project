import {
  applyRepeatBlockCondition,
  deriveOpenRepeatCount,
  hiddenRepeatRowIds,
  isRowRepeatActive,
  repeatStartsCollapsed,
} from '@/lib/question/row-repeat';
import type { HeaderCell, Question, QuestionConditionGroup, TableColumn, TableRow } from '@/types/survey';
import { type BranchEvalCtx, emptyBranchEvalCtx } from '@/utils/branch-eval';
import { evaluateQuestionConditionGroup, shouldDisplayDynamicGroup } from '@/utils/branch-logic';
import { isChoiceTableSource } from '@/utils/choice-source';
import {
  collectProjectedCellIds,
  projectResponseTableLayout,
} from '@/utils/conditional-table-layout';
import { getDynamicRowSelections } from '@/utils/dynamic-row-selection-sidecar';

import {
  deriveOpenColumnStep,
  hiddenStagedColumnIds,
  isStagedColumnsActive,
  stageableColumns,
} from './staged-columns';
import { deriveOpenStagedCount, hiddenStagedRowIds, resolveStagedRows } from './staged-rows';

/**
 * 보이는 칸 — 표의 **지금 답이 될 수 있는 칸** 판정 하나 (CONTEXT.md 「보이는 칸」, 스펙 `.scratch/visible-cells/PRD.md`).
 *
 * 문항 구조 · 그 문항의 응답 · 조건 재료를 받아, 응답자 화면에 그려지는 칸의 집합과 빠진 칸이 **왜** 빠졌는지를 낸다.
 * 안에서 두 걸음이다 — ① 응답에서 닫힌 범위를 파생한다(값 파생 숨김 등록부) ② 구조 · 조건 · 동적 행 선택 · 닫힌
 * 행으로 공용 투영(`projectResponseTableLayout`)을 부르고 닫힌 열의 칸을 뺀다. 가로 병합의 시작 열이 **조건으로** 숨으면
 * 덮여 있던 칸이 승격돼 보이는 칸이 된다(화면과 같다 — 11/23 Q10). 시작 열이 **열 단계로** 닫힌 경우는 승격하지 않는다 —
 * 「+」로 연 빈 단계(화면 상태)가 시작 칸을 되돌려 그 칸을 다시 덮기 때문이다(화면은 닫힌 동안 그 칸을 그리지만 검사하지
 * 않는다 — 막지 않는 쪽의 차이, 스펙 티켓 04 가 화면 쪽에서 정리한다).
 *
 * 읽는 쪽
 * - 차단 검증(`collectVisibleTableCells`): `visibleCellIds` · `rows` 전부 — 구조 숨김과 값 파생 숨김을 함께 뺀 것.
 * - 저장 경계 strip · Raw 마지막 그물 · 화면의 숨는 순간 지우기(`resolveTableCellVisibility`): `structuralHiddenCellIds`
 *   만 — 값에서 파생해 닫힌 칸(계산 칸 값 · 빈 키가 남는다)과 병합에 덮인 칸의 잔존값은 지우지 않는다.
 * - 응답 화면(표 문항 `interactive-table-response`): `screenClosed` 를 넘겨 격자 · 보이는 칸 · 화면 배치용 행을 받는다.
 *   세션으로 연 빈 범위(「+」로 연 빈 행 · 벌 · 열 단계)는 화면만 안다 — 화면이 아직 닫아 둔 범위를 넘기면 판정은 제
 *   파생과의 **교집합만** 닫는다(넓히는 쪽만, 스펙 3절). 차단 검증 · strip 은 넘기지 않는다(화면 상태를 받지 않는다).
 *
 * 받지 않는 것 — 셀 게이팅(「열림」은 `cell-gating`), 수식 · 프리필 잠금 재료, 기기 · 표시 방식, 문항 가시성 · 경로.
 * 조건 재료(`allResponses` · `allQuestions`)가 없으면 조건은 참으로 본다(빌더 편집 미리보기 · 검증 ctx 없음 경로).
 *
 * 남은 갈림 하나 — 고른 동적 행이 **전부 행 조건으로 숨은** 그룹의 소계 행: 화면 · 차단 검증은 보이는 행으로, strip 은
 * 숨은 행으로 본다(지우던 값). strip 결과를 바꾸는 것이라 사용자 결정을 기다리며 지금 결과를 그대로 낸다 —
 * `subtotalCountsConditionHiddenSelections` 주석.
 */

/**
 * 행 · 열을 통째로 거르는 숨김 장치 — 공용 투영이 뺀다. 이름은 장치 시나리오(`tests/helpers/hidden-cell-scenarios`)와
 * 장치 × 검증 표가 쓰는 어휘다. 투영에 장치를 더하면 여기에도 이름을 더할 것(시나리오를 tsc 가 요구한다).
 */
export const STRUCTURAL_CELL_HIDERS = [
  'row-display-condition',
  'column-display-condition',
  'dynamic-row',
  'repeat-block-condition',
] as const;
export type StructuralCellHider = (typeof STRUCTURAL_CELL_HIDERS)[number];

/** 값에서 파생해 닫힌 범위 — 행 · 열째 닫힌다 */
interface ClosedRange {
  rowIds?: ReadonlySet<string>;
  columnIds?: ReadonlySet<string>;
}

type ValueDerivedCellHider = (input: {
  question: Question;
  /** 행 반복 블록 조건을 얹은 구조 행 */
  rows: TableRow[];
  cellValues: Record<string, unknown>;
  isConditionMet: (condition: QuestionConditionGroup) => boolean;
}) => ClosedRange;

/**
 * 값으로 정해지는 숨김 장치 — 응답에서 지금 닫힌 행 · 열을 파생한다. 판정이 여기 있는 장치를 **전부** 빼므로, 장치를
 * 이 등록부에 넣으면 필수 · 범위 · 형식 · 합계 · 칸 수 · 계산 칸 비교 등 모든 차단 검증에서 그 칸이 빠지고 strip 은
 * 건드리지 않는다. 화면에서 숨는 칸을 새로 만들면 필수 판정에만 빼지 말고 여기에 더할 것 — 행 · 열 차례로 열기와
 * 접힌 첫 벌이 필수에서만 빠져 보이지 않는 칸이 「다음」을 막은 일이 세 번 있었다(2026-11-04~06). 키를 더하면 장치
 * 시나리오가 tsc 로 요구된다. 세 장치 모두 「+」로 연 빈 범위를 모른다 — 비어 있어 빼도 잃는 판정이 없다.
 */
export const VALUE_DERIVED_CELL_HIDERS = {
  /** 행 차례로 열기 — `max(처음 보이는 행 수, 값이 있는 마지막 묶음 행)` 뒤의 묶음 행 */
  'staged-rows': ({ question, rows, cellValues }) => {
    const active = resolveStagedRows(rows, question.stagedRowsConfig);
    if (!active) return {};
    return { rowIds: hiddenStagedRowIds(rows, active, deriveOpenStagedCount(rows, active, cellValues)) };
  },
  /** 열 차례로 열기 — 값이 있는 마지막 단계보다 뒤의 열(단계를 걸 수 없는 열은 무시) */
  'staged-columns': ({ question, rows, cellValues }) => {
    const columns = stageableColumns(question.tableColumns ?? [], rows);
    if (!isStagedColumnsActive(columns)) return {};
    return { columnIds: hiddenStagedColumnIds(columns, deriveOpenColumnStep(columns, rows, cellValues)) };
  },
  /**
   * 열지 않은 반복 벌 — 화면은 `max(최소 벌, 값이 든 마지막 벌)` 까지만 그린다. 「처음엔 접어 두기」면 최소가 0 이라
   * 비어 있는 첫 벌도 닫힌다. 펼쳐 둘 조건은 렌더러와 같은 평가기로 보고, 재료가 없으면 접힌 것으로 본다.
   */
  'unopened-repeat-bundles': ({ question, rows, cellValues, isConditionMet }) => {
    if (!isRowRepeatActive(question.rowRepeatConfig)) return {};
    const collapsed = repeatStartsCollapsed(question.rowRepeatConfig, isConditionMet);
    return { rowIds: hiddenRepeatRowIds(rows, deriveOpenRepeatCount(rows, cellValues, collapsed ? 0 : 1)) };
  },
} satisfies Record<string, ValueDerivedCellHider>;
export type ValueDerivedCellHiderKey = keyof typeof VALUE_DERIVED_CELL_HIDERS;

/** 빠진 칸의 갈래 */
export type HiddenCellReason =
  /** 행 · 열 표시 조건, 고르지 않은 동적 행과 그 소계 행, 행 반복 블록 조건 — strip 이 지운다 */
  | 'structural'
  /** 행 · 열 차례로 열기의 닫힌 범위, 열지 않은 벌 — 지우지 않는다 */
  | 'value-derived'
  /** 병합에 덮인 칸 — 지우지 않는다 */
  | 'merge-covered';

export interface VisibleCellsInput {
  question: Question;
  /** 그 문항의 응답 — 표 문항은 칸 값과 `__selectedRowIds` 가 든 객체 */
  response: unknown;
  /** 전체 응답 — 조건 평가와 보기 소스 표의 동적 행 선택(루트 사이드카). 없으면 조건을 참으로 본다 */
  allResponses?: Record<string, unknown> | undefined;
  allQuestions?: Question[] | undefined;
  /** 응답 화면과 같은 조건 재료(명단 값 위에 응답 인용값 · 참조표) — 차단 판정이 조립해 넘긴다 */
  evalCtx?: BranchEvalCtx | undefined;
  /**
   * 응답 화면만 — 화면이 지금 닫아 둔 값 파생 범위(행 · 열 차례로 열기 · 반복 벌, 세션으로 연 것은 빠진 것). 주면
   * 판정은 제 파생과의 교집합만 닫고, 닫힌 열 단계도 조건으로 숨은 열처럼 가로 병합을 다시 투영한다 — 화면이 연
   * 단계를 알기 때문이다(화면 결과 그대로 — 덮여 있던 칸이 시작 열이 닫힌 동안 승격돼 그려진다).
   * 화면은 strip 갈래를 읽지 않아, 주면 `structuralHiddenCellIds` · `hiddenReasons` 는 비어 있다.
   */
  screenClosed?: { rowIds: ReadonlySet<string>; columnIds: ReadonlySet<string> } | undefined;
}

export interface VisibleCells {
  /** 응답자 화면에 그려지는 격자 — 보이는 열 · 행 · 머리글, 다시 계산한 병합 */
  columns: TableColumn[];
  rows: TableRow[];
  headerGrid?: HeaderCell[][] | undefined;
  /** 보이는 칸 id — `rows` 의 덮이지 않은 칸과 같은 집합이다 */
  visibleCellIds: ReadonlySet<string>;
  /** 작성된 칸 중 보이지 않는 칸과 그 갈래 */
  hiddenReasons: ReadonlyMap<string, HiddenCellReason>;
  /** strip 이 지우는 칸 — 구조로 숨은 칸(작성 단계에서 병합에 덮인 칸은 들지 않는다) */
  structuralHiddenCellIds: ReadonlySet<string>;
  /** 숨김이 생길 수 있는 표인가 — 아니면 격자가 구조 그대로다(대다수 표의 빠른 길) */
  canHide: boolean;
  /** 화면 배치용 — 열만 투영한 행(행을 거르기 전). 동적 행을 펼친 자리에 그릴 때 이 행에서 고른다 */
  columnRows: TableRow[];
  /**
   * 화면 배치용 — 행 조건 · 닫힌 범위를 지난 행 id(동적 행 선택은 반영하지 않는다 — 고른 행을 어디에 그릴지는 화면이
   * 정한다). null 이면 거른 행이 없다.
   */
  shownRowIds: ReadonlySet<string> | null;
  /** 켜져 있지만 그룹 표시 조건이 거짓이라 통째로 숨은 동적 그룹 */
  hiddenDynamicGroupIds: ReadonlySet<string>;
}

/** 표로 그리는 문항인가 — 순위형 내장 표는 렌더러가 조건을 읽지 않아 대상 밖이다. */
export function isVisibleCellsQuestion(question: Question): boolean {
  if (question.type === 'table') return true;
  return (
    (question.type === 'radio' || question.type === 'checkbox') && isChoiceTableSource(question)
  );
}

/** 구조로 숨김이 생길 수 있는 표인가 — 행 · 열 표시 조건, 행 반복 블록 조건, 켜진 동적 그룹의 행 */
function canHideStructurally(question: Question): boolean {
  const rows = question.tableRowsData ?? [];
  if (rows.some((row) => row.displayCondition)) return true;
  if ((question.rowRepeatConfig?.displayCondition?.conditions ?? []).length > 0) return true;
  if ((question.tableColumns ?? []).some((column) => column.displayCondition)) return true;
  const enabledGroupIds = new Set(
    (question.dynamicRowConfigs ?? []).filter((c) => c.enabled).map((c) => c.groupId),
  );
  return rows.some((row) => row.dynamicGroupId && enabledGroupIds.has(row.dynamicGroupId));
}

function asCellValues(response: unknown): Record<string, unknown> {
  return response && typeof response === 'object' && !Array.isArray(response)
    ? (response as Record<string, unknown>)
    : {};
}

/** 동적 행 선택 — 표 문항은 표 응답 안 `__selectedRowIds`, 보기 소스 표는 루트 사이드카 */
function readSelectedDynamicRowIds(input: VisibleCellsInput): string[] {
  if (input.question.type !== 'table') {
    return getDynamicRowSelections(input.allResponses ?? {}, input.question.id);
  }
  const ids = asCellValues(input.response)['__selectedRowIds'];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

/** ① 응답에서 닫힌 범위를 파생한다 — 값 파생 숨김은 표 문항만(보기 소스 표 렌더러는 그 설정을 읽지 않는다) */
function deriveClosedRanges(
  input: VisibleCellsInput,
  rows: TableRow[],
): { rowIds: Set<string>; columnIds: Set<string> } {
  const rowIds = new Set<string>();
  const columnIds = new Set<string>();
  if (input.question.type !== 'table') return { rowIds, columnIds };
  const { allResponses, allQuestions, evalCtx } = input;
  // 재료가 없으면 거짓(접힌 채) — 행 · 열 조건이 「참」인 것과 반대지만 화면 · 검증의 종전 규칙 그대로다
  const isConditionMet = (condition: QuestionConditionGroup) =>
    !!allResponses &&
    !!allQuestions &&
    evaluateQuestionConditionGroup(condition, allResponses, allQuestions, evalCtx ?? emptyBranchEvalCtx());
  const cellValues = asCellValues(input.response);
  for (const hider of Object.values(VALUE_DERIVED_CELL_HIDERS) as ValueDerivedCellHider[]) {
    const closed = hider({ question: input.question, rows, cellValues, isConditionMet });
    for (const id of closed.rowIds ?? EMPTY_IDS) rowIds.add(id);
    for (const id of closed.columnIds ?? EMPTY_IDS) columnIds.add(id);
  }
  return { rowIds, columnIds };
}

function projectionBase(input: VisibleCellsInput, rows: TableRow[]) {
  const { question } = input;
  return {
    columns: question.tableColumns ?? [],
    rows,
    ...(question.tableHeaderGrid ? { headerGrid: question.tableHeaderGrid } : {}),
    dynamicRowConfigs: question.dynamicRowConfigs,
    selectedDynamicRowIds: readSelectedDynamicRowIds(input),
    allResponses: input.allResponses,
    allQuestions: input.allQuestions,
    evalCtx: input.evalCtx,
  };
}

/** 구조 숨김만 본 투영의 보이는 칸 · 숨은 칸(작성 단계에서 덮인 칸 제외) — strip 의 지금 결과 */
function resolveStructuralHidden(
  input: VisibleCellsInput,
  rows: TableRow[],
): { visibleCellIds: ReadonlySet<string>; hiddenCellIds: ReadonlySet<string> } {
  const visibleCellIds = collectProjectedCellIds(projectResponseTableLayout(projectionBase(input, rows)).rows);
  const hiddenCellIds = new Set<string>();
  for (const row of rows) {
    for (const cell of row.cells) {
      if (!cell.isHidden && !visibleCellIds.has(cell.id)) hiddenCellIds.add(cell.id);
    }
  }
  return { visibleCellIds, hiddenCellIds };
}

/**
 * strip 이 읽는 갈래만 — 구조로 숨은 칸. 구조로 숨김이 생길 수 없는 표는 칸을 훑지 않고 null(응답이 바뀔 때마다 설문
 * 전체에 도는 화면의 숨는 순간 지우기가 정적인 표에서 비용을 내지 않게). 값 파생 숨김은 보지 않는다.
 */
export function resolveStructuralCellVisibility(
  input: VisibleCellsInput,
): { visibleCellIds: ReadonlySet<string>; hiddenCellIds: ReadonlySet<string> } | null {
  const { question } = input;
  if (!isVisibleCellsQuestion(question) || !canHideStructurally(question)) return null;
  return resolveStructuralHidden(
    input,
    applyRepeatBlockCondition(question.tableRowsData ?? [], question.rowRepeatConfig),
  );
}

/** 그룹 표시 조건이 거짓인 켜진 동적 그룹 — 투영과 같은 규칙(재료가 없으면 보인다) */
function resolveHiddenDynamicGroupIds(input: VisibleCellsInput): ReadonlySet<string> {
  const { allResponses, allQuestions, evalCtx } = input;
  if (!allResponses || !allQuestions) return EMPTY_IDS;
  const hidden = new Set<string>();
  for (const config of input.question.dynamicRowConfigs ?? []) {
    if (
      config.enabled &&
      config.displayCondition &&
      !shouldDisplayDynamicGroup(config, allResponses, allQuestions, evalCtx)
    ) {
      hidden.add(config.groupId);
    }
  }
  return hidden.size > 0 ? hidden : EMPTY_IDS;
}

/** 닫힌 열을 격자에서 뺀다 — 열과 칸의 위치를 맞춰 함께 뺀다(병합 폭은 다시 계산하지 않는다) */
function dropClosedColumns<T extends { columns: TableColumn[]; rows: TableRow[] }>(
  layout: T,
  closedColumnIds: ReadonlySet<string>,
): T {
  if (closedColumnIds.size === 0) return layout;
  const keep = layout.columns.map((column) => !closedColumnIds.has(column.id));
  if (keep.every(Boolean)) return layout;
  return {
    ...layout,
    columns: layout.columns.filter((_, index) => keep[index]),
    rows: layout.rows.map((row) => ({ ...row, cells: row.cells.filter((_, index) => keep[index] !== false) })),
  };
}

/**
 * 표의 보이는 칸. 표로 그리지 않는 문항이면 null.
 *
 * `evalCtx` 는 응답 화면과 같은 것을 넘긴다 — 빠뜨리면 attr · lookup 조건이 조용히 다른 값으로 평가된다(2026-09-08 사고).
 */
export function resolveVisibleCells(input: VisibleCellsInput): VisibleCells | null {
  const { question } = input;
  if (!isVisibleCellsQuestion(question)) return null;
  const columns = question.tableColumns ?? [];
  // 행 반복 블록 표시 조건은 블록 행의 행 조건으로 얹어 같은 판정을 탄다
  const rows = applyRepeatBlockCondition(question.tableRowsData ?? [], question.rowRepeatConfig);
  const derived = deriveClosedRanges(input, rows);
  const { screenClosed } = input;
  const closed = screenClosed
    ? {
        rowIds: new Set([...derived.rowIds].filter((id) => screenClosed.rowIds.has(id))),
        columnIds: new Set([...derived.columnIds].filter((id) => screenClosed.columnIds.has(id))),
      }
    : derived;
  const structural = canHideStructurally(question);
  const authored = rows.flatMap((row) => row.cells);

  if (!structural && closed.rowIds.size === 0 && closed.columnIds.size === 0) {
    const hiddenReasons = new Map<string, HiddenCellReason>();
    if (!input.screenClosed) {
      for (const cell of authored) if (cell.isHidden) hiddenReasons.set(cell.id, 'merge-covered');
    }
    return {
      columns,
      rows,
      ...(question.tableHeaderGrid ? { headerGrid: question.tableHeaderGrid } : {}),
      visibleCellIds: collectProjectedCellIds(rows),
      hiddenReasons,
      structuralHiddenCellIds: EMPTY_IDS,
      canHide: false,
      columnRows: rows,
      shownRowIds: null,
      hiddenDynamicGroupIds: EMPTY_IDS,
    };
  }

  // ② 보이는 격자 — 구조 · 조건 · 동적 행 선택 · 닫힌 행. 소계 행은 각 렌더러의 규칙(표 문항은 행 조건으로 숨은 고른
  // 행도 센다, 보기 소스 표는 세지 않는다 — `choice-table-response` 의 투영).
  const projected = projectResponseTableLayout({
    ...projectionBase(input, rows),
    closedRowIds: closed.rowIds,
    ...(screenClosed ? { closedColumnIds: closed.columnIds } : {}),
    subtotalCountsConditionHiddenSelections: question.type === 'table',
  });
  // 화면 상태를 모르면 닫힌 열 단계는 병합을 다시 투영하지 않고 그 열의 칸만 뺀다 — 응답자가 「+」로 빈 단계를 열면
  // 시작 칸이 돌아와 덮인 칸을 다시 덮는다. 승격 칸을 보이는 칸으로 치면 「+」 뒤 화면에 없는 칸이 「다음」을
  // 막는다(Codex 1차 high). 닫힌 행은 다시 투영해도 된다 — 세로 병합은 시작 칸 자신이 올라와 「+」 전후로 그대로 보인다.
  const layout = screenClosed ? projected : dropClosedColumns(projected, closed.columnIds);
  const visibleCellIds = collectProjectedCellIds(layout.rows);

  // strip 이 지우는 칸 — 닫힌 범위 없이 구조만 본 투영(지금 strip 결과 그대로 · 소계 행은 위 머리 주석의 갈림).
  // 화면은 이 갈래를 읽지 않는다 — 칸 하나 입력마다 도는 화면 호출에서는 두 번째 투영을 건너뛴다.
  const structuralHiddenCellIds =
    structural && !screenClosed ? resolveStructuralHidden(input, rows).hiddenCellIds : EMPTY_IDS;

  const closedCellIds = new Set<string>();
  const closedColumnIndexes = new Set(
    columns.flatMap((column, index) => (closed.columnIds.has(column.id) ? [index] : [])),
  );
  for (const row of screenClosed ? [] : rows) {
    row.cells.forEach((cell, index) => {
      if (closed.rowIds.has(row.id) || closedColumnIndexes.has(index)) closedCellIds.add(cell.id);
    });
  }
  const hiddenReasons = new Map<string, HiddenCellReason>();
  for (const cell of screenClosed ? [] : authored) {
    if (visibleCellIds.has(cell.id)) continue;
    hiddenReasons.set(
      cell.id,
      structuralHiddenCellIds.has(cell.id)
        ? 'structural'
        : closedCellIds.has(cell.id)
          ? 'value-derived'
          : 'merge-covered',
    );
  }

  return {
    columns: layout.columns,
    rows: layout.rows,
    ...(layout.headerGrid ? { headerGrid: layout.headerGrid } : {}),
    visibleCellIds,
    hiddenReasons,
    structuralHiddenCellIds,
    canHide: true,
    columnRows: projected.columnRows,
    shownRowIds: new Set(projected.conditionalRows.map((row) => row.id)),
    hiddenDynamicGroupIds: resolveHiddenDynamicGroupIds(input),
  };
}
