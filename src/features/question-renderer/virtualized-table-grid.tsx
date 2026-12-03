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
 *   그려지지 않게 한다. 원본 칸의 오류 링 · 보기 그룹 외곽선도 같은 식으로 행마다 글자로 받는다.
 *
 * 원본 칸의 자리 · 모양(병합 · 끼운 줄 · 고정 열 · 배경 · 외곽선 · 오류 링)과 같은 행 라디오 묶음은 보통 본문과
 * 같은 함수다(`utils/table-body-cell` · `utils/table-radio-groups`). 따로 갖던 동안 이 본문에만 행 완료 초록
 * 배경이 남고 라디오 묶음 · 끼운 줄 병합 · 외곽선 · 오류 링이 빠졌다(2026-12-03 아키텍처 리뷰 D1). 이 본문의 몫은
 * 화면 밖 자리 표시와 높이 측정뿐이다.
 */
import React, { useCallback, useMemo } from 'react';

import { useCellHeightCache } from '@/features/question-renderer/hooks/use-cell-height-cache';
import { useRowHeights } from '@/features/question-renderer/hooks/use-row-heights';
import { useRowVisibility } from '@/features/question-renderer/hooks/use-row-visibility';
import { useTablePerf } from '@/features/question-renderer/hooks/use-table-perf';
import { resolveBodyCellPresentation } from '@/features/question-renderer/utils/table-body-cell';
import {
  type StickyLeftInfo,
  fitTableMarker,
  getGridCellAria,
} from '@/features/question-renderer/utils/table-grid-utils';
import {
  buildRadioGroupBuckets,
  resolveRadioGroupProps,
} from '@/features/question-renderer/utils/table-radio-groups';
import type { TableColumn, TableRow } from '@/types/survey';

import { InteractiveCell } from './cells';
import { tableSliderRowTitleIdOf } from './scale-slider-merged-cell';
import {
  isSliderMergeInvalid,
  renderTableSliderTrackCell,
  startsTableSliderTrack,
} from './table-choice-group-scale-slider-in-table';
import type { CellOutlineEdges } from './utils/choice-group-outline';
import type { RowSliderMergePlan } from './utils/scale-slider-row-merge';

/** 미충족 묶음의 키를 한 글자로 잇는 구분자 — 묶음 키(그룹 id · 칸 id)에 나올 수 없는 글자 */
const INVALID_KEY_SEPARATOR = '\u0000';
/** 외곽선 키 안에서 칸 id 와 변 표시를 가르는 글자 — 칸 id 에 나올 수 없는 글자 */
const OUTLINE_FIELD_SEPARATOR = '\u0001';

/** 이 행의 원본 칸 중 위반 칸 id 를 잇는 글자 — 오류 칸 집합이 바뀌어도 이 행 몫이 같으면 다시 그리지 않는다 */
function rowInvalidCellKeys(row: TableRow, errorCellIds: ReadonlySet<string> | undefined): string {
  if (!errorCellIds || errorCellIds.size === 0) return '';
  return row.cells
    .filter((cell) => errorCellIds.has(cell.id))
    .map((cell) => cell.id)
    .join(INVALID_KEY_SEPARATOR);
}

/** 이 행의 보기 그룹 외곽선을 잇는 글자 — 칸 id 와 네 변(위 · 오른쪽 · 아래 · 왼쪽) 표시 */
function rowOutlineKey(
  row: TableRow,
  cellOutlineEdges: ReadonlyMap<string, CellOutlineEdges> | undefined,
): string {
  if (!cellOutlineEdges || cellOutlineEdges.size === 0) return '';
  return row.cells
    .flatMap((cell) => {
      const edges = cellOutlineEdges.get(cell.id);
      if (!edges) return [];
      const flags = [edges.top, edges.right, edges.bottom, edges.left].map((on) => (on ? '1' : '0'));
      return [`${cell.id}${OUTLINE_FIELD_SEPARATOR}${flags.join('')}`];
    })
    .join(INVALID_KEY_SEPARATOR);
}

function decodeOutlineKey(key: string): Map<string, CellOutlineEdges> {
  const edgesByCell = new Map<string, CellOutlineEdges>();
  if (!key) return edgesByCell;
  for (const part of key.split(INVALID_KEY_SEPARATOR)) {
    const [cellId, flags = ''] = part.split(OUTLINE_FIELD_SEPARATOR);
    if (!cellId) continue;
    edgesByCell.set(cellId, {
      top: flags[0] === '1',
      right: flags[1] === '1',
      bottom: flags[2] === '1',
      left: flags[3] === '1',
    });
  }
  return edgesByCell;
}

// ── 행 단위 메모이제이션 컴포넌트 ──

interface VirtualizedRowProps {
  row: TableRow;
  rowIdx: number;
  gridRow: number | undefined;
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
  /** 이 행의 원본 칸 중 위반 칸 id(`rowInvalidCellKeys`) — 없으면 빈 글자 */
  invalidCellKeys: string;
  /** 이 행의 보기 그룹 외곽선(`rowOutlineKey`) — 없으면 빈 글자 */
  outlineKey: string;
}

