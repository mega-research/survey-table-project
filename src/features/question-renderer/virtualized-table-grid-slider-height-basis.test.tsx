import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { planTableSliderMerges } from '@/features/question-renderer/utils/scale-slider-row-merge';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { VirtualizedTableGrid } from './virtualized-table-grid';

/**
 * 가상화 본문 — **잰 높이와 화면 밖 자리 표시가 같은 기준인가**(표 안 트랙이 행의 첫 칸일 때).
 *
 * 화면에 있던 행이 화면 밖으로 나가면 잰 높이로 자리만 잡는다. 재는 값과 자리 표시에 적용하는 값의 기준(칸의
 * 바깥 높이인가 · 여백과 테두리 안쪽 높이인가)이 다르면 그 행이 나갈 때 높이가 달라진다 — 2026-11-30 리뷰:
 * 병합 칸이 첫 칸인 행은 칸의 바깥 높이를 재서, 다른 칸의 여백 · 테두리 안쪽에 다시 적용했다(행이 17px 커진다).
 *
 * jsdom 은 배치를 하지 않는다. 측정 함수(`getBoundingClientRect`)를 요소 종류별 높이로 바꿔 두고, 자리 표시가
 * 선 뒤의 행 높이를 칸의 클래스(안쪽 여백 `p-2` = 16px · 아래 선 `border-b` = 1px)로 다시 셈해 견준다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));
// 행 높이 추정은 canvas 로 글자를 잰다 — jsdom 에는 canvas 가 없다. 추정값은 이 파일이 보는 것이 아니다
vi.mock('@/features/question-renderer/hooks/use-row-heights', () => ({
  useRowHeights: ({ displayRows }: { displayRows: readonly unknown[] }) => displayRows.map(() => 44),
}));
// 어느 행이 화면에 있는지는 테스트가 정한다 — 화면 진입 감지(IntersectionObserver)는 이 파일이 보는 것이 아니다
const visibility = vi.hoisted(() => ({ visible: true }));
vi.mock('@/features/question-renderer/hooks/use-row-visibility', () => {
  const noop = () => {};
  return {
    useRowVisibility: () => ({ isVisible: () => visibility.visible, sentinelRef: () => noop }),
  };
});

/** 화면에 있을 때의 실제 행 높이(칸의 바깥 높이 — 아래 선 포함) */
const ROW_HEIGHT = 61;
const BORDER_BOTTOM = 1;
const PADDING_Y = 16;
/** 보통 칸이 첫 칸인 행 — 그 칸 안쪽 내용의 높이 */
const PLAIN_CONTENT_HEIGHT = 26;

