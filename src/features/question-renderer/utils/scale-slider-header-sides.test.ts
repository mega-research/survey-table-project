import { describe, expect, it } from 'vitest';

import {
  type ResolveHeaderScaleSidesInput,
  resolveHeaderScaleSides,
} from '@/features/question-renderer/utils/scale-slider-header-sides';
import { planTableSliderMerges } from '@/features/question-renderer/utils/scale-slider-row-merge';
import { SCALE_SLIDER_DIRECTIONS, type ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup, HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 안 슬라이더의 **머리글 쪽 색 판정** — 트랙이 실제로 선 행들의 병합 계획과 격자가 그리는 머리글에서
 * 「머리글 칸 → 쪽 또는 없음」(CONTEXT.md 「표 안 슬라이더」). 병합 계획은 옆 파일
 * (scale-slider-row-merge.test.ts)이, 쪽의 정의는 슬라이더 투영(scale-slider.test.ts)이 지킨다 — 여기서는
 * 계획이 머리글 칸의 쪽으로 옮겨지는지와, 색을 입히지 않는 칸을 본다. 쪽은 모델의 눈금 · 구간 쪽과 대조한다.
 */

const CIRC = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩', '⑪', '⑫', '⑬'];

const head = (
  id: string,
  label: string,
  colspan = 1,
  rowspan = 1,
  more: Partial<HeaderCell> = {},
): HeaderCell => ({ id, label, colspan, rowspan, ...more });
const col = (id: string, label = '', more: Partial<TableColumn> = {}): TableColumn => ({
  id,
  label,
  ...more,
});
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });
const choice = (id: string, content: string, groupId: string | undefined, more: Partial<TableCell> = {}) =>
  ({
    id,
    type: 'choice_opt',
    content,
    ...(groupId !== undefined ? { choiceGroupId: groupId } : {}),
    ...more,
  }) satisfies TableCell;
const group = (id: string, direction: ScaleSliderDirection = 'positive-right'): ChoiceGroup => ({
  id,
  groupKey: id,
  type: 'radio',
  label: id,
  scaleSlider: direction,
});

interface ScaleRowOptions {
  /** 눈금 수 */
  count: number;
  groupId?: string;
  /** 눈금 줄 앞에 둘 칸 */
  before?: TableCell[];
  /** 눈금 줄 뒤에 둘 칸 */
  after?: TableCell[];
  /** 눈금 칸을 고친다(폴백을 만들 때) */
  edit?: (cell: TableCell, n: number) => TableCell;
}

/** 「제목 | (앞 칸) | 눈금 count 칸 | (뒤 칸)」 한 행 */
function scaleRow(id: string, options: ScaleRowOptions): TableRow {
  const groupId = options.groupId ?? `g-${id}`;
  const ticks = CIRC.slice(0, options.count).map((content, n) => {
    const cell = choice(`${id}-t${n}`, content, groupId);
    return options.edit ? options.edit(cell, n) : cell;
  });
  return {
    id,
    label: id,
    cells: [text(`${id}-title`, id), ...(options.before ?? []), ...ticks, ...(options.after ?? [])],
  };
}
const offScale = (id: string, groupId: string) =>
  choice(id, '모름', groupId, { excludeFromMean: true });

/** 「구분 | 눈금 열 …」 — 열 id 는 c0(구분), c1 … */
const plainColumns = (count: number): TableColumn[] =>
  Array.from({ length: count }, (_, n) => col(`c${n}`, n === 0 ? '구분' : `열${n}`));

interface TableInput {
  columns: TableColumn[];
  rows: TableRow[];
  headerGrid?: HeaderCell[][];
  choiceGroups?: ChoiceGroup[];
  /** 그룹마다의 방향 — choiceGroups 를 안 주면 행의 그룹(`g-<행 id>`)을 이 방향으로 만든다 */
  direction?: ScaleSliderDirection;
  stickyColumnCount?: number;
  ungroupedSliderDirection?: ScaleSliderDirection;
}

