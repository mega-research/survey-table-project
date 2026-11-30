import { useState } from 'react';

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ChoiceGroup,
  Question,
  QuestionConditionGroup,
  TableCell,
  TableColumn,
  TableRow,
} from '@/types/survey';
import type { GroupedChoiceAnswer } from '@/utils/choice-group-helpers';

import { ariaReferenceTexts, resolveAriaReferences } from '../../../tests/helpers/aria-references';
import { ChoiceTableResponse } from './choice-table-response';

/**
 * 보기 소스 표(radio·checkbox 문항 + 내장 표) — 「표 안 슬라이더」를 켠 넓은 화면의 **격자 안 트랙**
 * (CONTEXT.md 「표 안 슬라이더」).
 *
 * 슬라이더로 그려지는 행의 척도 칸들이 한 칸으로 합쳐져 트랙이 서고, 눌러서 · 끌어서 답하면 라디오로 답한 것과
 * 같은 값이 저장된다. 보기 그룹이 있는 표는 그룹의 보기 모양이, 그룹 없는 라디오 표는 문항 설정이 슬라이더를
 * 켠다. 번호 · 질문 · 입력칸 같은 다른 칸은 원본 표의 제자리이고, 못 그리는 행 · 슬라이더가 아닌 묶음은 원본
 * 라디오 칸 그대로다. 체크박스 문항(그룹 없음)은 대상이 아니다.
 *
 * 배치(격자가 서는가 · 좁은 화면의 배치)는 옆 파일 `-scale-slider-in-table.test.tsx` 가, 트랙의 모양 · 손짓 ·
 * 키보드는 `scale-slider-in-table.test.tsx` 가, 병합 계획은 `utils/scale-slider-row-merge.test.ts` 가 본다.
 * 여기서는 호스트가 격자에 무엇을 그리고 누르면 무엇이 쓰이는지만 본다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({ 기관명: '메가' }),
  useAnswerQuotes: () => ({}),
}));

const PHONE = 390;
const PAD = 900;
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

/** 보기 그룹이 있는 표의 행 — 행마다 「만족도」 그룹 하나 */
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

const rows: TableRow[] = [
  groupedRow('r1', '1) 주차/접근성'),
  groupedRow('r2', '2) 도보통행 편의성'),
  // 상세 기재 보기가 낀 행 — 슬라이더로 그릴 수 없다(폴백)
  groupedRow('r3', '3) 화장실/휴게시설', (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  ),
];
/** 「개선 의견」 입력칸 열을 뺀 같은 표 — 행의 응답 묶음이 슬라이더 하나뿐이다 */
const scaleOnlyColumns = columns.slice(0, -1);
const scaleOnlyRows: TableRow[] = rows.map((row) => ({ ...row, cells: row.cells.slice(0, -1) }));

const satGroups = (tableRows: TableRow[], more: Partial<ChoiceGroup> = {}): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
    scaleSlider: 'positive-right',
    ...more,
  }));
/** 슬라이더를 켜지 않은 같은 그룹 — 끈 표와 응답을 견줄 때 쓴다 */
const plainGroups = (tableRows: TableRow[]): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
  }));

interface GroupedOptions {
  tableColumns?: TableColumn[];
  tableRows?: TableRow[];
  choiceGroups?: ChoiceGroup[];
  extra?: Partial<Question>;
}

/** 보기 그룹이 있는 표 — 그룹의 보기 모양이 슬라이더를 켠다 */
function grouped({
  tableColumns = columns,
  tableRows = rows,
  choiceGroups,
  extra = {},
}: GroupedOptions = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '시설 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSliderInTable: true,
    choiceGroups: choiceGroups ?? satGroups(tableRows),
    tableColumns,
    tableRowsData: tableRows,
    ...extra,
  } as unknown as Question;
}

// 그룹 없는 라디오 표 — 구분 | 만족도 5칸 | 이용한 적 없음. 문항 전체가 단일 선택이다(행이 둘이어도 답은 하나)
const ungroupedColumns = columns.slice(0, -1);
const ungroupedRow = (id: string, title: string): TableRow => ({
  id,
  label: title,
  cells: [{ id: `${id}-item`, type: 'text', content: title }, ...satCells(id, undefined)],
});
const ungroupedRows: TableRow[] = [
  ungroupedRow('r1', '올해 만족도'),
  ungroupedRow('r2', '작년 만족도'),
];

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

type HostProps = React.ComponentProps<typeof ChoiceTableResponse>;

interface HarnessProps {
  q: Question;
  initialValue?: unknown;
  onValue?: (value: unknown) => void;
  locked?: boolean;
  extra?: Partial<HostProps>;
}

function Harness({ q, initialValue, onValue, locked = false, extra }: HarnessProps) {
  const [value, setValue] = useState<unknown>(initialValue);
  return (
    <fieldset disabled={locked}>
      <ChoiceTableResponse
        question={q}
        value={value}
        onChange={(next) => {
          onValue?.(next);
          setValue(next);
        }}
        {...extra}
      />
    </fieldset>
  );
}

function draw(q: Question, props: Omit<HarnessProps, 'q' | 'onValue'> = {}) {
  const onValue = vi.fn<(value: unknown) => void>();
  const view = render(<Harness q={q} {...props} onValue={onValue} />);
  return {
    ...view,
    onValue,
    /** 마지막으로 쓰인 응답 */
    lastValue: () => onValue.mock.calls.at(-1)?.[0],
  };
}

