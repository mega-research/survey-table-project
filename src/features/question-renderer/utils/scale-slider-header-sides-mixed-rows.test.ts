import { describe, expect, it } from 'vitest';

import { resolveHeaderScaleSides } from '@/features/question-renderer/utils/scale-slider-header-sides';
import { planTableSliderMerges } from '@/features/question-renderer/utils/scale-slider-row-merge';
import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup, HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 머리글 쪽 색 판정 — **눈금 수 · 자리가 서로 다른 행이 섞인 표**.
 *
 * 머리글 칸의 색은 행마다의 「쪽」(부정 · 중립 · 긍정)이 모두 같을 때 입힌다 — 눈금 줄 가운데에서 잰 「자리」가
 * 같아야 하는 것이 아니다. 5점 행과 3점 행이 같은 열에서 시작하면 첫 열은 두 행 모두 부정이다(자리는 −2 칸과
 * −1 칸으로 다르다). 여러 열을 덮는 칸(구간)은 행마다 「그 칸이 덮는 눈금들의 가운데 자리의 쪽」을 먼저 구한 뒤
 * 행 사이에 견준다. 한 표의 기본 규칙은 옆 파일(scale-slider-header-sides.test.ts)이 본다.
 */

const CIRC = ['①', '②', '③', '④', '⑤', '⑥', '⑦'];

const head = (id: string, label: string, colspan = 1, rowspan = 1): HeaderCell => ({
  id,
  label,
  colspan,
  rowspan,
});
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });
const choice = (id: string, content: string, groupId: string, more: Partial<TableCell> = {}) =>
  ({ id, type: 'choice_opt', content, choiceGroupId: groupId, ...more }) satisfies TableCell;

/** 「제목 | (앞 칸) | 눈금 count 칸 | (뒤 칸)」 한 행 — 그룹 id 는 `g-<행 id>` */
function scaleRow(
  id: string,
  count: number,
  more: { before?: TableCell[]; after?: TableCell[] } = {},
): TableRow {
  return {
    id,
    label: id,
    cells: [
      text(`${id}-title`, id),
      ...(more.before ?? []),
      ...CIRC.slice(0, count).map((content, n) => choice(`${id}-t${n}`, content, `g-${id}`)),
      ...(more.after ?? []),
    ],
  };
}
/** 행의 칸 수를 표의 열 수에 맞춘다 — 남는 자리는 글자 칸 */
const padTo = (row: TableRow, length: number): TableRow => ({
  ...row,
  cells: [
    ...row.cells,
    ...Array.from({ length: length - row.cells.length }, (_, n) => text(`${row.id}-pad${n}`, '')),
  ],
});

/** 「구분 | 눈금 열 …」 — 열 id 는 c0(구분), c1 … */
const plainColumns = (count: number): TableColumn[] =>
  Array.from({ length: count }, (_, n) => ({ id: `c${n}`, label: n === 0 ? '구분' : `열${n}` }));

interface TableInput {
  columns: TableColumn[];
  rows: TableRow[];
  headerGrid?: HeaderCell[][];
  /** 행 id → 그 행 그룹의 방향(기본 긍정 오른쪽) */
  directions?: Record<string, ScaleSliderDirection>;
}

function sidesOf(table: TableInput) {
  const choiceGroups: ChoiceGroup[] = table.rows.map((row) => ({
    id: `g-${row.id}`,
    groupKey: `g-${row.id}`,
    type: 'radio',
    label: row.id,
    scaleSlider: table.directions?.[row.id] ?? 'positive-right',
  }));
  const plans = planTableSliderMerges({
    columns: table.columns,
    headerGrid: table.headerGrid,
    rows: table.rows,
    choiceGroups,
    ungroupedSelectionType: null,
  });
  // 두 행 모두 트랙이 선 표인지 — 한 행이 폴백이면 견줄 것이 없어 빈 대조로 통과한다
  expect([...plans.keys()].sort()).toEqual(table.rows.map((row) => row.id).sort());
  return Object.fromEntries(
    resolveHeaderScaleSides({ plans, columns: table.columns, headerGrid: table.headerGrid }),
  );
}

