import type { HeaderCell, TableColumn } from '@/types/survey';
import { getCellBackgroundStyle } from '@/utils/cell-style';

import { expandHeaderGrid } from './expand-header-grid';
import type { ScaleSliderSide } from './scale-slider';
import type { RowSliderMerge } from './scale-slider-row-merge';

/**
 * 표 안 슬라이더의 **머리글 쪽 색 판정** — 원본 표(격자)의 머리글 칸마다 어느 쪽(부정 · 중립 · 긍정)의 바탕을
 * 입는가, 또는 입지 않는가(CONTEXT.md 「표 안 슬라이더」). 행마다 타일 줄을 그리지 않는 대신 머리글이 「어느
 * 쪽이 좋은 답인가」를 알린다. 표를 그리는 두 호스트(표 문항 · 보기 소스 표)의 머리글 렌더가 이 결과만 읽는다.
 *
 * ── 배선과 규칙 ──
 * - **재료는 트랙이 실제로 선 행이다** — 행 병합 계획(scale-slider-row-merge)의 병합만 읽는다. 슬라이더로 못
 *   그리는 행(폴백) · 좌측 고정 열 때문에 병합되지 않은 묶음은 재료가 아니다. 트랙이 하나도 없는 표(계획이
 *   비었거나 없다 — 꺼진 표 · 좁은 화면 포함)는 아무 칸도 정하지 않는다.
 * - **입력은 격자가 실제로 그리는 열과 머리글 격자다**(계획을 낼 때 넘긴 것과 같은 것 — 병합의 열 자리가 이
 *   열의 인덱스다). 머리글 격자가 있으면 그 칸들을, 없으면 열 정의의 머리글(열 걸침 포함, 가려진 머리글 제외)을
 *   본다 — 두 호스트의 머리글 렌더가 가르는 것과 같은 조건이다. 결과의 키는 머리글 칸 id(없으면 열 id)다.
 * - **눈금 열의 부호 있는 자리**: 눈금 n(0부터, 전체 count)의 자리는 눈금 줄 정가운데에서 잰 `n − (count−1)/2`
 *   이고, 긍정 방향이 왼쪽이면 부호를 뒤집는다. 음수면 부정 · 0 이면 중립 · 양수면 긍정 — 슬라이더 모델의
 *   눈금 쪽(scale-slider 의 쪽 계산)과 같은 규칙이다. 반 칸을 정수로 다루려고 두 배로 견준다. 방향은 모델의
 *   쪽에서 거꾸로 읽지 않고 계획이 실은 값(`slider.direction`)을 쓴다.
 * - **행 사이에 견주는 것은 자리가 아니라 쪽이다.** 머리글 칸마다, 그 칸에 걸치는 트랙 행마다 쪽을 먼저 구하고
 *   그 쪽이 **모두 같을 때만** 정해진다. 5점 행과 3점 행이 같은 열에서 시작하면 첫 열의 자리는 다르지만(−2 칸 ·
 *   −1 칸) 둘 다 부정이라 부정이다. 한 행이라도 쪽이 다르면(행마다 방향이 반대인 표 등) 없음이다. 방향이 반대인
 *   두 행도 정가운데 열은 둘 다 중립이라 중립으로 정해진다. 그 칸에 걸치지 않는 행은 말하지 않는다 — 한
 *   행에서만 눈금인 열은 그 행의 쪽이다.
 * - **머리글 칸마다**(세로 병합은 보지 않는다 — 열로만 가른다)
 *   - 덮는 열이 전부 눈금 열이어야 한다. 눈금 열이 아닌 열(질문 · 「모름」 · 입력칸)을 하나라도 덮으면 없음이다.
 *     어느 트랙 행에서 척도 밖 보기가 선 열은, 다른 행에서 눈금 열이어도 눈금 열이 아니다.
 *   - 걸치는 트랙마다 **그 눈금 줄의 안쪽 일부**여야 한다. 눈금 줄 전체를 덮는 칸(제목 줄)과 눈금 줄 밖으로
 *     넘치는 칸(두 묶음의 눈금 줄을 함께 덮는 칸)은 없음이다 — 눈금 수가 다른 행이 섞인 표에서는 한 행의 눈금
 *     줄 전체이거나 한 행의 눈금 줄을 넘치는 칸도 그렇다.
 *   - 행의 쪽은 그 행에서 덮는 첫 열과 끝 열의 자리 평균의 부호다 — 한 열짜리 칸은 그 열의 쪽, 여러 열을 덮는
 *     칸(구간)은 구간의 가운데 자리의 쪽(모델의 구간 쪽과 같은 규칙). 짝수 눈금의 가운데 두 칸을 덮는 「보통」은
 *     중립이다.
 *   - **저작자가 배경색을 준 칸은 없음이다**(칸마다 · 「전체 헤더 스타일」 어느 쪽으로 줬든 같은 필드다) —
 *     저작한 색이 이긴다. 머리글 렌더가 배경을 입히는 것과 같은 판정(`getCellBackgroundStyle`)으로 본다.
 * - 머리글은 행의 답에 따라 변하지 않는다 — 구조에만 의존하는 순수 함수라 호스트가 메모한다.
 */

/** 판정이 읽는 병합의 재료 — 병합 칸의 자리와 눈금 수 · 방향 */
type HeaderSideMerge = Pick<RowSliderMerge, 'startIndex' | 'span' | 'leadingOffScaleCount'> & {
  slider: {
    direction: RowSliderMerge['slider']['direction'];
    model: { ticks: { length: number } };
  };
};