const sheet = () => screen.queryByTestId('mobile-row-wise-original-sheet');
const grid = () => screen.getByRole('grid');
const gridCell = (cellId: string) =>
  grid().querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
const mergedCells = () => [
  ...document.querySelectorAll<HTMLElement>('[data-scale-slider-merged-cell]'),
];
/** 그 행의 병합 칸 — 묶음의 첫 칸 자리에 선다 */
const mergedCell = (startCellId: string) => {
  const cell = gridCell(startCellId);
  return cell?.hasAttribute('data-scale-slider-merged-cell') ? cell : null;
};
/** 그룹 표의 트랙(묶음 키 = 그룹 id) · 그룹 없는 표의 트랙(묶음 키 = 첫 칸 id 로 만든 키) */
const sliderOf = (groupId: string) => screen.queryByTestId(`scale-slider-${groupId}`);
const runSliderOf = (rowId: string) => screen.queryByTestId(`scale-slider-run:${rowId}-sat0`);
const radiosIn = (element: HTMLElement) =>
  within(element).getAllByRole('radio') as HTMLInputElement[];
const tickRadio = (slider: HTMLElement, name: string) =>
  within(slider).getByRole('radio', { name }) as HTMLInputElement;
const cellRadio = (cellId: string) =>
  gridCell(cellId)!.querySelector<HTMLInputElement>('input[type="radio"]')!;
const classesOf = (element: Element) =>
  (element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

describe('보기 소스 표 격자 — 보기 그룹이 있는 표의 병합 칸', () => {
  it('슬라이더 행의 척도 칸들이 병합 칸 하나다 — 열 걸침 수는 눈금 수 + 척도 밖 보기 수', () => {
    draw(grouped());
    const merged = mergedCell('r1-sat0')!;
    expect(merged).not.toBeNull();
    expect(merged).toHaveAttribute('role', 'gridcell');
    expect(merged).toHaveAttribute('aria-colspan', '6');
    expect(merged.style.gridColumn).toBe('2 / span 6');
    expect(merged).toHaveAttribute('data-row-id', 'r1');
    // 묶음의 나머지 칸은 격자에 따로 그리지 않는다
    for (const id of ['r1-sat1', 'r1-sat2', 'r1-sat3', 'r1-sat4', 'r1-na']) {
      expect(gridCell(id), id).toBeNull();
    }
  });

  it('병합 칸은 격자 본문의 직계 자식이고 그 안에는 표 안 트랙 하나뿐이다 — 표의 열 선을 물려받는다', () => {
    draw(grouped());
    const merged = mergedCell('r1-sat0')!;
    // 원본 칸과 같은 부모(격자 본문) 아래에 선다 — 사이에 감싸는 요소가 없다
    expect(merged.parentElement).toBe(gridCell('r1-item')!.parentElement);
    const slider = sliderOf('g-sat-r1')!;
    expect(slider).toHaveAttribute('data-face', 'in-table');
    expect(merged.children).toHaveLength(1);
    expect(merged.firstElementChild).toBe(slider);
  });

  it('병합 칸 안에 눈금 수만큼의 라디오와 척도 밖 라디오가 같은 이름의 묶음 하나로 선다', () => {
    draw(grouped());
    const slider = sliderOf('g-sat-r1')!;
    const radios = radiosIn(slider);
    expect(radios).toHaveLength(6);
    expect(new Set(radios.map((input) => input.name)).size).toBe(1);
    expect(slider.querySelectorAll('[data-scale-slider-tick]')).toHaveLength(5);
    expect(slider.querySelectorAll('[data-scale-slider-off-scale]')).toHaveLength(1);
    for (const [n, name] of NAMES.entries()) {
      expect(tickRadio(slider, `${CIRC[n]} ${name}`)).toBeInTheDocument();
    }
    expect(tickRadio(slider, '이용한 적 없음')).toBeInTheDocument();
  });

  it('행마다 병합 칸이 하나씩 선다 — 행 제목 · 입력칸은 원본 표의 제자리다', () => {
    draw(grouped());
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1', 'r2']);
    for (const row of rows) {
      const title = gridCell(`${row.id}-item`)!;
      expect(title).toHaveTextContent(row.label);
      expect(title.style.gridColumn).toBe('1');
      const memo = gridCell(`${row.id}-memo`)!;
      expect(memo.style.gridColumn).toBe('8');
      expect(memo.querySelector('input, textarea')).not.toBeNull();
    }
  });

  it('슬라이더로 못 그리는 행은 원본 라디오 칸 그대로다', () => {
    draw(grouped());
    expect(sliderOf('g-sat-r3')).toBeNull();
    for (const id of ['r3-sat0', 'r3-sat1', 'r3-sat2', 'r3-sat3', 'r3-sat4', 'r3-na']) {
      const cell = gridCell(id)!;
      expect(cell, id).not.toBeNull();
      expect(cell.hasAttribute('data-scale-slider-merged-cell'), id).toBe(false);
      expect(cell).not.toHaveAttribute('aria-colspan');
      expect(cell.querySelectorAll('input[type="radio"]'), id).toHaveLength(1);
    }
  });

  it('머리글은 원본 표 그대로다 — 열마다 한 칸', () => {
    draw(grouped());
    const headers = within(grid()).getAllByRole('columnheader');
    expect(headers.map((header) => header.textContent)).toEqual([
      '구분',
      ...NAMES,
      '이용한 적 없음',
      '개선 의견',
    ]);
  });

  it('저작한 칸 배경색 · 글자색은 병합 칸에 적용하지 않는다 — 다른 칸에는 그대로 적용된다', () => {
    const colored = rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) => ({ ...cell, backgroundColor: '#ffeeee', textColor: '#aa0000' })),
    }));
    draw(grouped({ tableRows: colored }));
    const merged = mergedCell('r1-sat0')!;
    expect(merged.style.backgroundColor).toBe('');
    expect(merged.style.color).toBe('');
    expect(gridCell('r1-item')!.style.backgroundColor).not.toBe('');
  });

  it('병합 칸의 오른쪽 선은 마지막 칸의 설정을 따른다', () => {
    const { unmount } = draw(grouped());
    expect(classesOf(mergedCell('r1-sat0')!)).toContain('border-r');
    unmount();
    const open = rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) =>
        cell.id.endsWith('-na') ? { ...cell, hideRightBorder: true } : cell,
      ),
    }));
    draw(grouped({ tableRows: open }));
    expect(classesOf(mergedCell('r1-sat0')!)).not.toContain('border-r');
    expect(classesOf(mergedCell('r1-sat0')!)).toContain('border-b');
  });

  it('체크박스 문항이어도 단일 선택 보기 그룹의 슬라이더는 트랙이 된다 — 그룹의 설정이 켠다', () => {
    const { lastValue } = draw(grouped({ extra: { type: 'checkbox' } }));
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1', 'r2']);
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    expect(lastValue()).toEqual({ sat_r1: 'r1-sat3' });
  });
});

