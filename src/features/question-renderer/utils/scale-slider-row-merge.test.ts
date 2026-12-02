import { describe, expect, it } from 'vitest';

import { buildMobileRowWiseOriginalModel } from '@/features/question-renderer/utils/mobile-row-wise-original';
import { projectRowWiseSliderLayouts } from '@/features/question-renderer/utils/row-scale-bars';
import {
  type PlanRowSliderMergesInput,
  planRowSliderMerges,
  planTableSliderMerges,
} from '@/features/question-renderer/utils/scale-slider-row-merge';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 안 슬라이더의 **행 병합 계획** — 한 행에서 슬라이더로 그려지는 묶음마다 격자의 어느 칸에서 몇 열을 걸친
 * 병합 칸을 그리는가(CONTEXT.md 「표 안 슬라이더」). 묶음 판정은 행 배치 투영(row-scale-bars)이 하고, 여기서는
 * 그 결과가 격자 자리로 옮겨지는지와 병합할 수 없는 묶음이 원본 칸으로 남는지를 본다.
 */

const CIRC = ['①', '②', '③', '④', '⑤'];
const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];

const choice = (id: string, content: string, groupId: string, more: Partial<TableCell> = {}) =>
  ({ id, type: 'choice_opt', content, choiceGroupId: groupId, ...more }) satisfies TableCell;
const scale = (prefix: string, groupId: string) =>
  CIRC.map((content, n) => choice(`${prefix}${n}`, content, groupId));
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });
const input = (id: string): TableCell => ({ id, type: 'input', content: '' });
const col = (id: string, label = ''): TableColumn => ({ id, label });
const scaleCols = (prefix: string) => NAMES.map((name, n) => col(`${prefix}${n}`, name));
/** 슬라이더를 켜지 않은 보기 그룹 */
const plainGroup = (id: string, more: Partial<ChoiceGroup> = {}): ChoiceGroup => ({
  id,
  groupKey: id,
  type: 'radio',
  label: id,
  ...more,
});
/** 슬라이더를 켠 보기 그룹 */
const group = (id: string, more: Partial<ChoiceGroup> = {}): ChoiceGroup =>
  plainGroup(id, { scaleSlider: 'positive-right', ...more });

function plan(overrides: Partial<PlanRowSliderMergesInput> & Pick<PlanRowSliderMergesInput, 'row'>) {
  const columns = overrides.columns ?? [col('item', '구분'), ...scaleCols('s')];
  return planRowSliderMerges({
    columns,
    headerGrid: undefined,
    choiceGroups: [group('g-sat')],
    ungroupedSelectionType: null,
    ...overrides,
  });
}

describe('planRowSliderMerges — 묶음 하나', () => {
  const row: TableRow = {
    id: 'r1',
    label: '1) 주차',
    cells: [text('title', '1) 주차'), ...scale('sat', 'g-sat')],
  };

  it('묶음의 첫 칸 자리에서 대상 칸 수만큼 걸친 병합 하나를 낸다', () => {
    const result = plan({ row })!;
    expect(result.merges).toHaveLength(1);
    const [merge] = result.merges;
    expect(merge).toMatchObject({
      startCellId: 'sat0',
      startIndex: 1,
      span: 5,
      absorbedCellIds: ['sat1', 'sat2', 'sat3', 'sat4'],
      leadingOffScaleCount: 0,
    });
    expect(merge!.lastCell.id).toBe('sat4');
  });

  it('슬라이더는 행 배치 투영이 낸 것 그대로다 — 그룹 · 대상 칸 · 모델', () => {
    const [merge] = plan({ row })!.merges;
    expect(merge!.slider.key).toBe('g-sat');
    expect(merge!.slider.group?.id).toBe('g-sat');
    expect(merge!.slider.cells.map((cell) => cell.id)).toEqual(['sat0', 'sat1', 'sat2', 'sat3', 'sat4']);
    expect(merge!.slider.model.ticks.map((tick) => tick.choiceId)).toEqual([
      'sat0',
      'sat1',
      'sat2',
      'sat3',
      'sat4',
    ]);
  });

  it('걸치는 열 수는 눈금 수 + 척도 밖 보기 수다', () => {
    const [merge] = plan({ row })!.merges;
    expect(merge!.span).toBe(merge!.slider.model.ticks.length + merge!.slider.model.offScale.length);
  });

  it('대상 칸마다 제가 속한 병합을 찾을 수 있다 — 다른 칸은 없다', () => {
    const result = plan({ row })!;
    const [merge] = result.merges;
    for (const id of ['sat0', 'sat1', 'sat4']) expect(result.mergeByCellId.get(id)).toBe(merge);
    expect(result.mergeByCellId.has('title')).toBe(false);
  });

  it('병합 칸의 마지막 칸은 오른쪽 선 설정을 그대로 싣는다', () => {
    const cells = [
      text('title', '1) 주차'),
      ...scale('sat', 'g-sat').map((cell, n) => (n === 4 ? { ...cell, hideRightBorder: true } : cell)),
    ];
    const [merge] = plan({ row: { ...row, cells } })!.merges;
    expect(merge!.lastCell.hideRightBorder).toBe(true);
  });
});