function plansOf(table: TableInput) {
  return planTableSliderMerges({
    columns: table.columns,
    headerGrid: table.headerGrid,
    rows: table.rows,
    choiceGroups:
      table.choiceGroups ?? table.rows.map((row) => group(`g-${row.id}`, table.direction)),
    ungroupedSelectionType: table.ungroupedSliderDirection ? 'radio' : null,
    ungroupedSliderDirection: table.ungroupedSliderDirection,
    stickyColumnCount: table.stickyColumnCount,
  });
}

/** 표 → 머리글 칸 id(머리글 격자가 없으면 열 id)별 쪽. 없는 칸은 싣지 않는다 */
function sidesOf(table: TableInput, more: Partial<ResolveHeaderScaleSidesInput> = {}) {
  const sides = resolveHeaderScaleSides({
    plans: plansOf(table),
    columns: table.columns,
    headerGrid: table.headerGrid,
    ...more,
  });
  return Object.fromEntries(sides);
}

describe('resolveHeaderScaleSides — 한 열짜리 머리글 칸', () => {
  const table: TableInput = {
    columns: plainColumns(6),
    rows: [scaleRow('r1', { count: 5 }), scaleRow('r2', { count: 5 })],
  };

  it('눈금 열의 머리글 칸은 그 열의 쪽이다 — 가운데는 중립, 왼쪽은 부정, 오른쪽은 긍정', () => {
    expect(sidesOf(table)).toEqual({
      c1: 'negative',
      c2: 'negative',
      c3: 'neutral',
      c4: 'positive',
      c5: 'positive',
    });
  });

  it('슬라이더 모델의 눈금 쪽과 같다 — 눈금 수 2~13 · 두 방향 전부', () => {
    for (const direction of SCALE_SLIDER_DIRECTIONS) {
      for (let count = 2; count <= 13; count++) {
        const sweep: TableInput = {
          columns: plainColumns(count + 1),
          rows: [scaleRow('r1', { count })],
          direction,
        };
        const [merge] = plansOf(sweep).get('r1')!.merges;
        const expected = Object.fromEntries(
          merge!.slider.model.ticks.map((tick, n) => [`c${n + 1}`, tick.side]),
        );
        expect(sidesOf(sweep), `${direction} ${count}`).toEqual(expected);
      }
    }
  });

  it('짝수 눈금에는 중립 열이 없다', () => {
    const even: TableInput = { columns: plainColumns(5), rows: [scaleRow('r1', { count: 4 })] };
    expect(sidesOf(even)).toEqual({
      c1: 'negative',
      c2: 'negative',
      c3: 'positive',
      c4: 'positive',
    });
  });

  it('세로로 병합된 머리글 칸도 열로만 본다', () => {
    const headerGrid: HeaderCell[][] = [
      [
        head('h-item', '구분', 1, 2),
        head('h-t0', '불만', 1, 2),
        head('h-t1', '보통', 1, 2),
        head('h-t2', '만족', 1, 2),
        head('h-memo', '의견', 1),
      ],
      [head('h-memo2', '직접 입력', 1)],
    ];
    const merged: TableInput = {
      columns: plainColumns(5),
      rows: [
        scaleRow('r1', { count: 3, after: [{ id: 'r1-memo', type: 'input', content: '' }] }),
      ],
      headerGrid,
    };
    expect(sidesOf(merged)).toEqual({ 'h-t0': 'negative', 'h-t1': 'neutral', 'h-t2': 'positive' });
  });
});

