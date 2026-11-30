import { render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScaleSliderDirection } from '@/types/scale-slider';
import type {
  ChoiceGroup,
  HeaderCell,
  Question,
  TableCell,
  TableColumn,
  TableRow,
} from '@/types/survey';

import { ChoiceTableResponse } from './choice-table-response';

/**
 * 보기 소스 표(radio·checkbox 문항 + 내장 표) — 「표 안 슬라이더」를 켠 넓은 화면의 **머리글 쪽 색**
 * (CONTEXT.md 「표 안 슬라이더」).
 *
 * 행마다 타일 줄을 그리지 않는 대신 머리글의 척도 칸이 부정 붉은색 · 중립 회색 · 긍정 푸른색 바탕을 입는다.
 * 보기 그룹이 있는 표는 그룹의 방향을, 그룹 없는 라디오 표는 문항 설정의 방향을 따른다. 쪽 색은 저작자가 준
 * 머리글 배경색을 이기고, 꺼진 표 · 좁은 화면 · 트랙이 서지 않은 표의 머리글은 그대로다.
 *
 * 어느 칸이 어느 쪽인지의 규칙은 `utils/scale-slider-header-sides.test.ts` 가 본다. 여기서는 이 호스트의 격자
 * (`TablePreview`)가 그 결과를 머리글에 입히는지만 본다 — 쪽은 머리글 칸의 표식(`data-scale-side`)으로 읽는다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

const PHONE = 390;
const DESKTOP = 1280;
let viewportWidth = DESKTOP;
function matchesQuery(query: string): boolean {
  const min = /\(min-width:\s*(\d+)px\)/.exec(query);
  const max = /\(max-width:\s*(\d+)px\)/.exec(query);
  if (min && viewportWidth < Number(min[1])) return false;
  if (max && viewportWidth > Number(max[1])) return false;
  return true;
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      get matches() {
        return matchesQuery(query);
      },
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});
beforeEach(() => {
  viewportWidth = DESKTOP;
});

const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
const CIRC = ['①', '②', '③', '④', '⑤'];

// 구분 | 만족도 5칸 | 이용한 적 없음(척도 밖) | 개선 의견
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...NAMES.map((label, n) => ({ id: `s${n}`, label, width: 80 })),
  { id: 'na', label: '이용한 적 없음', width: 90 },
  { id: 'memo', label: '개선 의견', width: 200 },
];

/** 행의 척도 칸 여섯(눈금 다섯 + 척도 밖 하나) — 그룹 id 를 주면 그 그룹의 보기 칸이다 */
function satCells(
  id: string,
  groupId: string | undefined,
  edit: (cell: TableCell) => TableCell = (c) => c,
): TableCell[] {
  const grouped = groupId ? { choiceGroupId: groupId } : {};
  return [
    ...CIRC.map((content, n) =>
      edit({
        id: `${id}-sat${n}`,
        type: 'choice_opt',
        content,
        choiceLabel: NAMES[n]!,
        ...grouped,
      }),
    ),
    edit({
      id: `${id}-na`,
      type: 'choice_opt',
      content: '⑨',
      choiceLabel: '이용한 적 없음',
      excludeFromMean: true,
      ...grouped,
    }),
  ];
}

function groupedRow(id: string, title: string, edit?: (cell: TableCell) => TableCell): TableRow {
  return {
    id,
    label: title,
    cells: [
      { id: `${id}-item`, type: 'text', content: title },
      ...satCells(id, `g-sat-${id}`, edit),
      { id: `${id}-memo`, type: 'input', content: '', placeholder: '개선 의견' },
    ],
  };
}
/** 상세 기재 보기가 낀 행 — 슬라이더로 그릴 수 없다(폴백) */
const fallbackRow = (id: string, title: string) =>
  groupedRow(id, title, (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  );

const rows: TableRow[] = [
  groupedRow('r1', '1) 주차/접근성'),
  groupedRow('r2', '2) 도보통행 편의성'),
  fallbackRow('r3', '3) 화장실/휴게시설'),
];

const satGroups = (
  tableRows: TableRow[],
  direction: ScaleSliderDirection | ((rowId: string) => ScaleSliderDirection) = 'positive-right',
): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
    scaleSlider: typeof direction === 'function' ? direction(row.id) : direction,
  }));
/** 슬라이더를 켜지 않은 같은 그룹 */
const plainGroups = (tableRows: TableRow[]): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
  }));

