'use client';

/**
 * 가상화 테이블 Grid — "측정 후 교체" + 행 단위 메모이제이션
 *
 * 성능 핵심:
 * - 각 행을 React.memo로 분리 → visibility 바뀐 행만 리렌더 (O(1))
 * - 뷰포트 밖 행: 캐시된 정확한 높이의 placeholder (지터 0)
 * - CSS Grid 구조 100% 보존 (border, rowspan, colspan)
 *
 * 표 안 슬라이더(CONTEXT.md 「표 안 슬라이더」):
 * - 슬라이더 묶음의 칸들을 병합 칸 하나(표 안 트랙)로 그리는 길은 보통 본문과 **같은 함수**다
 *   (`renderTableSliderTrackCell` — table-choice-group-scale-slider-in-table). 병합 계획은 호스트가 내려 준다.
 * - 화면 밖 행의 병합 칸은 자리(열 걸침)만 잡고 트랙 대신 높이 자리 표시를 둔다 — 다른 칸의 placeholder 와 같다.
 * - 병합 칸이 행의 첫 칸이면(제목 열이 없는 표) 화면 진입 감지는 그 칸 요소로 하고, 높이는 그 칸을 꽉 채운
 *   트랙(유일한 자식)으로 잰다. 트랙은 병합 칸의 유일한 자식이어야 해서(열 선 상속) 측정용 래퍼를 둘 수 없다.
 * - **잰 높이의 기준은 하나다 — 행의 첫 칸(기준 칸)의 안쪽 높이**(그 칸의 여백 · 테두리를 뺀 것). 화면 밖
 *   자리 표시는 그 높이를 칸 안쪽에 다시 준다. 보통 칸이 기준 칸이면 칸마다 같은 여백이라 모든 칸에 주고,
 *   병합 칸(여백 없음)이 기준 칸이면 **그 칸의 자리 표시만** 높이를 잡는다 — 여백 있는 다른 칸에도 주면 행이
 *   여백 · 테두리만큼 커진다. 바깥 높이를 재서 안쪽에 적용하는 식으로 기준을 섞지 말 것.
 * - 필수 강조는 행마다 「미충족 묶음의 키」 글자로 받는다 — 오류 칸 집합의 참조가 바뀔 때마다 모든 행이 다시
 *   그려지지 않게 한다. 원본 칸의 오류 링은 종전대로 이 본문에서 그리지 않는다.
 */
import React, { useCallback, useMemo } from 'react';

import { useCellHeightCache } from '@/features/question-renderer/hooks/use-cell-height-cache';
import { useRowHeights } from '@/features/question-renderer/hooks/use-row-heights';
import { useRowVisibility } from '@/features/question-renderer/hooks/use-row-visibility';
import { useTablePerf } from '@/features/question-renderer/hooks/use-table-perf';
import {
  type StickyLeftInfo,
  fitTableMarker,
  getAlignmentClasses,
  getCellBorderClasses,
  getGridCellAria,
} from '@/features/question-renderer/utils/table-grid-utils';
import { cn } from '@/lib/utils';
import type { TableColumn, TableRow } from '@/types/survey';
import { getCellBackgroundStyle, getCellTextStyle } from '@/utils/cell-style';

import { InteractiveCell } from './cells';
import { tableSliderRowTitleIdOf } from './scale-slider-merged-cell';
import {
  isSliderMergeInvalid,
  renderTableSliderTrackCell,
  startsTableSliderTrack,
} from './table-choice-group-scale-slider-in-table';
import type { RowSliderMergePlan } from './utils/scale-slider-row-merge';

const STICKY_BODY_Z = 10;

/** 미충족 묶음의 키를 한 글자로 잇는 구분자 — 묶음 키(그룹 id · 칸 id)에 나올 수 없는 글자 */
const INVALID_KEY_SEPARATOR = '\u0000';

// ── 행 단위 메모이제이션 컴포넌트 ──