describe('planRowSliderMerges — 척도 밖 보기', () => {
  const columns = [col('item', '구분'), ...scaleCols('s'), col('na', '모름')];
  const offScale = (id: string) => choice(id, '모름', 'g-sat', { excludeFromMean: true });

  it('뒤에 붙은 척도 밖 보기는 병합 칸에 들어가고 눈금 앞에 선 수는 0이다', () => {
    const row: TableRow = {
      id: 'r1',
      label: '1) 주차',
      cells: [text('title', '1) 주차'), ...scale('sat', 'g-sat'), offScale('dk')],
    };
    const [merge] = plan({ row, columns })!.merges;
    expect(merge).toMatchObject({ startCellId: 'sat0', startIndex: 1, span: 6, leadingOffScaleCount: 0 });
    expect(merge!.absorbedCellIds).toEqual(['sat1', 'sat2', 'sat3', 'sat4', 'dk']);
    expect(merge!.lastCell.id).toBe('dk');
    expect(merge!.slider.model.offScale.map((item) => item.choiceId)).toEqual(['dk']);
  });

  it('앞에 붙은 척도 밖 보기는 병합의 시작 칸이고 눈금 앞에 선 수로 센다', () => {
    const row: TableRow = {
      id: 'r1',
      label: '1) 주차',
      cells: [text('title', '1) 주차'), offScale('dk'), ...scale('sat', 'g-sat')],
    };
    const [merge] = plan({
      row,
      columns: [col('item', '구분'), col('na', '모름'), ...scaleCols('s')],
    })!.merges;
    expect(merge).toMatchObject({ startCellId: 'dk', startIndex: 1, span: 6, leadingOffScaleCount: 1 });
    expect(merge!.lastCell.id).toBe('sat4');
  });

  it('앞뒤로 하나씩 붙으면 앞의 것만 눈금 앞에 선 수다', () => {
    const row: TableRow = {
      id: 'r1',
      label: '1) 주차',
      cells: [text('title', '1) 주차'), offScale('na'), ...scale('sat', 'g-sat'), offScale('dk')],
    };
    const [merge] = plan({
      row,
      columns: [col('item', '구분'), col('na', '해당 없음'), ...scaleCols('s'), col('dk', '모름')],
    })!.merges;
    expect(merge).toMatchObject({ startCellId: 'na', span: 7, leadingOffScaleCount: 1 });
    expect(merge!.slider.model.offScale.map((item) => item.choiceId)).toEqual(['na', 'dk']);
  });
});

describe('planRowSliderMerges — 한 행에 묶음 둘', () => {
  const columns = [col('item', '구분'), ...scaleCols('a'), col('memo', '의견'), ...scaleCols('b')];
  const row: TableRow = {
    id: 'r1',
    label: '1) 주차',
    cells: [
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      input('memo'),
      ...scale('sat', 'g-sat'),
    ],
  };

  it('병합도 둘이다 — 열 순서대로, 사이의 입력칸은 어느 병합에도 들지 않는다', () => {
    const result = plan({ row, columns, choiceGroups: [group('g-imp'), group('g-sat')] })!;
    expect(result.merges.map((merge) => [merge.startCellId, merge.startIndex, merge.span])).toEqual([
      ['imp0', 1, 5],
      ['sat0', 7, 5],
    ]);
    expect(result.mergeByCellId.has('memo')).toBe(false);
    expect(result.mergeByCellId.get('imp3')).toBe(result.merges[0]);
    expect(result.mergeByCellId.get('sat3')).toBe(result.merges[1]);
  });

  it('슬라이더가 아닌 묶음은 병합하지 않는다 — 그 칸들은 원본 칸으로 남는다', () => {
    const result = plan({
      row,
      columns,
      choiceGroups: [plainGroup('g-imp'), group('g-sat')],
    })!;
    expect(result.merges.map((merge) => merge.startCellId)).toEqual(['sat0']);
    expect(result.mergeByCellId.has('imp0')).toBe(false);
  });
});