/** 보기 그룹이 있는 표 — 그룹의 보기 모양이 슬라이더를 켠다 */
function grouped(extra: Partial<Question> = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '시설 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSliderInTable: true,
    choiceGroups: satGroups(rows),
    tableColumns: columns,
    tableRowsData: rows,
    ...extra,
  } as unknown as Question;
}

// 그룹 없는 라디오 표 — 구분 | 만족도 5칸 | 이용한 적 없음
const ungroupedColumns = columns.slice(0, -1);
const ungroupedRows: TableRow[] = [
  ['r1', '올해 만족도'],
  ['r2', '작년 만족도'],
].map(([id, title]) => ({
  id: id!,
  label: title!,
  cells: [{ id: `${id}-item`, type: 'text', content: title! }, ...satCells(id!, undefined)],
}));

/** 그룹 없는 라디오 표 — 문항 설정(`scaleSlider`)이 슬라이더를 켠다 */
function ungrouped(extra: Partial<Question> = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '전반 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSlider: 'positive-right',
    scaleSliderInTable: true,
    tableColumns: ungroupedColumns,
    tableRowsData: ungroupedRows,
    ...extra,
  } as unknown as Question;
}

const draw = (question: Question) =>
  render(<ChoiceTableResponse question={question} value={undefined} onChange={() => {}} />);

const headers = () => within(screen.getByRole('grid')).getAllByRole('columnheader');
/** 머리글 칸의 글자 → 쪽 표식(없으면 null) */
const sidesByLabel = () =>
  Object.fromEntries(
    headers().map((header) => [header.textContent, header.getAttribute('data-scale-side')]),
  );
