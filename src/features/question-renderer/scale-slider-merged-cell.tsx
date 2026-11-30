'use client';

import type React from 'react';

import { SCALE_SLIDER_IN_TABLE_CELL_CLASS } from '@/features/question-renderer/scale-slider-in-table';
import type {
  RowSliderMerge,
  RowSliderMergePlan,
} from '@/features/question-renderer/utils/scale-slider-row-merge';
import {
  getCellBorderClasses,
  getGridCellAria,
} from '@/features/question-renderer/utils/table-grid-utils';
import { cn } from '@/lib/utils';
import type { TableCell } from '@/types/survey';

/**
 * 표 안 슬라이더의 **병합 칸** — 원본 표(격자)에서 슬라이더 묶음의 대상 칸 전체를 걸친 격자 칸 하나
 * (CONTEXT.md 「표 안 슬라이더」). 안에는 표 안 트랙 얼굴(`ScaleSliderInTable`) 하나만 둔다.
 *
 * ── 배선과 규칙 ──
 * - **자리는 병합 계획이 정한다**(utils/scale-slider-row-merge): 묶음의 첫 칸 자리에서 대상 칸 수만큼 걸친다.
 *   격자 본문의 직계 자식이어야 한다 — 표의 열 선을 안쪽으로 물려준다(subgrid). 사이에 감싸는 요소를 두면 열
 *   선이 끊겨 눈금이 머리글 열과 어긋난다. 같은 이유로 **자식은 표 안 트랙 얼굴 하나뿐**이다.
 * - **격자 역할은 원본 칸과 같다**: gridcell 이고 걸친 열 수를 `aria-colspan` 으로 알린다. 칸 표식
 *   (`data-cell-id`)은 묶음의 첫 칸 id 다 — 검증 안내의 「위치로 이동」이 미충족 묶음의 첫 칸을 찾는다.
 * - **선**: 아래 선은 원본 칸과 같고, 오른쪽 선은 병합 칸이 덮는 마지막 칸의 설정(`hideRightBorder`)을 따른다.
 *   안쪽 세로선(눈금 열과 척도 밖 열 사이)은 얼굴이 긋는다.
 * - **주지 않는 것**: 안쪽 여백 · 정렬(얼굴이 칸을 꽉 채운다) · 저작한 칸 배경색/글자색(쪽 색과 섞이면 답의
 *   색을 읽을 수 없다) · 오류 링과 보기 그룹 외곽선(미충족 강조는 얼굴이 `invalid` 로 한 번 그린다 — 둘 다
 *   주면 두 겹이다) · 좌측 고정(여러 열을 덮는 칸이 고정되면 가로로 밀 때 뒤쪽 열 위를 덮으며 따라온다.
 *   고정 열 안에서 시작하는 묶음은 병합 계획이 애초에 내지 않는다).
 * - 세로로는 그 행의 한 줄만 차지한다(세로 병합 칸이 낀 묶음도 계획이 내지 않는다).
 */

/** 병합 칸의 표식 — 테스트와 스타일이 원본 칸과 가른다 */
export const SCALE_SLIDER_MERGED_CELL_ATTRIBUTE = 'data-scale-slider-merged-cell';

interface ScaleSliderMergedCellProps {
  /** 병합 계획의 한 묶음 — 자리(시작 칸 · 걸치는 열 수)와 오른쪽 선을 읽는다 */
  merge: Pick<RowSliderMerge, 'startCellId' | 'startIndex' | 'span' | 'lastCell'>;
  rowId: string;
  /** 그 행의 격자 줄 */
  gridRow: number | undefined;
  /** 칸 요소 — 가상화 본문이 화면 진입을 살피는 데 쓴다 */
  cellRef?: React.Ref<HTMLDivElement> | undefined;
  /** 표 안 트랙 얼굴 하나(가상화 본문의 화면 밖 행은 높이만 잡는 자리 표시) */
  children: React.ReactNode;
}

export function ScaleSliderMergedCell({
  merge,
  rowId,
  gridRow,
  cellRef,
  children,
}: ScaleSliderMergedCellProps) {
  return (
    <div
      ref={cellRef}
      className={cn(
        'min-w-0 bg-white',
        getCellBorderClasses(merge.lastCell),
        // 반드시 마지막 — 표의 열 선을 안쪽으로 잇고 안쪽 여백을 없앤다
        SCALE_SLIDER_IN_TABLE_CELL_CLASS,
      )}
      style={{ gridRow, gridColumn: `${merge.startIndex + 1} / span ${merge.span}` }}
      data-row-id={rowId}
      data-cell-id={merge.startCellId}
      data-grid-cell
      {...{ [SCALE_SLIDER_MERGED_CELL_ATTRIBUTE]: '' }}
      {...getGridCellAria('gridcell', merge.span, 1)}
    >
      {children}
    </div>
  );
}

/**
 * 행 제목 칸 요소의 id — 슬라이더 묶음의 낭독 이름이 가리킨다. 호스트가 그 칸 요소에 달고 같은 값을 얼굴의
 * `ariaLabelledBy` 로 넘긴다. `scope` 는 표 인스턴스마다 다른 값(`useId`)이라 같은 문항이 한 화면에 둘 그려져도
 * 겹치지 않는다.
 */
export function scaleSliderRowTitleId(scope: string, cellId: string): string {
  return `${scope}-slider-row-title-${cellId}`;
}

/**
 * 이 칸이 그 행의 제목 칸이면 달 id — 병합이 없는 행 · 제목 칸이 아닌 칸은 undefined(id 를 달지 않는다).
 * 병합 칸을 그리는 격자(표 문항의 본문 둘 · 보기 소스 표의 격자 컴포넌트)가 원본 칸마다 부른다.
 */
export function tableSliderRowTitleIdOf(
  plan: Pick<RowSliderMergePlan, 'title'> | undefined,
  cell: Pick<TableCell, 'id'>,
  titleIdScope: string,
): string | undefined {
  return plan?.title.cellId === cell.id ? scaleSliderRowTitleId(titleIdScope, cell.id) : undefined;
}
