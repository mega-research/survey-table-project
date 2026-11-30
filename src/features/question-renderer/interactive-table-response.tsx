'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef } from 'react';

import { ChevronDown, ChevronRight, FileText, ListChecks, Minus, Plus } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useBranchEvalCtx } from '@/features/question-renderer/contact-attrs-context';
import { useDynamicRows } from '@/features/question-renderer/hooks/use-dynamic-rows';
import { useElementWidth } from '@/features/question-renderer/hooks/use-element-width';
import { useFitTableToWidth } from '@/features/question-renderer/hooks/use-fit-table-to-width';
import { useStagedColumns } from '@/features/question-renderer/hooks/use-staged-columns';
import { stagedColumnRevealScrollLeft } from '@/features/question-renderer/utils/staged-columns';
import { useHorizontalScrollIndicators } from '@/features/question-renderer/hooks/use-horizontal-scroll-indicators';
import { usePageStickyThreshold } from '@/features/question-renderer/hooks/use-page-sticky-threshold';
import { useScrollLeftSync } from '@/features/question-renderer/hooks/use-scroll-left-sync';
import { useTablePerf } from '@/features/question-renderer/hooks/use-table-perf';
import { useResponseSources } from '@/features/question-renderer/response-sources';
import { scrollToIssue } from '@/features/question-renderer/scroll-to-issue';
import { useInlineSurveyLocale } from '@/features/question-renderer/survey-locale-context';
import {
  DEFAULT_TABLE_ANSWERABLE_CELL_TYPES,
  decideDrilldown,
} from '@/features/question-renderer/utils/classify-table';
import { distinctGroupOf } from '@/features/question-renderer/utils/distinct-select-group';
import { hasImpliedSelection } from '@/features/question-renderer/utils/implied-selection';
import { expandHeaderGrid } from '@/features/question-renderer/utils/expand-header-grid';
import {
  findColumnRevealHostId,
  resolveHeaderInputCells,
} from '@/features/question-renderer/utils/header-input-cells';
import { buildItemCards } from '@/features/question-renderer/utils/item-cards';
import {
  useAnswerQuotes,
  useContactAttrs,
} from '@/features/question-renderer/contact-attrs-context';
import { buildMobileRowWiseOriginalModel } from '@/features/question-renderer/utils/mobile-row-wise-original';
import { substituteTokens } from '@/lib/survey/substitute-tokens';
import {
  HEADER_ROW_MIN_HEIGHT,
  STICKY_BODY_Z,
  STICKY_MAX_VIEWPORT_RATIO,
  type StickyLeftInfo,
  computeStickyLeftColumns,
  getAlignmentClasses,
  getCellBorderClasses,
  getHeaderRightBorderClass,
  getGridCellAria,
  getHeaderCellStickyStyle,
  fitTableMarker,
  resolveTableGridSizing,
} from '@/features/question-renderer/utils/table-grid-utils';
import {
  buildRadioGroupBuckets,
  resolveRadioGroupProps,
} from '@/features/question-renderer/utils/table-radio-groups';
import {
  SoftWarningNotice,
  ValidationIssueBanner,
} from '@/features/question-renderer/validation-issue-banner';
import { useMobileView } from '@/hooks/use-media-query';
import {
  applyRepeatBlockCondition,
  isRepeatBlockHidden,
  repeatStartsCollapsed,
} from '@/lib/question/row-repeat';
import { collectTableCells } from '@/lib/survey/cell-gating';
import { cn } from '@/lib/utils';
import { resolveMobilePieceColumnsPerView } from '@/types/mobile-table-display';
import {
  ChoiceGroup,
  DynamicRowGroupConfig,
  HeaderCell,
  MobileTableDisplayMode,
  Question,
  QuestionConditionGroup,
  RowRepeatConfig,
  StagedRowsConfig,
  TableCell,
  TableColumn,
  TableRow,
} from '@/types/survey';
import {
  evaluateQuestionConditionGroup,
  shouldDisplayColumn,
  shouldDisplayDynamicGroup,
  shouldDisplayRow,
} from '@/utils/branch-logic';
import { getCellBackgroundStyle, getCellTextClassName, getCellTextStyle } from '@/utils/cell-style';
import { systemText } from '@/utils/system-strings';
import {
  type CellOutlineEdges,
  buildChoiceGroupOutline,
  outlineBoxShadow,
} from './utils/choice-group-outline';
import {
  clampMobileDrilldownOmitLeadingColumns,
  isRowWiseMobileTableDisplayMode,
  resolveMobileTableDisplayMode,
} from '@/utils/mobile-table-display-mode';
import {
  recalculateColspansForVisibleColumns,
  recalculateRowspansForVisibleRows,
} from '@/utils/table-merge-helpers';

import { InteractiveCell } from './cells';
import { ChoiceOptCell } from './cells/choice-opt-cell';
import { ChoiceGroupsProvider } from './cells/choice-groups-context';
import { TableChoiceGroupScaleBar } from './choice-group-scale-bar';
import { GatingTableCellsProvider } from './cells/gating-table-cells-context';
import { OptionTextBelowTableHost } from './cells/option-text-placement-context';
import { DynamicRowSelectorModal } from './dynamic-row-selector-modal';
import { TableImageEnlargeProvider } from './table-image-enlarge';
import { MobileRowGroupCards } from './mobile-row-group-cards';
import { MobileRowWiseOriginalSheet, RowTileSection } from './mobile-row-wise-original-sheet';
import {
  type RowSliderLayout,
  projectRowWiseSliderLayouts,
  resolveUngroupedSelectionType,
} from './utils/row-scale-bars';
import { MobileTableDrilldown } from './mobile-table-drilldown';
import { MobileColumnAxisCards } from './mobile-column-axis-cards';
import { MobileItemCards } from './mobile-item-cards';
import { MobileTableStepper } from './mobile-table-stepper';
import { HEADER_SCROLL_CLASS, TableScrollControls, getScrollBehavior } from './table-scroll-controls';
import { OptionTextBelowTable } from './option-text-below-table';
import { StagedRowsButtons } from './staged-rows-buttons';
import { TableChoiceGroupScaleSlider } from './table-choice-group-scale-slider';
import { tableSliderRowTitleIdOf } from './scale-slider-merged-cell';
import { SCALE_SLIDER_HEADER_TINT_CLASS } from './scale-slider-style';
import type { ScaleSliderSide } from './utils/scale-slider';
import { resolveHeaderScaleSides } from './utils/scale-slider-header-sides';
import {
  isSliderMergeInvalid,
  renderTableSliderTrackCell,
} from './table-choice-group-scale-slider-in-table';
import { type RowSliderMergePlan, planTableSliderMerges } from './utils/scale-slider-row-merge';
import {
  resolveRenderedTableDisplayWithSliderShape,
  tableHasScaleSliderRow,
} from './utils/scale-slider-table-layout';
import { VirtualizedTableGrid } from './virtualized-table-grid';

const VIRTUALIZATION_THRESHOLD = 100;

/** 응답을 받지 않는 셀 유형 */
const DISPLAY_ONLY_CELL_TYPES = new Set<TableCell['type']>(['text', 'image', 'video']);

/** 응답 칸 없이도 표시 셀(「바로 표시」·「접기」)을 카드로 그리는 표시 방식 — 행 카드 스테퍼로 가는 것들 */
const MODES_DRAWING_DISPLAY_CELLS = new Set<MobileTableDisplayMode>([
  'auto',
  'row-cards',
  'row-group-cards',
]);

/**
 * 응답 칸이 하나도 없는 표를 모바일에서 원본 표로 바꿔 그려야 하는가 — 고른 표시 방식이 아무것도 그리지
 * 못할 때만 참이다. 축 카드와 행별 원본·척도는 응답 칸이 있어야 카드를 세우고, 선택 행 원본 보기는
 * 값 없는 「0 / 0개」 목차만 남는다. 항목 카드는 라벨 뒤 「바로 표시」 글자를 표시 전용 카드로 세우고,
 * 행 카드 계열은 모바일 표시를 지정한 글자 셀이 있으면 그것을 그린다.
 */
function displayOnlyTableNeedsOriginal(rows: TableRow[], mode: MobileTableDisplayMode): boolean {
  if (mode === 'original') return false;
  const displayOnly = rows.every((row) =>
    row.cells.every((cell) => DISPLAY_ONLY_CELL_TYPES.has(cell.type)),
  );
  if (!displayOnly) return false;
  if (mode === 'item-cards') return buildItemCards(rows).length === 0;
  if (!MODES_DRAWING_DISPLAY_CELLS.has(mode)) return true;
  return !rows.some((row) =>
    row.cells.some(
      (cell) =>
        !cell.isHidden && (cell.mobileDisplay === 'inline' || cell.mobileDisplay === 'collapsed'),
    ),
  );
}

// text-base: 헤더는 척도 라벨 등 응답 판단 정보가 실리므로 16px 고정 (TablePreview 와 동일)
const HEADER_CELL_BASE_CLASS =
  'flex min-w-0 items-center justify-center border-r border-b border-gray-400 bg-gray-50 px-3 py-2 text-center text-base font-semibold whitespace-pre-wrap text-gray-800 [overflow-wrap:anywhere]';

// ── 행 반복 버튼 (표 아래) ──

interface RowRepeatControlsProps {
  addLabel: string;
  canAdd: boolean;
  canRemove: boolean;
  maxCount: number;
  onAdd: () => void;
  onRemove: () => void;
}

/**
 * 응답자가 벌을 늘리고 접는 버튼. 구조에는 이미 maxCount 벌이 펼쳐져 있고
 * 여기서 바뀌는 것은 "몇 벌을 보일까"뿐이다.
 */
const RowRepeatControls = React.memo(function RowRepeatControls({
  addLabel,
  canAdd,
  canRemove,
  maxCount,
  onAdd,
  onRemove,
}: RowRepeatControlsProps) {
  const locale = useInlineSurveyLocale();
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onAdd}
        disabled={!canAdd}
        className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Plus className="h-4 w-4" />
        {addLabel}
      </button>
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="inline-flex items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50"
        >
          <Minus className="h-4 w-4" />
          {systemText('table.removeLastRow', locale)}
        </button>
      )}
      {!canAdd && (
        <span className="text-xs text-gray-500">
          {systemText('table.maxRowsReached', locale, { max: maxCount })}
        </span>
      )}
    </div>
  );
});

// ── 행 차례로 열기 버튼 줄 (표 안, 묶음 바로 아래) ──

interface StagedRowsControlRowProps {
  addLabel: string;
  canAdd: boolean;
  canRemove: boolean;
  openCount: number;
  maxCount: number;
  onAdd: () => void;
  onRemove: () => void;
  gridRow: number;
  /** 버튼 줄이 시작하는 열 — 앞 열은 묶음을 가로지르는 세로 병합 칸이 덮는다 */
  columnStart: number;
}

/**
 * 묶음 바로 아래에 서는 `+`/`−` 줄. 저작된 행을 가릴 뿐이라 여기서 바뀌는 것은
 * "몇 행을 보일까"와, 닫을 때 그 행의 값을 비우는 것뿐이다.
 */
const StagedRowsControlRow = React.memo(function StagedRowsControlRow({
  addLabel,
  canAdd,
  canRemove,
  openCount,
  maxCount,
  onAdd,
  onRemove,
  gridRow,
  columnStart,
}: StagedRowsControlRowProps) {
  const locale = useInlineSurveyLocale();
  return (
    <div
      role="group"
      aria-label={systemText('table.rowControls', locale)}
      className="border-r border-b border-gray-400 bg-white"
      style={{ gridColumn: `${columnStart} / -1`, gridRow }}
    >
      <StagedRowsButtons
        addLabel={addLabel}
        canAdd={canAdd}
        canRemove={canRemove}
        openCount={openCount}
        maxCount={maxCount}
        onAdd={onAdd}
        onRemove={onRemove}
        className={cn('px-3 py-2', columnStart === 1 && 'sticky left-0 w-fit')}
      />
    </div>
  );
});

// ── 셀렉터 행 (동적 행 선택 버튼) ──

interface SelectorRowProps {
  groupId: string;
  label?: string | undefined;
  buttonAlign?: 'left' | 'center' | 'right' | undefined;
  selectedCount: number;
  onSelect: (groupId: string) => void;
  gridRow?: number | undefined;
  isExpanded: boolean;
  onToggleExpand: (groupId: string) => void;
}