const headerOf = (label: string) => headers().find((header) => header.textContent === label)!;
const classesOf = (element: Element) =>
  (element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
/** 쪽 표식이 달린 요소 — 화면 어디에도 없어야 하는 경우를 본다 */
const marked = () => [...document.querySelectorAll('[data-scale-side]')];

describe('보기 소스 표 머리글 — 척도 칸의 쪽 색(넓은 화면 + 표 안 슬라이더, 보기 그룹이 있는 표)', () => {
  it('눈금 열의 머리글 칸이 제 쪽의 표식을 단다 — 질문 · 척도 밖 · 입력칸 열은 없다', () => {
    draw(grouped());
    expect(sidesByLabel()).toEqual({
      구분: null,
      '매우 불만족': 'negative',
      불만족: 'negative',
      보통: 'neutral',
      만족: 'positive',
      '매우 만족': 'positive',
      '이용한 적 없음': null,
      '개선 의견': null,
    });
  });

  it('쪽의 바탕색을 입는다 — 부정 붉은색 · 중립 진한 회색 · 긍정 푸른색, 머리글의 기본 바탕을 덮는다', () => {
    draw(grouped());
    expect(classesOf(headerOf('매우 불만족'))).toContain('bg-red-50');
    expect(classesOf(headerOf('매우 불만족'))).not.toContain('bg-gray-50');
    expect(classesOf(headerOf('매우 만족'))).toContain('bg-blue-50');
    expect(classesOf(headerOf('매우 만족'))).not.toContain('bg-gray-50');
    // 중립은 머리글의 기본 바탕(gray-50)보다 진한 회색이라 쪽 없는 칸과 구별된다
    expect(classesOf(headerOf('보통'))).toContain('bg-gray-200');
    expect(classesOf(headerOf('보통'))).not.toContain('bg-gray-50');
    expect(classesOf(headerOf('구분'))).toContain('bg-gray-50');
    expect(classesOf(headerOf('이용한 적 없음'))).toContain('bg-gray-50');
  });

  it('바탕만 바뀐다 — 테두리 · 글자색 · 굵기 클래스는 쪽이 없는 머리글 칸과 같다', () => {
    draw(grouped());
    const withoutBackground = (label: string) =>
      classesOf(headerOf(label)).filter((name) => !name.startsWith('bg-'));
    expect(withoutBackground('매우 불만족')).toEqual(withoutBackground('구분'));
    expect(withoutBackground('매우 만족')).toEqual(withoutBackground('구분'));
    expect(headerOf('매우 불만족').style.backgroundColor).toBe('');
  });

  it('긍정 방향을 왼쪽으로 뒤집으면 쪽이 뒤바뀐다', () => {
    draw(grouped({ choiceGroups: satGroups(rows, 'positive-left') }));
    expect(sidesByLabel()).toMatchObject({
      '매우 불만족': 'positive',
      불만족: 'positive',
      보통: 'neutral',
      만족: 'negative',
      '매우 만족': 'negative',
    });
    expect(classesOf(headerOf('매우 불만족'))).toContain('bg-blue-50');
    expect(classesOf(headerOf('매우 만족'))).toContain('bg-red-50');
  });

  it('행마다 방향이 다른 표는 쪽이 갈리는 열에 색을 입히지 않는다 — 가운데 열만 중립이다', () => {
    draw(
      grouped({
        choiceGroups: satGroups(rows, (rowId) =>
          rowId === 'r2' ? 'positive-left' : 'positive-right',
        ),
      }),
    );
    expect(sidesByLabel()).toMatchObject({
      '매우 불만족': null,
      불만족: null,
      보통: 'neutral',
      만족: null,
      '매우 만족': null,
    });
  });

  it('슬라이더로 못 그리는 행은 재료가 아니다 — 방향이 반대로 적혀 있어도 쪽이 갈리지 않는다', () => {
    draw(
      grouped({
        choiceGroups: satGroups(rows, (rowId) =>
          rowId === 'r3' ? 'positive-left' : 'positive-right',
        ),
      }),
    );
    expect(sidesByLabel()).toMatchObject({ '매우 불만족': 'negative', '매우 만족': 'positive' });
  });

  it('저작자가 배경색을 준 열 머리글도 쪽 색을 입는다 — 저작 배경은 입히지 않는다', () => {
    const authored = columns.map((column) =>
      column.id === 's4' ? { ...column, backgroundColor: '#FFF7CC' } : column,
    );
    draw(grouped({ tableColumns: authored }));
    const header = headerOf('매우 만족');
    expect(header).toHaveAttribute('data-scale-side', 'positive');
    expect(header.style.backgroundColor).toBe('');
    expect(classesOf(header)).toContain('bg-blue-50');
    expect(headerOf('만족')).toHaveAttribute('data-scale-side', 'positive');
  });
});

describe('보기 소스 표 머리글 — 다단 머리글(제목 줄 · 구간 줄 · 번호 줄)', () => {
  // 구분 | 만족도(눈금 6칸) | 모름
  const head = (id: string, label: string, colspan = 1, rowspan = 1): HeaderCell => ({
    id,
    label,
    colspan,
    rowspan,
  });
  const MARKS = ['①', '②', '③', '④', '⑤', '⑥'];
  const bandColumns: TableColumn[] = [
    { id: 'item', label: '구분', width: 190 },
    ...MARKS.map((_, n) => ({ id: `s${n}`, label: '', width: 60 })),
    { id: 'dk', label: '모름', width: 80 },
  ];
  const headerGrid: HeaderCell[][] = [
    [head('h-item', '구분', 1, 3), head('h-title', '만족도', 6), head('h-dk', '모름', 1, 3)],
    [head('h-neg', '불만족', 2), head('h-mid', '보통', 2), head('h-pos', '만족', 2)],
    MARKS.map((mark, n) => head(`h-m${n}`, mark)),
  ];
  const bandRows: TableRow[] = ['r1', 'r2'].map((id) => ({
    id,
    label: id,
    cells: [
      { id: `${id}-item`, type: 'text', content: id },
      // 칸에는 컨트롤만 — 글자는 머리에서 읽는다
      ...MARKS.map(
        (_, n): TableCell => ({
          id: `${id}-sat${n}`,
          type: 'choice_opt',
          content: '',
          choiceGroupId: `g-sat-${id}`,
        }),
      ),
      {
        id: `${id}-dk`,
        type: 'choice_opt',
        content: '',
        choiceGroupId: `g-sat-${id}`,
        excludeFromMean: true,
      },
    ],
  }));
  const banded = (extra: Partial<Question> = {}) =>
    grouped({
      tableColumns: bandColumns,
      tableRowsData: bandRows,
      tableHeaderGrid: headerGrid,
      choiceGroups: satGroups(bandRows),
      ...extra,
    });

  it('구간 칸은 구간의 가운데 자리로 정한다 — 짝수 눈금의 가운데 두 칸을 덮는 「보통」은 중립', () => {
    draw(banded());
    expect(sidesByLabel()).toMatchObject({ 불만족: 'negative', 보통: 'neutral', 만족: 'positive' });
  });

  it('눈금 줄 전체를 덮는 제목 줄 · 질문 열 · 척도 밖 열의 칸은 쪽이 없다', () => {
    draw(banded());
    expect(sidesByLabel()).toMatchObject({ 만족도: null, 구분: null, 모름: null });
  });

  it('방향을 뒤집으면 구간 칸도 뒤바뀐다', () => {
    draw(banded({ choiceGroups: satGroups(bandRows, 'positive-left') }));
    expect(sidesByLabel()).toMatchObject({ 불만족: 'positive', 보통: 'neutral', 만족: 'negative' });
  });

  it('저작자가 배경색을 준 머리글 칸도 쪽 색을 입는다 — 쪽이 없는 칸은 저작 배경 그대로다', () => {
    const authored = headerGrid.map((line) =>
      line.map((cell) => ({ ...cell, backgroundColor: '#FFF7CC' })),
    );
    draw(banded({ tableHeaderGrid: authored }));
    const header = headerOf('불만족');
    expect(header).toHaveAttribute('data-scale-side', 'negative');
    expect(header.style.backgroundColor).toBe('');
    expect(classesOf(header)).toContain('bg-red-50');
    expect(headerOf('만족')).toHaveAttribute('data-scale-side', 'positive');
    expect(headerOf('구분').style.backgroundColor).toBe('rgb(255, 247, 204)');
  });
});

describe('보기 소스 표 머리글 — 그룹 없는 라디오 표(문항 설정)', () => {
  it('문항 설정의 방향으로 쪽이 정해진다', () => {
    draw(ungrouped());
    expect(sidesByLabel()).toEqual({
      구분: null,
      '매우 불만족': 'negative',
      불만족: 'negative',
      보통: 'neutral',
      만족: 'positive',
      '매우 만족': 'positive',
      '이용한 적 없음': null,
    });
  });

  it('문항 설정의 방향을 뒤집으면 뒤바뀐다', () => {
    draw(ungrouped({ scaleSlider: 'positive-left' }));
    expect(sidesByLabel()).toMatchObject({
      '매우 불만족': 'positive',
      보통: 'neutral',
      '매우 만족': 'negative',
    });
  });
});

describe('보기 소스 표 머리글 — 쪽 색을 입히지 않는 표', () => {
  it('표 안 슬라이더를 끈 표는 쪽 표식이 없다 — 넓은 화면은 행 단위 배치다', () => {
    draw(grouped({ scaleSliderInTable: false }));
    expect(marked()).toEqual([]);
  });

  it('좁은 화면에는 쪽 표식이 없다', () => {
    viewportWidth = PHONE;
    draw(grouped());
    expect(marked()).toEqual([]);
  });

  it('슬라이더를 켜지 않은 표의 머리글은 그대로다', () => {
    draw(grouped({ choiceGroups: plainGroups(rows) }));
    expect(marked()).toEqual([]);
    expect(headers().every((header) => classesOf(header).includes('bg-gray-50'))).toBe(true);
  });

  it('모든 행이 슬라이더로 못 그리는 표의 머리글은 그대로다', () => {
    const allFallback = [fallbackRow('r1', '1) 주차'), fallbackRow('r2', '2) 도보')];
    draw(grouped({ tableRowsData: allFallback, choiceGroups: satGroups(allFallback) }));
    expect(marked()).toEqual([]);
  });

  it('좌측 고정 열 때문에 트랙이 하나도 서지 않은 표의 머리글은 그대로다', () => {
    draw(grouped({ stickyColumnCount: 3 }));
    expect(document.querySelectorAll('[data-scale-slider-merged-cell]')).toHaveLength(0);
    expect(marked()).toEqual([]);
  });

  it('열 라벨을 숨긴 표는 머리글이 없다 — 트랙은 선다', () => {
    draw(grouped({ hideColumnLabels: true }));
    expect(within(screen.getByRole('grid')).queryAllByRole('columnheader')).toEqual([]);
    expect(document.querySelectorAll('[data-scale-slider-merged-cell]').length).toBeGreaterThan(0);
    expect(marked()).toEqual([]);
  });

  it('체크박스 문항(그룹 없음)의 표는 대상이 아니다', () => {
    draw(ungrouped({ type: 'checkbox' }));
    expect(marked()).toEqual([]);
  });
});