interface VirtualizedRowProps {
  row: TableRow;
  rowIdx: number;
  gridRow: number | undefined;
  completed: boolean;
  visible: boolean;
  cachedHeight: number | undefined;
  estimatedHeight: number;
  questionId: string;
  value?: Record<string, unknown> | undefined;
  onChange?: ((value: Record<string, unknown>) => void) | undefined;
  sentinelRef: (el: HTMLElement | null) => void;
  measureRef: (el: HTMLElement | null) => void;
  stickyInfo?: StickyLeftInfo | undefined;
  applyCellBackground: boolean;
  /** 표 안 슬라이더 — 이 행의 병합 계획. 없으면 행 전체가 원본 칸이다 */
  sliderMergePlan?: RowSliderMergePlan | undefined;
  /** 행 제목 칸에 다는 id 의 범위 */
  sliderTitleIdScope: string;
  /** 머리글이 화면에 그려지는가 — 거짓이면 표 안 트랙이 머리에서 온 글자도 적는다 */
  sliderHeaderShown: boolean;
  /** 이 행의 미충족 슬라이더 묶음 키(`INVALID_KEY_SEPARATOR` 로 이은 글자) — 없으면 빈 글자 */
  invalidSliderKeys: string;
}

const VirtualizedRow = React.memo(
  function VirtualizedRow({
    row,
    gridRow,
    completed,
    visible,
    cachedHeight,
    estimatedHeight,
    questionId,
    value,
    onChange,
    sentinelRef,
    measureRef,
    stickyInfo,
    applyCellBackground,
    sliderMergePlan,
    sliderTitleIdScope,
    sliderHeaderShown,
    invalidSliderKeys,
  }: VirtualizedRowProps) {
    const stickyCount = stickyInfo?.stickyColCount ?? 0;
    // 병합 칸이 행의 첫 칸일 때 — 화면 진입 감지는 그 칸 요소로, 높이 측정은 그 칸을 꽉 채운 트랙으로 한다
    // (측정은 보일 때만). 칸의 바깥이 아니라 안쪽을 재야 보통 칸(안쪽 내용 래퍼를 잰다)과 같은 기준이다 —
    // 바깥 높이를 재면 자리 표시가 설 때 칸의 아래 선만큼 더해진다
    const firstMergedCellRef = useCallback(
      (element: HTMLDivElement | null) => {
        sentinelRef(element);
        if (visible) measureRef(element ? (element.firstElementChild as HTMLElement | null) : null);
      },
      [sentinelRef, measureRef, visible],
    );
    // 이 행의 기준 칸(첫 칸)이 병합 칸인가 — 그러면 잰 높이는 병합 칸의 자리 표시만 잡는다(아래 보통 칸)
    const firstCell = row.cells.find((cell) => !cell.isHidden);
    const mergedCellSetsRowHeight =
      firstCell !== undefined && startsTableSliderTrack(sliderMergePlan, firstCell);
    const invalidKeys = invalidSliderKeys ? invalidSliderKeys.split(INVALID_KEY_SEPARATOR) : [];
    return (
      <>
        {row.cells.map((cell, cellIndex) => {
          if (cell.isHidden) return null;

          const isFirstVisibleCell =
            cellIndex === 0 || row.cells.slice(0, cellIndex).every((c) => c.isHidden);
          // 표 안 슬라이더 — 보통 본문과 같은 길이다. 묶음의 첫 칸 자리에 병합 칸, 나머지 칸은 건너뛴다.
          // 화면 밖 행은 트랙 대신 높이만 잡는다(병합 칸은 고정 열이 아니라 늘 placeholder 대상이다)
          const sliderTrack = renderTableSliderTrackCell({
            plan: sliderMergePlan,
            cell,
            rowId: row.id,
            gridRow,
            questionId,
            value,
            onChange,
            isInvalid: (merge) => invalidKeys.includes(merge.slider.key),
            titleIdScope: sliderTitleIdScope,
            headerShown: sliderHeaderShown,
            cellRef: isFirstVisibleCell ? firstMergedCellRef : undefined,
            placeholder: visible ? undefined : (
              <div style={{ height: cachedHeight ?? estimatedHeight }} />
            ),
          });
          if (sliderTrack !== undefined) return sliderTrack;

          const col = cellIndex + 1;
          const rs = cell.rowspan || 1;
          const cs = cell.colspan || 1;
          const isSticky = cellIndex < stickyCount;
          const isLastSticky = isSticky && cellIndex === stickyCount - 1;
          // 좌측 sticky 정적 셀은 placeholder 대신 항상 실제 콘텐츠 렌더
          const renderContent = visible || isSticky;

          const style: React.CSSProperties = {
            gridRow: rs > 1 ? `${gridRow} / span ${rs}` : gridRow,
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

          return (
            <div
              key={cell.id}
              ref={isFirstVisibleCell ? sentinelRef : undefined}
              // 표 안 트랙이 선 행의 제목 칸 — 그 트랙의 낭독 이름이 이 요소를 가리킨다
              id={tableSliderRowTitleIdOf(sliderMergePlan, cell, sliderTitleIdScope)}
              className={cn(
                'min-w-0 p-2 [overflow-wrap:anywhere] transition-colors duration-200',
                getCellBorderClasses(cell),
                isSticky
                  ? completed
                    ? 'bg-green-50'
                    : 'bg-white'
                  : completed
                    ? 'bg-green-50/40'
                    : 'bg-white',
                getAlignmentClasses(cell.horizontalAlign, cell.verticalAlign),
              )}
              style={style}
              data-row-id={row.id}
              data-cell-id={cell.id}
              data-grid-cell
              {...getGridCellAria('gridcell', cs, rs)}
            >
              {renderContent ? (
                // visible=true일 때만 measureRef를 달아 정확한 높이 측정 (sticky 상시 렌더가 cache를 오염시키지 않도록)
                <div ref={isFirstVisibleCell && visible ? measureRef : undefined}>
                  <InteractiveCell
                    cell={cell}
                    questionId={questionId}
                    value={value}
                    onChange={onChange}
                    rowCells={row.cells}
                  />
                </div>
              ) : cachedHeight != null ? (
                // 잰 높이는 기준 칸의 안쪽 높이다. 기준 칸이 병합 칸(여백 없음)인 행에서는 그 칸의 자리 표시가
                // 행 높이를 잡으므로 여기에는 주지 않는다 — 주면 이 칸의 여백 · 테두리만큼 행이 커진다
                <div style={mergedCellSetsRowHeight ? undefined : { height: cachedHeight }}>
                  <span className="sr-only">{cell.content}</span>
                </div>
              ) : (
                <div style={{ height: estimatedHeight }}>
                  <span className="sr-only">{cell.content}</span>
                </div>
              )}
            </div>
          );
        })}
      </>
    );
  },
  // 커스텀 비교: visible, completed, row, stickyInfo 변경 시에만 리렌더
  (prev, next) =>
    prev.visible === next.visible &&
    prev.completed === next.completed &&
    prev.row === next.row &&
    prev.gridRow === next.gridRow &&
    prev.cachedHeight === next.cachedHeight &&
    prev.value === next.value &&
    prev.stickyInfo === next.stickyInfo &&
    prev.applyCellBackground === next.applyCellBackground &&
    prev.sliderMergePlan === next.sliderMergePlan &&
    prev.sliderTitleIdScope === next.sliderTitleIdScope &&
    prev.sliderHeaderShown === next.sliderHeaderShown &&
    prev.invalidSliderKeys === next.invalidSliderKeys,
);

// ── Props ──

interface VirtualizedTableGridProps {
  questionId: string;
  displayRows: TableRow[];
  visibleColumns: TableColumn[];
  rowCompletionMap: Map<string, boolean>;
  rowGridMap: Map<string, number>;
  value?: Record<string, unknown> | undefined;
  onChange?: ((value: Record<string, unknown>) => void) | undefined;
  renderSelectorRows?: (() => React.ReactNode) | undefined;
  /** 헤더와 같은 grid 폭 스타일 (resolveTableGridSizing) */
  gridSizing: React.CSSProperties;
  /** 화면 폭에 맞춰 줄인 표 — 본문 표식(fitTableMarker) */
  fitToWidth?: boolean | undefined;
  stickyInfo?: StickyLeftInfo | undefined;
  applyCellBackground: boolean;
  /** 표 안 슬라이더 — 행 id → 병합 계획(utils/scale-slider-row-merge). 없으면 모든 행이 원본 칸이다 */
  sliderMergePlans?: ReadonlyMap<string, RowSliderMergePlan> | undefined;
  /** 행 제목 칸에 다는 id 의 범위 — 보통 본문과 같은 값 */
  sliderTitleIdScope?: string | undefined;
  /** 머리글이 화면에 그려지는가 — 기본 참. 열 라벨을 숨긴 표는 거짓(표 안 트랙이 머리에서 온 글자도 적는다) */
  sliderHeaderShown?: boolean | undefined;
  /** 차단형 검증 위반 칸 — 표 안 트랙의 필수 강조에만 쓴다(원본 칸의 오류 링은 이 본문에서 그리지 않는다) */
  errorCellIds?: ReadonlySet<string> | undefined;
  // 컨테이너가 내부 세로 스크롤 영역일 때 IntersectionObserver root로 사용 (미지정 시 뷰포트)
  scrollRootRef?: React.RefObject<HTMLElement | null> | undefined;
}

// ── 메인 컴포넌트 ──

export const VirtualizedTableGrid = React.memo(function VirtualizedTableGrid({
  questionId,
  displayRows,
  visibleColumns,
  rowCompletionMap,
  rowGridMap,
  value,
  onChange,
  renderSelectorRows,
  gridSizing,
  fitToWidth = false,
  stickyInfo,
  applyCellBackground,
  sliderMergePlans,
  sliderTitleIdScope = '',
  sliderHeaderShown = true,
  errorCellIds,
  scrollRootRef,
}: VirtualizedTableGridProps) {
  useTablePerf(`VirtualizedTable(${displayRows.length}×${visibleColumns.length})`, {
    ...(scrollRootRef ? { containerRef: scrollRootRef } : {}),
  });

  const columnWidths = useMemo(
    () => visibleColumns.map((col) => col.width ?? 150),
    [visibleColumns],
  );

  const estimatedHeights = useRowHeights({ displayRows, columnWidths });
  const heightCache = useCellHeightCache(displayRows, columnWidths);
  const { isVisible, sentinelRef } = useRowVisibility(displayRows, scrollRootRef);

  return (
    <div
      {...fitTableMarker(fitToWidth)}
      role="rowgroup"
      className="mx-auto rounded-b-md border-r border-l border-gray-400 bg-white text-base"
      style={{
        display: 'grid',
        ...gridSizing,
      }}
    >
      {displayRows.map((row, rowIdx) => {
        const sliderMergePlan = sliderMergePlans?.get(row.id);
        return (
          <VirtualizedRow
            key={row.id}
            row={row}
            rowIdx={rowIdx}
            gridRow={rowGridMap.get(row.id)}
            completed={rowCompletionMap.get(row.id) ?? false}
            visible={isVisible(rowIdx)}
            cachedHeight={heightCache.get(row.id)}
            estimatedHeight={estimatedHeights[rowIdx] ?? 44}
            questionId={questionId}
            value={value}
            onChange={onChange}
            sentinelRef={sentinelRef(rowIdx)}
            measureRef={heightCache.measureRef(row.id)}
            stickyInfo={stickyInfo}
            applyCellBackground={applyCellBackground}
            sliderMergePlan={sliderMergePlan}
            sliderTitleIdScope={sliderTitleIdScope}
            sliderHeaderShown={sliderHeaderShown}
            invalidSliderKeys={
              sliderMergePlan
                ? sliderMergePlan.merges
                    .filter((merge) => isSliderMergeInvalid(merge, errorCellIds))
                    .map((merge) => merge.slider.key)
                    .join(INVALID_KEY_SEPARATOR)
                : ''
            }
          />
        );
      })}

      {renderSelectorRows?.()}
    </div>
  );
});
