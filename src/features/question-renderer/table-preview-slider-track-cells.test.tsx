import { render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { scaleSliderRowTitleId } from './scale-slider-merged-cell';
import { TablePreview, type TablePreviewSliderTrackCells } from './table-preview';
import { planTableSliderMerges } from './utils/scale-slider-row-merge';

/**
 * 격자 컴포넌트(TablePreview)의 **「칸 대신 병합 칸을 그리는」 길**(`sliderTrackCells`) — 표 안 슬라이더 전용
 * (CONTEXT.md 「표 안 슬라이더」). 행의 병합 계획을 받아 묶음의 첫 칸 자리에 병합 칸을 걸쳐 그리고, 묶음의
 * 나머지 칸은 건너뛴다. 넘기지 않는 사용처(빌더 편집 표 · 순위형 · 합계 제약 편집기 · 모바일 원본 행 표)는
 * 칸마다 원본 칸 그대로다.
 *
 * 병합 칸 안에 무엇을 그리는지(표 안 트랙과 선택 쓰기)는 호스트의 것이다 — 여기서는 자리만 본다. 호스트가 실제로
 * 그리는 화면은 `choice-table-response-scale-slider-in-table-track.test.tsx` 가 본다.
 */

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const CIRC = ['①', '②', '③', '④', '⑤'];

// 번호 | 구분 | 만족도 5칸 | 의견
const columns: TableColumn[] = [
  { id: 'no', label: '번호', width: 60 },
  { id: 'item', label: '구분', width: 190 },
  ...CIRC.map((_, n) => ({ id: `s${n}`, label: `${n + 1}점`, width: 80 })),
  { id: 'memo', label: '의견', width: 200 },
];
const rowOf = (id: string, title: string): TableRow => ({
  id,
  label: title,
  cells: [
    { id: `${id}-no`, type: 'text', content: id },
    { id: `${id}-item`, type: 'text', content: title },
    ...CIRC.map(
      (content, n): TableCell => ({
        id: `${id}-sat${n}`,
        type: 'choice_opt',
        content,
        choiceGroupId: `g-${id}`,
      }),
    ),
    { id: `${id}-memo`, type: 'text', content: '' },
  ],
});
const rows = [rowOf('r1', '주차'), rowOf('r2', '화장실')];
// r1 만 슬라이더를 켰다 — r2 는 원본 칸으로 남는다
const choiceGroups: ChoiceGroup[] = [
  { id: 'g-r1', groupKey: 'r1', type: 'radio', label: '만족도', scaleSlider: 'positive-right' },
  { id: 'g-r2', groupKey: 'r2', type: 'radio', label: '만족도' },
];

function trackCells() {
  const planMerges = vi.fn((stickyColumnCount: number) =>
    planTableSliderMerges({
      columns,
      headerGrid: undefined,
      rows,
      choiceGroups,
      ungroupedSelectionType: 'radio',
      stickyColumnCount,
      title: { authoredColumns: columns, omitLeadingAuthoredColumns: 2 },
    }),
  );
  return {
    planMerges,
    renderTrack: (merge) => <div data-testid={`track-${merge.startCellId}`} />,
    titleIdScope: 'scope',
  } satisfies TablePreviewSliderTrackCells;
}

const grid = () => screen.getByRole('grid');
const gridCell = (cellId: string) =>
  grid().querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
const bodyCellIds = () =>
  [...grid().querySelectorAll<HTMLElement>('[role="gridcell"]')].map(
    (cell) => cell.dataset['cellId'],
  );

describe('TablePreview — 칸 대신 병합 칸을 그리는 길', () => {
  it('넘기지 않으면 칸마다 원본 칸이다', () => {
    render(<TablePreview columns={columns} rows={rows} choiceControlType="radio" />);
    expect(bodyCellIds()).toEqual(rows.flatMap((row) => row.cells.map((cell) => cell.id)));
    expect(grid().querySelector('[data-scale-slider-merged-cell]')).toBeNull();
    expect(grid().querySelector('[role="gridcell"][id]')).toBeNull();
  });

  it('묶음의 첫 칸 자리에 병합 칸을 걸쳐 그리고 나머지 칸은 건너뛴다 — 병합이 없는 행은 원본 칸이다', () => {
    render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        sliderTrackCells={trackCells()}
      />,
    );
    expect(bodyCellIds()).toEqual([
      'r1-no',
      'r1-item',
      'r1-sat0',
      'r1-memo',
      ...rows[1]!.cells.map((cell) => cell.id),
    ]);
    const merged = gridCell('r1-sat0')!;
    expect(merged).toHaveAttribute('data-scale-slider-merged-cell');
    expect(merged).toHaveAttribute('aria-colspan', '5');
    expect(merged.style.gridColumn).toBe('3 / span 5');
    expect(merged).toHaveAttribute('data-row-id', 'r1');
    // 뒤따르는 칸은 제 열 자리 그대로다
    expect(gridCell('r1-memo')!.style.gridColumn).toBe('8');
    expect(gridCell('r2-sat0')).not.toHaveAttribute('data-scale-slider-merged-cell');
  });

  it('병합 칸은 격자 본문의 직계 자식이고 호스트가 준 트랙이 그 유일한 자식이다', () => {
    render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        sliderTrackCells={trackCells()}
      />,
    );
    const merged = gridCell('r1-sat0')!;
    expect(merged.parentElement).toBe(gridCell('r1-item')!.parentElement);
    expect(merged.children).toHaveLength(1);
    expect(merged.firstElementChild).toBe(screen.getByTestId('track-r1-sat0'));
  });

  it('병합이 선 행의 제목 칸에만 낭독 이름이 가리킬 id 를 단다', () => {
    render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        sliderTrackCells={trackCells()}
      />,
    );
    expect(gridCell('r1-item')!.id).toBe(scaleSliderRowTitleId('scope', 'r1-item'));
    expect(gridCell('r1-no')!.id).toBe('');
    expect(gridCell('r2-item')!.id).toBe('');
  });

  it('격자가 정한 좌측 고정 열 수로 계획을 받는다 — 고정 열 안에서 시작하는 묶음은 원본 칸으로 남는다', () => {
    const free = trackCells();
    const { unmount } = render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        stickyColumnCount={2}
        sliderTrackCells={free}
      />,
    );
    expect(free.planMerges).toHaveBeenLastCalledWith(2);
    expect(gridCell('r1-item')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat0')).toHaveAttribute('data-scale-slider-merged-cell');
    expect(gridCell('r1-sat0')!.style.position).toBe('');
    unmount();

    const pinned = trackCells();
    render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        stickyColumnCount={3}
        sliderTrackCells={pinned}
      />,
    );
    expect(pinned.planMerges).toHaveBeenLastCalledWith(3);
    expect(grid().querySelector('[data-scale-slider-merged-cell]')).toBeNull();
    expect(gridCell('r1-sat0')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat1')).not.toBeNull();
  });

  it('고정 열이 없는 표는 0 으로 계획을 받는다', () => {
    const cells = trackCells();
    render(
      <TablePreview
        columns={columns}
        rows={rows}
        choiceControlType="radio"
        stickyColumnCount={0}
        sliderTrackCells={cells}
      />,
    );
    expect(cells.planMerges).toHaveBeenLastCalledWith(0);
  });
});
