import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';
import type { TableCell } from '@/types/survey';
import { getCellBackgroundStyle, getCellTextStyle } from '@/utils/cell-style';

import { type CellOutlineEdges, outlineBoxShadow } from './choice-group-outline';
import {
  STICKY_BODY_Z,
  type StickyLeftInfo,
  getAlignmentClasses,
  getCellBorderClasses,
} from './table-grid-utils';

/**
 * 위반 칸 링을 그림자 값으로 — `ring-2 ring-red-300 ring-inset` 과 같은 모양. 인라인 그림자(마지막 고정 열의
 * 경계 그림자)가 있는 칸은 링 클래스의 box-shadow 가 인라인 값에 덮이므로 같은 값에 잇는다.
 */
const INVALID_RING_SHADOW = 'inset 0 0 0 2px var(--color-red-300, #fca5a5)';

/**
 * 위반 칸의 링을 인라인 그림자에 잇는다 — 인라인 box-shadow(마지막 고정 열의 경계 그림자 등)가 있으면 링 클래스의
 * box-shadow 가 그 값에 덮여 링이 보이지 않는다. 인라인 그림자가 없으면 그대로 돌려준다(링 클래스로 충분하다).
 * 본문 칸과 머리글로 올린 입력칸이 함께 쓴다.
 */
export function withInvalidRingShadow(style: CSSProperties): CSSProperties {
  if (!style.boxShadow) return style;
  return { ...style, boxShadow: `${String(style.boxShadow)}, ${INVALID_RING_SHADOW}` };
}

export interface BodyCellPresentation {
  style: CSSProperties;
  className: string;
  /** 낭독용 열 · 행 걸침(getGridCellAria) — 저작한 칸 걸침이다(끼운 줄은 세지 않는다) */
  colspan: number;
  rowspan: number;
}

/**
 * 원본 표 본문 칸 하나의 자리와 모양 — 보통 본문(interactive-table-response)과 행이 많은 표의 가상화 본문
 * (virtualized-table-grid)이 이 함수 하나로 그린다. 두 본문이 따로 갖던 동안 가상화 본문에만 행 완료 초록
 * 배경이 남고(2026-08-06 에 보통 본문에서만 걷었다) 끼운 줄을 가로지르는 병합 · 보기 그룹 외곽선 · 오류 링이
 * 빠졌다(2026-12-03 아키텍처 리뷰 D1). 칸 안 내용 · 화면 밖 자리 표시 · 높이 측정은 각 본문의 몫이다.
 */
export function resolveBodyCellPresentation({
  cell,
  cellIndex,
  gridRow,
  stickyInfo,
  applyCellBackground,
  outlineEdges,
  invalid,
}: {
  cell: TableCell;
  /** 행 안 칸 순서(row.cells 인덱스) — 격자 열 자리이자 좌측 고정 열 판정 */
  cellIndex: number;
  gridRow: number | undefined;
  stickyInfo: StickyLeftInfo | undefined;
  applyCellBackground: boolean;
  /** 미충족 필수 보기 그룹의 덩어리 외곽선 — 그룹에 든 칸이면(바깥 변이 없어도) 칸 링 대신 변 표시선을 그린다 */
  outlineEdges: CellOutlineEdges | undefined;
  /** 차단형 검증 위반 칸인가 — 외곽선이 없을 때만 칸 링을 두른다 */
  invalid: boolean;
}): BodyCellPresentation {
  const stickyCount = stickyInfo?.stickyColCount ?? 0;
  const col = cellIndex + 1;
  const rowspan = cell.rowspan || 1;
  const colspan = cell.colspan || 1;
  const isSticky = cellIndex < stickyCount;
  const isLastSticky = isSticky && cellIndex === stickyCount - 1;

  // 격자에서 덮는 줄 수 — 표 안에 끼운 버튼 줄을 가로지르는 병합 칸은 그 줄까지 덮는다.
  const gridSpan = rowspan + (cell._gridRowSpanExtra ?? 0);
  const style: CSSProperties = {
    gridRow: gridSpan > 1 ? `${gridRow} / span ${gridSpan}` : gridRow,
    gridColumn: colspan > 1 ? `${col} / span ${colspan}` : col,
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
  const outline = outlineBoxShadow(outlineEdges);
  if (outline) {
    style.boxShadow = style.boxShadow ? `${style.boxShadow}, ${outline}` : outline;
  }
  // 단독 링은 보기 그룹 밖의 위반 칸에만 — 그룹에 든 칸은 바깥 변이 없는 한가운데 칸이어도 그룹 외곽선이 대신한다
  // (그림자 글자로 판정하면 한가운데 칸만 따로 링을 둘러 그 칸을 따로 채워야 하는 것처럼 보인다)
  const ring = invalid && !outlineEdges;

  return {
    style: ring ? withInvalidRingShadow(style) : style,
    className: cn(
      'min-w-0 p-2 [overflow-wrap:anywhere] transition-colors duration-200',
      getCellBorderClasses(cell),
      // 행 완료 초록 배경은 칠하지 않는다(2026-08-06 피드백 — 입력 중 배경 변화가 거슬림).
      // sticky 셀은 뒤가 비치면 안 되므로 불투명 배경은 유지한다.
      'bg-white',
      getAlignmentClasses(cell.horizontalAlign, cell.verticalAlign),
      ring && 'ring-2 ring-red-300 ring-inset',
    ),
    colspan,
    rowspan,
  };
}