describe('planRowSliderMerges — 계획을 내지 않는 행', () => {
  const row: TableRow = {
    id: 'r1',
    label: '1) 주차',
    cells: [text('title', '1) 주차'), ...scale('sat', 'g-sat')],
  };

  it('슬라이더 설정이 없는 행은 계획이 없다', () => {
    expect(plan({ row, choiceGroups: [plainGroup('g-sat')] })).toBeNull();
    expect(plan({ row, choiceGroups: [] })).toBeNull();
  });

  it('슬라이더로 못 그리는 묶음(폴백)은 계획이 없다 — 상세 기재 보기가 낀 행', () => {
    const cells = row.cells.map((cell) => (cell.id === 'sat4' ? { ...cell, allowTextInput: true } : cell));
    expect(plan({ row: { ...row, cells } })).toBeNull();
  });

  it('묶음 사이에 숨은 칸이 끼면 계획이 없다 — 이어진 열이 아니다', () => {
    const cells = [
      text('title', '1) 주차'),
      ...scale('sat', 'g-sat').slice(0, 2),
      { ...text('gap', ''), isHidden: true },
      ...scale('sat', 'g-sat').slice(2),
    ];
    const columns = [col('item', '구분'), col('s0'), col('s1'), col('gap'), col('s2'), col('s3'), col('s4')];
    expect(plan({ row: { ...row, cells }, columns })).toBeNull();
  });

  it('체크박스 묶음은 계획이 없다', () => {
    expect(plan({ row, choiceGroups: [group('g-sat', { type: 'checkbox' })] })).toBeNull();
  });

  it.each([
    ['가로로 병합된 칸', { colspan: 2 }],
    ['세로로 병합된 칸', { rowspan: 2 }],
    ['버튼 줄을 가로지르는 칸', { _gridRowSpanExtra: 1 }],
  ] as const)('대상 칸에 %s이 있으면 그 묶음은 병합하지 않는다', (_name, merged) => {
    // 끝 칸이 병합이면 투영은 이어진 열로 보지만 병합 칸의 열 수가 칸 수와 맞지 않는다
    const cells = row.cells.map((cell) => (cell.id === 'sat4' ? { ...cell, ...merged } : cell));
    expect(plan({ row: { ...row, cells } })).toBeNull();
  });

  it('병합할 수 있는 묶음만 계획에 남는다 — 같은 행의 다른 묶음은 원본 칸이다', () => {
    const columns = [col('item', '구분'), ...scaleCols('a'), ...scaleCols('b')];
    const cells = [
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp').map((cell) => (cell.id === 'imp4' ? { ...cell, rowspan: 2 } : cell)),
      ...scale('sat', 'g-sat'),
    ];
    const result = plan({
      row: { ...row, cells },
      columns,
      choiceGroups: [group('g-imp'), group('g-sat')],
    })!;
    expect(result.merges.map((merge) => merge.startCellId)).toEqual(['sat0']);
  });
});

describe('planRowSliderMerges — 격자가 그리는 열 기준', () => {
  it('표시 조건으로 열이 빠진 뒤의 열 · 행을 넘기면 병합 자리도 그 격자의 자리다', () => {
    // 저작: 번호 | 구분 | 만족도 5칸. 「번호」 열이 숨어 격자는 구분 | 만족도 5칸을 그린다
    const visibleColumns = [col('item', '구분'), ...scaleCols('s')];
    const visibleRow: TableRow = {
      id: 'r1',
      label: '1) 주차',
      cells: [text('title', '1) 주차'), ...scale('sat', 'g-sat')],
    };
    const [merge] = plan({ row: visibleRow, columns: visibleColumns })!.merges;
    expect(merge).toMatchObject({ startIndex: 1, span: 5 });
  });

  it('눈금 열 하나가 숨어 네 칸만 남아도 남은 칸으로 병합한다', () => {
    const visibleRow: TableRow = {
      id: 'r1',
      label: '1) 주차',
      cells: [text('title', '1) 주차'), ...scale('sat', 'g-sat').slice(0, 4)],
    };
    const [merge] = plan({
      row: visibleRow,
      columns: [col('item', '구분'), ...scaleCols('s').slice(0, 4)],
    })!.merges;
    expect(merge).toMatchObject({ startCellId: 'sat0', span: 4 });
    expect(merge!.slider.model.ticks).toHaveLength(4);
  });
});