const VirtualizedRow = React.memo(
  function VirtualizedRow({
    row,
    gridRow,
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
    invalidCellKeys,
    outlineKey,
  }: VirtualizedRowProps) {
    const stickyCount = stickyInfo?.stickyColCount ?? 0;
    const invalidCells = new Set(invalidCellKeys ? invalidCellKeys.split(INVALID_KEY_SEPARATOR) : []);
    const outlineEdges = decodeOutlineKey(outlineKey);
    // 같은 행 라디오 묶음 — 보통 본문과 같은 함수다(한 칸을 고르면 묶음의 다른 칸 답이 풀린다)
    const radioGroupBuckets = buildRadioGroupBuckets(row);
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

          // 좌측 sticky 정적 셀은 placeholder 대신 항상 실제 콘텐츠 렌더
          const renderContent = visible || cellIndex < stickyCount;
          // 칸의 자리 · 모양은 보통 본문과 같은 함수 하나다(utils/table-body-cell)
          const { style, className, colspan, rowspan } = resolveBodyCellPresentation({
            cell,
            cellIndex,
            gridRow,
            stickyInfo,
            applyCellBackground,
            outlineEdges: outlineEdges.get(cell.id),
            invalid: invalidCells.has(cell.id),
          });

          return (
            <div
              key={cell.id}
              ref={isFirstVisibleCell ? sentinelRef : undefined}
              // 표 안 트랙이 선 행의 제목 칸 — 그 트랙의 낭독 이름이 이 요소를 가리킨다
              id={tableSliderRowTitleIdOf(sliderMergePlan, cell, sliderTitleIdScope)}
              className={className}
              style={style}
              data-row-id={row.id}
              data-cell-id={cell.id}
              data-grid-cell
              {...getGridCellAria('gridcell', colspan, rowspan)}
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
                    {...resolveRadioGroupProps(cell, row.id, radioGroupBuckets)}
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
  // 커스텀 비교: 이 행을 그리는 데 쓰는 값이 바뀔 때만 리렌더 — 새 prop 을 더하면 여기에도 더한다
  (prev, next) =>
    prev.visible === next.visible &&
    prev.row === next.row &&
    prev.gridRow === next.gridRow &&
    prev.cachedHeight === next.cachedHeight &&
    prev.value === next.value &&
    prev.stickyInfo === next.stickyInfo &&
    prev.applyCellBackground === next.applyCellBackground &&
    prev.sliderMergePlan === next.sliderMergePlan &&
    prev.sliderTitleIdScope === next.sliderTitleIdScope &&
    prev.sliderHeaderShown === next.sliderHeaderShown &&
    prev.invalidSliderKeys === next.invalidSliderKeys &&
    prev.invalidCellKeys === next.invalidCellKeys &&
    prev.outlineKey === next.outlineKey,
);

// ── Props ──

interface VirtualizedTableGridProps {
  questionId: string;
  displayRows: TableRow[];
  visibleColumns: TableColumn[];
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
  /** 차단형 검증 위반 칸 — 원본 칸의 오류 링과 표 안 트랙의 필수 강조(보통 본문과 같다) */
  errorCellIds?: ReadonlySet<string> | undefined;
  /** 미충족 필수 보기 그룹의 덩어리 외곽선 — 이 칸들은 칸 링 대신 변 표시선을 그린다(보통 본문과 같다) */
  cellOutlineEdges?: ReadonlyMap<string, CellOutlineEdges> | undefined;
  // 컨테이너가 내부 세로 스크롤 영역일 때 IntersectionObserver root로 사용 (미지정 시 뷰포트)
  scrollRootRef?: React.RefObject<HTMLElement | null> | undefined;
}

// ── 메인 컴포넌트 ──

export const VirtualizedTableGrid = React.memo(function VirtualizedTableGrid({
  questionId,
  displayRows,
  visibleColumns,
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
  cellOutlineEdges,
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
  // 행마다 접은 오류 · 외곽선 키 — 행 · 오류 · 외곽선이 바뀔 때만 다시 센다. 스크롤로 가시 행만 바뀌는 렌더에서
  // 칸 전부를 다시 훑지 않는다.
  const invalidKeyByRow = useMemo(
    () => new Map(displayRows.map((row) => [row.id, rowInvalidCellKeys(row, errorCellIds)])),
    [displayRows, errorCellIds],
  );
  const outlineKeyByRow = useMemo(
    () => new Map(displayRows.map((row) => [row.id, rowOutlineKey(row, cellOutlineEdges)])),
    [displayRows, cellOutlineEdges],
  );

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
            invalidCellKeys={invalidKeyByRow.get(row.id) ?? ''}
            outlineKey={outlineKeyByRow.get(row.id) ?? ''}
          />
        );
      })}

      {renderSelectorRows?.()}
    </div>
  );
});