describe('resolveHeaderScaleSides — 방향 뒤집기', () => {
  it('방향은 계획이 실은 값이다 — 그룹은 그룹의 설정, 그룹 없는 묶음은 문항 설정', () => {
    const groupedTable: TableInput = {
      columns: plainColumns(4),
      rows: [scaleRow('r1', { count: 3 }), scaleRow('r2', { count: 3 })],
      choiceGroups: [group('g-r1', 'positive-right'), group('g-r2', 'positive-left')],
    };
    const plans = plansOf(groupedTable);
    expect(plans.get('r1')!.merges[0]!.slider.direction).toBe('positive-right');
    expect(plans.get('r2')!.merges[0]!.slider.direction).toBe('positive-left');

    const ungroupedTable: TableInput = {
      columns: plainColumns(4),
      rows: [
        {
          id: 'r1',
          label: 'r1',
          cells: [
            text('r1-title', 'r1'),
            ...CIRC.slice(0, 3).map((content, n) => choice(`r1-t${n}`, content, undefined)),
          ],
        },
      ],
      choiceGroups: [],
      ungroupedSliderDirection: 'positive-left',
    };
    expect(plansOf(ungroupedTable).get('r1')!.merges[0]!.slider.direction).toBe('positive-left');
  });

  it('긍정 방향이 왼쪽이면 쪽이 뒤바뀐다 — 가운데는 그대로 중립', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [scaleRow('r1', { count: 5 })],
      direction: 'positive-left',
    };
    expect(sidesOf(table)).toEqual({
      c1: 'positive',
      c2: 'positive',
      c3: 'neutral',
      c4: 'negative',
      c5: 'negative',
    });
  });

  it('그룹 없는 라디오 표는 문항 설정의 방향을 따른다', () => {
    const rows: TableRow[] = [
      {
        id: 'r1',
        label: 'r1',
        cells: [
          text('r1-title', 'r1'),
          ...CIRC.slice(0, 3).map((content, n) => choice(`r1-t${n}`, content, undefined)),
        ],
      },
    ];
    const base = { columns: plainColumns(4), rows, choiceGroups: [] };
    expect(sidesOf({ ...base, ungroupedSliderDirection: 'positive-right' })).toEqual({
      c1: 'negative',
      c2: 'neutral',
      c3: 'positive',
    });
    expect(sidesOf({ ...base, ungroupedSliderDirection: 'positive-left' })).toEqual({
      c1: 'positive',
      c2: 'neutral',
      c3: 'negative',
    });
  });
});

describe('resolveHeaderScaleSides — 여러 열을 덮는 머리글 칸(구간)', () => {
  // 제목 줄 | 구간 줄(두 칸씩) | 번호 줄 — 10점
  const bandLabels = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
  const headerGrid: HeaderCell[][] = [
    [head('h-item', '구분', 1, 3), head('h-title', '만족도', 10)],
    bandLabels.map((label, n) => head(`h-band${n}`, label, 2)),
    CIRC.slice(0, 10).map((mark, n) => head(`h-m${n}`, mark, 1)),
  ];
  const table: TableInput = {
    columns: plainColumns(11),
    // 칸에는 컨트롤만 — 글자는 머리에서 읽는다
    rows: [scaleRow('r1', { count: 10, edit: (cell) => ({ ...cell, content: '' }) })],
    headerGrid,
  };

  it('구간 칸은 구간의 가운데 자리로 정한다 — 짝수 눈금의 가운데 두 칸을 덮는 구간은 중립', () => {
    const sides = sidesOf(table);
    expect(sides['h-band0']).toBe('negative');
    expect(sides['h-band1']).toBe('negative');
    expect(sides['h-band2']).toBe('neutral');
    expect(sides['h-band3']).toBe('positive');
    expect(sides['h-band4']).toBe('positive');
  });

  it('슬라이더 모델의 구간 쪽과 같다 — 두 방향', () => {
    for (const direction of SCALE_SLIDER_DIRECTIONS) {
      const directed = { ...table, direction };
      const [merge] = plansOf(directed).get('r1')!.merges;
      const { bands } = merge!.slider.model;
      expect(bands.map((band) => band.label)).toEqual(bandLabels);
      const sides = sidesOf(directed);
      expect(
        bandLabels.map((_, n) => sides[`h-band${n}`]),
        direction,
      ).toEqual(bands.map((band) => band.side));
    }
  });

  it('번호 줄의 한 열짜리 칸은 제 열의 쪽이다 — 짝수라 중립이 없다', () => {
    const sides = sidesOf(table);
    expect(CIRC.slice(0, 10).map((_, n) => sides[`h-m${n}`])).toEqual([
      ...Array.from({ length: 5 }, () => 'negative'),
      ...Array.from({ length: 5 }, () => 'positive'),
    ]);
  });

  it('눈금 줄 전체를 덮는 칸(제목 줄)과 눈금 밖 열의 칸(구분)은 없다', () => {
    const sides = sidesOf(table);
    expect(sides).not.toHaveProperty('h-title');
    expect(sides).not.toHaveProperty('h-item');
  });

  it('홀수 눈금에서 가운데를 비껴 덮는 구간은 가운데 자리의 쪽이다', () => {
    // 5점: 「부정」(①②) · 「보통」(③) · 「긍정」(④⑤)
    const five: TableInput = {
      columns: plainColumns(6),
      rows: [scaleRow('r1', { count: 5 })],
      headerGrid: [
        [head('h-item', '구분'), head('h-neg', '부정', 2), head('h-mid', '보통'), head('h-pos', '긍정', 2)],
      ],
    };
    expect(sidesOf(five)).toEqual({ 'h-neg': 'negative', 'h-mid': 'neutral', 'h-pos': 'positive' });
  });

  it('머리글 격자가 없는 표의 열 걸침 머리글도 같은 규칙이다 — 가려진 열의 머리글은 없다', () => {
    const columns = [
      col('c0', '구분'),
      col('c1', '부정', { colspan: 2 }),
      col('c2', '', { isHeaderHidden: true }),
      col('c3', '보통'),
      col('c4', '긍정', { colspan: 2 }),
      col('c5', '', { isHeaderHidden: true }),
    ];
    expect(sidesOf({ columns, rows: [scaleRow('r1', { count: 5 })] })).toEqual({
      c1: 'negative',
      c3: 'neutral',
      c4: 'positive',
    });
  });
});