describe('planRowSliderMerges — 좌측 고정 열', () => {
  const row: TableRow = {
    id: 'r1',
    label: '1) 주차',
    cells: [text('no', '1'), text('title', '주차'), ...scale('sat', 'g-sat')],
  };
  const columns = [col('no', '번호'), col('item', '구분'), ...scaleCols('s')];

  it('고정 열 밖에서 시작하는 묶음은 그대로 병합한다', () => {
    expect(plan({ row, columns, stickyColumnCount: 2 })!.merges).toHaveLength(1);
    expect(plan({ row, columns, stickyColumnCount: 0 })!.merges).toHaveLength(1);
  });

  it('고정 열 안에서 시작하는 묶음은 병합하지 않는다 — 병합 칸이 고정 영역에 걸치지 않는다', () => {
    expect(plan({ row, columns, stickyColumnCount: 3 })).toBeNull();
    expect(plan({ row, columns, stickyColumnCount: 7 })).toBeNull();
  });
});

describe('planRowSliderMerges — 행 제목', () => {
  const columns = [col('no', '번호'), col('item', '구분'), ...scaleCols('s')];
  const row: TableRow = {
    id: 'r1',
    label: '주차/접근성',
    cells: [text('no', '1'), text('title', '주차/접근성'), ...scale('sat', 'g-sat')],
  };

  it('앞쪽 열 제외 수가 있으면 그 안에서 본문에 가장 가까운 글자 칸이 제목 칸이다 — 행 단위 배치의 행 제목과 같다', () => {
    const result = plan({
      row,
      columns,
      title: { authoredColumns: columns, omitLeadingAuthoredColumns: 2 },
    })!;
    expect(result.title).toEqual({ cellId: 'title', text: '주차/접근성' });
  });

  it('앞쪽 열 제외가 없으면 행 라벨과 글자가 같은 칸이 제목 칸이다', () => {
    expect(plan({ row, columns })!.title).toEqual({ cellId: 'title', text: '주차/접근성' });
  });

  it('제목 칸을 못 찾으면 글자만 낸다 — 행 라벨과 같은 칸이 없는 행', () => {
    const result = plan({ row: { ...row, label: '주차' }, columns })!;
    expect(result.title).toEqual({ cellId: undefined, text: '주차' });
  });

  it('제목 칸이 위 행의 세로 병합에 가려 이 행에 그려지지 않으면 글자만 낸다', () => {
    const cells = row.cells.map((cell) =>
      cell.id === 'title' ? { ...cell, isHidden: true, _isContinuation: true } : cell,
    );
    const result = plan({ row: { ...row, cells }, columns })!;
    expect(result.title).toEqual({ cellId: undefined, text: '주차/접근성' });
  });

  it('행 라벨도 글자 칸도 없으면 제목이 비어 있다', () => {
    const bare: TableRow = { id: 'r1', label: '', cells: scale('sat', 'g-sat') };
    expect(plan({ row: bare, columns: scaleCols('s') })!.title).toEqual({
      cellId: undefined,
      text: '',
    });
  });

  it('병합에 들어간 보기 칸은 제목 칸이 되지 않는다 — 격자에 따로 그려지지 않는 칸이다', () => {
    // 보기 소스 표 — 행 라벨이 첫 보기의 라벨과 같아 그 보기 칸이 제목의 출처로 읽힌다
    const labelled: TableRow = { id: 'r1', label: '매우 불만족', cells: scale('sat', 'g-sat') };
    const scaleOnly = scaleCols('s');
    const result = plan({
      row: labelled,
      columns: scaleOnly,
      title: {
        authoredColumns: scaleOnly,
        omitLeadingAuthoredColumns: 0,
        resolveChoiceLabel: (cellId) => (cellId === 'sat0' ? '매우 불만족' : undefined),
      },
    })!;
    expect(result.merges).toHaveLength(1);
    expect(result.title).toEqual({ cellId: undefined, text: '매우 불만족' });
  });
});

