'use client';

import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import { FileText } from 'lucide-react';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useElementWidth } from '@/features/question-renderer/hooks/use-element-width';
import { useFitTableToWidth } from '@/features/question-renderer/hooks/use-fit-table-to-width';
import { useHorizontalScrollIndicators } from '@/features/question-renderer/hooks/use-horizontal-scroll-indicators';
import { usePageStickyThreshold } from '@/features/question-renderer/hooks/use-page-sticky-threshold';
import { useScrollLeftSync } from '@/features/question-renderer/hooks/use-scroll-left-sync';
import { expandHeaderGrid } from '@/features/question-renderer/utils/expand-header-grid';
import type { HeaderOverflowDirection } from '@/features/question-renderer/utils/mobile-piece-arrangement';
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
  narrowCellsMarker,
  resolveTableGridSizing,
} from '@/features/question-renderer/utils/table-grid-utils';
import { cn } from '@/lib/utils';
import { HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';
import { getCellBackgroundStyle, getCellTextClassName, getCellTextStyle } from '@/utils/cell-style';
import { type CellOutlineEdges, outlineBoxShadow } from './utils/choice-group-outline';
import { resolveHeaderScaleSides } from './utils/scale-slider-header-sides';
import type { RowSliderMerge, RowSliderMergePlan } from './utils/scale-slider-row-merge';

import { PreviewCell } from './cells';
import { ScaleSliderMergedCell, tableSliderRowTitleIdOf } from './scale-slider-merged-cell';
import { SCALE_SLIDER_HEADER_TINT_CLASS } from './scale-slider-style';
import { HEADER_SCROLL_CLASS, TableScrollControls } from './table-scroll-controls';

// text-base: rowgroup 컨테이너의 text-sm 상속을 끊는다 — 척도형(라디오/체크박스/랭킹)
// 테이블은 응답 선택지 라벨이 헤더에 실리므로 본문(14px)보다 큰 16px 로 읽혀야 한다.
// whitespace-pre-wrap: 머리글의 줄바꿈과 연속 공백을 적은 그대로 그린다(「•     •     •」 — 본문 글자 칸과 같다).
// 공백을 합치는 pre-line 이면 편집을 끝내는 순간 간격이 줄어 막힌 것처럼 보인다. 응답 화면 머리글도 같은 값이다.
const HEADER_CELL_CLASS =
  'flex items-center justify-center border-r border-b border-gray-400 bg-gray-50 px-4 py-3 text-center text-base font-medium whitespace-pre-wrap';

const EMPTY_LABEL = <span className="text-sm text-gray-400 italic" />;

/**
 * **칸 대신 병합 칸을 그리는 길** — 표 안 슬라이더 전용(CONTEXT.md 「표 안 슬라이더」). 보기 소스 표의 호스트만
 * 넘긴다. `renderCell` 은 칸의 내용만 덮어 그려 열 걸침을 바꿀 수 없어서, 슬라이더 묶음의 칸들을 한 칸으로
 * 합치는 자리는 이 길로 받는다.
 *
 * - 격자는 행의 병합 계획(utils/scale-slider-row-merge)대로 **묶음의 첫 칸 자리에 병합 칸 하나를 걸쳐 그리고
 *   묶음의 나머지 칸은 그리지 않는다.** 계획에 없는 칸 · 계획이 없는 행은 원본 칸 그대로다.
 * - 병합 칸(scale-slider-merged-cell)은 원본 칸과 같이 격자 본문의 직계 자식이다 — 표의 열 선을 안쪽으로
 *   물려준다(subgrid). 그 안에 그릴 표 안 트랙은 선택 쓰기가 호스트의 것이라 호스트가 그린다(`renderTrack`).
 * - **좌측 고정 열 수는 격자만 안다**(스크롤 뷰포트 폭을 재서 정한다). 그래서 계획을 값이 아니라 함수로 받아
 *   그 수를 넘겨 부른다 — 고정 열 안에서 시작하는 묶음을 병합하지 않는 규칙은 계획 한 곳에 있다.
 * - 계획이 고른 행 제목 칸에는 낭독 이름이 가리킬 id 를 단다(병합이 선 행에만).
 * - **머리글 쪽 색**: 같은 계획(트랙이 실제로 선 행)에서 머리글 칸의 쪽을 받아(utils/scale-slider-header-sides)
 *   쪽이 정해진 칸에 쪽의 바탕과 표식(`data-scale-side`)을 단다. 계획을 격자만 갖고 있어 머리글 색도 격자가
 *   입힌다. 클래스 병합이 머리글의 기본 바탕을 덮고, 저작 배경색이 있는 칸은 판정이 싣지 않는다. 트랙이
 *   하나도 서지 않은 표는 머리글이 종전과 같다.
 */
export interface TablePreviewSliderTrackCells {
  /**
   * 좌측 고정 열 수를 받아 행 id → 병합 계획을 낸다. 표의 구조가 바뀔 때만 새 함수여야 한다(격자가 이 참조로
   * 계획을 메모한다)
   */
  planMerges: (stickyColumnCount: number) => ReadonlyMap<string, RowSliderMergePlan>;
  /** 병합 칸 안에 그릴 표 안 트랙 하나(`ScaleSliderInTable`) — 병합 칸의 유일한 자식이 된다 */
  renderTrack: (merge: RowSliderMerge, plan: RowSliderMergePlan, row: TableRow) => React.ReactNode;
  /** 행 제목 칸 id 의 범위 — 호스트가 트랙에 넘기는 `ariaLabelledBy` 와 같은 범위여야 한다 */
  titleIdScope: string;
}

interface TablePreviewProps {
  tableTitle?: string | undefined;
  columns?: TableColumn[] | undefined;
  rows?: TableRow[] | undefined;
  tableHeaderGrid?: HeaderCell[][] | undefined;
  className?: string | undefined;
  /** CardContent 패딩 오버라이드 — 모바일 드릴다운 상세처럼 카드 여백 없이 붙여야 하는 곳용 */
  contentClassName?: string | undefined;
  hideColumnLabels?: boolean | undefined;
  /** 좌측 고정 열 개수. null/undefined = 자동 판정, 0 = 고정 안 함, 1 이상 = 명시 지정 */
  stickyColumnCount?: number | null | undefined;
  /** 화면 폭에 맞춰 표 줄이기 — 모바일 모드가 아닐 때 열 폭을 비율로 줄인다 (켜면 좌측 고정 열 없음) */
  fitTableToWidth?: boolean | undefined;
  /** 셀 콘텐츠 렌더 오버라이드. undefined/null 반환 시 기본 PreviewCell 로 폴백. */
  renderCell?: (cell: TableCell, row: TableRow) => React.ReactNode;
  /**
   * 셀별 표시선(변 단위). 격자 두께를 건드리지 않도록 inset box-shadow 로 그린다.
   * 보기 그룹 미충족 표시가 쓴다 — `errorCellIds`(칸마다 사방 ring)와 달리 덩어리
   * 바깥 변만 낸다.
   */
  cellOutlineEdges?: ReadonlyMap<string, CellOutlineEdges> | undefined;
  stickyHeader?: boolean | undefined;
  preserveRowHeights?: boolean | undefined;
  /**
   * 보기 옵션(choice_opt) 셀의 컨트롤 종류. 질문 타입/그룹에서 내려준다. 미지정 시 checkbox.
   * - 'radio' | 'checkbox': 모든 보기 옵션 셀에 동일 적용(비그룹/단일 타입)
   * - (cell) => 'radio' | 'checkbox': 셀별 해석(그룹 혼합 — getGroupTypeOfCell 등)
   */
  choiceControlType?:
    'radio' | 'checkbox' | ((cell: TableCell) => 'radio' | 'checkbox') | undefined;
  scrollLeftRef?: React.MutableRefObject<number> | undefined;
  resetScrollKey?: string | number | undefined;
  errorCellIds?: Set<string> | undefined;
  getCellInstanceId?: ((cell: TableCell, row: TableRow) => string) | undefined;
  /** 데스크톱 표에서만 셀별 배경색을 렌더한다. 모바일 원본 표는 기존 배경을 보존한다. */
  applyCellBackground?: boolean | undefined;
  /**
   * 표가 자리보다 좁을 때 놓이는 쪽 — 기본은 가운데. 넓은 화면의 행 단위 배치는 `start` 로 왼쪽에 붙인다
   * (같은 줄의 척도 슬라이더·행 제목이 왼쪽 정렬이라 가운데에 두면 축이 둘이 된다).
   */
  align?: 'center' | 'start' | undefined;
  /**
   * 좁은 칸 모드 — 조각 한 화면 칸 수가 적용된 원본 표 조각 전용(칸 폭 46px 안팎). 칸 안쪽 좌우 여백을 줄이고,
   * 흐림 띠를 좁혀 마지막으로 보이는 칸을 덮지 않게 하며, 좌측 고정 열을 쓰지 않는다(균등 폭이라 고정할 이름
   * 열이 없고 px 누적 오프셋도 뜻이 없다). 열 폭 자체는 호출자가 `columns[].width` 로 넘긴다.
   */
  narrowCells?: boolean | undefined;
  /**
   * 머리 글자를 넘길 방향(머리 칸 id → 방향, 다단 헤더가 없으면 열 id) — 좁은 칸 모드에서 글자가 칸에
   * 들어가지 않을 때만 그 방향으로 넘겨 그린다. 판정은 utils/mobile-piece-arrangement 의
   * `resolveHeaderOverflowDirections`.
   */
  headerOverflow?: ReadonlyMap<string, HeaderOverflowDirection> | undefined;
  /**
   * 칸 대신 병합 칸을 그리는 길 — 표 안 슬라이더를 그리는 호스트(보기 소스 표)만 넘긴다. 넘기지 않으면 모든
   * 칸이 종전대로 원본 칸이다(`TablePreviewSliderTrackCells`).
   */
  sliderTrackCells?: TablePreviewSliderTrackCells | undefined;
}

/** 좁은 칸 모드의 머리 칸 — 좌우 여백과 글자 크기를 줄인다(46px 칸에 16px 여백이면 글자 자리가 14px 뿐이다) */
const NARROW_HEADER_CELL_CLASS = 'px-1 text-sm';

/**
 * 머리 글자 넘김 — 글자가 칸에 들어가면 지금처럼 가운데, 넘치면 세로선이 숨겨진 이웃 쪽으로 넘겨 그린다.
 * 측정 없이 CSS 로 가른다: 안쪽 글자 상자의 폭이 `min-content`(가장 긴 낱말)이고 `min-width: 100%` 다.
 * 가장 긴 낱말이 칸에 들어가면 상자가 칸을 채워 지금처럼 가운데 정렬·낱말 단위 줄바꿈이고, 안 들어가면 상자가
 * 그 낱말만큼만 커지며 붙인 쪽의 반대로 흘러나간다(넘치는 양이 가장 적다). 낱말 안에서는 꺾지 않는다
 * (`word-break: keep-all`) — 꺾으면 한 글자씩 세로로 선다. 중국어판은 전역 규칙이 낱말 단위를 풀어 지금처럼
 * 칸 안에서 꺾인다. 넘친 글자가 뒤따르는 이웃 칸의 배경에 덮이지 않게 칸을 한 층 올린다.
 */
const HEADER_OVERFLOW_CELL_CLASS: Record<Exclude<HeaderOverflowDirection, 'none'>, string> = {
  right: 'relative z-[1] justify-start',
  left: 'relative z-[1] justify-end',
  both: 'relative z-[1] justify-center',
};
const HEADER_OVERFLOW_TEXT_CLASS =
  'inline-block w-min min-w-full shrink-0 text-center break-keep whitespace-pre-wrap';

export const TablePreview = React.memo(function TablePreview({
  tableTitle,
  columns = [],
  rows = [],
  tableHeaderGrid,
  className,
  contentClassName,
  hideColumnLabels = false,
  stickyColumnCount,
  fitTableToWidth = false,
  renderCell,
  cellOutlineEdges,
  stickyHeader = true,
  preserveRowHeights = false,
  choiceControlType = 'checkbox',
  scrollLeftRef,
  resetScrollKey,
  errorCellIds,
  getCellInstanceId,
  applyCellBackground = true,
  align = 'center',
  narrowCells = false,
  headerOverflow,
  sliderTrackCells,
}: TablePreviewProps) {
  const alignClass = align === 'start' ? undefined : 'mx-auto';
  // 화면 폭에 맞춰 줄이기는 패드 폭에서만 — 데스크톱은 지정한 px 그대로, 휴대폰은 모바일 표시 방식
  const fitToWidth = useFitTableToWidth(fitTableToWidth);

  // 열 좌측 경계 누적 px — 스크롤 컨트롤의 "잘린 열 정렬" 페이징용
  const columnStops = useMemo(() => {
    const stops: number[] = [0];
    let acc = 0;
    for (const col of columns) {
      acc += col.width || 150;
      stops.push(acc);
    }
    return stops;
  }, [columns]);

  // 가로 스크롤: 헤더/바디 별도 컨테이너 + 썸-버튼 컨트롤 + 좌우 그라디언트 힌트 + sticky 좌측 열
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const headerScrollRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const body = tableContainerRef.current;
    if (!body || !scrollLeftRef) return;
    const restoredScrollLeft = Math.min(
      Math.max(0, scrollLeftRef.current),
      Math.max(0, body.scrollWidth - body.clientWidth),
    );
    scrollLeftRef.current = restoredScrollLeft;
    body.scrollLeft = restoredScrollLeft;
    if (headerScrollRef.current) headerScrollRef.current.scrollLeft = restoredScrollLeft;
  }, [columns, rows, scrollLeftRef]);

  useLayoutEffect(() => {
    if (resetScrollKey === undefined || !scrollLeftRef) return;
    scrollLeftRef.current = 0;
    if (tableContainerRef.current) tableContainerRef.current.scrollLeft = 0;
    if (headerScrollRef.current) headerScrollRef.current.scrollLeft = 0;
  }, [resetScrollKey, scrollLeftRef]);

  const { canScrollLeft, canScrollRight } = useHorizontalScrollIndicators(tableContainerRef, {
    deps: [columns.length, rows.length],
  });

  // 페이지 sticky 헤더(이중 스크롤 컨테이너) 사용 여부 — 본문이 뷰포트 대비 충분히
  // 길 때만. 짧은 표는 헤더를 본문과 같은 스크롤 컨테이너에 넣어(단일 컨테이너)
  // 세로 스크롤 중 헤더 고정 턱 걸림과 가로 스크롤 헤더/본문 동기화 지연을 없앤다.
  // (interactive-table-response 와 동일 정책 — 표-소스 radio/checkbox 응답도
  //  이 컴포넌트로 렌더되므로 응답 페이지 UX 에 직접 영향)
  const pageSticky = usePageStickyThreshold(tableContainerRef, { disabled: !stickyHeader }, [
    columns.length === 0 || rows.length === 0,
  ]);

  // 헤더가 null이거나 단일 컨테이너 모드면 동기화 불필요
  useScrollLeftSync(headerScrollRef, tableContainerRef, hideColumnLabels || !pageSticky);

  // 단일 → 이중 컨테이너 전환 시 갓 마운트된 헤더 컨테이너를 본문 위치로 정렬
  useEffect(() => {
    if (!pageSticky) return;
    const header = headerScrollRef.current;
    const body = tableContainerRef.current;
    if (header && body && header.scrollLeft !== body.scrollLeft) {
      header.scrollLeft = body.scrollLeft;
    }
  }, [pageSticky]);

  // 스크롤 뷰포트 실측 폭 — 좁은 화면에서 넓은 텍스트 열이 sticky로 화면을 다
  // 덮지 않도록 누적 sticky 너비 상한 계산에 사용.
  const scrollViewportWidth = useElementWidth(tableContainerRef, columns.length === 0 || fitToWidth);

  const stickyInfo = useMemo<StickyLeftInfo | undefined>(() => {
    // 화면 폭에 맞춰 줄인 표는 넘치지 않아 고정할 이유가 없고, px 누적 오프셋이 비율로 줄어든 열과 어긋난다
    if (columns.length === 0 || fitToWidth || narrowCells) return undefined;
    const maxStickyWidth =
      scrollViewportWidth > 0 ? scrollViewportWidth * STICKY_MAX_VIEWPORT_RATIO : undefined;
    return computeStickyLeftColumns(columns, rows, maxStickyWidth, stickyColumnCount);
  }, [columns, rows, scrollViewportWidth, stickyColumnCount, fitToWidth, narrowCells]);
  const stickyCount = stickyInfo?.stickyColCount ?? 0;

  // 표 안 슬라이더의 행 병합 계획 — 고정 열 수가 정해진 뒤에 받는다(고정 열 안에서 시작하는 묶음은 계획에 없다).
  // 길을 넘기지 않은 사용처는 계획이 없어 아래 본문이 종전과 같은 칸을 그린다.
  const planSliderMerges = sliderTrackCells?.planMerges;
  const sliderMergePlans = useMemo(
    () => planSliderMerges?.(stickyCount),
    [planSliderMerges, stickyCount],
  );

  // 표 안 슬라이더의 머리글 쪽 색 — 트랙이 실제로 선 행(위 계획)과 이 격자가 그리는 머리글에서 「머리글 칸 →
  // 쪽」(utils/scale-slider-header-sides). 길을 넘기지 않은 사용처와 트랙이 하나도 서지 않은 표는 빈 맵이다.
  const headerScaleSides = useMemo(
    () => resolveHeaderScaleSides({ plans: sliderMergePlans, columns, headerGrid: tableHeaderGrid }),
    [sliderMergePlans, columns, tableHeaderGrid],
  );

  const gridContainerStyle = useMemo<React.CSSProperties>(
    () => ({ display: 'grid', ...resolveTableGridSizing(columns, fitToWidth) }),
    [columns, fitToWidth],
  );

  if (columns.length === 0 || rows.length === 0) {
    return (
      <Card className={className}>
        <CardContent className="p-8">
          <div className="text-center text-gray-500">
            <FileText className="mx-auto mb-4 h-12 w-12 text-gray-400" />
            <p>테이블을 구성해주세요</p>
            <p className="text-sm">열과 행을 추가하여 테이블을 만들어보세요</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const minHeight = stickyInfo && stickyInfo.stickyColCount > 0 ? HEADER_ROW_MIN_HEIGHT : undefined;

  // 좁은 칸 모드의 머리 칸 — 여백·글자 크기, 그리고 넘길 방향이 정해진 칸은 넘김 클래스
  const narrowHeaderClass = (headerId: string) => {
    if (!narrowCells) return undefined;
    const direction = headerOverflow?.get(headerId) ?? 'none';
    return cn(
      NARROW_HEADER_CELL_CLASS,
      direction !== 'none' && HEADER_OVERFLOW_CELL_CLASS[direction],
    );
  };
  const renderHeaderLabel = (headerId: string, label: string) => {
    if (!label) return EMPTY_LABEL;
    const direction = narrowCells ? (headerOverflow?.get(headerId) ?? 'none') : 'none';
    if (direction === 'none') return label;
    return (
      <span className={HEADER_OVERFLOW_TEXT_CLASS} data-header-overflow={direction}>
        {label}
      </span>
    );
  };

  // 헤더 셀 렌더 — 다단계(tableHeaderGrid) 또는 단일 행(fallback). sticky 적용 포함.
  const renderHeaderCells = () => {
    if (hideColumnLabels) return null;

    if (tableHeaderGrid && tableHeaderGrid.length > 0) {
      return expandHeaderGrid(tableHeaderGrid).map(
        ({ cell, startCol, colSpan, rowSpan, gridColumn, gridRow }) => {
          // 쪽 색이 정해진 칸은 저작 배경색을 입히지 않는다 — 쪽 색이 이긴다(scale-slider-header-sides)
          const scaleSide = headerScaleSides.get(cell.id);
          const style: React.CSSProperties = {
            gridRow,
            gridColumn,
            minHeight,
            ...getHeaderCellStickyStyle(startCol, colSpan, stickyInfo),
            ...(scaleSide ? undefined : getCellBackgroundStyle(cell)),
            ...getCellTextStyle(cell),
          };

          return (
            <div
              key={cell.id}
              className={cn(
                HEADER_CELL_CLASS,
                getCellTextClassName(cell),
                getHeaderRightBorderClass(cell, startCol + colSpan - 1, columns.length),
                narrowHeaderClass(cell.id),
                scaleSide && SCALE_SLIDER_HEADER_TINT_CLASS[scaleSide],
              )}
              style={style}
              data-scale-side={scaleSide}
              {...getGridCellAria('columnheader', colSpan, rowSpan)}
            >
              {renderHeaderLabel(cell.id, cell.label)}
            </div>
          );
        },
      );
    }

    // 단일 행 헤더 (폴백) — 명시적 grid-column으로 sticky 좌표 보장
    return columns.map((column, colIdx) => {
      if (column.isHeaderHidden) return null;
      const startCol = colIdx + 1;
      const cs = column.colspan || 1;

      const scaleSide = headerScaleSides.get(column.id);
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
            HEADER_CELL_CLASS,
            getCellTextClassName(column),
            getHeaderRightBorderClass(column, startCol + cs - 1, columns.length),
            narrowHeaderClass(column.id),
            scaleSide && SCALE_SLIDER_HEADER_TINT_CLASS[scaleSide],
          )}
          style={style}
          data-scale-side={scaleSide}
          {...getGridCellAria('columnheader', cs)}
        >
          {renderHeaderLabel(column.id, column.label)}
        </div>
      );
    });
  };

  const headerRowCount = hideColumnLabels
    ? 0
    : tableHeaderGrid && tableHeaderGrid.length > 0
      ? tableHeaderGrid.length
      : 1;

  return (
    <Card className={className}>
      {tableTitle && (
        <CardHeader>
          <CardTitle>{tableTitle}</CardTitle>
        </CardHeader>
      )}
      {/* CardContent 기본 pt-0 — 제목(CardHeader) 없는 표는 위 여백이 0이라 표가 상단에
          붙는다. 아래(p-6)와 대칭이 되도록 제목 없을 때만 pt-6을 준다.
          contentClassName 은 이 기본을 덮는 호출자 오버라이드 (cn 뒤쪽 우선). */}
      <CardContent className={cn(tableTitle ? undefined : 'pt-6', contentClassName)}>
        <div className="relative">
          <div
            role="grid"
            aria-rowcount={headerRowCount + rows.length}
            aria-colcount={columns.length}
          >
            {/* 가로 스크롤 컨트롤 + (선택적) 헤더 라벨. pageSticky(긴 표)일 때만
                페이지 스크롤 기준 sticky — 짧은 표는 헤더를 본문 스크롤 컨테이너
                안에 함께 렌더한다(단일 컨테이너).
                컨트롤은 hideColumnLabels 여부와 무관하게 렌더한다 — 헤더 라벨을 숨긴
                넓은 표도 가로 스크롤 수단이 필요하기 때문. */}
            <div
              className={cn(
                'bg-white',
                pageSticky && 'sticky top-0 z-30 print:static print:z-auto',
              )}
            >
              <TableScrollControls
                scrollRef={tableContainerRef}
                canScrollLeft={canScrollLeft}
                canScrollRight={canScrollRight}
                columnStops={columnStops}
              />
              {pageSticky && !hideColumnLabels && (
                <div className="relative">
                  {/* TablePreview 바디는 좌우 패딩이 없으므로 헤더도 px-0 으로 맞춘다
                      (HEADER_SCROLL_CLASS 의 모바일 px-4 는 바디도 px-4 인
                      interactive-table-response 전용 — 여기 남으면 헤더/바디가 16px 어긋난다) */}
                  <div ref={headerScrollRef} className={cn(HEADER_SCROLL_CLASS, 'px-0')}>
                    <div
                      role="rowgroup"
                      className={cn(
                      alignClass,
                      'rounded-t-md border-t border-r border-l border-gray-400 bg-gray-50 text-base',
                    )}
                      style={gridContainerStyle}
                    >
                      {renderHeaderCells()}
                    </div>
                  </div>
                  {/* 우측 페이드 — 오른쪽에 아직 열이 더 있다는 시각 힌트 */}
                  {canScrollRight && (
                    <div
                      aria-hidden="true"
                      className={cn(
                        'pointer-events-none absolute inset-y-0 right-0 z-20 transform-gpu bg-gradient-to-l from-gray-50 via-gray-50/60 to-transparent print:hidden',
                        narrowCells ? 'w-3' : 'w-12',
                      )}
                    />
                  )}
                  {canScrollLeft && (
                    <div
                      aria-hidden="true"
                      className={cn(
                        'pointer-events-none absolute inset-y-0 left-0 z-20 transform-gpu bg-gradient-to-r from-gray-50/80 to-transparent print:hidden',
                        narrowCells ? 'w-3' : 'w-6',
                      )}
                    />
                  )}
                </div>
              )}
            </div>

            {/* 바디: 가로 스크롤 + 우측/좌측 페이드. relative 래퍼로 페이드를 우측에
                고정한다(스크롤 컨테이너 안에 두면 콘텐츠와 함께 밀려 힌트 효과가 사라진다).
                잘린 셀 텍스트가 있는 바디는 bg-white 이므로 from-white 로 페이드아웃시킨다. */}
            <div className="relative">
              {/* iOS WebKit blank-tile 회피: -webkit-overflow-scrolling: touch +
                  display:grid + position:sticky 조합이 오른쪽 셀 미페인트를 유발한다.
                  iOS 13+ 모멘텀 스크롤은 기본이라 제거해도 무손실. 재추가 금지.
                  (interactive-table-response.tsx 와 동일 조치) */}
              <div
                ref={tableContainerRef}
                data-testid="table-preview-scroll"
                onScroll={(event) => {
                  if (scrollLeftRef) scrollLeftRef.current = event.currentTarget.scrollLeft;
                }}
                // 모바일은 상단 스크롤 컨트롤이 스크롤 수단이므로 네이티브 가로
                // 스크롤바를 숨긴다 — 표 아래 회색 띠(이중 스크롤 표시) 제거
                className="overflow-x-auto max-md:[scrollbar-width:none] max-md:[-ms-overflow-style:none] print:overflow-visible max-md:[&::-webkit-scrollbar]:hidden"
              >
                {/* 단일 컨테이너 모드(짧은 표): 헤더를 본문과 같은 스크롤 컨테이너에
                    넣어 가로 스크롤이 native 로 완전 동기된다 (sync 훅 미사용).
                    key 명시: pageSticky 전환 시 React 가 헤더 div 를 본문 div 로
                    오재사용하지 않게 한다. */}
                {!pageSticky && !hideColumnLabels && (
                  <div
                    key="in-scroll-header"
                    role="rowgroup"
                    className={cn(
                      alignClass,
                      'rounded-t-md border-t border-r border-l border-gray-400 bg-gray-50 text-base',
                    )}
                    style={gridContainerStyle}
                  >
                    {renderHeaderCells()}
                  </div>
                )}
                <div
                  key="table-body"
                  {...fitTableMarker(fitToWidth)}
                  {...narrowCellsMarker(narrowCells)}
                  role="rowgroup"
                  className={cn(
                    alignClass,
                    'rounded-b-md border-r border-l border-gray-400 bg-white text-base',
                    hideColumnLabels && 'rounded-t-md border-t',
                  )}
                  style={gridContainerStyle}
                >
                  {rows.map((row) => {
                    const sliderMergePlan = sliderMergePlans?.get(row.id);
                    return row.cells.map((cell, cellIndex) => {
                      if (cell.isHidden || cell._isContinuation) return null;
                      // 표 안 슬라이더 — 묶음의 첫 칸 자리에 병합 칸을 걸쳐 그리고 나머지 칸은 건너뛴다.
                      // 줄은 원본 칸과 같이 자동 배치다(걸친 열 뒤의 칸이 같은 줄에 이어 선다).
                      const sliderMerge = sliderMergePlan?.mergeByCellId.get(cell.id);
                      if (sliderTrackCells && sliderMergePlan && sliderMerge) {
                        if (sliderMerge.startCellId !== cell.id) return null;
                        return (
                          <ScaleSliderMergedCell
                            key={`${row.id}:${cell.id}`}
                            merge={sliderMerge}
                            rowId={row.id}
                            gridRow={undefined}
                          >
                            {sliderTrackCells.renderTrack(sliderMerge, sliderMergePlan, row)}
                          </ScaleSliderMergedCell>
                        );
                      }
                      const col = cellIndex + 1;
                      const cs = cell.colspan || 1;
                      const rs = cell.rowspan || 1;
                      const isSticky = cellIndex < stickyCount;
                      const isLastSticky = isSticky && cellIndex === stickyCount - 1;

                      const style: React.CSSProperties = {
                        gridColumn: cs > 1 ? `${col} / span ${cs}` : col,
                        ...(rs > 1 ? { gridRow: `span ${rs}` } : {}),
                      };
                      if (preserveRowHeights) {
                        const preservedHeight = row.height ?? row.minHeight;
                        if (preservedHeight !== undefined) {
                          style.minHeight = `${preservedHeight}px`;
                        }
                      }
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
                          key={`${row.id}:${cell.id}`}
                          // 표 안 슬라이더의 행 제목 칸 — 그 행 트랙의 낭독 이름이 가리킨다(병합이 선 행에만)
                          id={
                            sliderTrackCells
                              ? tableSliderRowTitleIdOf(
                                  sliderMergePlan,
                                  cell,
                                  sliderTrackCells.titleIdScope,
                                )
                              : undefined
                          }
                          className={cn(
                            'min-w-0 bg-white',
                            // 좁은 칸 모드 — 46px 안팎의 칸에 컨트롤과 번호가 들어가게 좌우 여백을 줄인다
                            narrowCells ? 'px-0.5 py-3' : 'p-3',
                            getCellBorderClasses(cell),
                            getAlignmentClasses(cell.horizontalAlign, cell.verticalAlign),
                            errorCellIds?.has(cell.id) && 'ring-2 ring-red-300 ring-inset',
                          )}
                          style={{
                            ...style,
                            ...(outlineBoxShadow(cellOutlineEdges?.get(cell.id))
                              ? { boxShadow: outlineBoxShadow(cellOutlineEdges?.get(cell.id)) }
                              : {}),
                          }}
                          data-row-id={row.id}
                          data-testid={`cell-${cell.id}`}
                          data-cell-id={cell.id}
                          data-cell-instance-id={getCellInstanceId?.(cell, row)}
                          {...getGridCellAria('gridcell', cs, rs)}
                        >
                          {(() => {
                            const override = renderCell?.(cell, row);
                            if (override !== undefined && override !== null) return override;
                            // choice_opt 셀만 리졸버 호출(그룹 혼합 대응). 그 외 셀은 무시.
                            const resolvedChoiceType =
                              typeof choiceControlType === 'function'
                                ? cell.type === 'choice_opt'
                                  ? choiceControlType(cell)
                                  : 'checkbox'
                                : choiceControlType;
                            return (
                              <PreviewCell cell={cell} choiceControlType={resolvedChoiceType} />
                            );
                          })()}
                        </div>
                      );
                    });
                  })}
                </div>
              </div>
              {/* 우측 페이드 — 잘린 셀 내용 위로 깔려 "오른쪽에 더 있다"를 알린다 */}
              {canScrollRight && (
                <div
                  aria-hidden="true"
                  // 좁은 칸 모드 — 띠가 넓으면 마지막으로 보이는 칸을 통째로 덮는다
                  className={cn(
                    'pointer-events-none absolute inset-y-0 right-0 z-20 transform-gpu bg-gradient-to-l from-black/10 to-transparent print:hidden',
                    narrowCells ? 'w-3' : 'w-12',
                  )}
                />
              )}
              {canScrollLeft && (
                <div
                  aria-hidden="true"
                  className={cn(
                    'pointer-events-none absolute inset-y-0 left-0 z-20 transform-gpu bg-gradient-to-r from-black/10 to-transparent print:hidden',
                    narrowCells ? 'w-3' : 'w-6',
                  )}
                />
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
});