describe('resolveHeaderScaleSides — 색을 입히지 않는 칸', () => {
  it('눈금 열이 아닌 열(질문 · 「모름」 · 입력칸)의 머리글 칸은 없다', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [
        scaleRow('r1', {
          count: 3,
          after: [offScale('r1-dk', 'g-r1'), { id: 'r1-memo', type: 'input', content: '' }],
        }),
      ],
    };
    expect(sidesOf(table)).toEqual({ c1: 'negative', c2: 'neutral', c3: 'positive' });
  });

  it('눈금 줄 앞에 선 척도 밖 열도 없다 — 눈금 열은 그 뒤부터다', () => {
    const table: TableInput = {
      columns: plainColumns(5),
      rows: [scaleRow('r1', { count: 3, before: [offScale('r1-dk', 'g-r1')] })],
    };
    expect(sidesOf(table)).toEqual({ c2: 'negative', c3: 'neutral', c4: 'positive' });
  });

  it('척도 밖 열을 함께 덮는 칸은 없다', () => {
    const table: TableInput = {
      columns: plainColumns(5),
      rows: [scaleRow('r1', { count: 3, after: [offScale('r1-dk', 'g-r1')] })],
      headerGrid: [
        [head('h-item', '구분'), head('h-neg', '불만'), head('h-mid', '보통'), head('h-end', '만족/모름', 2)],
      ],
    };
    expect(sidesOf(table)).toEqual({ 'h-neg': 'negative', 'h-mid': 'neutral' });
  });

  it('질문 열과 눈금 열을 함께 덮는 칸은 없다', () => {
    const table: TableInput = {
      columns: plainColumns(4),
      rows: [scaleRow('r1', { count: 3 })],
      headerGrid: [[head('h-wide', '구분/불만', 2), head('h-mid', '보통'), head('h-pos', '만족')]],
    };
    expect(sidesOf(table)).toEqual({ 'h-mid': 'neutral', 'h-pos': 'positive' });
  });

  it('두 묶음의 눈금 줄을 함께 덮는 칸은 없다 — 묶음마다의 눈금 열은 제 쪽이다', () => {
    const row: TableRow = {
      id: 'r1',
      label: 'r1',
      cells: [
        text('r1-title', 'r1'),
        ...CIRC.slice(0, 3).map((content, n) => choice(`r1-a${n}`, content, 'g-a')),
        ...CIRC.slice(0, 3).map((content, n) => choice(`r1-b${n}`, content, 'g-b')),
      ],
    };
    const table: TableInput = {
      columns: plainColumns(7),
      rows: [row],
      choiceGroups: [group('g-a'), group('g-b')],
      headerGrid: [
        [head('h-item', '구분', 1, 2), head('h-both', '평가', 6)],
        [
          ...['a0', 'a1', 'a2', 'b0', 'b1', 'b2'].map((id) => head(`h-${id}`, id)),
        ],
      ],
    };
    expect(sidesOf(table)).toEqual({
      'h-a0': 'negative',
      'h-a1': 'neutral',
      'h-a2': 'positive',
      'h-b0': 'negative',
      'h-b1': 'neutral',
      'h-b2': 'positive',
    });
  });

  it('행마다 방향이 갈리는 열은 없다 — 두 방향에서 같은 가운데 열만 중립이다', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [scaleRow('r1', { count: 5 }), scaleRow('r2', { count: 5 })],
      choiceGroups: [group('g-r1', 'positive-right'), group('g-r2', 'positive-left')],
    };
    expect(sidesOf(table)).toEqual({ c3: 'neutral' });
  });

  it('행마다 눈금 자리가 어긋나 쪽이 갈리는 열은 없다 — 한 행에서만 눈금인 열은 그 행의 쪽이다', () => {
    // r1: 눈금 c1~c3 · r2: 글자 칸 하나 뒤에 눈금 c2~c4
    const table: TableInput = {
      columns: plainColumns(5),
      rows: [
        scaleRow('r1', { count: 3, after: [text('r1-pad', '')] }),
        scaleRow('r2', { count: 3, before: [text('r2-pad', '')] }),
      ],
    };
    // c1: r1 의 첫 눈금(부정) · c2: r1 중립 ≠ r2 부정 · c3: r1 긍정 ≠ r2 중립 · c4: r2 의 끝 눈금(긍정)
    expect(sidesOf(table)).toEqual({ c1: 'negative', c4: 'positive' });
  });

  it('한 행의 눈금 열이 다른 행에서는 척도 밖 열이면 없다', () => {
    const table: TableInput = {
      columns: plainColumns(5),
      rows: [
        scaleRow('r1', { count: 4 }),
        scaleRow('r2', { count: 3, after: [offScale('r2-dk', 'g-r2')] }),
      ],
    };
    const sides = sidesOf(table);
    expect(sides).not.toHaveProperty('c4');
  });

  it('쪽이 갈리는 열을 덮는 구간 칸은 없다', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [scaleRow('r1', { count: 5 }), scaleRow('r2', { count: 5 })],
      choiceGroups: [group('g-r1', 'positive-right'), group('g-r2', 'positive-left')],
      headerGrid: [
        [head('h-item', '구분'), head('h-left', '왼쪽', 2), head('h-mid', '보통'), head('h-right', '오른쪽', 2)],
      ],
    };
    expect(sidesOf(table)).toEqual({ 'h-mid': 'neutral' });
  });

  it('저작자가 배경색을 준 머리글 칸도 쪽이 정해진다 — 쪽 색이 이긴다(머리글 격자의 칸)', () => {
    const table: TableInput = {
      columns: plainColumns(4),
      rows: [scaleRow('r1', { count: 3 })],
      headerGrid: [
        [
          head('h-item', '구분', 1, 1, { backgroundColor: '#F2F2F2' }),
          head('h-neg', '불만', 1, 1, { backgroundColor: '#FFF7CC' }),
          head('h-mid', '보통'),
          head('h-pos', '만족'),
        ],
      ],
    };
    // 쪽이 없는 칸(구분)은 배경색이 있어도 없음 그대로다
    expect(sidesOf(table)).toEqual({ 'h-neg': 'negative', 'h-mid': 'neutral', 'h-pos': 'positive' });
  });

  it('저작자가 배경색을 준 머리글 칸도 쪽이 정해진다 — 열 정의의 머리글', () => {
    const columns = plainColumns(4).map((column) =>
      column.id === 'c3' ? { ...column, backgroundColor: '#FFF7CC' } : column,
    );
    expect(sidesOf({ columns, rows: [scaleRow('r1', { count: 3 })] })).toEqual({
      c1: 'negative',
      c2: 'neutral',
      c3: 'positive',
    });
  });

  it('한글 원문에서 옮긴 10점 표 — 두 칸씩 덮는 다섯 구간이 전부 회색이어도 쪽이 서고 「보통」은 중립이다', () => {
    // 「번호 | 질 문 | ⑩ … ①」, 머리글 「질 문(2칸) | 매우 만족 | 만족 | 보통 | 불만족 | 매우 불만족」(각 2칸)
    const gray = { backgroundColor: '#F2F2F2' };
    const columns = [col('n'), ...plainColumns(11)];
    const row = (id: string): TableRow => {
      const base = scaleRow(id, { count: 10 });
      return { ...base, cells: [text(`${id}-no`, '1'), ...base.cells] };
    };
    const table: TableInput = {
      columns,
      rows: [row('r1'), row('r2')],
      direction: 'positive-left',
      headerGrid: [
        [
          head('h-q', '질 문', 2, 1, gray),
          head('h-1', '매우 만족', 2, 1, gray),
          head('h-2', '만족', 2, 1, gray),
          head('h-3', '보통', 2, 1, gray),
          head('h-4', '불만족', 2, 1, gray),
          head('h-5', '매우 불만족', 2, 1, gray),
        ],
      ],
    };
    expect(sidesOf(table)).toEqual({
      'h-1': 'positive',
      'h-2': 'positive',
      'h-3': 'neutral',
      'h-4': 'negative',
      'h-5': 'negative',
    });
  });
});