const SelectorRow = React.memo(function SelectorRow({
  groupId,
  label,
  selectedCount,
  onSelect,
  gridRow,
  isExpanded,
  onToggleExpand,
}: SelectorRowProps) {
  const locale = useInlineSurveyLocale();
  // buttonAlign은 가로 스크롤에서 항상 보이도록 좌측 sticky로 통일한다.
  return (
    <div
      className="border-r border-b border-gray-400 bg-white"
      style={{ gridColumn: '1 / -1', gridRow }}
    >
      <div className="sticky left-0 flex w-fit items-center gap-2 py-2 pr-3 pl-3">
        {/* 펼침/접힘 chevron — 선택된 행이 있을 때만 토글 */}
        {selectedCount > 0 && (
          <button
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(groupId);
            }}
            aria-label={systemText(isExpanded ? 'table.collapse' : 'table.expand', locale)}
          >
            <ChevronDown
              className={cn('h-4 w-4 transition-transform', isExpanded ? '' : '-rotate-90')}
            />
          </button>
        )}

        {/* 그룹 바 본체 — 클릭 시 모달 열기 */}
        <button
          className="flex flex-1 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-gray-100"
          onClick={() => onSelect(groupId)}
        >
          <ListChecks className="h-3.5 w-3.5 shrink-0 text-gray-500" />
          <span className="text-sm font-medium text-gray-700">
            {label || systemText('table.selectItems', locale)}
          </span>
          {selectedCount > 0 && (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-gray-200 px-1.5 text-xs font-semibold text-gray-700">
              {selectedCount}
            </span>
          )}
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-400" />
        </button>
      </div>
    </div>
  );
});

// ── 헤더 셀 렌더링 (다단계 + 단일 폴백) ──

interface HeaderCellsProps {
  visibleHeaderGrid?: HeaderCell[][] | undefined;
  visibleColumns: TableColumn[];
  hideColumnLabels: boolean;
  /** sticky 비활성화 시 undefined (헬퍼도 전원 OFF) */
  stickyInfo?: StickyLeftInfo | undefined;
  /** 머리글 입력칸 — 머리글 칸 id → 그 자리에 그릴 본문 칸 (`header-input-cells`) */
  headerInputCells?: ReadonlyMap<string, TableCell> | undefined;
  renderHeaderInput?: ((cell: TableCell) => React.ReactNode) | undefined;
  errorCellIds?: Set<string> | undefined;
  /** 열 차례로 열기 버튼을 둘 머리글 칸 id 와 그 버튼 */
  columnRevealHostId?: string | null | undefined;
  columnRevealControls?: React.ReactNode;
  /**
   * 표 안 슬라이더의 머리글 쪽 색 — 머리글 칸 id(다단 머리글이 없으면 열 id) → 쪽. 판정은
   * utils/scale-slider-header-sides 하나이고 여기서는 그 결과만 입힌다: 쪽이 정해진 칸은 기본 바탕 대신 쪽의
   * 바탕(클래스 병합이 기본 바탕을 덮는다)과 표식(`data-scale-side`)을 단다. 저작 배경색이 있는 칸은 판정이
   * 싣지 않는다. 표 안 트랙이 서지 않은 표는 빈 맵이라 머리글이 종전과 같다.
   */
  scaleSides?: ReadonlyMap<string, ScaleSliderSide> | undefined;
}

function HeaderCells({
  visibleHeaderGrid,
  visibleColumns,
  hideColumnLabels,
  stickyInfo,
  headerInputCells,
  renderHeaderInput,
  errorCellIds,
  columnRevealHostId,
  columnRevealControls,
  scaleSides,
}: HeaderCellsProps): React.ReactNode {
  if (hideColumnLabels) return null;

  const minHeight = stickyInfo ? HEADER_ROW_MIN_HEIGHT : undefined;

  // 다단계 헤더 — expandHeaderGrid로 occupied 점유 추적
  if (visibleHeaderGrid && visibleHeaderGrid.length > 0) {
    return expandHeaderGrid(visibleHeaderGrid).map(
      ({ cell, startCol, colSpan, rowSpan, gridColumn, gridRow }) => {
        const scaleSide = scaleSides?.get(cell.id);
        const scaleSideClass = scaleSide && SCALE_SLIDER_HEADER_TINT_CLASS[scaleSide];
        // 쪽 색이 정해진 칸은 저작 배경색을 입히지 않는다 — 쪽 색이 이긴다(scale-slider-header-sides)
        const style: React.CSSProperties = {
          gridRow,
          gridColumn,
          minHeight,
          ...getHeaderCellStickyStyle(startCol, colSpan, stickyInfo),
          ...(scaleSide ? undefined : getCellBackgroundStyle(cell)),
          ...getCellTextStyle(cell),
        };

        const rightBorderClass = getHeaderRightBorderClass(
          cell,
          startCol + colSpan - 1,
          visibleColumns.length,
        );

        // 머리글 입력칸 — 본문 칸을 이 자리에 그린다. data-cell-id 로 오류 「위치로 이동」·링이 본문 칸과 같다.
        const inputCell = headerInputCells?.get(cell.id);
        if (inputCell && renderHeaderInput) {
          return (
            <div
              key={cell.id}
              className={cn(
                HEADER_CELL_BASE_CLASS,
                'px-2',
                rightBorderClass,
                errorCellIds?.has(inputCell.id) && 'ring-2 ring-red-300 ring-inset',
                scaleSideClass,
              )}
              style={style}
              data-cell-id={inputCell.id}
              data-scale-side={scaleSide}
              {...getGridCellAria('columnheader', colSpan, rowSpan)}
            >
              <div className="w-full text-left text-sm font-normal">{renderHeaderInput(inputCell)}</div>
            </div>
          );
        }

        if (columnRevealControls && cell.id === columnRevealHostId) {
          return (
            <div
              key={cell.id}
              className={cn(
                HEADER_CELL_BASE_CLASS,
                getCellTextClassName(cell),
                'gap-2',
                rightBorderClass,
                scaleSideClass,
              )}
              style={style}
              data-scale-side={scaleSide}
              {...getGridCellAria('columnheader', colSpan, rowSpan)}
            >
              <span className="min-w-0 flex-1">{cell.label}</span>
              <div className="shrink-0 text-sm font-normal">{columnRevealControls}</div>
            </div>
          );
        }

        return (
          <div
            key={cell.id}
            className={cn(
              HEADER_CELL_BASE_CLASS,
              getCellTextClassName(cell),
              rightBorderClass,
              scaleSideClass,
            )}
            style={style}
            data-scale-side={scaleSide}
            {...getGridCellAria('columnheader', colSpan, rowSpan)}
          >
            {cell.label || <span className="text-sm text-gray-400 italic" />}
          </div>
        );
      },
    );
  }

  // 단일 행 헤더 (폴백) — 명시적 grid-column으로 column 위치 보장
  return visibleColumns.map((column, colIdx) => {
    const startCol = colIdx + 1;
    const cs = column.colspan || 1;

    if (column.isHeaderHidden) {
      // 헤더 grid 배경이 bg-gray-50 연속이므로 빈 셀 불필요.
      // 좌측 sticky 영역만 sticky-left 유지를 위해 빈 셀 배치.
      const stickyStyle = getHeaderCellStickyStyle(startCol, cs, stickyInfo);
      if (!stickyStyle) return null;
      return (
        <div
          key={column.id}
          aria-hidden="true"
          className="border-r border-b border-gray-400 bg-gray-50"
          style={{
            gridRow: 1,
            gridColumn: cs > 1 ? `${startCol} / span ${cs}` : startCol,
            minHeight,
            ...stickyStyle,
          }}
        />
      );
    }

    const scaleSide = scaleSides?.get(column.id);
    const style: React.CSSProperties = {
      gridColumn: cs > 1 ? `${startCol} / span ${cs}` : startCol,
      minHeight,
      ...getHeaderCellStickyStyle(startCol, cs, stickyInfo),
      ...(scaleSide ? undefined : getCellBackgroundStyle(column)),
      ...getCellTextStyle(column),
    };

    return (
      <div
        key={column.id}
        className={cn(
          HEADER_CELL_BASE_CLASS,
          getCellTextClassName(column),
          getHeaderRightBorderClass(column, startCol + cs - 1, visibleColumns.length),
          scaleSide && SCALE_SLIDER_HEADER_TINT_CLASS[scaleSide],
        )}
        style={style}
        data-scale-side={scaleSide}
        {...getGridCellAria('columnheader', cs)}
      >
        {column.label || <span className="text-sm text-gray-400 italic" />}
      </div>
    );
  });
}

// ── 공통: 행의 셀들을 CSS Grid 셀로 렌더 ──

interface RenderRowCellsProps {
  row: TableRow;
  gridRow: number | undefined;
  questionId: string;
  value?: Record<string, unknown> | undefined;
  onChange?: ((v: Record<string, unknown>) => void) | undefined;
  stickyInfo?: StickyLeftInfo | undefined;
  errorCellIds?: Set<string> | undefined;
  /** 미충족 필수 보기 그룹의 덩어리 외곽선 — 이 셀들은 칸 링 대신 변 표시선을 그린다 */
  cellOutlineEdges?: ReadonlyMap<string, CellOutlineEdges> | undefined;
  applyCellBackground: boolean;
  /**
   * 표 안 슬라이더 — 이 행의 병합 계획(utils/scale-slider-row-merge). 있으면 슬라이더 묶음의 칸들을 병합 칸
   * 하나(표 안 트랙)로 그린다. 없으면 행 전체가 원본 칸이다
   */
  sliderMergePlan?: RowSliderMergePlan | undefined;
  /** 행 제목 칸에 다는 id 의 범위 — 표 안 트랙의 낭독 이름이 그 칸을 가리킨다 */
  sliderTitleIdScope: string;
  /** 머리글이 화면에 그려지는가 — 거짓이면(열 라벨 숨김) 표 안 트랙이 머리에서 온 글자도 적는다 */
  sliderHeaderShown: boolean;
}

