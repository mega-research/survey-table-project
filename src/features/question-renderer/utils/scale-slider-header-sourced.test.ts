import { describe, expect, it } from 'vitest';

import type { HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';

import { type ProjectScaleSliderInput, projectScaleSlider } from './scale-slider';

/**
 * 척도 슬라이더 투영 — **글자가 칸이 아니라 머리에서 온 것**의 표시(`headerSourcedChoiceIds`).
 * 표 안 트랙은 머리글이 제자리에 있으므로 그 글자를 트랙 아래에 다시 적지 않는다(CONTEXT.md 「표 안 슬라이더」).
 * 모델의 나머지 필드는 옆 파일 scale-slider.test.ts 가 지킨다 — 이 표시는 그 필드들을 바꾸지 않는다.
 */

const CIRC = ['⓪', '①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
const FIVE_NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];

const head = (id: string, label: string, colspan: number, rowspan = 1): HeaderCell => ({
  id,
  label,
  colspan,
  rowspan,
});
const choice = (id: string, content: string, extra: Partial<TableCell> = {}): TableCell => ({
  id,
  type: 'choice_opt',
  content,
  choiceGroupId: 'g-sat',
  ...extra,
});
const ticks = (contents: readonly string[]): TableCell[] =>
  contents.map((content, n) => choice(`c${n}`, content));
const off = (id: string, content: string): TableCell =>
  choice(id, content, { excludeFromMean: true });
const marks = (count: number): string[] => CIRC.slice(1, 1 + count);
const blank = (count: number): string[] => Array.from({ length: count }, () => '');

/** 항목 열 하나 + 넘긴 칸들로 된 한 행짜리 표 */
function table(options: {
  cells: TableCell[];
  headerGrid?: HeaderCell[][];
  columnLabels?: readonly string[];
}): ProjectScaleSliderInput {
  const columns: TableColumn[] = [
    { id: 'item', label: '' },
    ...options.cells.map((_, n) => ({ id: `s${n}`, label: options.columnLabels?.[n] ?? '' })),
  ];
  const row: TableRow = {
    id: 'r1',
    label: '주차/접근성',
    cells: [{ id: 'item', type: 'text', content: '주차/접근성' }, ...options.cells],
  };
  return {
    selectionType: 'radio',
    columns,
    headerGrid: options.headerGrid,
    row,
    targetCells: options.cells,
    direction: 'positive-right',
  };
}

function modelOf(input: ProjectScaleSliderInput) {
  const result = projectScaleSlider(input);
  if (!result.ok) throw new Error(`폴백: ${result.reason}`);
  return result.model;
}

describe('projectScaleSlider — 글자가 머리에서 온 것의 표시', () => {
  it('칸마다 제 글자가 있으면 표시가 없다 — 필드 자체를 싣지 않는다', () => {
    const model = modelOf(
      table({ cells: [...ticks(marks(5)), off('dk', '모름')], columnLabels: [...FIVE_NAMES, ''] }),
    );
    expect(model.headerSourcedChoiceIds).toBeUndefined();
    expect('headerSourcedChoiceIds' in model).toBe(false);
  });

  it('칸에는 컨트롤만 두고 머리에 이름을 적은 표 — 눈금 전부가 머리에서 온 글자다', () => {
    const model = modelOf(table({ cells: ticks(blank(5)), columnLabels: FIVE_NAMES }));
    expect(model.ticks.map((tick) => tick.text)).toEqual(FIVE_NAMES);
    expect(model.headerSourcedChoiceIds).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  });

  it('머리에 이름 줄과 번호 줄이 함께 있고 칸이 빈 표 — 번호도 머리에서 온 글자다', () => {
    const model = modelOf(
      table({
        cells: ticks(blank(5)),
        headerGrid: [
          [head('h-item', '항목', 1, 2), ...FIVE_NAMES.map((name, n) => head(`h-n${n}`, name, 1))],
          marks(5).map((mark, n) => head(`h-m${n}`, mark, 1)),
        ],
      }),
    );
    expect(model.ticks.map((tick) => tick.text)).toEqual(marks(5));
    expect(model.headerSourcedChoiceIds).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  });

  it('칸 글자가 있는 눈금과 빈 눈금이 섞이면 빈 눈금만 싣는다', () => {
    const model = modelOf(
      table({ cells: ticks(['①', '', '③', '', '⑤']), columnLabels: FIVE_NAMES }),
    );
    expect(model.ticks.map((tick) => tick.text)).toEqual(['①', '불만족', '③', '만족', '⑤']);
    expect(model.headerSourcedChoiceIds).toEqual(['c1', 'c3']);
  });

  it('공백뿐인 칸 글자는 빈 것이다', () => {
    const model = modelOf(
      table({ cells: ticks(['  ', '\n', '', ' ', '']), columnLabels: FIVE_NAMES }),
    );
    expect(model.headerSourcedChoiceIds).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
  });

  it('척도 밖 보기 — 칸이 비어 머리 이름을 쓴 보기는 싣고, 제 글자가 있는 보기는 싣지 않는다', () => {
    const fromHead = modelOf(
      table({ cells: [...ticks(marks(5)), off('dk', '')], columnLabels: [...FIVE_NAMES, '모름'] }),
    );
    expect(fromHead.offScale).toEqual([{ choiceId: 'dk', label: '모름' }]);
    expect(fromHead.headerSourcedChoiceIds).toEqual(['dk']);

    const own = modelOf(
      table({
        cells: [...ticks(marks(5)), off('dk', '잘 모르겠음')],
        columnLabels: [...FIVE_NAMES, '모름'],
      }),
    );
    expect(own.offScale).toEqual([{ choiceId: 'dk', label: '잘 모르겠음' }]);
    expect(own.headerSourcedChoiceIds).toBeUndefined();
  });

  it('척도 밖 보기 — 칸 글자가 번호뿐이라 머리 이름이 이긴 보기도 머리에서 온 글자다', () => {
    const model = modelOf(
      table({ cells: [...ticks(marks(5)), off('dk', '⑨')], columnLabels: [...FIVE_NAMES, '모름'] }),
    );
    expect(model.offScale).toEqual([{ choiceId: 'dk', label: '모름' }]);
    expect(model.headerSourcedChoiceIds).toEqual(['dk']);
  });

  it('척도 밖 보기 — 번호뿐인 칸 글자가 그대로 글자가 된 보기는 싣지 않는다', () => {
    const model = modelOf(
      table({ cells: [...ticks(marks(5)), off('dk', '⑨')], columnLabels: [...FIVE_NAMES, ''] }),
    );
    expect(model.offScale).toEqual([{ choiceId: 'dk', label: '⑨' }]);
    expect(model.headerSourcedChoiceIds).toBeUndefined();
  });

  it('순서는 모델의 순서다 — 눈금 다음에 척도 밖 보기', () => {
    const model = modelOf(
      table({
        cells: [off('na', ''), ...ticks(blank(5)), off('dk', '')],
        columnLabels: ['해당 없음', ...FIVE_NAMES, '모름'],
      }),
    );
    expect(model.headerSourcedChoiceIds).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'na', 'dk']);
  });
});