describe('resolveHeaderScaleSides — 재료는 트랙이 실제로 선 행이다', () => {
  it('슬라이더로 못 그리는 행(폴백)은 재료가 아니다 — 그 행 때문에 쪽이 갈리지 않는다', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [
        scaleRow('r1', { count: 5 }),
        // 상세 기재 보기가 낀 행 — 폴백. 방향도 반대로 적혀 있다
        scaleRow('r2', {
          count: 5,
          edit: (cell, n) => (n === 4 ? { ...cell, allowTextInput: true } : cell),
        }),
      ],
      choiceGroups: [group('g-r1', 'positive-right'), group('g-r2', 'positive-left')],
    };
    expect(plansOf(table).has('r2')).toBe(false);
    expect(sidesOf(table)).toEqual({
      c1: 'negative',
      c2: 'negative',
      c3: 'neutral',
      c4: 'positive',
      c5: 'positive',
    });
  });

  it('트랙이 하나도 서지 않은 표는 머리글에 색이 없다 — 고정 열 때문에 병합되지 않은 묶음', () => {
    const table: TableInput = {
      columns: plainColumns(6),
      rows: [scaleRow('r1', { count: 5 })],
      stickyColumnCount: 2,
    };
    expect(plansOf(table).size).toBe(0);
    expect(sidesOf(table)).toEqual({});
  });

  it('계획이 없으면(표 안 트랙이 아닌 화면) 아무 칸도 정하지 않는다', () => {
    const columns = plainColumns(4);
    expect(resolveHeaderScaleSides({ plans: undefined, columns, headerGrid: undefined }).size).toBe(0);
    expect(resolveHeaderScaleSides({ plans: new Map(), columns, headerGrid: undefined }).size).toBe(0);
  });

  it('슬라이더를 켜지 않은 표는 아무 칸도 정하지 않는다', () => {
    const table: TableInput = {
      columns: plainColumns(4),
      rows: [scaleRow('r1', { count: 3 })],
      choiceGroups: [{ id: 'g-r1', groupKey: 'g-r1', type: 'radio', label: 'g-r1' }],
    };
    expect(sidesOf(table)).toEqual({});
  });
});