describe('planRowSliderMerges — 그룹 없는 묶음(보기 소스 표의 문항 설정)', () => {
  const row: TableRow = {
    id: 'r1',
    label: '1) 주차',
    cells: [
      text('title', '1) 주차'),
      ...CIRC.map((content, n): TableCell => ({ id: `opt${n}`, type: 'choice_opt', content })),
    ],
  };

  it('문항 설정의 방향을 넘기면 이어진 묶음이 병합 하나다 — 그룹은 없다', () => {
    const result = plan({
      row,
      choiceGroups: [],
      ungroupedSelectionType: 'radio',
      ungroupedSliderDirection: 'positive-left',
    })!;
    expect(result.merges).toHaveLength(1);
    expect(result.merges[0]).toMatchObject({ startCellId: 'opt0', startIndex: 1, span: 5 });
    expect(result.merges[0]!.slider.group).toBeUndefined();
    expect(result.merges[0]!.slider.model.ticks[0]!.side).toBe('positive');
  });

  it('방향을 넘기지 않으면 계획이 없다', () => {
    expect(plan({ row, choiceGroups: [], ungroupedSelectionType: 'radio' })).toBeNull();
  });
});

describe('planTableSliderMerges — 표의 행마다', () => {
  const columns = [col('item', '구분'), ...scaleCols('s')];
  const rowOf = (id: string, edit: (cell: TableCell) => TableCell = (cell) => cell): TableRow => ({
    id,
    label: id,
    cells: [text(`${id}-title`, id), ...scale(`${id}-sat`, `g-${id}`).map(edit)],
  });
  const rows = [
    rowOf('r1'),
    rowOf('r2', (cell) => (cell.id === 'r2-sat4' ? { ...cell, allowTextInput: true } : cell)),
    rowOf('r3'),
  ];
  const choiceGroups = rows.map((row) => group(`g-${row.id}`));

  it('병합이 있는 행만 싣는다 — 폴백 행은 없다', () => {
    const plans = planTableSliderMerges({
      columns,
      headerGrid: undefined,
      rows,
      choiceGroups,
      ungroupedSelectionType: null,
    });
    expect([...plans.keys()]).toEqual(['r1', 'r3']);
    expect(plans.get('r3')!.merges[0]!.startCellId).toBe('r3-sat0');
  });

  it('슬라이더 설정이 없는 표는 행을 돌지 않고 빈 결과다', () => {
    const plans = planTableSliderMerges({
      columns,
      headerGrid: undefined,
      rows,
      choiceGroups: rows.map((row) => plainGroup(`g-${row.id}`)),
      ungroupedSelectionType: null,
    });
    expect(plans.size).toBe(0);
  });
});