describe('보기 소스 표 격자 — 한 행에 묶음 둘 · 슬라이더가 아닌 묶음', () => {
  // 구분 | 중요도 5칸 | 만족도 5칸
  const twoColumns: TableColumn[] = [
    { id: 'item', label: '구분', width: 190 },
    ...CIRC.map((_, n) => ({ id: `a${n}`, label: `${n + 1}점`, width: 64 })),
    ...CIRC.map((_, n) => ({ id: `b${n}`, label: `${n + 1}점`, width: 64 })),
  ];
  const axisCells = (rowId: string, axis: 'imp' | 'sat'): TableCell[] =>
    CIRC.map((content, n) => ({
      id: `${rowId}-${axis}${n}`,
      type: 'choice_opt',
      content,
      choiceGroupId: `g-${axis}-${rowId}`,
    }));
  const twoRows: TableRow[] = ['r1', 'r2'].map((rowId) => ({
    id: rowId,
    label: `${rowId} 지원`,
    cells: [
      { id: `${rowId}-item`, type: 'text', content: `${rowId} 지원` },
      ...axisCells(rowId, 'imp'),
      ...axisCells(rowId, 'sat'),
    ],
  }));
  const twoGroups = (impSlider: boolean, satLabel = '만족도'): ChoiceGroup[] =>
    twoRows.flatMap((row): ChoiceGroup[] => [
      {
        id: `g-imp-${row.id}`,
        groupKey: `imp_${row.id}`,
        type: 'radio',
        label: '중요도',
        ...(impSlider ? { scaleSlider: 'positive-right' as const } : {}),
      },
      {
        id: `g-sat-${row.id}`,
        groupKey: `sat_${row.id}`,
        type: 'radio',
        label: satLabel,
        scaleSlider: 'positive-left',
      },
    ]);
  const two = (impSlider: boolean, satLabel?: string) =>
    grouped({
      tableColumns: twoColumns,
      tableRows: twoRows,
      choiceGroups: twoGroups(impSlider, satLabel),
    });

  it('한 행에 슬라이더 묶음이 둘이면 병합 칸도 둘이다', () => {
    draw(two(true));
    expect(mergedCells()).toHaveLength(4);
    expect(mergedCell('r1-imp0')!.style.gridColumn).toBe('2 / span 5');
    expect(mergedCell('r1-sat0')!.style.gridColumn).toBe('7 / span 5');
    expect(radiosIn(mergedCell('r1-imp0')!)[0]!.name).not.toBe(
      radiosIn(mergedCell('r1-sat0')!)[0]!.name,
    );
  });

  it('슬라이더가 아닌 묶음은 같은 행에서도 원본 라디오 칸이다', () => {
    draw(two(false));
    expect(mergedCells().map((cell) => cell.dataset['cellId'])).toEqual(['r1-sat0', 'r2-sat0']);
    for (const n of [0, 1, 2, 3, 4]) {
      const cell = gridCell(`r1-imp${n}`)!;
      expect(cell.hasAttribute('data-scale-slider-merged-cell')).toBe(false);
      expect(cell.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    }
  });

  it('원본 칸으로 남은 묶음과 트랙이 같은 응답에 함께 쓰인다', () => {
    const { lastValue } = draw(two(false));
    fireEvent.click(cellRadio('r1-imp2'));
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④'));
    expect(lastValue()).toEqual({ imp_r1: 'r1-imp2', sat_r1: 'r1-sat3' });
  });

  it('응답 묶음이 여럿인 행의 낭독 이름은 「행 제목, 묶음 이름」이다 — 묶음 이름의 토큰은 푼 글자', () => {
    draw(two(true, '{{기관명}} 만족도'));
    const imp = within(sliderOf('g-imp-r1')!.parentElement!).getByRole('radiogroup');
    const sat = within(sliderOf('g-sat-r1')!.parentElement!).getByRole('radiogroup');
    expect(ariaReferenceTexts(imp, 'aria-labelledby')).toEqual(['r1 지원', '중요도']);
    expect(ariaReferenceTexts(sat, 'aria-labelledby')).toEqual(['r1 지원', '메가 만족도']);
  });

  it('옆의 묶음이 슬라이더가 아니어도 묶음 이름을 덧붙인다 — 행 단위 배치의 슬라이더와 같은 기준', () => {
    draw(two(false));
    const sat = within(sliderOf('g-sat-r1')!.parentElement!).getByRole('radiogroup');
    expect(ariaReferenceTexts(sat, 'aria-labelledby')).toEqual(['r1 지원', '만족도']);
  });
});

describe('보기 소스 표 격자 — 그룹 없는 라디오 표(문항 설정으로 켠 슬라이더)', () => {
  it('행마다 이어진 보기 칸들이 병합 칸 하나다', () => {
    draw(ungrouped());
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1', 'r2']);
    const merged = mergedCell('r1-sat0')!;
    expect(merged).toHaveAttribute('aria-colspan', '6');
    expect(merged.style.gridColumn).toBe('2 / span 6');
    expect(gridCell('r1-sat1')).toBeNull();
    const slider = runSliderOf('r1')!;
    expect(merged.firstElementChild).toBe(slider);
    expect(slider).toHaveAttribute('data-face', 'in-table');
    expect(radiosIn(slider)).toHaveLength(6);
    expect(gridCell('r1-item')).toHaveTextContent('올해 만족도');
  });

  it('긍정 방향은 문항 설정을 따른다', () => {
    const { unmount } = draw(ungrouped());
    const sideOf = (rowId: string, n: number) =>
      runSliderOf(rowId)!
        .querySelectorAll<HTMLElement>('[data-scale-slider-tick]')
        [n]!.getAttribute('data-side');
    const right = [sideOf('r1', 0), sideOf('r1', 4)];
    unmount();
    draw(ungrouped({ scaleSlider: 'positive-left' }));
    expect([sideOf('r1', 0), sideOf('r1', 4)]).toEqual([...right].reverse());
    expect(right[0]).not.toBe(right[1]);
  });

  it('문항 설정이 꺼진 표 · 보기 그룹이 있는 표의 문항 설정은 읽지 않는다', () => {
    const off = draw(ungrouped({ scaleSlider: null }));
    expect(mergedCells()).toHaveLength(0);
    expect(cellRadio('r1-sat0')).toBeInTheDocument();
    off.unmount();
    // 그룹이 있는 표는 그룹의 설정만 읽는다 — 문항 설정이 켜져 있어도 슬라이더가 아닌 그룹은 원본 칸이다
    draw(grouped({ choiceGroups: plainGroups(rows), extra: { scaleSlider: 'positive-right' } }));
    expect(mergedCells()).toHaveLength(0);
    expect(cellRadio('r1-sat0')).toBeInTheDocument();
  });

  it('체크박스 문항(그룹 없음)은 대상이 아니다 — 문항 설정이 켜져 있어도 원본 체크박스 칸이다', () => {
    const { lastValue } = draw(ungrouped({ type: 'checkbox' }));
    expect(mergedCells()).toHaveLength(0);
    expect(document.querySelectorAll('[data-testid^="scale-slider-"]')).toHaveLength(0);
    for (const id of ['r1-sat0', 'r1-sat4', 'r1-na', 'r2-sat0']) {
      expect(gridCell(id)!.querySelectorAll('input[type="checkbox"]'), id).toHaveLength(1);
    }
    fireEvent.click(gridCell('r1-sat3')!.querySelector('input[type="checkbox"]')!);
    fireEvent.click(gridCell('r2-sat0')!.querySelector('input[type="checkbox"]')!);
    expect(lastValue()).toEqual(['r1-sat3', 'r2-sat0']);
  });

  it('낭독 이름은 그 행의 제목 칸이다 — 그룹이 없어 덧붙일 묶음 이름이 없다', () => {
    draw(ungrouped());
    for (const row of ungroupedRows) {
      const group = within(mergedCell(`${row.id}-sat0`)!).getByRole('radiogroup');
      expect(resolveAriaReferences(group, 'aria-labelledby')).toEqual([gridCell(`${row.id}-item`)]);
      expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual([row.label]);
      expect(group).not.toHaveAttribute('aria-label');
    }
  });
});

describe('보기 소스 표 격자 — 눌러서 답하면 끈 표와 같은 값이 쓰인다(보기 그룹이 있는 표)', () => {
  /** 슬라이더를 켜지 않은 같은 표에서 그 보기 칸의 라디오를 차례로 눌렀을 때 쓰이는 값 */
  function plainValueAfter(cellIds: string[]): unknown {
    const plain = draw(grouped({ choiceGroups: plainGroups(rows) }));
    for (const cellId of cellIds) fireEvent.click(cellRadio(cellId));
    const value = plain.lastValue();
    plain.unmount();
    return value;
  }

  it('눈금을 누르면 끈 표와 같은 응답 키 · 값이 쓰인다', () => {
    const expected = plainValueAfter(['r1-sat3']);
    const { lastValue } = draw(grouped());
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({ sat_r1: 'r1-sat3' });
  });

  it('고른 눈금을 다시 누르면 비워진다 — 끈 표와 같다', () => {
    const expected = plainValueAfter(['r1-sat3', 'r1-sat3']);
    const { lastValue } = draw(grouped());
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({});
  });

  it('척도 밖 체크도 같은 묶음 키에 쓰이고 다시 누르면 비워진다', () => {
    const picked = plainValueAfter(['r1-na']);
    const cleared = plainValueAfter(['r1-na', 'r1-na']);
    const { lastValue } = draw(grouped());
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '이용한 적 없음'));
    expect(lastValue()).toEqual(picked);
    expect(lastValue()).toEqual({ sat_r1: 'r1-na' });
    // 척도 밖 보기를 고른 트랙에는 손잡이가 없다
    expect(within(sliderOf('g-sat-r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '이용한 적 없음'));
    expect(lastValue()).toEqual(cleared);
  });

  it('다른 눈금으로 옮기면 그 묶음의 값만 바뀐다 — 다른 행의 답은 그대로다', () => {
    const expected = plainValueAfter(['r1-sat3', 'r2-sat0', 'r1-sat1']);
    const { lastValue } = draw(grouped());
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    fireEvent.click(tickRadio(sliderOf('g-sat-r2')!, '① 매우 불만족'));
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '② 불만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({ sat_r1: 'r1-sat1', sat_r2: 'r2-sat0' });
  });

  it('저장된 값이 그 묶음의 트랙에 선다 — 손잡이와 고른 라디오', () => {
    draw(grouped(), { initialValue: { sat_r2: 'r2-sat3' } satisfies GroupedChoiceAnswer });
    expect(tickRadio(sliderOf('g-sat-r2')!, '④ 만족').checked).toBe(true);
    expect(within(sliderOf('g-sat-r2')!).getByTestId('scale-slider-thumb')).toBeInTheDocument();
    expect(within(sliderOf('g-sat-r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    expect(radiosIn(sliderOf('g-sat-r1')!).some((input) => input.checked)).toBe(false);
  });

  it('슬라이더로 못 그리는 행의 라디오와 같은 응답에 함께 쓰인다', () => {
    const { lastValue } = draw(grouped());
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    fireEvent.click(cellRadio('r3-sat1'));
    expect(lastValue()).toEqual({ sat_r1: 'r1-sat3', sat_r3: 'r3-sat1' });
  });

  it('표 전체 범위의 단독 선택 보기는 트랙으로 골라도 끈 표와 같이 풀린다 — 같은 선택 쓰기 규칙이다', () => {
    // 맨 아래 「해당 사항 없음」 줄 — 고르면 표의 모든 묶음이 비고, 다른 보기를 고르면 이것이 풀린다
    const noneRow: TableRow = {
      id: 'rx',
      label: '해당 사항 없음',
      cells: [
        { id: 'rx-item', type: 'text', content: '해당 사항 없음' },
        {
          id: 'rx-none',
          type: 'choice_opt',
          content: '없음',
          choiceGroupId: 'g-none',
          exclusiveChoice: true,
          exclusiveScope: 'table',
        },
        ...columns.slice(2).map((column): TableCell => ({ id: `rx-${column.id}`, type: 'text', content: '' })),
      ],
    };
    const withNone = [...rows, noneRow];
    const noneGroup: ChoiceGroup = { id: 'g-none', groupKey: 'none', type: 'checkbox', label: '없음' };
    const noneBox = () => gridCell('rx-none')!.querySelector('input[type="checkbox"]')!;

    const plain = draw(
      grouped({ tableRows: withNone, choiceGroups: [...plainGroups(rows), noneGroup] }),
    );
    fireEvent.click(cellRadio('r1-sat3'));
    fireEvent.click(noneBox());
    const afterNone = plain.lastValue();
    fireEvent.click(cellRadio('r2-sat0'));
    const afterPick = plain.lastValue();
    plain.unmount();

    const { lastValue } = draw(
      grouped({ tableRows: withNone, choiceGroups: [...satGroups(rows), noneGroup] }),
    );
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    fireEvent.click(noneBox());
    expect(lastValue()).toEqual(afterNone);
    expect(lastValue()).toEqual({ none: ['rx-none'] });
    // 단독 선택이 비운 묶음의 트랙에는 손잡이가 없다
    expect(within(sliderOf('g-sat-r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    fireEvent.click(tickRadio(sliderOf('g-sat-r2')!, '① 매우 불만족'));
    expect(lastValue()).toEqual(afterPick);
    expect(lastValue()).toEqual({ sat_r2: 'r2-sat0' });
  });

  it('끄는 동안에는 응답이 바뀌지 않고 손을 뗄 때 한 번 쓰인다', () => {
    const { onValue } = draw(grouped());
    const slider = sliderOf('g-sat-r1')!;
    const track = within(slider).getByTestId('scale-slider-track');
    // jsdom 은 배치를 하지 않는다 — 눈금 열 다섯의 자리(80px 씩, 190px 에서 시작)를 준다
    [...slider.querySelectorAll('[data-scale-slider-tick]')].forEach((column, n) => {
      const left = 190 + n * 80;
      vi.spyOn(column, 'getBoundingClientRect').mockReturnValue({
        left,
        right: left + 80,
        width: 80,
        top: 0,
        bottom: 40,
        height: 40,
        x: left,
        y: 0,
        toJSON: () => ({}),
      });
    });
    fireEvent.pointerDown(track, { pointerId: 1, button: 0, clientX: 200 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(track, { pointerId: 1, clientX: 520 });
    expect(onValue).not.toHaveBeenCalled();
    fireEvent.pointerUp(track, { pointerId: 1, button: 0, clientX: 520 });
    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenLastCalledWith({ sat_r1: 'r1-sat4' });
  });
});

describe('보기 소스 표 격자 — 눌러서 답하면 끈 표와 같은 값이 쓰인다(그룹 없는 라디오 표)', () => {
  /** 문항 설정을 끈 같은 표에서 그 보기 칸의 라디오를 차례로 눌렀을 때 쓰이는 값 */
  function plainValueAfter(cellIds: string[]): unknown {
    const plain = draw(ungrouped({ scaleSlider: null }));
    for (const cellId of cellIds) fireEvent.click(cellRadio(cellId));
    const value = plain.lastValue();
    plain.unmount();
    return value;
  }

  it('눈금을 누르면 끈 표와 같은 값(보기 칸 id 하나)이 쓰인다', () => {
    const expected = plainValueAfter(['r1-sat3']);
    const { lastValue } = draw(ungrouped());
    fireEvent.click(tickRadio(runSliderOf('r1')!, '④ 만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toBe('r1-sat3');
  });

  it('척도 밖 체크도 같은 값으로 쓰인다', () => {
    const expected = plainValueAfter(['r2-na']);
    const { lastValue } = draw(ungrouped());
    fireEvent.click(tickRadio(runSliderOf('r2')!, '이용한 적 없음'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toBe('r2-na');
  });

  it('고른 눈금 · 척도 밖 체크를 다시 누르면 비워진다', () => {
    const { lastValue } = draw(ungrouped());
    fireEvent.click(tickRadio(runSliderOf('r1')!, '④ 만족'));
    fireEvent.click(tickRadio(runSliderOf('r1')!, '④ 만족'));
    expect(lastValue()).toBeNull();
    fireEvent.click(tickRadio(runSliderOf('r1')!, '이용한 적 없음'));
    expect(lastValue()).toBe('r1-na');
    fireEvent.click(tickRadio(runSliderOf('r1')!, '이용한 적 없음'));
    expect(lastValue()).toBeNull();
  });

  it('문항 전체가 단일 선택이다 — 다른 행의 눈금을 고르면 앞 행의 답이 그 값으로 바뀐다(끈 표와 같다)', () => {
    const expected = plainValueAfter(['r1-sat3', 'r2-sat1']);
    const { lastValue } = draw(ungrouped());
    fireEvent.click(tickRadio(runSliderOf('r1')!, '④ 만족'));
    fireEvent.click(tickRadio(runSliderOf('r2')!, '② 불만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toBe('r2-sat1');
    // 앞 행의 트랙에는 손잡이도 고른 라디오도 남지 않는다
    expect(within(runSliderOf('r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    expect(radiosIn(runSliderOf('r1')!).some((input) => input.checked)).toBe(false);
    expect(tickRadio(runSliderOf('r2')!, '② 불만족').checked).toBe(true);
  });

  it('저장된 값이 그 행의 트랙에 선다', () => {
    draw(ungrouped(), { initialValue: 'r2-sat3' });
    expect(tickRadio(runSliderOf('r2')!, '④ 만족').checked).toBe(true);
    expect(within(runSliderOf('r2')!).getByTestId('scale-slider-thumb')).toBeInTheDocument();
    expect(within(runSliderOf('r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
  });
});

describe('보기 소스 표 격자 — 필수 강조 · 잠금 · 낭독 이름', () => {
  const groupCellIds = (rowId: string) => satCells(rowId, `g-sat-${rowId}`).map((cell) => cell.id);

  it('미충족 필수 그룹의 트랙만 강조한다', () => {
    draw(grouped(), { extra: { unfilledGroupCellIds: new Set(groupCellIds('r2')) } });
    expect(sliderOf('g-sat-r2')).toHaveAttribute('data-invalid', 'true');
    expect(within(sliderOf('g-sat-r2')!.parentElement!).getByRole('radiogroup')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(sliderOf('g-sat-r1')).not.toHaveAttribute('data-invalid');
  });

  it('병합 칸에는 오류 링 · 보기 그룹 외곽선을 따로 그리지 않는다 — 강조는 트랙이 한 번 그린다', () => {
    draw(grouped(), { extra: { unfilledGroupCellIds: new Set(groupCellIds('r2')) } });
    const merged = mergedCell('r2-sat0')!;
    expect(classesOf(merged)).not.toContain('ring-2');
    expect(merged.style.boxShadow).toBe('');
  });

  it('원본 칸으로 남은 폴백 행의 미충족 그룹은 종전대로 그 칸들에 외곽선이 선다', () => {
    draw(grouped(), { extra: { unfilledGroupCellIds: new Set(groupCellIds('r3')) } });
    expect(gridCell('r3-sat0')!.style.boxShadow).not.toBe('');
  });

  it('오류 문구의 「위치로 이동」이 찾는 칸 표식은 묶음의 첫 칸 id 다', () => {
    draw(grouped());
    expect(mergedCell('r2-sat0')).toHaveAttribute('data-cell-id', 'r2-sat0');
  });

  it('잠긴 문항(fieldset disabled)에서는 눌러도 쓰이지 않는다', () => {
    const { onValue } = draw(grouped(), { locked: true });
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '④ 만족'));
    fireEvent.click(tickRadio(sliderOf('g-sat-r1')!, '이용한 적 없음'));
    expect(onValue).not.toHaveBeenCalled();
    expect(radiosIn(sliderOf('g-sat-r1')!).every((input) => input.matches(':disabled'))).toBe(true);
  });

  it('잠긴 그룹 없는 표의 트랙도 눌러지지 않는다', () => {
    const { onValue } = draw(ungrouped(), { locked: true });
    fireEvent.click(tickRadio(runSliderOf('r1')!, '④ 만족'));
    expect(onValue).not.toHaveBeenCalled();
  });

  it('라디오 묶음의 이름은 그 행의 제목 칸이다 — 문서에 실제로 있는 요소를 가리킨다', () => {
    // 응답 묶음이 슬라이더 하나뿐인 표(「개선 의견」 입력칸 열이 없다) — 행 제목만으로 족하다
    draw(grouped({ tableColumns: scaleOnlyColumns, tableRows: scaleOnlyRows }));
    for (const row of scaleOnlyRows.slice(0, 2)) {
      const group = within(mergedCell(`${row.id}-sat0`)!).getByRole('radiogroup');
      expect(resolveAriaReferences(group, 'aria-labelledby')).toEqual([gridCell(`${row.id}-item`)]);
      expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual([row.label]);
      expect(group).not.toHaveAttribute('aria-label');
      expect(screen.getByRole('radiogroup', { name: row.label })).toBe(group);
    }
  });

  it('같은 행에 입력칸이 있으면 이름은 「행 제목, 묶음 이름」이다 — 행 단위 배치의 슬라이더와 같은 기준', () => {
    draw(grouped());
    for (const row of rows.slice(0, 2)) {
      const group = within(mergedCell(`${row.id}-sat0`)!).getByRole('radiogroup');
      expect(resolveAriaReferences(group, 'aria-labelledby')[0]).toBe(gridCell(`${row.id}-item`));
      expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual([row.label, '만족도']);
    }
  });

  it('끈 표의 행 단위 배치와 같은 이름으로 읽힌다 — 배치에 따라 이름이 갈리지 않는다', () => {
    const nameOf = (q: Question) => {
      const view = draw(q);
      const names = ['g-sat-r1', 'g-sat-r2'].map((groupId) =>
        ariaReferenceTexts(
          within(sliderOf(groupId)!.parentElement!).getByRole('radiogroup'),
          'aria-labelledby',
        ),
      );
      view.unmount();
      return names;
    };
    for (const shape of [{}, { tableColumns: scaleOnlyColumns, tableRows: scaleOnlyRows }]) {
      const inTable = nameOf(grouped(shape));
      const rowWise = nameOf(grouped({ ...shape, extra: { scaleSliderInTable: false } }));
      expect(inTable).toEqual(rowWise);
    }
  });

  it('병합이 없는 행의 제목 칸에는 id 를 달지 않는다', () => {
    draw(grouped());
    expect(gridCell('r1-item')!.id).not.toBe('');
    expect(gridCell('r3-item')!.id).toBe('');
  });

  it('같은 표가 한 화면에 둘 그려져도 제목 칸의 id 가 겹치지 않는다', () => {
    const q = grouped({ tableColumns: scaleOnlyColumns, tableRows: scaleOnlyRows });
    render(
      <div>
        <Harness q={q} />
        <Harness q={q} />
      </div>,
    );
    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(4);
    // 문서에 같은 id 가 둘이면 던진다
    for (const group of groups) expect(resolveAriaReferences(group, 'aria-labelledby')).toHaveLength(1);
  });

  it('제목 칸이 없는 행은 글자 이름으로 받는다 — 행 라벨', () => {
    // 구분 열이 없는 표 — 행 라벨만 있다(응답 묶음은 슬라이더 하나뿐)
    const bare = scaleOnlyRows.slice(0, 2).map((row) => ({ ...row, cells: row.cells.slice(1) }));
    draw(
      grouped({
        tableColumns: scaleOnlyColumns.slice(1),
        tableRows: bare,
        extra: { mobileDrilldownOmitLeadingColumns: 0 },
      }),
    );
    const group = within(mergedCell('r1-sat0')!).getByRole('radiogroup');
    expect(group).not.toHaveAttribute('aria-labelledby');
    expect(group).toHaveAttribute('aria-label', '1) 주차/접근성');
    expect(mergedCell('r1-sat0')!.style.gridColumn).toBe('1 / span 6');
  });
});

describe('보기 소스 표 격자 — 격자의 기존 장치', () => {
  it('제목 열을 고정한 표에서 병합 칸은 고정되지 않는다 — 고정 영역에 걸치지 않는다', () => {
    draw(grouped({ extra: { stickyColumnCount: 1 } }));
    expect(gridCell('r1-item')!.style.position).toBe('sticky');
    const merged = mergedCell('r1-sat0')!;
    expect(merged.style.position).toBe('');
    expect(merged.style.left).toBe('');
  });

  it('고정 열이 척도 열까지 들어오게 지정한 표는 그 묶음을 병합하지 않는다 — 원본 칸이 종전대로 고정된다', () => {
    draw(grouped({ extra: { stickyColumnCount: 3 } }));
    expect(mergedCells()).toHaveLength(0);
    expect(sliderOf('g-sat-r1')).toBeNull();
    expect(gridCell('r1-sat0')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat1')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat2')!.style.position).toBe('');
    expect(gridCell('r1-sat0')!.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    expect(gridCell('r1-item')!.id).toBe('');
  });

  it('화면 폭에 맞춰 표 줄이기를 켠 패드 폭에서도 병합 칸이 선다', () => {
    viewportWidth = PAD;
    const { container } = draw(grouped({ extra: { fitTableToWidth: true } }));
    expect(container.querySelector('[data-fit-table]')).not.toBeNull();
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1', 'r2']);
    expect(mergedCell('r1-sat0')!.style.gridColumn).toBe('2 / span 6');
  });

  it('표 아래 상세 기재 줄은 원본 표와 같이 동작한다 — 폴백 행의 상세 기재 보기를 고르면 입력칸이 선다', () => {
    const { container } = draw(grouped());
    // 상세 기재 · 표 안 입력칸은 같은 입력 컴포넌트다 — 그 표식으로 센다
    const TEXT_INPUT = '[data-option-text-target-id]';
    const before = container.querySelectorAll(TEXT_INPUT).length;
    expect(grid().querySelectorAll(TEXT_INPUT)).toHaveLength(before);
    fireEvent.click(cellRadio('r3-sat4'));
    expect(container.querySelectorAll(TEXT_INPUT)).toHaveLength(before + 1);
    // 그 입력칸은 격자 밖(표 아래)에 선다
    expect(grid().querySelectorAll(TEXT_INPUT)).toHaveLength(before);
  });

  it('보기 칸 안 상세 기재도 원본 표와 같이 동작한다 — 폴백 행의 그 보기 칸 안에 입력칸이 선다', () => {
    const inCell = rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) =>
        cell.id === 'r3-sat4' ? { ...cell, optionTextInCell: true } : cell,
      ),
    }));
    draw(grouped({ tableRows: inCell }));
    const TEXT_INPUT = '[data-option-text-target-id]';
    expect(gridCell('r3-sat4')!.querySelector(TEXT_INPUT)).toBeNull();
    fireEvent.click(cellRadio('r3-sat4'));
    expect(gridCell('r3-sat4')!.querySelector(TEXT_INPUT)).not.toBeNull();
    // 슬라이더 행의 트랙은 그대로다
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1', 'r2']);
  });

  it('좁은 화면에는 병합 칸이 없다 — 격자 안 트랙은 넓은 화면의 것이다', () => {
    viewportWidth = PHONE;
    draw(grouped());
    expect(mergedCells()).toHaveLength(0);
    expect(document.querySelectorAll('[data-face="in-table"]')).toHaveLength(0);
  });

  it('표 안 슬라이더를 끈 표에는 병합 칸이 없다 — 넓은 화면은 행 단위 배치다', () => {
    draw(grouped({ extra: { scaleSliderInTable: false } }));
    expect(sheet()).toBeInTheDocument();
    expect(mergedCells()).toHaveLength(0);
    expect(document.querySelectorAll('[data-face="in-table"]')).toHaveLength(0);
  });
});

describe('보기 소스 표 격자 — 조건으로 숨은 열 · 행', () => {
  const SOURCE_Q = 'q-source';
  const whenPicked = (value: string): QuestionConditionGroup => ({
    logicType: 'AND',
    conditions: [
      {
        id: `c-${value}`,
        name: '조건',
        enabled: true,
        logicType: 'AND',
        conditionType: 'value-match',
        requiredValues: [value],
        sourceQuestionId: SOURCE_Q,
      },
    ],
  });
  const sourceQuestion = {
    id: SOURCE_Q,
    type: 'radio',
    title: '출처',
    required: false,
    order: 0,
    options: [
      { id: 'o1', label: '옵션1', value: '옵션1' },
      { id: 'o2', label: '옵션2', value: '옵션2' },
    ],
  } as unknown as Question;
  const conditionProps = (picked: string): Partial<HostProps> => ({
    allResponses: { [SOURCE_Q]: picked },
    allQuestions: [sourceQuestion],
  });

  it('표시 조건으로 척도 밖 열이 숨으면 병합 칸은 남은 눈금 열만 걸친다', () => {
    const conditional = columns.map((column) =>
      column.id === 'na' ? { ...column, displayCondition: whenPicked('옵션1') } : column,
    );
    draw(grouped({ tableColumns: conditional }), { extra: conditionProps('옵션2') });
    const merged = mergedCell('r1-sat0')!;
    expect(merged).toHaveAttribute('aria-colspan', '5');
    expect(merged.style.gridColumn).toBe('2 / span 5');
    expect(radiosIn(merged)).toHaveLength(5);
    expect(gridCell('r1-memo')!.style.gridColumn).toBe('7');
  });

  it('표시 조건으로 숨은 행은 병합 칸도 없다', () => {
    const conditional = rows.map((row) =>
      row.id === 'r2' ? { ...row, displayCondition: whenPicked('옵션1') } : row,
    );
    draw(grouped({ tableRows: conditional }), { extra: conditionProps('옵션2') });
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1']);
    expect(sliderOf('g-sat-r2')).toBeNull();
  });
});