describe('같은 열에서 시작하는 5점 행과 3점 행', () => {
  // r1: 눈금 c1~c5 · r2: 눈금 c1~c3
  const rows = [scaleRow('r1', 5), padTo(scaleRow('r2', 3), 6)];

  it('두 행 모두 부정인 첫 열은 부정이다 — 가운데에서 잰 자리는 달라도 쪽이 같다', () => {
    expect(sidesOf({ columns: plainColumns(6), rows })).toMatchObject({ c1: 'negative' });
  });

  it('열마다: 쪽이 같은 열만 색을 입고, 한 행에서만 눈금인 열은 그 행의 쪽이다', () => {
    // c1: 부정 · 부정 / c2: 부정 · 중립(3점의 가운데) / c3: 중립 · 긍정 / c4 · c5: 5점 행만 — 긍정
    expect(sidesOf({ columns: plainColumns(6), rows })).toEqual({
      c1: 'negative',
      c4: 'positive',
      c5: 'positive',
    });
  });

  it('긍정 방향이 둘 다 왼쪽이면 통째로 뒤집힌다', () => {
    expect(
      sidesOf({
        columns: plainColumns(6),
        rows,
        directions: { r1: 'positive-left', r2: 'positive-left' },
      }),
    ).toEqual({ c1: 'positive', c4: 'negative', c5: 'negative' });
  });

  it('방향이 서로 반대인 행은 쪽이 갈려 첫 열에 색이 없다', () => {
    const sides = sidesOf({
      columns: plainColumns(6),
      rows,
      directions: { r1: 'positive-right', r2: 'positive-left' },
    });
    expect(sides).not.toHaveProperty('c1');
  });
});

describe('눈금 수가 다른 행이 섞인 표의 구간 칸', () => {
  // r1: 눈금 c1~c7 · r2: 눈금 c1~c5
  const rows = [scaleRow('r1', 7), padTo(scaleRow('r2', 5), 8)];
  const columns = plainColumns(8);

  it('행마다 구간의 가운데 자리의 쪽을 구해, 모두 같을 때만 그 쪽이다', () => {
    const sides = sidesOf({
      columns,
      rows,
      headerGrid: [
        [
          head('h-item', '구분'),
          // c1~c2: 7점 부정 · 5점 부정 → 부정
          head('h-low', '낮음', 2),
          // c3~c4: 7점은 가운데(c4)보다 왼쪽이라 부정 · 5점은 가운데(c3)보다 오른쪽이라 긍정 → 없음
          head('h-mid', '중간', 2),
          // c5: 7점 긍정 · 5점 긍정(끝 눈금) → 긍정
          head('h-c5', '높음'),
          // c6~c7: 7점 행만 — 긍정
          head('h-high', '매우 높음', 2),
        ],
      ],
    });
    expect(sides).toEqual({ 'h-low': 'negative', 'h-c5': 'positive', 'h-high': 'positive' });
  });

  it('구간 칸이 한 행의 눈금 줄 전체면(그 행의 제목 줄) 색이 없다', () => {
    const sides = sidesOf({
      columns,
      rows,
      headerGrid: [
        [head('h-item', '구분'), head('h-five', '앞 다섯', 5), head('h-rest', '뒤 둘', 2)],
      ],
    });
    // c1~c5 는 5점 행의 눈금 줄 전체다. c6~c7 은 7점 행의 안쪽 일부 — 긍정
    expect(sides).toEqual({ 'h-rest': 'positive' });
  });

  it('구간 칸이 한 행의 눈금 줄 밖으로 넘치면 색이 없다', () => {
    const sides = sidesOf({
      columns,
      rows,
      headerGrid: [
        [
          head('h-item', '구분'),
          head('h-a', '앞', 4),
          // c5~c6: 5점 행의 끝 눈금(c5)과 그 밖(c6)을 함께 덮는다
          head('h-b', '걸침', 2),
          head('h-c', '끝'),
        ],
      ],
    });
    expect(sides).not.toHaveProperty('h-b');
    // c1~c4: 7점 — 가운데(c4)의 왼쪽이라 부정 · 5점 — 가운데(c3)의 왼쪽(c2.5)이라 부정
    expect(sides).toMatchObject({ 'h-a': 'negative', 'h-c': 'positive' });
  });
});

describe('한 행에서는 눈금 · 다른 행에서는 척도 밖인 열', () => {
  it('쪽이 같아 보여도 색이 없다 — 척도 밖 보기의 열은 눈금 열이 아니다', () => {
    // r1: 눈금 c1~c4 · r2: 눈금 c1~c3 + 척도 밖 c4
    const rows = [
      scaleRow('r1', 4),
      scaleRow('r2', 3, {
        after: [choice('r2-dk', '모름', 'g-r2', { excludeFromMean: true })],
      }),
    ];
    const sides = sidesOf({ columns: plainColumns(5), rows });
    expect(sides).not.toHaveProperty('c4');
    // c1: 4점 부정 · 3점 부정
    expect(sides).toMatchObject({ c1: 'negative' });
  });
});