describe('planRowSliderMerges — 그 행에 응답 묶음이 여럿인가(낭독 이름에 묶음 이름을 덧붙이는 기준)', () => {
  // 구분 | 중요도 5칸 | 의견 | 만족도 5칸
  const columns = [col('item', '구분'), ...scaleCols('a'), col('memo', '의견'), ...scaleCols('b')];
  const blanks = (prefix: string) => CIRC.map((_, n) => text(`${prefix}${n}`, ''));
  const rowOf = (cells: TableCell[]): TableRow => ({ id: 'r1', label: '1) 주차', cells });
  const sharesRow = (row: TableRow, more: Partial<PlanRowSliderMergesInput> = {}) =>
    plan({ row, columns, choiceGroups: [group('g-imp'), group('g-sat')], ...more })!.sharesRow;

  it('슬라이더 묶음 하나뿐인 행은 아니다 — 옆의 글자 칸은 응답 묶음이 아니다', () => {
    const row = rowOf([
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      text('unit', '점'),
      ...blanks('pad'),
    ]);
    expect(sharesRow(row)).toBe(false);
  });

  it('슬라이더 묶음이 둘이면 여럿이다', () => {
    const row = rowOf([
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      text('unit', ''),
      ...scale('sat', 'g-sat'),
    ]);
    expect(sharesRow(row)).toBe(true);
  });

  it('슬라이더가 아닌 보기 묶음이 옆에 있어도 여럿이다 — 행 단위 배치에서 그 묶음은 원본 조각이다', () => {
    const row = rowOf([
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      text('unit', ''),
      ...scale('sat', 'g-sat'),
    ]);
    const result = plan({ row, columns, choiceGroups: [group('g-imp'), plainGroup('g-sat')] })!;
    expect(result.merges).toHaveLength(1);
    expect(result.sharesRow).toBe(true);
  });

  it('입력칸이 같은 행에 있으면 여럿이다', () => {
    const row = rowOf([
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      input('memo'),
      ...blanks('pad'),
    ]);
    expect(sharesRow(row)).toBe(true);
  });

  it('앞쪽 열 제외 안에 놓인 입력칸은 세지 않는다 — 행 단위 배치에서 조각 밖(행 제목 아래)에 그려진다', () => {
    const row = rowOf([
      input('other'),
      ...scale('imp', 'g-imp'),
      text('unit', ''),
      ...blanks('pad'),
    ]);
    const title = { authoredColumns: columns, omitLeadingAuthoredColumns: 1 };
    expect(sharesRow(row, { title })).toBe(false);
    // 앞쪽 열 제외가 없는 표에서는 그 입력칸도 행의 조각이다
    expect(sharesRow(row, { title: { ...title, omitLeadingAuthoredColumns: 0 } })).toBe(true);
  });

  it('병합하지 못해 원본 칸으로 남은 슬라이더 묶음도 응답 묶음으로 센다', () => {
    // 만족도 묶음의 끝 칸이 세로 병합이라 병합 계획에서 빠진다 — 그래도 그 행의 응답 묶음은 둘이다
    const row = rowOf([
      text('title', '1) 주차'),
      ...scale('imp', 'g-imp'),
      text('unit', ''),
      ...scale('sat', 'g-sat').map((cell) => (cell.id === 'sat4' ? { ...cell, rowspan: 2 } : cell)),
    ]);
    const result = plan({ row, columns, choiceGroups: [group('g-imp'), group('g-sat')] })!;
    expect(result.merges.map((merge) => merge.startCellId)).toEqual(['imp0']);
    expect(result.sharesRow).toBe(true);
  });

  it('행 단위 배치(넓은 화면)가 같은 행을 조각 여럿으로 나누는지와 같은 답이다 — 배치에 따라 이름이 갈리지 않는다', () => {
    const tableRows: TableRow[] = [
      // 슬라이더 둘 + 입력칸
      {
        id: 'both',
        label: '둘 다',
        cells: [text('both-t', '둘 다'), ...scale('both-a', 'g-both-a'), input('both-m'), ...scale('both-b', 'g-both-b')],
      },
      // 슬라이더 하나 + 슬라이더가 아닌 묶음
      {
        id: 'mixed',
        label: '섞임',
        cells: [text('mixed-t', '섞임'), ...scale('mixed-a', 'g-mixed-a'), text('mixed-m', ''), ...scale('mixed-b', 'g-mixed-b')],
      },
      // 슬라이더 하나뿐
      {
        id: 'alone',
        label: '혼자',
        cells: [text('alone-t', '혼자'), ...scale('alone-a', 'g-alone-a'), text('alone-m', '점'), ...blanks('alone-p')],
      },
      // 제목 열 자리에 입력칸(「기타」 행) + 슬라이더 하나
      {
        id: 'other',
        label: '기타',
        cells: [input('other-t'), ...scale('other-a', 'g-other-a'), text('other-m', ''), ...blanks('other-p')],
      },
    ];
    const choiceGroups = [
      group('g-both-a'),
      group('g-both-b'),
      group('g-mixed-a'),
      plainGroup('g-mixed-b'),
      group('g-alone-a'),
      group('g-other-a'),
    ];
    const omitLeadingAuthoredColumns = 1;

    const rowWise = projectRowWiseSliderLayouts(
      buildMobileRowWiseOriginalModel({
        authoredColumns: columns,
        authoredRows: tableRows,
        visibleColumns: columns,
        displayRows: tableRows,
        hideColumnLabels: false,
        settings: { omitLeadingAuthoredColumns },
        answerableCellTypes: ['choice_opt', 'input'],
      }),
      choiceGroups,
      null,
      { wide: true },
    );
    const plans = planTableSliderMerges({
      columns,
      headerGrid: undefined,
      rows: tableRows,
      choiceGroups,
      ungroupedSelectionType: null,
      title: { authoredColumns: columns, omitLeadingAuthoredColumns },
    });

    const expected = Object.fromEntries(
      tableRows.map((row) => [row.id, (rowWise.get(row.id)?.segments?.length ?? 0) > 1]),
    );
    expect(expected).toEqual({ both: true, mixed: true, alone: false, other: false });
    expect(Object.fromEntries(tableRows.map((row) => [row.id, plans.get(row.id)?.sharesRow]))).toEqual(
      expected,
    );
  });
});