function renderRowCells({
  row,
  gridRow,
  questionId,
  value,
  onChange,
  stickyInfo,
  errorCellIds,
  cellOutlineEdges,
  applyCellBackground,
  sliderMergePlan,
  sliderTitleIdScope,
  sliderHeaderShown,
}: RenderRowCellsProps) {
  const stickyCount = stickyInfo?.stickyColCount ?? 0;

  // Phase 5-D: 같은 행 + 같은 radioGroupName 셀들 묶음 분석.
  // 같은 그룹 셀 ≥ 2개일 때만 활성 (단일 셀 그룹은 묶을 의미 없음).
  // 같은 열에 걸친 그룹(다른 행끼리 묶음)은 이번 단계 범위 외 — 백엔드 P1 정책이 다중체크를 처리.
  const radioGroupBuckets = buildRadioGroupBuckets(row);

  return row.cells.map((cell, cellIndex) => {
    if (cell.isHidden) return null;
    // 표 안 슬라이더 — 슬라이더 묶음의 첫 칸 자리에 병합 칸(표 안 트랙)을 그리고 묶음의 나머지 칸은 건너뛴다.
    // 가상화 본문(virtualized-table-grid)도 같은 함수를 탄다. 묶음 밖의 칸(undefined)은 아래 원본 칸이다.
    // 병합 칸에는 고정 · 저작 배경색 · 오류 링 · 보기 그룹 외곽선을 주지 않는다(scale-slider-merged-cell).
    const sliderTrack = renderTableSliderTrackCell({
      plan: sliderMergePlan,
      cell,
      rowId: row.id,
      gridRow,
      questionId,
      value,
      onChange,
      isInvalid: (merge) => isSliderMergeInvalid(merge, errorCellIds),
      titleIdScope: sliderTitleIdScope,
      headerShown: sliderHeaderShown,
    });
    if (sliderTrack !== undefined) return sliderTrack;
    const col = cellIndex + 1;
    const rs = cell.rowspan || 1;
    const cs = cell.colspan || 1;
    const isSticky = cellIndex < stickyCount;
    const isLastSticky = isSticky && cellIndex === stickyCount - 1;

    // 격자에서 덮는 줄 수 — 표 안에 끼운 버튼 줄을 가로지르는 병합 칸은 그 줄까지 덮는다.
    const gridSpan = rs + (cell._gridRowSpanExtra ?? 0);
    const style: React.CSSProperties = {
      gridRow: gridSpan > 1 ? `${gridRow} / span ${gridSpan}` : gridRow,
      gridColumn: cs > 1 ? `${col} / span ${cs}` : col,
    };
    if (isSticky && stickyInfo) {
      style.position = 'sticky';
      style.left = stickyInfo.leftOffsets[cellIndex];
      style.zIndex = STICKY_BODY_Z;
      if (isLastSticky) {
        style.boxShadow = '2px 0 4px rgba(0,0,0,0.06)';
      }
    }
    if (applyCellBackground) {
      Object.assign(style, getCellBackgroundStyle(cell), getCellTextStyle(cell));
    }
    // 보기 그룹 외곽선 — 칸마다 링을 두르면 다섯 칸짜리 척도가 다섯 상자로 보여 "하나만
    // 고르면 되는 자리"가 읽히지 않는다. 덩어리 바깥 변만 inset 그림자로 낸다(레이아웃 무변경).
    const outline = outlineBoxShadow(cellOutlineEdges?.get(cell.id));
    if (outline) {
      style.boxShadow = style.boxShadow ? `${style.boxShadow}, ${outline}` : outline;
    }

    return (
      <div
        key={cell.id}
        // 표 안 트랙이 선 행의 제목 칸 — 그 트랙의 낭독 이름이 이 요소를 가리킨다(그 밖의 칸에는 달지 않는다)
        id={tableSliderRowTitleIdOf(sliderMergePlan, cell, sliderTitleIdScope)}
        className={cn(
          'min-w-0 p-2 [overflow-wrap:anywhere] transition-colors duration-200',
          getCellBorderClasses(cell),
          // 행 완료 초록 배경은 제거 (2026-08-06 피드백 — 입력 중 배경 변화가 거슬림).
          // sticky 셀은 뒤가 비치면 안 되므로 불투명 배경은 유지한다.
          'bg-white',
          getAlignmentClasses(cell.horizontalAlign, cell.verticalAlign),
          errorCellIds?.has(cell.id) && !outline && 'ring-2 ring-red-300 ring-inset',
        )}
        style={style}
        data-row-id={row.id}
        data-cell-id={cell.id}
        data-grid-cell
        {...getGridCellAria('gridcell', cs, rs)}
      >
        <InteractiveCell
          cell={cell}
          questionId={questionId}
          value={value}
          onChange={onChange}
          rowCells={row.cells}
          {...resolveRadioGroupProps(cell, row.id, radioGroupBuckets)}
        />
      </div>
    );
  });
}

// ── 메인 컴포넌트 ──

interface InteractiveTableResponseProps {
  questionId: string;
  tableTitle?: string | undefined;
  columns?: TableColumn[] | undefined;
  rows?: TableRow[] | undefined;
  tableHeaderGrid?: HeaderCell[][] | undefined;
  value?: Record<string, unknown> | undefined;
  onChange?: (value: Record<string, unknown>) => void;
  className?: string | undefined;
  allResponses?: Record<string, unknown> | undefined;
  allQuestions?: Question[] | undefined;
  /** 열·행·동적 그룹 displayCondition 평가를 건너뛰고 전부 표시 (빌더 편집 미리보기용) */
  ignoreDisplayConditions?: boolean | undefined;
  dynamicRowConfigs?: DynamicRowGroupConfig[] | undefined;
  /** 행 반복 설정 — 구조에 펼쳐진 벌 중 지금 보일 벌을 정한다 (없으면 전부 그린다) */
  rowRepeatConfig?: RowRepeatConfig | null | undefined;
  /** 행 차례로 열기 설정 — 저작된 행 묶음 중 지금 보일 행을 정한다 (없으면 전부 그린다) */
  stagedRowsConfig?: StagedRowsConfig | null | undefined;
  hideColumnLabels?: boolean | undefined;
  /** 좌측 고정 열 개수. null/undefined = 자동 판정, 0 = 고정 안 함, 1 이상 = 명시 지정 */
  stickyColumnCount?: number | null | undefined;
  /** 화면 폭에 맞춰 표 줄이기 — 모바일 모드가 아닐 때 열 폭을 비율로 줄인다 (켜면 좌측 고정 열 없음) */
  fitTableToWidth?: boolean | undefined;
  /** 모바일에서도 카드/스테퍼 전환 없이 원본 표(가로 스크롤)로 렌더 */
  mobileOriginalTable?: boolean | undefined;
  mobileTableDisplayMode?: MobileTableDisplayMode | undefined;
  mobileDrilldownOmitLeadingColumns?: number | undefined;
  mobileDrilldownRepeatHeaderStartRow?: number | null | undefined;
  mobileDrilldownRepeatHeaderEndRow?: number | null | undefined;
  /** 조각 좌우 반전 — 좁은 화면의 원본 표 조각에서 열을 작성 순서의 반대로 그린다 */
  mobileDrilldownReverseColumns?: boolean | undefined;
  /** 조각 한 화면 칸 수 — 좁은 화면의 원본 표 조각에서 자리 폭을 이 수로 나눠 칸 폭을 정한다 */
  mobileDrilldownColumnsPerView?: number | null | undefined;
  /** 「항목 단위 카드」 블록 시작 열(1부터, 작성 열 순서). 비면 블록 없이 행 순서 */
  mobileItemCardBlockColumns?: number[] | null | undefined;
  /**
   * 표 안 슬라이더 — 척도 슬라이더로 그려지는 행이 있는 표를 넓은 화면에서 행 단위 배치로 바꾸지 않고 원본 표
   * 그대로 둔다(문항 설정, 기본 꺼짐). 좁은 화면은 배치가 꺼진 표와 같고 슬라이더가 서던 자리에 척도 막대를
   * 그린다. 읽는 자리는 표 배치 판정 하나다(scale-slider-table-layout) — 호스트는 그 판정이 낸 배치와 슬라이더
   * 묶음의 모양만 읽어 격자(표 안 트랙) · 행 배치 투영 · 그룹 카드(슬라이더 묶음을 막대로)에 넘긴다.
   */
  scaleSliderInTable?: boolean | undefined;
  /** 헤더·좌측 열 sticky 동작 활성화. 기본 true. 빌더 프리뷰 등에서 끌 수 있음 */
  enableSticky?: boolean | undefined;
  /**
   * 보기 그룹 표의 그룹 정의 — 있으면 choice_opt 셀이 radio/checkbox 컨트롤로 그려지고 선택이
   * 표 응답 안 `__choiceGroups` 에 쓰인다. 없으면 보기 셀은 글자로만 보인다.
   */
  choiceGroups?: ChoiceGroup[] | undefined;
  /** 차단형 검증 위반 셀 (빨간 ring 하이라이트) */
  errorCellIds?: Set<string> | undefined;
  /** 차단형 검증 에러 메시지 (테이블 아래 에러 박스) */
  /** 차단형 검증 오류 배너 항목 — cellIds 가 있으면 "위치로 이동" 버튼을 단다 */
  errorItems?:
    | {
        message: string;
        labelPrefix?: string | undefined;
        rowId?: string | undefined;
        cellIds?: string[] | undefined;
        detailTargetIds?: string[] | undefined;
      }[]
    | undefined;
  /** 경고만 하는 표 제약의 안내 문구 — 막지 않는다(survey-response `collectTableSoftWarnings`) */
  softWarnings?: readonly string[] | undefined;
}

/**
 * 같은 render tick 안에 여러 cell 이 동시에 onChange 를 호출할 때 (예: emptyDefault prefill)
 * 부모 prop 의 batch 지연으로 stale 한 객체가 덮어쓰는 race 를 방지하기 위해
 * 누적 ref 에서 매번 머지해 부모에 전달한다. 주입 원본이 없는 controlled 렌더 전용 —
 * 원본이 있으면 병합 base 를 원본이 쥐고 있어 누적이 필요 없다.
 *
 * 별도 훅으로 분리한 이유: ref 를 읽는 콜백을 컴포넌트 본문에 두면 react-hooks/refs 가
 * 이를 참조하는 렌더 함수(renderTableView 등) 호출 전체를 "렌더 중 ref 접근"으로
 * 오염 전파해 React Compiler 최적화가 통째로 빠진다. 훅 경계 밖에서는 불투명한
 * 콜백이라 전파가 끊긴다.
 */
function useMergedResponseChange(
  value: Record<string, unknown> | undefined,
  onChange: ((v: Record<string, unknown>) => void) | undefined,
) {
  const { questionResponses: source } = useResponseSources();
  const accumulatedResponseRef = useRef<Record<string, unknown>>(value ?? {});
  useEffect(() => {
    if (!source) accumulatedResponseRef.current = value ?? {};
  }, [value, source]);

  return useCallback(
    (next: Record<string, unknown>) => {
      if (!onChange) return;
      if (source) {
        onChange(next);
        return;
      }
      // 동일 값이면 부모 setState 트리거 안 함 — emptyDefault prefill 등에서 N개 cell 이 동시에
      // 같은 값을 쓰는 케이스의 cascade re-render 회피.
      const cur = accumulatedResponseRef.current;
      let changed = false;
      for (const k of Object.keys(next)) {
        if (cur[k] !== next[k]) {
          changed = true;
          break;
        }
      }
      if (!changed) return;
      const merged = { ...cur, ...next };
      accumulatedResponseRef.current = merged;
      onChange(merged);
    },
    [onChange, source],
  );
}

/** 응답 화면의 표 — 이미지 셀에 크게 보기를 켠다(CONTEXT.md 「이미지 크게 보기」) */
export const InteractiveTableResponse = React.memo(function InteractiveTableResponse(
  props: InteractiveTableResponseProps,
) {
  return (
    <TableImageEnlargeProvider
      columns={props.columns ?? EMPTY_COLUMNS}
      headerGrid={props.tableHeaderGrid}
      rows={props.rows ?? EMPTY_ROWS}
    >
      <InteractiveTableResponseBody {...props} />
    </TableImageEnlargeProvider>
  );
});

const EMPTY_COLUMNS: TableColumn[] = [];
const EMPTY_ROWS: TableRow[] = [];