export interface ResolveHeaderScaleSidesInput {
  /**
   * 행 id → 병합 계획(`planTableSliderMerges` 의 결과) — 트랙이 실제로 선 행만 실려 있다. 표 안 트랙을 그리지
   * 않는 화면은 넘기지 않는다(undefined)
   */
  plans: ReadonlyMap<string, { merges: readonly HeaderSideMerge[] }> | undefined;
  /** 격자가 그리는 열 — 계획을 낼 때 넘긴 열과 같다 */
  columns: readonly TableColumn[];
  /** 격자가 그리는 머리글 격자 — 계획을 낼 때 넘긴 것과 같다. 없으면 열 정의의 머리글을 본다 */
  headerGrid: HeaderCell[][] | undefined;
}

const NO_SIDES: ReadonlyMap<string, ScaleSliderSide> = new Map();

/** 눈금 줄 하나 — 열 범위(0부터, 양끝 포함)와 방향. 눈금 수는 범위의 길이다 */
interface TickRun {
  first: number;
  last: number;
  /** 긍정 방향이 왼쪽이면 −1 — 부호 있는 자리에 곱한다 */
  flip: 1 | -1;
}

interface HeaderPlacement {
  id: string;
  /** 덮는 첫 열(0부터) */
  first: number;
  /** 덮는 끝 열(0부터) */
  last: number;
  authoredBackground: boolean;
}

/** 격자가 그리는 머리글 칸 — 두 호스트의 머리글 렌더와 같은 조건으로 가른다 */
function placeHeaders(
  columns: readonly TableColumn[],
  headerGrid: HeaderCell[][] | undefined,
): HeaderPlacement[] {
  if (headerGrid && headerGrid.length > 0) {
    return expandHeaderGrid(headerGrid).map(({ cell, startCol, colSpan }) => ({
      id: cell.id,
      first: startCol - 1,
      last: startCol - 1 + colSpan - 1,
      authoredBackground: getCellBackgroundStyle(cell) !== undefined,
    }));
  }
  const placements: HeaderPlacement[] = [];
  columns.forEach((column, index) => {
    if (column.isHeaderHidden) return;
    placements.push({
      id: column.id,
      first: index,
      last: index + (column.colspan || 1) - 1,
      authoredBackground: getCellBackgroundStyle(column) !== undefined,
    });
  });
  return placements;
}

function sideOfSignedPosition(position: number): ScaleSliderSide {
  if (position === 0) return 'neutral';
  return position < 0 ? 'negative' : 'positive';
}

/** 머리글 칸 id(머리글 격자가 없는 표는 열 id) → 쪽. 쪽이 없는 칸은 싣지 않는다 */
export function resolveHeaderScaleSides(
  input: ResolveHeaderScaleSidesInput,
): ReadonlyMap<string, ScaleSliderSide> {
  const { plans } = input;
  if (!plans || plans.size === 0) return NO_SIDES;

  // 어느 트랙 행에서든 척도 밖 보기가 선 열 — 다른 행에서 눈금 열이어도 눈금 열로 보지 않는다
  const offScaleColumns = new Set<number>();
  // 눈금 줄 — 자리 · 방향이 같은 줄은 한 번만 둔다(행이 많은 표에서 머리글 칸마다 행 수만큼 돌지 않게)
  const tickRuns = new Map<string, TickRun>();

  for (const plan of plans.values()) {
    for (const merge of plan.merges) {
      const count = merge.slider.model.ticks.length;
      const firstTick = merge.startIndex + merge.leadingOffScaleCount;
      const lastTick = firstTick + count - 1;
      const flip = merge.slider.direction === 'positive-left' ? -1 : 1;
      // 눈금 줄 앞뒤에 붙은 척도 밖 보기의 열
      for (let column = merge.startIndex; column < merge.startIndex + merge.span; column++) {
        if (column < firstTick || column > lastTick) offScaleColumns.add(column);
      }
      tickRuns.set(`${firstTick}:${lastTick}:${flip}`, { first: firstTick, last: lastTick, flip });
    }
  }
  if (tickRuns.size === 0) return NO_SIDES;

  const sides = new Map<string, ScaleSliderSide>();
  for (const header of placeHeaders(input.columns, input.headerGrid)) {
    if (header.authoredBackground) continue;
    const { first, last } = header;
    let coversOffScale = false;
    for (let column = first; column <= last; column++) {
      if (offScaleColumns.has(column)) {
        coversOffScale = true;
        break;
      }
    }
    if (coversOffScale) continue;
    // 걸치는 눈금 줄마다 그 줄의 안쪽 일부여야 하고(줄 전체 = 제목 줄도, 줄 밖으로 넘치는 칸도 아니다), 줄마다의
    // 쪽이 모두 같아야 한다. 걸치는 줄이 하나도 없으면 눈금 열의 칸이 아니다
    let side: ScaleSliderSide | null | undefined;
    for (const run of tickRuns.values()) {
      if (run.last < first || run.first > last) continue;
      const within = run.first <= first && last <= run.last;
      const whole = run.first === first && run.last === last;
      if (!within || whole) {
        side = null;
        break;
      }
      // 그 줄에서 덮는 첫 눈금과 끝 눈금의 부호 있는 자리(두 배)의 합 — 구간의 가운데 자리의 부호와 같다
      const count = run.last - run.first + 1;
      const center = 2 * (first - run.first) + 2 * (last - run.first) - 2 * (count - 1);
      const runSide = sideOfSignedPosition(run.flip * center);
      if (side === undefined) side = runSide;
      else if (side !== runSide) {
        side = null;
        break;
      }
    }
    if (side) sides.set(header.id, side);
  }
  return sides.size === 0 ? NO_SIDES : sides;
}