const rectOfHeight = (height: number): DOMRect =>
  ({ height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  visibility.visible = true;
  // 측정은 다음 프레임에 한다 — 바로 돌려 캐시에 들어가게 한다
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
  // 배치 결과 흉내: 병합 칸의 바깥 높이는 행 높이, 그 안을 꽉 채운 트랙은 아래 선만큼 낮다.
  // 보통 칸 안쪽 내용 래퍼(입력 요소를 품은 div)는 내용 높이다
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.hasAttribute('data-scale-slider-merged-cell')) return rectOfHeight(ROW_HEIGHT);
    if (this.dataset['face'] === 'in-table') return rectOfHeight(ROW_HEIGHT - BORDER_BOTTOM);
    if (this.parentElement?.hasAttribute('data-grid-cell')) return rectOfHeight(PLAIN_CONTENT_HEIGHT);
    return rectOfHeight(0);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const TICKS = ['①', '②', '③', '④', '⑤'];
const scaleCells = (rowId: string): TableCell[] =>
  TICKS.map((content, n) => ({
    id: `${rowId}-sat${n}`,
    type: 'choice_opt',
    content,
    choiceGroupId: `g-${rowId}`,
  }));
const memo = (rowId: string): TableCell => ({ id: `${rowId}-memo`, type: 'input', content: '' });
const title = (rowId: string): TableCell => ({ id: `${rowId}-item`, type: 'text', content: rowId });

const scaleColumns: TableColumn[] = TICKS.map((label, n) => ({ id: `s${n}`, label, width: 80 }));
const memoColumn: TableColumn = { id: 'memo', label: '의견', width: 200 };
const titleColumn: TableColumn = { id: 'item', label: '구분', width: 190 };

interface TableShape {
  columns: TableColumn[];
  rows: TableRow[];
}
/** 제목 열이 없는 표 — 병합 칸이 행의 첫 칸이고 뒤에 입력칸이 있다 */
const trackFirst: TableShape = {
  columns: [...scaleColumns, memoColumn],
  rows: ['r1', 'r2'].map((id) => ({ id, label: id, cells: [...scaleCells(id), memo(id)] })),
};
/** 제목 열이 있는 표 — 보통 칸이 행의 첫 칸이다 */
const titleFirst: TableShape = {
  columns: [titleColumn, ...scaleColumns, memoColumn],
  rows: ['r1', 'r2'].map((id) => ({
    id,
    label: id,
    cells: [title(id), ...scaleCells(id), memo(id)],
  })),
};

/** 본문 하나 — 부를 때마다 행 완료 맵을 새로 만들어 메모된 본문이 다시 그려지게 한다(화면 진입 여부는 위 모킹이 답한다) */
function gridOf({ columns, rows }: TableShape) {
  const choiceGroups: ChoiceGroup[] = rows.map((row) => ({
    id: `g-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
    scaleSlider: 'positive-right',
  }));
  const plans = planTableSliderMerges({
    columns,
    headerGrid: undefined,
    rows,
    choiceGroups,
    ungroupedSelectionType: null,
  });
  const rowGridMap = new Map(rows.map((row, n) => [row.id, n + 1]));
  return (
    <VirtualizedTableGrid
      questionId="q1"
      displayRows={rows}
      visibleColumns={columns}
      rowCompletionMap={new Map()}
      rowGridMap={rowGridMap}
      value={EMPTY_VALUE}
      onChange={noop}
      gridSizing={GRID_SIZING}
      applyCellBackground
      sliderMergePlans={plans}
      sliderTitleIdScope="t"
    />
  );
}
const EMPTY_VALUE = {};
const GRID_SIZING = {};
const noop = () => {};

/** 화면에 있을 때 그렸다가(높이를 잰다) 화면 밖으로 내보낸 뒤의 본문 */
function drawThenUnload(shape: TableShape): HTMLElement {
  const view = render(gridOf(shape));
  // 화면에 있는 동안 트랙이 실제로 그려졌는지 — 자리 표시만으로 통과하지 않게
  expect(view.container.querySelectorAll('[data-face="in-table"]')).toHaveLength(2);
  visibility.visible = false;
  view.rerender(gridOf(shape));
  expect(view.container.querySelectorAll('[data-face="in-table"]')).toHaveLength(0);
  return view.container;
}

const cellsOfRow = (container: HTMLElement, rowId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-grid-cell][data-row-id="${rowId}"]`),
];
const classesOf = (element: Element) => (element.getAttribute('class') ?? '').split(/\s+/);

/** 자리 표시가 선 칸의 바깥 높이 — 자리 표시에 준 높이 + 그 칸의 안쪽 여백 + 아래 선 */
function placeholderOuterHeight(cell: HTMLElement): number {
  const classes = classesOf(cell);
  const placeholder = cell.firstElementChild as HTMLElement | null;
  const inner = placeholder?.style.height ? Number.parseFloat(placeholder.style.height) : 0;
  const padding = classes.includes('p-0') ? 0 : classes.includes('p-2') ? PADDING_Y : 0;
  const border = classes.includes('border-b') ? BORDER_BOTTOM : 0;
  return inner + padding + border;
}

/** 격자의 한 줄 높이는 그 줄 칸들의 바깥 높이 가운데 가장 큰 값이다 */
const rowHeightAfterUnload = (container: HTMLElement, rowId: string) =>
  Math.max(...cellsOfRow(container, rowId).map(placeholderOuterHeight));

describe('병합 칸(표 안 트랙)이 행의 첫 칸인 표', () => {
  it('화면 밖으로 나간 행의 높이가 화면에 있을 때 잰 행 높이와 같다', () => {
    const container = drawThenUnload(trackFirst);
    expect(cellsOfRow(container, 'r1')).toHaveLength(2);
    expect(rowHeightAfterUnload(container, 'r1')).toBe(ROW_HEIGHT);
    expect(rowHeightAfterUnload(container, 'r2')).toBe(ROW_HEIGHT);
  });

  it('병합 칸의 자리 표시가 그 높이를 잡는다 — 뒤의 보통 칸은 그보다 높아지지 않는다', () => {
    const container = drawThenUnload(trackFirst);
    const [merged, memoCell] = cellsOfRow(container, 'r1');
    expect(merged).toHaveAttribute('data-scale-slider-merged-cell');
    expect(placeholderOuterHeight(merged!)).toBe(ROW_HEIGHT);
    expect(placeholderOuterHeight(memoCell!)).toBeLessThanOrEqual(ROW_HEIGHT);
  });
});

describe('보통 칸이 행의 첫 칸인 표 — 종전 기준 그대로', () => {
  it('첫 칸 안쪽 내용의 높이를 재서 칸마다 같은 높이의 자리 표시를 둔다', () => {
    const container = drawThenUnload(titleFirst);
    const cells = cellsOfRow(container, 'r1');
    expect(cells).toHaveLength(3);
    expect(cells.map((cell) => (cell.firstElementChild as HTMLElement).style.height)).toEqual([
      `${PLAIN_CONTENT_HEIGHT}px`,
      `${PLAIN_CONTENT_HEIGHT}px`,
      `${PLAIN_CONTENT_HEIGHT}px`,
    ]);
    // 보통 칸(여백 16 + 아래 선 1)이 줄 높이를 잡는다
    expect(rowHeightAfterUnload(container, 'r1')).toBe(
      PLAIN_CONTENT_HEIGHT + PADDING_Y + BORDER_BOTTOM,
    );
  });
});