function InteractiveTableResponseBody({
  questionId,
  tableTitle,
  columns = [],
  rows: authoredRowsProp = EMPTY_ROWS,
  tableHeaderGrid,
  value,
  onChange,
  className,
  allResponses,
  allQuestions,
  ignoreDisplayConditions = false,
  dynamicRowConfigs,
  rowRepeatConfig,
  stagedRowsConfig,
  hideColumnLabels = false,
  stickyColumnCount,
  fitTableToWidth = false,
  mobileOriginalTable = false,
  mobileTableDisplayMode,
  mobileDrilldownOmitLeadingColumns,
  mobileDrilldownRepeatHeaderStartRow,
  mobileDrilldownRepeatHeaderEndRow,
  mobileDrilldownReverseColumns,
  mobileDrilldownColumnsPerView,
  mobileItemCardBlockColumns,
  scaleSliderInTable = false,
  enableSticky = true,
  choiceGroups,
  errorCellIds,
  errorItems,
  softWarnings,
}: InteractiveTableResponseProps) {
  // 블록 표시 조건이 있으면 블록 행에 행 조건을 얹은 사본 — 없으면 원본 배열 그대로(applyRepeatBlockCondition)
  const rows = useMemo(
    () => applyRepeatBlockCondition(authoredRowsProp, rowRepeatConfig),
    [authoredRowsProp, rowRepeatConfig],
  );
  const mergedOnChange = useMergedResponseChange(value, onChange);

  const tableContainerRef = useRef<HTMLDivElement>(null);
  // 드릴다운 모드에서 "위치로 이동" — 위반 셀이 속한 섹션/리프 상세로 내비 전환.
  // 드릴다운이 마운트된 동안에만 함수가 심긴다 (셸/스테퍼 모드에서는 null).
  const drilldownNavigateRef = useRef<((cellIds: readonly string[]) => void) | null>(null);
  const headerScrollRef = useRef<HTMLDivElement>(null);
  useTablePerf(`InteractiveTable(${rows.length}×${columns.length})`, {
    containerRef: tableContainerRef,
  });
  const isMobileView = useMobileView();
  const locale = useInlineSurveyLocale();
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  // 응답 칸이 하나도 없는 표(글자·이미지만 있는 안내 표)를 모바일 카드 계열이 그리지 못하면 원본 표로
  // 그린다 — 그대로 두면 제목만 남고 표가 사라진다. 저작자가 정한 표시 방식이 그릴 수 있으면 그대로 둔다.
  const authoredMobileMode = resolveMobileTableDisplayMode({
    mobileTableDisplayMode,
    mobileOriginalTable,
  });
  const displayOnlyFallsBack = useMemo(
    () => displayOnlyTableNeedsOriginal(rows, authoredMobileMode),
    [rows, authoredMobileMode],
  );
  const requestedMobileMode = displayOnlyFallsBack ? 'original' : authoredMobileMode;
  // 척도 슬라이더 — 슬라이더로 그려지는 행이 있는 표는 넓은 폭에서도 표 대신 행 단위 배치로 그린다
  // (scale-slider-table-layout). 그려지는 행은 표의 구조로 판정해, 답에 따라 배치가 오가지 않는다.
  // 「표 안 슬라이더」를 켠 표만 넓은 폭에서 격자 표 그대로다 — 그 판정도 아래 한 곳이 한다.
  const hasScaleSliderRow = useMemo(
    () =>
      tableHasScaleSliderRow({
        columns,
        headerGrid: tableHeaderGrid,
        rows,
        choiceGroups: choiceGroups ?? [],
        ungroupedSelectionType: resolveUngroupedSelectionType('table'),
      }),
    [choiceGroups, columns, rows, tableHeaderGrid],
  );
  // 지금 유효한 표시 방식 — **아래의 방식별 분기·파생값은 저작 값(requestedMobileMode)이 아니라 이 값만
  // 읽는다.** 슬라이더가 행 단위 배치로 가져간 화면에서 저작 값을 직접 읽으면 그 방식의 전용 장치가 샌다
  // (「항목 단위 카드」의 행 추가 버튼이 사라졌다 — scale-slider-table-layout 머리 주석).
  // activeMode 는 화면을 실제로 정하는 방식이고, 넓은 화면의 격자 표면 null 이다.
  // 결과에는 슬라이더 묶음의 모양(sliderGroupShape — 슬라이더 · 표 안 트랙 · 척도 막대)도 실려 있다. 묶음을
  // 그리는 자리는 설정과 폭을 따로 조합하지 말고 그 값을 읽는다.
  const {
    mode: renderedMode,
    activeMode,
    sliderGroupShape,
  } = resolveRenderedTableDisplayWithSliderShape({
    hasSliderRow: hasScaleSliderRow,
    narrow: isMobileView,
    mobileMode: requestedMobileMode,
    inTable: scaleSliderInTable,
  });
  // 표 안 트랙의 낭독 이름이 가리키는 행 제목 칸의 id 범위 — 같은 문항이 한 화면에 둘 그려져도 겹치지 않는다
  const sliderTitleIdScope = useId();
  const useOriginalRowDetail = activeMode === 'drilldown-original-row';
  // 행별 원본 · 행별 척도 — 같은 시트 구조, 행 본문만 다르다. 슬라이더의 행 단위 배치도 이 시트다.
  const usesRowWiseSheet = activeMode !== null && isRowWiseMobileTableDisplayMode(activeMode);
  // 격자 표가 아닌 화면인가 — 모바일 카드 계열, 그리고 폭과 무관한 슬라이더의 행 단위 배치
  const usesCardLayout = activeMode !== null && activeMode !== 'original';
  // 행 단위 그룹 카드는 보기 그룹 정의가 있어야 그린다 — 없으면 자동 카드로 떨어진다
  const hasChoiceGroupDefs = (choiceGroups?.length ?? 0) > 0;
  // 위반 셀 중 보기 셀은 그룹 덩어리 외곽선으로 — 보기 소스 표(choice-table-response)와 같은
  // 판정·같은 그림. 입력 셀 등 나머지 위반 셀은 그대로 칸 링이다.
  const choiceGroupOutline = useMemo(() => {
    if (!hasChoiceGroupDefs || !errorCellIds || errorCellIds.size === 0) return undefined;
    const ids = new Set<string>();
    for (const row of rows) {
      for (const cell of row.cells) {
        if (cell.type === 'choice_opt' && errorCellIds.has(cell.id)) ids.add(cell.id);
      }
    }
    return ids.size > 0 ? buildChoiceGroupOutline(rows, ids) : undefined;
  }, [errorCellIds, hasChoiceGroupDefs, rows]);
  // 「원본」으로 둔 표의 좌우 여백 — 폭과 무관하게 읽는다(넓은 화면의 격자 표도 같은 여백 클래스를 쓴다)
  const rendersFullOriginalTable = renderedMode === 'original';
  const applyCellBackground = activeMode !== 'original';

  // 열·행 조건 평가는 allResponses 를 그대로 의존한다.
  // 예전에는 displayCondition.conditions 의 sourceQuestionId 만 모아 만든 부분집합 JSON 을
  // 키로 썼지만, expression 조건의 피연산자({kind:'question'|'cell'})는 sourceQuestionId 가
  // 아닌 질문을 가리킬 수 있어 그 질문의 답이 바뀌어도 키가 그대로였다. 재계산 빈도가 늘더라도
  // 정직한 의존으로 둔다 — 같은 파일의 hiddenGroupIds 는 원래부터 allResponses 를 의존한다.

  // 조건 평가 컨텍스트 — attr/lookup 피연산자가 실제 값을 보게 하려면 반드시 넘겨야 한다.
  // 빠뜨리면 attr 이 undefined 가 되어 `!=` 비교가 항상 참이 된다.
  const branchEvalCtx = useBranchEvalCtx(allResponses);

  // 행 반복 블록 — 블록 표시 조건은 블록 행의 행 조건으로 얹어 아래 행 조건 경로가 함께 거른다
  // (검증·저장 경계 strip 과 같은 applyRepeatBlockCondition). 처음엔 접어 두기는 열린 벌의 최소를 0 으로.
  const evaluatesConditions = !ignoreDisplayConditions && !!allResponses && !!allQuestions;
  const isRepeatConditionMet = useCallback(
    (condition: QuestionConditionGroup) =>
      evaluatesConditions &&
      evaluateQuestionConditionGroup(condition, allResponses!, allQuestions!, branchEvalCtx),
    [evaluatesConditions, allResponses, allQuestions, branchEvalCtx],
  );
  const repeatBlockHidden =
    evaluatesConditions && isRepeatBlockHidden(rowRepeatConfig, isRepeatConditionMet);
  const repeatMinOpen: 0 | 1 = repeatStartsCollapsed(rowRepeatConfig, isRepeatConditionMet) ? 0 : 1;

  // 열 차례로 열기 — 아직 열지 않은 단계의 열은 표시 조건과 같은 자리에서 뺀다
  const stagedColumns = useStagedColumns({
    questionId,
    columns,
    rows,
    value,
    onChange: mergedOnChange,
  });
  const stagedHiddenColumnIds = stagedColumns.hiddenColumnIds;

  // displayCondition 기반 가시 열 필터링 + colspan 재계산
  const { visibleColumns, columnFilteredRows, visibleHeaderGrid } = useMemo(() => {
    const evaluateConditions =
      !ignoreDisplayConditions && !!allResponses && !!allQuestions && columns.some((col) => col.displayCondition);
    if (columns.length === 0 || (!evaluateConditions && stagedHiddenColumnIds.size === 0)) {
      return {
        visibleColumns: columns,
        columnFilteredRows: rows,
        visibleHeaderGrid: tableHeaderGrid,
      };
    }
    const visibleColumnIds = new Set<string>();
    for (const col of columns) {
      if (stagedHiddenColumnIds.has(col.id)) continue;
      if (
        !evaluateConditions ||
        shouldDisplayColumn(col, allResponses!, allQuestions!, branchEvalCtx)
      ) {
        visibleColumnIds.add(col.id);
      }
    }
    const result = recalculateColspansForVisibleColumns(
      columns,
      rows,
      visibleColumnIds,
      tableHeaderGrid,
    );
    return {
      visibleColumns: result.columns,
      columnFilteredRows: result.rows,
      visibleHeaderGrid: result.headerGrid,
    };
  }, [
    columns,
    rows,
    tableHeaderGrid,
    allResponses,
    allQuestions,
    ignoreDisplayConditions,
    branchEvalCtx,
    stagedHiddenColumnIds,
  ]);

  // 행 displayCondition 평가 결과 — null 이면 조건 필터 없음.
  // 동적 행 필터링·rowspan 재계산은 useDynamicRows(동적 행 파이프라인)가 소유하고,
  // branch-logic 의존인 조건 평가만 여기(호출자) 소유로 남긴다.
  const conditionVisibleRowIds = useMemo(() => {
    if (ignoreDisplayConditions || !allResponses || !allQuestions) return null;
    const hasConditions = columnFilteredRows.some((row) => row.displayCondition);
    if (!hasConditions) return null;
    const ids = new Set<string>();
    for (const row of columnFilteredRows) {
      if (shouldDisplayRow(row, allResponses, allQuestions, branchEvalCtx)) {
        ids.add(row.id);
      }
    }
    return ids;
  }, [columnFilteredRows, allResponses, allQuestions, ignoreDisplayConditions, branchEvalCtx]);

  // 머리글 입력칸 — 머리글을 그리는 화면(데스크톱 표·모바일 원본)에서만 본문 칸을 머리글로 올리고 그 행을 뺀다.
  // 카드 화면은 머리글이 없어 그 행을 그대로 그린다. 판정은 구조 전체로 한다 — 열 단계로 칸이 잠시 숨어도
  // 행이 본문에 글자만 남은 채 나타나지 않게.
  const rendersHeaderGrid = !usesCardLayout && !hideColumnLabels;
  const headerInputs = useMemo(
    () => resolveHeaderInputCells(tableHeaderGrid, rows, stagedRowsConfig),
    [tableHeaderGrid, rows, stagedRowsConfig],
  );
  const hoistedRowIds = rendersHeaderGrid ? headerInputs.hoistedRowIds : null;
  const bodyVisibleRowIds = useMemo(() => {
    if (!hoistedRowIds || hoistedRowIds.size === 0) return conditionVisibleRowIds;
    const ids = new Set<string>();
    for (const row of columnFilteredRows) {
      if (hoistedRowIds.has(row.id)) continue;
      if (conditionVisibleRowIds === null || conditionVisibleRowIds.has(row.id)) ids.add(row.id);
    }
    return ids;
  }, [hoistedRowIds, conditionVisibleRowIds, columnFilteredRows]);
  const hoistedRowCellsByCellId = useMemo(() => {
    const map = new Map<string, TableCell[]>();
    if (!hoistedRowIds) return map;
    for (const row of rows) {
      if (!hoistedRowIds.has(row.id)) continue;
      for (const cell of row.cells) map.set(cell.id, row.cells);
    }
    return map;
  }, [hoistedRowIds, rows]);
  const columnRevealHostId = useMemo(() => {
    if (!rendersHeaderGrid) return null;
    const id = findColumnRevealHostId(tableHeaderGrid);
    if (!id) return null;
    // 그 머리글 칸에 입력칸이 서면 버튼을 둘 자리가 없다 — 표 위 버튼으로 돌아간다(둘 다 숨으면 열을 못 연다)
    if (headerInputs.cellByHeaderId.has(id)) return null;
    // 열 단계·표시 조건으로 그 머리글 칸이 빠졌으면 표 위 버튼으로 돌아간다
    return visibleHeaderGrid?.some((line) => line.some((cell) => cell.id === id)) ? id : null;
  }, [rendersHeaderGrid, tableHeaderGrid, visibleHeaderGrid, headerInputs]);

  // Grid 관련 계산
  // 화면 폭에 맞춰 줄이기는 패드 폭에서만 — 데스크톱은 지정한 px 그대로, 휴대폰은 모바일 표시 방식
  const fitToWidth = useFitTableToWidth(fitTableToWidth);
  const gridSizing = useMemo(
    () => resolveTableGridSizing(visibleColumns, fitToWidth),
    [visibleColumns, fitToWidth],
  );

  // 열 좌측 경계 누적 px — 스크롤 컨트롤의 "잘린 열 정렬" 페이징용
  const columnStops = useMemo(() => {
    const stops: number[] = [0];
    let acc = 0;
    for (const col of visibleColumns) {
      acc += col.width || 150;
      stops.push(acc);
    }
    return stops;
  }, [visibleColumns]);

  // 헤더 행 수 계산
  const headerRowCount = useMemo(() => {
    if (hideColumnLabels) return 0;
    if (visibleHeaderGrid && visibleHeaderGrid.length > 0) return visibleHeaderGrid.length;
    return 1;
  }, [hideColumnLabels, visibleHeaderGrid]);

  // 그룹 조건부 표시: 숨겨야 할 그룹 ID 집합
  const hiddenGroupIds = useMemo(() => {
    if (ignoreDisplayConditions || !allResponses || !allQuestions || !dynamicRowConfigs)
      return undefined;
    const hidden = new Set<string>();
    for (const g of dynamicRowConfigs) {
      if (
        g.enabled &&
        g.displayCondition &&
        // 행·열 조건과 같은 평가 컨텍스트 — 저장 경계 strip 도 이 컨텍스트로 숨은 동적 그룹의 답을
        // 지운다. 빠뜨리면 attr/lookup 조건이 화면과 strip 에서 다르게 평가된다.
        !shouldDisplayDynamicGroup(g, allResponses, allQuestions, branchEvalCtx)
      ) {
        hidden.add(g.groupId);
      }
    }
    return hidden.size > 0 ? hidden : undefined;
  }, [dynamicRowConfigs, allResponses, allQuestions, ignoreDisplayConditions, branchEvalCtx]);

  // 동적 행 파이프라인 — 상태 → 가시 행 필터링 → 레이아웃 → 행 완료 맵을 한 seam 뒤로
  const {
    displayRows,
    rowGridMap,
    selectorGridMap,
    groupSelectedCountMap,
    expandedGroupRows,
    rowCompletionMap,
    currentResponse,
    groupConfigMap,
    dynamicRows,
    hasDynamicRows,
    selectedRowIds,
    activeGroupId,
    handleSelectGroup,
    handleDynamicRowSelect,
    closeModal,
    expandedGroupIds,
    toggleGroupExpanded,
    rowRepeat,
    stagedRows,
    stagedControl,
  } = useDynamicRows({
    questionId,
    rows,
    columnFilteredRows,
    conditionVisibleRowIds: bodyVisibleRowIds,
    hiddenGroupIds,
    dynamicRowConfigs,
    rowRepeatConfig,
    repeatMinOpen,
    repeatBlockHidden,
    stagedRowsConfig,
    value,
    onChange: mergedOnChange,
    headerRowCount,
  });
  // 버튼 줄이 묶음 바로 아래에 서는 화면인가 — 데스크톱 표(모바일의 「원본」 포함)에서
  // 보이는 묶음 행이 있을 때. 그 밖의 화면은 표 아래 버튼으로 폴백한다.
  const stagedInDesktopTable = !usesCardLayout && stagedControl !== null;
  // 모바일 「항목 단위 카드」는 카드 목록이 버튼 자리를 직접 잡는다(블록마다). 항목 카드가 실제로
  // 그려질 때만이다 — 슬라이더가 행 단위 배치로 가져간 표는 표 아래 버튼으로 폴백한다.
  const stagedInItemCards = activeMode === 'item-cards' && stagedRows.isActive;
  const stagedControlsInline = stagedInDesktopTable || stagedInItemCards;
  const stagedItemCardControls = useMemo(
    () =>
      stagedInItemCards && stagedRowsConfig
        ? {
            rowIds: new Set(stagedRowsConfig.rowIds),
            node: (
              <StagedRowsButtons
                addLabel={stagedRows.addLabel}
                canAdd={stagedRows.canAdd}
                canRemove={stagedRows.canRemove}
                openCount={stagedRows.openCount}
                maxCount={stagedRows.maxCount}
                onAdd={stagedRows.addRow}
                onRemove={stagedRows.removeRow}
                className="px-1 py-1"
              />
            ),
          }
        : undefined,
    [stagedInItemCards, stagedRowsConfig, stagedRows],
  );
  // 응답자가 볼 수 있는 행 — 본문 격자의 행(displayRows)에 응답자가 고른 동적 행과 그 그룹에 딸린 행을
  // 더한 것. 데스크톱은 동적 행을 본문이 아니라 선택 줄 아래 펼친 자리에 그리므로 displayRows 에 없다.
  // 그룹을 접어 두었어도 고른 행은 「보이는 행」이다 — 차단 검증(collectVisibleTableCells)과 같은 기준.
  const selectionVisibleRows = useMemo(() => {
    if (!hasDynamicRows) return displayRows;

    const selectedSet = new Set(selectedRowIds);
    const selectedGroupIds = new Set<string>();
    for (const row of columnFilteredRows) {
      if (
        row.dynamicGroupId &&
        selectedSet.has(row.id) &&
        groupConfigMap.has(row.dynamicGroupId) &&
        !hiddenGroupIds?.has(row.dynamicGroupId)
      ) {
        selectedGroupIds.add(row.dynamicGroupId);
      }
    }

    const visibleRowIds = new Set(displayRows.map((row) => row.id));
    for (const row of columnFilteredRows) {
      const conditionVisible =
        conditionVisibleRowIds === null || conditionVisibleRowIds.has(row.id);
      if (!conditionVisible) continue;

      if (
        row.dynamicGroupId &&
        groupConfigMap.has(row.dynamicGroupId) &&
        !hiddenGroupIds?.has(row.dynamicGroupId) &&
        selectedSet.has(row.id)
      ) {
        visibleRowIds.add(row.id);
      }
      if (
        row.showWhenDynamicGroupId &&
        groupConfigMap.has(row.showWhenDynamicGroupId) &&
        !hiddenGroupIds?.has(row.showWhenDynamicGroupId) &&
        selectedGroupIds.has(row.showWhenDynamicGroupId)
      ) {
        visibleRowIds.add(row.id);
      }
    }

    return recalculateRowspansForVisibleRows(columnFilteredRows, visibleRowIds);
  }, [
    columnFilteredRows,
    conditionVisibleRowIds,
    displayRows,
    groupConfigMap,
    hasDynamicRows,
    hiddenGroupIds,
    selectedRowIds,
  ]);
  // 행별 원본·행별 척도 시트는 고른 동적 행까지 한 목록으로 그린다. 나머지 표시 방식은 본문 격자의 행만.
  const rowWiseDisplayRows = usesRowWiseSheet ? selectionVisibleRows : displayRows;

  // 가로 스크롤 인디케이터 (좌/우 섀도우·버튼 표시 여부)
  const { canScrollLeft, canScrollRight } = useHorizontalScrollIndicators(tableContainerRef, {
    disabled: usesCardLayout,
    deps: [visibleColumns.length, displayRows.length],
  });

  // 스크롤 뷰포트(가로 스크롤 컨테이너) 실측 폭 — sticky 열이 화면을 다 가리지 않도록
  // 누적 sticky 너비 상한 계산에 사용. 카드 모드/비활성 시 측정 생략(0).
  const scrollViewportWidth = useElementWidth(
    tableContainerRef,
    !enableSticky || usesCardLayout || fitToWidth,
  );

  // 좌측 sticky 열 판정 (카드 모드거나 비활성화면 비적용 — 모바일 원본 표 모드는 적용)
  const stickyInfo = useMemo<StickyLeftInfo | undefined>(() => {
    // 화면 폭에 맞춰 줄인 표는 넘치지 않아 고정할 이유가 없고, px 누적 오프셋이 비율로 줄어든 열과 어긋난다
    if (!enableSticky || usesCardLayout || fitToWidth) return undefined;
    // 좁은 뷰포트에서 넓은 텍스트 열이 sticky로 화면을 다 덮는 것을 방지.
    // 측정 전(0)에는 제한 없음(undefined) — 측정 직후 ResizeObserver가 재계산한다.
    const maxStickyWidth =
      scrollViewportWidth > 0 ? scrollViewportWidth * STICKY_MAX_VIEWPORT_RATIO : undefined;
    return computeStickyLeftColumns(visibleColumns, displayRows, maxStickyWidth, stickyColumnCount);
  }, [
    enableSticky,
    usesCardLayout,
    fitToWidth,
    visibleColumns,
    displayRows,
    scrollViewportWidth,
    stickyColumnCount,
  ]);

  // 표 안 슬라이더 — 격자의 행마다 「슬라이더 묶음의 칸들을 어느 자리에서 몇 열 걸친 병합 칸으로 그리는가」.
  // 묶음의 모양이 표 안 트랙일 때만 낸다(설정 값과 폭을 여기서 다시 조합하지 않는다 — 표 배치 판정이 낸 값).
  // 재료는 격자가 실제로 그리는 열 · 행 · 머리글(표시 조건 · 열 차례로 열기로 걸러진 뒤)이고, 선택 줄 아래
  // 펼친 동적 행도 같은 격자에 그려지므로 함께 넘긴다. 행 제목은 행 단위 배치와 같은 설정(앞쪽 열 제외 수)으로
  // 고른다. 고정 열 안에서 시작하는 묶음은 계획이 내지 않는다 — 그 행의 그 묶음만 원본 칸이다.
  // 고정 열은 수만 읽는다 — 창 폭이 바뀔 때마다 새로 만들어지는 고정 열 정보의 참조에 계획이 딸려 바뀌지 않게.
  const stickyColCount = stickyInfo?.stickyColCount ?? 0;
  const sliderMergePlans = useMemo(() => {
    if (sliderGroupShape !== 'in-table-track') return undefined;
    return planTableSliderMerges({
      columns: visibleColumns,
      headerGrid: visibleHeaderGrid,
      rows: [...displayRows, ...[...expandedGroupRows.values()].flat()],
      choiceGroups: choiceGroups ?? [],
      ungroupedSelectionType: resolveUngroupedSelectionType('table'),
      stickyColumnCount: stickyColCount,
      title: {
        authoredColumns: columns,
        omitLeadingAuthoredColumns: clampMobileDrilldownOmitLeadingColumns(
          mobileDrilldownOmitLeadingColumns,
          columns.length,
        ),
      },
    });
  }, [
    sliderGroupShape,
    visibleColumns,
    visibleHeaderGrid,
    displayRows,
    expandedGroupRows,
    choiceGroups,
    stickyColCount,
    columns,
    mobileDrilldownOmitLeadingColumns,
  ]);

  // 표 안 슬라이더의 머리글 쪽 색 — 트랙이 실제로 선 행(위 계획)과 격자가 그리는 머리글에서 「머리글 칸 → 쪽」.
  // 계획이 없는 화면(꺼진 표 · 좁은 화면 · 슬라이더 행 없는 표)과 트랙이 하나도 서지 않은 표는 빈 맵이다.
  const headerScaleSides = useMemo(
    () =>
      resolveHeaderScaleSides({
        plans: sliderMergePlans,
        columns: visibleColumns,
        headerGrid: visibleHeaderGrid,
      }),
    [sliderMergePlans, visibleColumns, visibleHeaderGrid],
  );

  // 열 차례로 열기 — `+` 로 연 열이 화면 오른쪽 밖에 생기면 그 열까지 가로로 민다. 값에서 파생해
  // 열린 경우(재진입)는 밀지 않는다 — 누른 직후 한 번만. 카드 화면·폭 맞춤 표는 가로 스크롤이 없다.
  const pendingColumnRevealScrollRef = useRef(false);
  const { addStep: addColumnStep, openStep: openColumnStep, openStepColumnIds } = stagedColumns;
  const handleAddColumnStep = useCallback(() => {
    pendingColumnRevealScrollRef.current = true;
    addColumnStep();
  }, [addColumnStep]);
  useEffect(() => {
    if (!pendingColumnRevealScrollRef.current) return;
    pendingColumnRevealScrollRef.current = false;
    const container = tableContainerRef.current;
    if (!container || usesCardLayout || fitToWidth) return;
    const left = stagedColumnRevealScrollLeft({
      visibleColumns,
      columnStops,
      targetColumnIds: openStepColumnIds,
      viewportWidth: container.clientWidth,
      currentScrollLeft: container.scrollLeft,
      stickyWidth: stickyInfo ? (columnStops[stickyInfo.stickyColCount] ?? 0) : 0,
    });
    if (left !== null) container.scrollTo({ left, behavior: getScrollBehavior() });
  }, [openColumnStep, openStepColumnIds, visibleColumns, columnStops, stickyInfo, usesCardLayout, fitToWidth]);

  // ── 가상화 여부 (hooks-rules: 빈 테이블 early return 이전에 계산) ──
  const shouldVirtualize = displayRows.length >= VIRTUALIZATION_THRESHOLD;

  // 페이지 sticky 헤더(이중 스크롤 컨테이너) 사용 여부.
  // 본문이 뷰포트 대비 충분히 길 때만 켠다 — 짧은 표는 헤더를 본문과 같은
  // 스크롤 컨테이너에 넣어(단일 컨테이너) 세로 스크롤 중 헤더 고정 턱 걸림과
  // 모바일 가로 스크롤 헤더/본문 동기화 지연을 원천 제거한다.
  // deps: 빈 표(early return, 컨테이너 미마운트) → 행 채워짐 전환 시 effect 를
  // 재실행해 갓 마운트된 컨테이너에 관찰을 붙인다.
  const pageSticky = usePageStickyThreshold(
    tableContainerRef,
    {
      disabled: usesCardLayout || !enableSticky,
      forced: shouldVirtualize,
    },
    [columns.length === 0 || rows.length === 0],
  );

  // 헤더-바디 scrollLeft 상호 동기화 — pageSticky(이중 컨테이너) 모드 전용.
  // 단일 컨테이너 모드는 헤더가 같은 컨테이너 안이라 동기화 자체가 불필요.
  // 헤더는 hideColumnLabels=false 일 때만 마운트되므로, 토글 시 리스너 재부착이
  // 필요하다(ref는 안 바뀌어 deps 없이는 effect가 재실행되지 않음).
  useScrollLeftSync(headerScrollRef, tableContainerRef, usesCardLayout || !pageSticky, [
    hideColumnLabels,
  ]);

  // 단일 → 이중 컨테이너 전환 시(동적 행 확장 등으로 sticky 진입) 갓 마운트된
  // 헤더 컨테이너는 scrollLeft=0 이므로 본문 위치로 정렬한다 (이후는 sync 훅이 유지).
  useEffect(() => {
    if (!pageSticky) return;
    const header = headerScrollRef.current;
    const body = tableContainerRef.current;
    if (header && body && header.scrollLeft !== body.scrollLeft) {
      header.scrollLeft = body.scrollLeft;
    }
  }, [pageSticky]);

  // 헤더/바디 grid 컨테이너 공용 스타일 (가로 폭·템플릿 동일하게 정렬)
  const gridContainerStyle = useMemo<React.CSSProperties>(
    () => ({
      display: 'grid',
      ...gridSizing,
    }),
    [gridSizing],
  );

  // 헤더 셀 렌더링 (다단계/단일 폴백 공용 — 파일 상단 HeaderCells 참고)
  const renderHeaderInput = useCallback(
    (cell: TableCell) => (
      <InteractiveCell
        cell={cell}
        questionId={questionId}
        value={value}
        onChange={mergedOnChange}
        rowCells={hoistedRowCellsByCellId.get(cell.id) ?? [cell]}
      />
    ),
    [questionId, value, mergedOnChange, hoistedRowCellsByCellId],
  );
  const columnRevealControls = columnRevealHostId ? (
    <StagedRowsButtons
      addLabel={stagedColumns.addLabel}
      canAdd={stagedColumns.canAdd}
      canRemove={stagedColumns.canRemove}
      openCount={stagedColumns.openStep}
      maxCount={stagedColumns.maxStep}
      onAdd={handleAddColumnStep}
      onRemove={stagedColumns.removeStep}
      removeLabel={systemText('table.removeLastColumn', locale)}
      addIcon="plus"
      className="justify-end"
    />
  ) : null;
  const renderHeaderCells = () => (
    <HeaderCells
      visibleHeaderGrid={visibleHeaderGrid}
      visibleColumns={visibleColumns}
      hideColumnLabels={hideColumnLabels}
      stickyInfo={stickyInfo}
      headerInputCells={hoistedRowIds ? headerInputs.cellByHeaderId : undefined}
      renderHeaderInput={renderHeaderInput}
      errorCellIds={errorCellIds}
      columnRevealHostId={stagedColumns.isActive ? columnRevealHostId : null}
      columnRevealControls={columnRevealControls}
      scaleSides={headerScaleSides}
    />
  );

  // 4) 셀렉터 행 + 펼친 그룹 행 렌더링 (가상화/비가상화 공용)
  const renderSelectorRows = useCallback(
    () =>
      Array.from(selectorGridMap.entries()).flatMap(([groupId, selectorGridRow]) => {
        const config = groupConfigMap.get(groupId);
        if (!config) return [];
        // hiddenGroupIds로 이미 grid-row에서 제외됨 — 렌더도 스킵
        if (hiddenGroupIds?.has(groupId)) return [];

        const isExpanded = expandedGroupIds.has(groupId);
        const elements: React.ReactNode[] = [
          <SelectorRow
            key={`selector-${groupId}`}
            groupId={groupId}
            label={config.label}
            buttonAlign={config.buttonAlign}
            selectedCount={groupSelectedCountMap.get(groupId) ?? 0}
            onSelect={handleSelectGroup}
            gridRow={selectorGridRow}
            isExpanded={isExpanded}
            onToggleExpand={toggleGroupExpanded}
          />,
        ];

        // 펼친 그룹의 선택된 행들 렌더
        if (isExpanded) {
          for (const row of expandedGroupRows.get(groupId) ?? []) {
            elements.push(
              <React.Fragment key={row.id}>
                {renderRowCells({
                  row,
                  gridRow: rowGridMap.get(row.id),
                  questionId,
                  value,
                  onChange: mergedOnChange,
                  stickyInfo,
                  errorCellIds,
                  cellOutlineEdges: choiceGroupOutline,
                  applyCellBackground,
                  sliderMergePlan: sliderMergePlans?.get(row.id),
                  sliderTitleIdScope,
                  sliderHeaderShown: !hideColumnLabels,
                })}
              </React.Fragment>,
            );
          }
        }

        return elements;
      }),
    [
      sliderMergePlans,
      sliderTitleIdScope,
      hideColumnLabels,
      choiceGroupOutline,
      selectorGridMap,
      groupConfigMap,
      groupSelectedCountMap,
      handleSelectGroup,
      expandedGroupIds,
      toggleGroupExpanded,
      expandedGroupRows,
      rowGridMap,
      questionId,
      value,
      mergedOnChange,
      hiddenGroupIds,
      stickyInfo,
      errorCellIds,
      applyCellBackground,
    ],
  );

  // 4-b) 표 안에 끼우는 줄 전부 — 동적 행 셀렉터 + 행 차례로 열기 버튼 줄 (가상화/비가상화 공용)
  const renderInsertedRows = useCallback(() => {
    const selectorRows = renderSelectorRows();
    if (!stagedRows.isActive || !stagedControl) return selectorRows;
    return [
      ...selectorRows,
      <StagedRowsControlRow
        key="staged-rows-control"
        addLabel={stagedRows.addLabel}
        canAdd={stagedRows.canAdd}
        canRemove={stagedRows.canRemove}
        openCount={stagedRows.openCount}
        maxCount={stagedRows.maxCount}
        onAdd={stagedRows.addRow}
        onRemove={stagedRows.removeRow}
        gridRow={stagedControl.gridRow}
        columnStart={stagedControl.columnStart}
      />,
    ];
  }, [renderSelectorRows, stagedRows, stagedControl]);

  // 모바일: 계층/매트릭스 감지 시 드릴다운, 평면 단순 표는 기존 스테퍼
  // hooks-rules: 아래 빈 테이블 early return 이전에 호출해야 hook 순서가 보장된다
  // 보기 그룹 표는 보기 셀도 "응답 가능한 셀" 이다 — 모바일 분류(드릴다운 리프·값 열)·행 완료·
  // 진행률이 이 목록을 본다. 그룹 정의가 없으면 지금처럼 보기 셀을 세지 않는다.
  const mobileAnswerableCellTypes = useMemo(
    () =>
      choiceGroups && choiceGroups.length > 0
        ? ([...DEFAULT_TABLE_ANSWERABLE_CELL_TYPES, 'choice_opt'] as const)
        : undefined,
    [choiceGroups],
  );
  const { useDrilldown } = useMemo(
    () =>
      decideDrilldown({
        tableColumns: visibleColumns,
        tableRowsData: displayRows,
        tableHeaderGrid: visibleHeaderGrid,
        answerableCellTypes: mobileAnswerableCellTypes,
      }),
    [visibleColumns, displayRows, visibleHeaderGrid, mobileAnswerableCellTypes],
  );
  const displayRowById = useMemo(
    () => new Map(rowWiseDisplayRows.map((row) => [row.id, row])),
    [rowWiseDisplayRows],
  );
  const displayCellById = useMemo(
    () =>
      new Map(
        rowWiseDisplayRows.flatMap((row) => row.cells.map((cell) => [cell.id, cell] as const)),
      ),
    [rowWiseDisplayRows],
  );
  const rowWiseOriginalModel = useMemo(() => {
    if (!usesRowWiseSheet) {
      return { sections: [] };
    }

    return buildMobileRowWiseOriginalModel({
      authoredColumns: columns,
      authoredRows: rows,
      visibleColumns,
      ...(visibleHeaderGrid ? { visibleHeaderGrid } : {}),
      displayRows: rowWiseDisplayRows,
      hideColumnLabels,
      settings: {
        omitLeadingAuthoredColumns: clampMobileDrilldownOmitLeadingColumns(
          mobileDrilldownOmitLeadingColumns,
          columns.length,
        ),
        repeatHeaderStartRow: mobileDrilldownRepeatHeaderStartRow,
        repeatHeaderEndRow: mobileDrilldownRepeatHeaderEndRow,
      },
      isLabelSourceHidden: (cellId) => displayCellById.get(cellId)?.mobileDisplay === 'hidden',
      answerableCellTypes: mobileAnswerableCellTypes,
    });
  }, [
    mobileAnswerableCellTypes,
    columns,
    displayCellById,
    hideColumnLabels,
    mobileDrilldownOmitLeadingColumns,
    mobileDrilldownRepeatHeaderEndRow,
    mobileDrilldownRepeatHeaderStartRow,
    rowWiseDisplayRows,
    rows,
    usesRowWiseSheet,
    visibleColumns,
    visibleHeaderGrid,
  ]);
  // 행별 척도 — 행마다 막대·슬라이더로 바꿀 수 있는지. 못 바꾸는 행은 원본 표 조각 그대로다.
  // 슬라이더의 행 단위 배치는 고른 표시 방식과 무관하게 「행별 척도」와 같이 그린다. 넓은 폭에서는
  // 슬라이더가 아닌 보기 그룹을 제 보기 모양(세로 타일·척도 막대) 대신 원본 조각으로 낸다.
  const rowWiseWide = !isMobileView;
  // 표 안 슬라이더를 켠 표의 좁은 화면 — 슬라이더가 서던 자리에 척도 막대를 그린다. 표 배치 판정이 낸 모양만
  // 읽는다(설정 값과 폭을 여기서 다시 조합하지 않는다). 행 배치와 그룹 카드가 같은 값을 받는다.
  const sliderAsBar = sliderGroupShape === 'scale-bar';
  const rowScaleLayouts = useMemo(
    () =>
      activeMode === 'row-wise-scale'
        ? projectRowWiseSliderLayouts(
            rowWiseOriginalModel,
            choiceGroups ?? [],
            resolveUngroupedSelectionType('table'),
            { wide: rowWiseWide, sliderAsBar },
          )
        : new Map<string, RowSliderLayout>(),
    [activeMode, choiceGroups, rowWiseOriginalModel, rowWiseWide, sliderAsBar],
  );

  // 셀 게이팅 컨트롤러 정의 탐색용 표 전체 셀 — 조건부로 숨은 행의 컨트롤러도 정의는 찾을 수
  // 있어야 하므로 표시 행이 아니라 원본 rows 전체다(값이 없으면 어차피 비활성).
  const gatingTableCells = useMemo(() => collectTableCells(rows), [rows]);

  // 중복 불가 묶음의 구성원 범위 — 응답자가 볼 수 있는 행·열에 있는 칸만(고른 동적 행 포함). 표시 조건으로 숨은 칸은 값이
  // 응답에 남아 있어, 세면 보이지 않는 칸이 보기를 차지한다. 따라 선택도 같은 집합으로 숨은 칸을
  // 건너뛴다(응답자가 풀 수 없는 값을 만들지 않는다). 둘 다 없는 표(대다수)는 만들지 않는다.
  const visibleCellIds = useMemo(() => {
    if (
      !gatingTableCells.some((cell) => distinctGroupOf(cell) !== null) &&
      !hasImpliedSelection(gatingTableCells)
    ) {
      return null;
    }
    const ids = new Set<string>();
    for (const row of selectionVisibleRows) {
      for (const cell of row.cells) if (!cell.isHidden) ids.add(cell.id);
    }
    return ids;
  }, [gatingTableCells, selectionVisibleRows]);

  // ── 빈 테이블 ──
  if (columns.length === 0 || rows.length === 0) {
    return (
      <Card className={className}>
        <CardContent className="p-8">
          <div className="text-center text-gray-500">
            <FileText className="mx-auto mb-4 h-12 w-12 text-gray-400" />
            <p>테이블 질문이 구성되지 않았습니다</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  // ── 데스크톱 Grid 뷰 ──
  const renderTableView = () => (
    <div className="relative">
      {/* 외부 grid 래퍼 — ARIA 의미 */}
      <div
        role="grid"
        aria-rowcount={headerRowCount + displayRows.length}
        aria-colcount={visibleColumns.length}
      >
        {/* 가로 스크롤 컨트롤 + (선택적) 헤더 라벨.
            pageSticky(긴 표)일 때만 페이지 스크롤 기준 sticky — 짧은 표에서
            무조건 sticky 를 걸면 스크롤 중 이 블록이 뷰포트 상단에 잠깐
            얼어붙었다 튕겨 나가는 턱 걸림이 생긴다. 짧은 표의 헤더 라벨은
            아래 본문 스크롤 컨테이너 안에서 함께 렌더된다(단일 컨테이너).
            컨트롤은 hideColumnLabels 여부와 무관하게 렌더한다 — 헤더 라벨을 숨긴
            테이블도 넓으면 가로 스크롤 수단이 필요한데, 과거엔 이 컨트롤이 헤더
            블록 안에 갇혀 hideColumnLabels=true 시 함께 사라지는 버그가 있었다. */}
        <div
          className={cn(
            'bg-white',
            pageSticky && 'sticky top-0 z-30 print:static print:z-auto',
            // 모바일 원본 표 모드는 풀블리드 해크 없이 카드 패딩 안에 좌우 대칭으로 가둔다
            rendersFullOriginalTable ? 'mx-0' : '-mx-4 md:mx-0',
          )}
        >
          {/* 가로 스크롤 컨트롤 (버튼 + 진행도) — sticky 모드에선 항상 조작 가능 */}
          <TableScrollControls
            scrollRef={tableContainerRef}
            canScrollLeft={canScrollLeft}
            canScrollRight={canScrollRight}
            columnStops={columnStops}
          />
          {pageSticky && !hideColumnLabels && (
            <div className="relative">
              <div
                ref={headerScrollRef}
                className={cn(HEADER_SCROLL_CLASS, rendersFullOriginalTable && 'px-0')}
              >
                <div
                  role="rowgroup"
                  className="mx-auto rounded-t-md border-t border-r border-l border-gray-400 bg-gray-50 text-base"
                  style={gridContainerStyle}
                >
                  {renderHeaderCells()}
                </div>
              </div>
              {/* 우측 페이드 — 오른쪽에 아직 열이 더 있다는 시각 힌트 */}
              {canScrollRight && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 right-0 z-20 w-12 transform-gpu bg-gradient-to-l from-gray-50 via-gray-50/60 to-transparent print:hidden"
                />
              )}
              {canScrollLeft && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 left-0 z-20 w-6 transform-gpu bg-gradient-to-r from-gray-50/80 to-transparent print:hidden"
                />
              )}
            </div>
          )}
        </div>

        {/* 바디: 가로 스크롤 + 우측/좌측 페이드. relative 래퍼로 페이드를 우측에
            고정한다(스크롤 컨테이너 안에 두면 콘텐츠와 함께 밀려 힌트 효과가 사라진다).
            잘린 셀 텍스트가 있는 바디는 bg-white 이므로 from-white 로 페이드아웃시킨다.
            페이드의 z-20 transform-gpu: iOS WebKit 은 overflow 스크롤 컨테이너를
            합성 레이어로 승격해 z-index 없는 형제 오버레이를 덮어버린다(아이폰에서
            그라데이션 미표시). 페이드도 자체 레이어 + sticky 셀(z-10) 위 z 로 강제한다. */}
        <div className={cn('relative', rendersFullOriginalTable ? 'mx-0' : '-mx-4 md:mx-0')}>
          {/* iOS WebKit(아이패드/아이폰 크롬·사파리 공통 엔진)에서는
              -webkit-overflow-scrolling: touch + display:grid + position:sticky 좌측 고정 열
              조합이 별도 GPU 합성 레이어를 강제해, 초기 뷰포트 밖(오른쪽) 셀이 래스터되지
              않는 blank-tile 버그를 일으킨다(스크롤해도 빈 칸). iOS 13+부터 모멘텀 스크롤은
              기본 동작이라 이 속성은 사실상 no-op이므로 제거한다. 재추가 금지. */}
          <div
            ref={tableContainerRef}
            className={cn(
              // 모바일은 상단 스크롤 컨트롤이 스크롤 수단 — 네이티브 가로 스크롤바 숨김
              'overflow-x-auto pb-4 max-md:[scrollbar-width:none] max-md:[-ms-overflow-style:none] print:overflow-visible max-md:[&::-webkit-scrollbar]:hidden',
              rendersFullOriginalTable ? 'px-0' : 'px-4 md:px-0',
            )}
          >
            {/* 단일 컨테이너 모드(짧은 표): 헤더를 본문과 같은 스크롤 컨테이너에
                넣어 가로 스크롤이 native 로 완전 동기된다 (sync 훅 미사용).
                key 명시: pageSticky 전환 시 React 가 헤더 div 를 본문 div 로
                오재사용하지 않게 한다. */}
            {!pageSticky && !hideColumnLabels && (
              <div
                key="in-scroll-header"
                role="rowgroup"
                className="mx-auto rounded-t-md border-t border-r border-l border-gray-400 bg-gray-50 text-base"
                style={gridContainerStyle}
              >
                {renderHeaderCells()}
              </div>
            )}
            {shouldVirtualize ? (
              /* 가상화: 바디만 렌더 */
              <VirtualizedTableGrid
                key="table-body"
                questionId={questionId}
                displayRows={displayRows}
                visibleColumns={visibleColumns}
                rowCompletionMap={rowCompletionMap}
                rowGridMap={rowGridMap}
                value={value}
                onChange={mergedOnChange}
                gridSizing={gridSizing}
                fitToWidth={fitToWidth}
                renderSelectorRows={renderInsertedRows}
                stickyInfo={stickyInfo}
                applyCellBackground={applyCellBackground}
                sliderMergePlans={sliderMergePlans}
                sliderTitleIdScope={sliderTitleIdScope}
                // 열 라벨을 숨긴 표 — 머리글이 없어 트랙이 눈금 · 척도 밖 보기의 이름을 직접 적는다
                sliderHeaderShown={!hideColumnLabels}
                // 표 안 트랙의 필수 강조에만 쓴다 — 트랙이 없는 표에는 넘기지 않아 종전과 같은 prop 이다
                errorCellIds={sliderMergePlans ? errorCellIds : undefined}
              />
            ) : (
              /* 바디 전용 grid */
              <div
                key="table-body"
                {...fitTableMarker(fitToWidth)}
                role="rowgroup"
                className={cn(
                  'mx-auto rounded-b-md border-r border-l border-gray-400 bg-white text-base',
                  hideColumnLabels && 'rounded-t-md border-t',
                )}
                style={gridContainerStyle}
              >
                {/* 바디 — 명시적 grid-row 배치 */}
                {displayRows.map((row) => (
                  <React.Fragment key={row.id}>
                    {renderRowCells({
                      row,
                      gridRow: rowGridMap.get(row.id),
                      questionId,
                      value,
                      onChange: mergedOnChange,
                      stickyInfo,
                      errorCellIds,
                      cellOutlineEdges: choiceGroupOutline,
                      applyCellBackground,
                      sliderMergePlan: sliderMergePlans?.get(row.id),
                      sliderTitleIdScope,
                      sliderHeaderShown: !hideColumnLabels,
                    })}
                  </React.Fragment>
                ))}

                {/* 셀렉터 행 · 행 차례로 열기 버튼 줄 — 명시적 grid-row 배치 */}
                {renderInsertedRows()}
              </div>
            )}
          </div>
          {/* 우측 페이드 — 잘린 셀 내용 위로 깔려 "오른쪽에 더 있다"를 알린다 */}
          {canScrollRight && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 z-20 w-12 transform-gpu bg-gradient-to-l from-black/10 to-transparent print:hidden"
            />
          )}
          {canScrollLeft && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-20 w-6 transform-gpu bg-gradient-to-r from-black/10 to-transparent print:hidden"
            />
          )}
        </div>
      </div>
    </div>
  );

  const mobileTableProps = {
    questionId,
    authoredRows: rows,
    displayRows,
    visibleColumns,
    visibleHeaderGrid,
    currentResponse,
    hideColumnLabels,
    value,
    onChange: mergedOnChange,
    hasDynamicRows,
    selectedRowIds,
    groupConfigMap,
    onSelectGroup: handleSelectGroup,
    errorCellIds,
    mobileDrilldownRepeatHeaderStartRow,
    mobileDrilldownRepeatHeaderEndRow,
    answerableCellTypes: mobileAnswerableCellTypes,
  };
  // 조각 좌우 반전 · 조각 한 화면 칸 수 — 원본 표 조각을 그리는 두 호스트(행별 원본 시트 · 선택 행 원본 보기)가 받는다
  const pieceSettings = {
    reverseColumns: mobileDrilldownReverseColumns,
    columnsPerView: mobileDrilldownColumnsPerView,
  };

  // 동적 행 그룹 선택 버튼 목록 — 행별 원본 문항·행 단위 그룹 카드가 카드 목록 위에 같이 둔다
  const dynamicGroupPicker = hasDynamicRows ? (
    <div className="divide-y divide-gray-200 overflow-hidden rounded-xl border border-gray-200 bg-white">
      {[...groupConfigMap.entries()]
        .filter(
          ([groupId]) =>
            !hiddenGroupIds?.has(groupId) &&
            dynamicRows.some((row) => row.dynamicGroupId === groupId),
        )
        .map(([groupId, config]) => (
          <button
            key={groupId}
            type="button"
            className="flex min-h-11 w-full items-center gap-2 px-4 py-3 text-left hover:bg-gray-50"
            onClick={() => handleSelectGroup(groupId)}
          >
            <ListChecks className="h-4 w-4 shrink-0 text-gray-500" />
            <span className="flex-1 text-sm font-medium text-gray-700">
              {config.label || systemText('table.selectItems', locale)}
            </span>
            <span className="text-xs text-gray-500">
              {systemText('table.selectedCount', locale, {
                count: groupSelectedCountMap.get(groupId) ?? 0,
              })}
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
          </button>
        ))}
    </div>
  ) : null;

  // 한 화면 칸 수를 켠 문항은 좁은 화면에서 표 카드의 좌우 여백을 걷는다 — 보기 소스 표(이 여백이 없다)와
  // 조각의 자리 폭이 같아져, 같은 폰에서 같은 칸까지 보인다(360px 폰: 254px → 278px, 5칸 → 6칸).
  // 켜지 않은 문항과 넓은 화면은 그대로다.
  const widensPieceSlot =
    isMobileView &&
    (usesRowWiseSheet || useOriginalRowDetail) &&
    resolveMobilePieceColumnsPerView(mobileDrilldownColumnsPerView) !== null;

  return (
    <ChoiceGroupsProvider value={choiceGroups ?? null}>
      <GatingTableCellsProvider value={gatingTableCells} visibleCellIds={visibleCellIds}>
        <Card className={className}>
          {tableTitle && (
            <CardHeader>
              <CardTitle className="text-lg font-medium">{tableTitle}</CardTitle>
            </CardHeader>
          )}
          {/* 모바일은 질문 제목 바로 아래에 카드가 오므로 상단 패딩을 제거해 제목과 붙인다
            (좌우/하단 패딩은 유지). 단 tableTitle 이 있으면 CardHeader 에 하단 패딩이
            없으므로 그 간격 역할을 하는 상단 패딩을 유지한다. 데스크탑은 기존 여백 그대로. */}
          <CardContent
            className={cn(
              isMobileView
                ? tableTitle
                  ? 'p-3 sm:p-4'
                  : 'p-3 pt-0 sm:p-4 sm:pt-1'
                : 'p-0 sm:px-6',
              widensPieceSlot && 'px-0 sm:px-0',
            )}
          >
            {/* 열 차례로 열기 — 열은 머리 쪽에서 오른쪽으로 늘어나므로 버튼을 표 위 오른쪽에 둔다.
                표 아래의 행 추가(행 반복·행 차례로 열기)와 자리·아이콘으로 갈린다. */}
            {stagedColumns.isActive && !columnRevealHostId && (
              <StagedRowsButtons
                addLabel={stagedColumns.addLabel}
                canAdd={stagedColumns.canAdd}
                canRemove={stagedColumns.canRemove}
                openCount={stagedColumns.openStep}
                maxCount={stagedColumns.maxStep}
                onAdd={handleAddColumnStep}
                onRemove={stagedColumns.removeStep}
                removeLabel={systemText('table.removeLastColumn', locale)}
                addIcon="arrow-right"
                className="mb-2 justify-end"
              />
            )}
            <div className="w-full">
              {/* 모바일 원본 표 옵션이 켜진 질문은 카드/스테퍼 전환 없이 원본 표(가로 스크롤) 유지 */}
              {usesRowWiseSheet ? (
                <div className="space-y-3">
                  {dynamicGroupPicker}
                  <MobileRowWiseOriginalSheet
                    model={rowWiseOriginalModel}
                    errorCellIds={errorCellIds}
                    scaleLayoutByRowId={rowScaleLayouts}
                    // 타일은 그룹 카드의 세로 타일과 같은 ChoiceOptCell — 단독 선택·상세기재 규칙이 한 곳이다
                    renderGroupTiles={(group, cells, rowQuestion, { inputIdScope, sharesRow }) => {
                      const label = sharesRow ? substituteTokens(group.label, attrs, quotes) : '';
                      return (
                        <RowTileSection
                          label={label}
                          ariaLabel={label || rowQuestion.title}
                          invalid={cells.some((cell) => errorCellIds?.has(cell.id))}
                        >
                          {cells.map((cell) => (
                            <ChoiceOptCell
                              key={cell.id}
                              cell={cell}
                              questionId={questionId}
                              group={group}
                              value={value}
                              onChange={mergedOnChange}
                              inputIdScope={inputIdScope}
                              variant="tile"
                            />
                          ))}
                        </RowTileSection>
                      );
                    }}
                    // 표 문항의 막대는 늘 보기 그룹 막대다(그룹 없는 보기 칸은 후보가 아니다).
                    // 슬라이더를 대신하는 막대(표 안 슬라이더의 좁은 화면)도 같은 배선이다 — 띠 색의 방향은 모델이 싣고 온다
                    renderScaleBar={(bar, rowQuestion, { inputIdScope, sharesRow }) =>
                      bar.group ? (
                        <TableChoiceGroupScaleBar
                          questionId={questionId}
                          group={bar.group}
                          model={bar.model}
                          cells={bar.cells}
                          // 행 제목이 위에 있다 — 행에 막대·조각이 여럿일 때만 그룹 이름으로 가른다
                          label={sharesRow ? substituteTokens(bar.group.label, attrs, quotes) : ''}
                          ariaLabel={
                            sharesRow ? bar.group.label || rowQuestion.title : rowQuestion.title
                          }
                          invalid={bar.cells.some((cell) => errorCellIds?.has(cell.id))}
                          value={value}
                          onChange={mergedOnChange}
                          inputIdScope={inputIdScope}
                        />
                      ) : null
                    }
                    // 슬라이더도 막대와 같은 보기 그룹 선택 쓰기다 — 끈 같은 문항과 응답 키·값이 같다
                    // 낭독 이름은 화면에 보이는 행 제목 요소다(머리에 그룹 이름이 있으면 슬라이더가 뒤에 잇는다).
                    // 필수인데 답하지 않은 묶음에는 그 행의 낭독용 오류 문구를 잇는다 — 답하면 둘 다 풀린다.
                    renderScaleSlider={(
                      slider,
                      rowQuestion,
                      { inputIdScope, sharesRow, titleId, errorDescriptionId },
                    ) => {
                      if (!slider.group) return null;
                      const unfilled = slider.cells.some((cell) => errorCellIds?.has(cell.id));
                      return (
                        <TableChoiceGroupScaleSlider
                          questionId={questionId}
                          group={slider.group}
                          model={slider.model}
                          cells={slider.cells}
                          // 행 제목이 위에 있다 — 행에 응답 묶음이 여럿일 때만 그룹 이름으로 가른다
                          label={
                            sharesRow ? substituteTokens(slider.group.label, attrs, quotes) : ''
                          }
                          ariaLabelledBy={titleId}
                          // 제목 없는 행 — 가리킬 요소가 없어 글자로 넘긴다
                          ariaLabel={
                            sharesRow ? slider.group.label || rowQuestion.title : rowQuestion.title
                          }
                          ariaDescribedBy={unfilled ? errorDescriptionId : undefined}
                          invalid={unfilled}
                          narrow={isMobileView}
                          value={value}
                          onChange={mergedOnChange}
                          inputIdScope={inputIdScope}
                        />
                      );
                    }}
                    wide={rowWiseWide}
                    pieceSettings={pieceSettings}
                    renderCell={(cell, rowQuestion, inputIdScope, invalid, errorDescriptionId) => {
                      const sourceRowId =
                        rowQuestion.projection.sourceRowIdByCellId.get(cell.id) ??
                        rowQuestion.rowId;
                      const sourceRow =
                        displayRowById.get(sourceRowId) ?? rowQuestion.projection.row;
                      return (
                        <InteractiveCell
                          cell={cell}
                          questionId={questionId}
                          value={value}
                          onChange={mergedOnChange}
                          inputIdScope={inputIdScope}
                          ariaInvalid={invalid}
                          ariaDescribedBy={errorDescriptionId}
                          rowCells={sourceRow.cells}
                          {...resolveRadioGroupProps(
                            cell,
                            sourceRowId,
                            buildRadioGroupBuckets(sourceRow),
                          )}
                        />
                      );
                    }}
                  />
                </div>
              ) : activeMode === 'row-group-cards' && hasChoiceGroupDefs ? (
                <MobileRowGroupCards
                  questionId={questionId}
                  displayRows={displayRows}
                  visibleColumns={visibleColumns}
                  visibleHeaderGrid={visibleHeaderGrid}
                  choiceGroups={choiceGroups ?? []}
                  hideColumnLabels={hideColumnLabels}
                  value={value}
                  onChange={mergedOnChange}
                  errorCellIds={errorCellIds}
                  dynamicGroupPicker={dynamicGroupPicker}
                  sliderAsBar={sliderAsBar}
                />
              ) : activeMode === 'item-cards' ? (
                <MobileItemCards
                  questionId={questionId}
                  displayRows={displayRows}
                  blockStartColumns={mobileItemCardBlockColumns}
                  authoredColumns={columns}
                  visibleColumns={visibleColumns}
                  visibleHeaderGrid={visibleHeaderGrid}
                  value={value}
                  onChange={mergedOnChange}
                  errorCellIds={errorCellIds}
                  dynamicGroupPicker={dynamicGroupPicker}
                  afterRows={stagedItemCardControls}
                />
              ) : activeMode === 'axis-cards' ? (
                // 테이블 유형의 축 = 열. 보기 소스 표의 축 단위 카드(보기 그룹 = 축)는 choice-table-response 몫
                <MobileColumnAxisCards
                  questionId={questionId}
                  displayRows={displayRows}
                  visibleColumns={visibleColumns}
                  visibleHeaderGrid={visibleHeaderGrid}
                  value={value}
                  onChange={mergedOnChange}
                  errorCellIds={errorCellIds}
                  dynamicGroupPicker={dynamicGroupPicker}
                  choiceGroups={choiceGroups}
                />
              ) : usesCardLayout ? (
                useOriginalRowDetail || useDrilldown ? (
                  <MobileTableDrilldown
                    {...mobileTableProps}
                    authoredColumns={columns}
                    navigateToCellRef={drilldownNavigateRef}
                    detailMode={useOriginalRowDetail ? 'original-row' : 'legacy'}
                    pieceSettings={pieceSettings}
                    omitLeadingAuthoredColumns={clampMobileDrilldownOmitLeadingColumns(
                      mobileDrilldownOmitLeadingColumns,
                      columns.length,
                    )}
                  />
                ) : (
                  <MobileTableStepper {...mobileTableProps} />
                )
              ) : (
                // 격자 표만 「상세 기재 입력칸을 표 아래에」를 켠 칸의 입력칸을 표 아래 줄로 내보낸다 —
                // 위의 모바일 카드 계열은 이 호스트를 두르지 않아 종전대로 칸 안에 그린다.
                // 줄은 가로 스크롤 컨테이너 밖이라 표를 옆으로 밀어도 제자리다.
                <OptionTextBelowTableHost>
                  {renderTableView()}
                  <OptionTextBelowTable
                    questionId={questionId}
                    columns={visibleColumns}
                    headerGrid={visibleHeaderGrid}
                    displayRows={displayRows}
                    value={value}
                  />
                </OptionTextBelowTableHost>
              )}
            </div>

            {rowRepeat.isActive && (
              <RowRepeatControls
                addLabel={rowRepeat.addLabel}
                canAdd={rowRepeat.canAdd}
                canRemove={rowRepeat.canRemove}
                maxCount={rowRepeat.maxCount}
                onAdd={rowRepeat.addBundle}
                onRemove={rowRepeat.removeBundle}
              />
            )}

            {/* 행 차례로 열기 — 버튼 줄이 묶음 바로 아래에 선 화면에서는 여기에 또 그리지 않는다 */}
            {stagedRows.isActive && !stagedControlsInline && (
              <StagedRowsButtons
                addLabel={stagedRows.addLabel}
                canAdd={stagedRows.canAdd}
                canRemove={stagedRows.canRemove}
                openCount={stagedRows.openCount}
                maxCount={stagedRows.maxCount}
                onAdd={stagedRows.addRow}
                onRemove={stagedRows.removeRow}
                className="mt-3"
              />
            )}

            <SoftWarningNotice messages={softWarnings} />
            <ValidationIssueBanner
              items={errorItems}
              questionId={questionId}
              onNavigate={(item) => {
                const cellIds = item.cellIds ?? [];
                const scroll = () =>
                  scrollToIssue({
                    detailTargetIds: item.detailTargetIds,
                    cellInstanceIds: item.rowId
                      ? cellIds.map((cellId) => `${item.rowId}:${item.rowId}:${cellId}`)
                      : undefined,
                    cellIds,
                    questionId,
                  });
                // 드릴다운 모드는 위반 셀이 다른 섹션에 있어 DOM 에 없을 수 있다.
                // 먼저 해당 섹션/리프로 내비를 전환하고, 상세가 렌더된 다음 이동한다.
                if (drilldownNavigateRef.current && cellIds.length > 0) {
                  drilldownNavigateRef.current(cellIds);
                  window.requestAnimationFrame(() => window.requestAnimationFrame(scroll));
                } else {
                  scroll();
                }
              }}
            />
          </CardContent>
        </Card>

        {activeGroupId && (
          <DynamicRowSelectorModal
            open={!!activeGroupId}
            onOpenChange={(open) => {
              if (!open) closeModal();
            }}
            dynamicRows={dynamicRows.filter((r) => r.dynamicGroupId === activeGroupId)}
            selectedRowIds={selectedRowIds.filter((id) =>
              dynamicRows.some((r) => r.id === id && r.dynamicGroupId === activeGroupId),
            )}
            label={groupConfigMap.get(activeGroupId)?.label}
            onConfirm={handleDynamicRowSelect}
          />
        )}
      </GatingTableCellsProvider>
    </ChoiceGroupsProvider>
  );
}
