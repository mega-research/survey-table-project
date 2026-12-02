import { useState } from 'react';

import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  ChoiceGroup,
  Question,
  QuestionConditionGroup,
  TableCell,
  TableColumn,
  TableRow,
} from '@/types/survey';

import { ariaReferenceTexts, resolveAriaReferences } from '../../../tests/helpers/aria-references';
import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 표 문항 — 「표 안 슬라이더」를 켠 넓은 화면의 **격자 안 트랙**(CONTEXT.md 「표 안 슬라이더」).
 *
 * 슬라이더로 그려지는 행의 척도 칸들이 한 칸으로 합쳐져 트랙이 서고, 눌러서 · 끌어서 답하면 라디오로 답한 것과
 * 같은 값이 저장된다. 번호 · 질문 · 입력칸 같은 다른 칸은 원본 표의 제자리다. 못 그리는 행 · 슬라이더가 아닌
 * 묶음은 원본 라디오 칸 그대로다.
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

// 가상화 본문의 행 높이 추정은 canvas 로 글자를 잰다 — jsdom 에는 canvas 가 없어 고정 높이로 바꿔 둔다
// (행 높이는 이 파일이 보는 것이 아니다)
vi.mock('@/features/question-renderer/hooks/use-row-heights', () => ({
  useRowHeights: ({ displayRows }: { displayRows: readonly unknown[] }) => displayRows.map(() => 44),
}));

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
afterEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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

const satCells = (id: string, edit: (cell: TableCell) => TableCell = (c) => c): TableCell[] => [
  ...CIRC.map((content, n) =>
    edit({
      id: `${id}-sat${n}`,
      type: 'choice_opt',
      content,
      choiceLabel: NAMES[n]!,
      choiceGroupId: `g-sat-${id}`,
    }),
  ),
  edit({
    id: `${id}-na`,
    type: 'choice_opt',
    content: '⑨',
    choiceLabel: '이용한 적 없음',
    choiceGroupId: `g-sat-${id}`,
    excludeFromMean: true,
  }),
];

function scaleRow(id: string, title: string, edit?: (cell: TableCell) => TableCell): TableRow {
  return {
    id,
    label: title,
    cells: [
      { id: `${id}-item`, type: 'text', content: title },
      ...satCells(id, edit),
      { id: `${id}-memo`, type: 'input', content: '' },
    ],
  };
}

const rows: TableRow[] = [
  scaleRow('r1', '1) 주차/접근성'),
  scaleRow('r2', '2) 도보통행 편의성'),
  // 상세 기재 보기가 낀 행 — 슬라이더로 그릴 수 없다(폴백)
  scaleRow('r3', '3) 화장실/휴게시설', (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  ),
];

/** 「개선 의견」 입력칸 열을 뺀 같은 표 — 행의 응답 묶음이 슬라이더 하나뿐이다 */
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
/** 슬라이더를 켜지 않은 같은 표 — 끈 표와 응답을 견줄 때 쓴다 */
const plainGroups = (tableRows: TableRow[]): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
  }));

type HostProps = React.ComponentProps<typeof InteractiveTableResponse>;

interface HarnessProps {
  tableColumns?: TableColumn[];
  tableRows?: TableRow[];
  choiceGroups?: ChoiceGroup[];
  initialValue?: Record<string, unknown>;
  onValue?: (value: Record<string, unknown>) => void;
  locked?: boolean;
  extra?: Partial<HostProps>;
}

function Harness({
  tableColumns = columns,
  tableRows = rows,
  choiceGroups,
  initialValue = {},
  onValue,
  locked = false,
  extra,
}: HarnessProps) {
  const [value, setValue] = useState<Record<string, unknown>>(initialValue);
  return (
    <fieldset disabled={locked}>
      <InteractiveTableResponse
        questionId="q1"
        columns={tableColumns}
        rows={tableRows}
        choiceGroups={choiceGroups ?? satGroups(tableRows)}
        mobileDrilldownOmitLeadingColumns={1}
        scaleSliderInTable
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

function draw(props: HarnessProps = {}) {
  const onValue = vi.fn<(value: Record<string, unknown>) => void>();
  const view = render(<Harness {...props} onValue={onValue} />);
  return {
    ...view,
    onValue,
    /** 마지막으로 쓰인 표 응답 */
    lastValue: () => onValue.mock.calls.at(-1)?.[0],
  };
}

const grid = () => screen.getByRole('grid');
const gridCell = (cellId: string) =>
  grid().querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
const mergedCells = () => [
  ...grid().querySelectorAll<HTMLElement>('[data-scale-slider-merged-cell]'),
];
/** 그 행의 병합 칸 — 묶음의 첫 칸 자리에 선다 */
const mergedCell = (startCellId: string) => {
  const cell = gridCell(startCellId);
  return cell?.hasAttribute('data-scale-slider-merged-cell') ? cell : null;
};
const sliderOf = (groupId: string) => screen.queryByTestId(`scale-slider-${groupId}`);
const radiosIn = (element: HTMLElement) =>
  within(element).getAllByRole('radio') as HTMLInputElement[];
const tickRadio = (groupId: string, name: string) =>
  within(sliderOf(groupId)!).getByRole('radio', { name }) as HTMLInputElement;
const classesOf = (element: Element) =>
  (element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

describe('표 문항 격자 — 척도 칸을 합친 병합 칸', () => {
  it('슬라이더 행의 척도 칸들이 병합 칸 하나다 — 열 걸침 수는 눈금 수 + 척도 밖 보기 수', () => {
    draw();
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

  it('병합 칸 안에 눈금 수만큼의 라디오와 척도 밖 라디오가 같은 이름의 묶음 하나로 선다', () => {
    draw();
    const merged = mergedCell('r1-sat0')!;
    const slider = sliderOf('g-sat-r1')!;
    expect(merged.contains(slider)).toBe(true);
    expect(slider).toHaveAttribute('data-face', 'in-table');
    // 병합 칸의 유일한 자식이다 — 열 선을 물려받으려면 사이에 다른 요소가 없어야 한다
    expect(merged.children).toHaveLength(1);
    expect(merged.firstElementChild).toBe(slider);
    const radios = radiosIn(merged);
    expect(radios).toHaveLength(6);
    expect(new Set(radios.map((input) => input.name)).size).toBe(1);
    expect(slider.querySelectorAll('[data-scale-slider-tick]')).toHaveLength(5);
    expect(slider.querySelectorAll('[data-scale-slider-off-scale]')).toHaveLength(1);
  });

  it('눈금의 이름은 칸 글자와 머리 이름이고 척도 밖 체크의 이름은 머리 이름이다', () => {
    draw();
    for (const [n, name] of NAMES.entries()) {
      expect(tickRadio('g-sat-r1', `${CIRC[n]} ${name}`)).toBeInTheDocument();
    }
    expect(tickRadio('g-sat-r1', '이용한 적 없음')).toBeInTheDocument();
  });

  it('행마다 병합 칸이 하나씩 선다 — 행 제목 · 입력칸은 원본 표의 제자리다', () => {
    draw();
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

  it('병합 칸은 그 행의 격자 줄에 선다 — 제목 칸과 같은 줄', () => {
    draw();
    for (const row of rows.slice(0, 2)) {
      expect(mergedCell(`${row.id}-sat0`)!.style.gridRow).toBe(
        gridCell(`${row.id}-item`)!.style.gridRow,
      );
    }
  });

  it('슬라이더로 못 그리는 행은 원본 라디오 칸 그대로다', () => {
    draw();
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
    draw();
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
    draw({ tableRows: colored });
    const merged = mergedCell('r1-sat0')!;
    expect(merged.style.backgroundColor).toBe('');
    expect(merged.style.color).toBe('');
    expect(gridCell('r1-item')!.style.backgroundColor).not.toBe('');
  });

  it('병합 칸의 오른쪽 선은 마지막 칸의 설정을 따른다', () => {
    const { unmount } = draw();
    expect(classesOf(mergedCell('r1-sat0')!)).toContain('border-r');
    unmount();
    const open = rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) =>
        cell.id.endsWith('-na') ? { ...cell, hideRightBorder: true } : cell,
      ),
    }));
    draw({ tableRows: open });
    expect(classesOf(mergedCell('r1-sat0')!)).not.toContain('border-r');
    expect(classesOf(mergedCell('r1-sat0')!)).toContain('border-b');
  });
});

describe('표 문항 격자 — 한 행에 묶음 둘 · 슬라이더가 아닌 묶음', () => {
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

  it('한 행에 슬라이더 묶음이 둘이면 병합 칸도 둘이다', () => {
    draw({ tableColumns: twoColumns, tableRows: twoRows, choiceGroups: twoGroups(true) });
    expect(mergedCells()).toHaveLength(4);
    expect(mergedCell('r1-imp0')!.style.gridColumn).toBe('2 / span 5');
    expect(mergedCell('r1-sat0')!.style.gridColumn).toBe('7 / span 5');
    expect(radiosIn(mergedCell('r1-imp0')!)[0]!.name).not.toBe(
      radiosIn(mergedCell('r1-sat0')!)[0]!.name,
    );
  });

  it('슬라이더가 아닌 묶음은 같은 행에서도 원본 라디오 칸이다', () => {
    draw({ tableColumns: twoColumns, tableRows: twoRows, choiceGroups: twoGroups(false) });
    expect(mergedCells().map((cell) => cell.dataset['cellId'])).toEqual(['r1-sat0', 'r2-sat0']);
    for (const n of [0, 1, 2, 3, 4]) {
      const cell = gridCell(`r1-imp${n}`)!;
      expect(cell.hasAttribute('data-scale-slider-merged-cell')).toBe(false);
      expect(cell.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    }
  });

  it('묶음이 둘인 행의 낭독 이름은 「행 제목, 묶음 이름」이다 — 묶음 이름의 토큰은 푼 글자', () => {
    draw({
      tableColumns: twoColumns,
      tableRows: twoRows,
      choiceGroups: twoGroups(true, '{{기관명}} 만족도'),
    });
    const imp = within(sliderOf('g-imp-r1')!.parentElement!).getByRole('radiogroup');
    const sat = within(sliderOf('g-sat-r1')!.parentElement!).getByRole('radiogroup');
    expect(ariaReferenceTexts(imp, 'aria-labelledby')).toEqual(['r1 지원', '중요도']);
    expect(ariaReferenceTexts(sat, 'aria-labelledby')).toEqual(['r1 지원', '메가 만족도']);
  });

  it('옆의 묶음이 슬라이더가 아니어도 응답 묶음이 여럿인 행은 묶음 이름을 덧붙인다 — 행 단위 배치의 슬라이더와 같은 기준', () => {
    draw({ tableColumns: twoColumns, tableRows: twoRows, choiceGroups: twoGroups(false) });
    const sat = within(sliderOf('g-sat-r1')!.parentElement!).getByRole('radiogroup');
    expect(ariaReferenceTexts(sat, 'aria-labelledby')).toEqual(['r1 지원', '만족도']);
  });
});

describe('표 문항 격자 — 눌러서 답하면 끈 표와 같은 값이 쓰인다', () => {
  /** 슬라이더를 켜지 않은 같은 표에서 그 보기 칸의 라디오를 눌렀을 때 쓰이는 값 */
  function plainValueAfter(cellIds: string[]): Record<string, unknown> | undefined {
    const plain = draw({ choiceGroups: plainGroups(rows) });
    for (const cellId of cellIds) {
      fireEvent.click(gridCell(cellId)!.querySelector('input[type="radio"]')!);
    }
    const value = plain.lastValue();
    plain.unmount();
    return value;
  }

  it('눈금을 누르면 끈 표와 같은 응답 키 · 값이 쓰인다', () => {
    const expected = plainValueAfter(['r1-sat3']);
    const { lastValue } = draw();
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({ __choiceGroups: { sat_r1: 'r1-sat3' } });
  });

  it('고른 눈금을 다시 누르면 비워진다 — 끈 표와 같다', () => {
    const expected = plainValueAfter(['r1-sat3', 'r1-sat3']);
    const { lastValue } = draw();
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({ __choiceGroups: {} });
  });

  it('척도 밖 체크도 같은 묶음 키에 쓰이고 다시 누르면 비워진다', () => {
    const picked = plainValueAfter(['r1-na']);
    const cleared = plainValueAfter(['r1-na', 'r1-na']);
    const { lastValue } = draw();
    fireEvent.click(tickRadio('g-sat-r1', '이용한 적 없음'));
    expect(lastValue()).toEqual(picked);
    expect(lastValue()).toEqual({ __choiceGroups: { sat_r1: 'r1-na' } });
    fireEvent.click(tickRadio('g-sat-r1', '이용한 적 없음'));
    expect(lastValue()).toEqual(cleared);
  });

  it('다른 눈금으로 옮기면 그 묶음의 값만 바뀐다 — 다른 행의 답은 그대로다', () => {
    const expected = plainValueAfter(['r1-sat3', 'r2-sat0', 'r1-sat1']);
    const { lastValue } = draw();
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    fireEvent.click(tickRadio('g-sat-r2', '① 매우 불만족'));
    fireEvent.click(tickRadio('g-sat-r1', '② 불만족'));
    expect(lastValue()).toEqual(expected);
    expect(lastValue()).toEqual({ __choiceGroups: { sat_r1: 'r1-sat1', sat_r2: 'r2-sat0' } });
  });

  it('저장된 값이 그 묶음의 트랙에 선다 — 손잡이와 고른 라디오', () => {
    draw({ initialValue: { __choiceGroups: { sat_r2: 'r2-sat3' } } });
    expect(tickRadio('g-sat-r2', '④ 만족').checked).toBe(true);
    expect(within(sliderOf('g-sat-r2')!).getByTestId('scale-slider-thumb')).toBeInTheDocument();
    expect(within(sliderOf('g-sat-r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    expect(radiosIn(sliderOf('g-sat-r1')!).some((input) => input.checked)).toBe(false);
  });

  it('슬라이더로 못 그리는 행의 라디오와 같은 표 안에서 함께 쓰인다', () => {
    const { lastValue } = draw();
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    fireEvent.click(gridCell('r3-sat1')!.querySelector('input[type="radio"]')!);
    expect(lastValue()).toEqual({ __choiceGroups: { sat_r1: 'r1-sat3', sat_r3: 'r3-sat1' } });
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

    const plain = draw({ tableRows: withNone, choiceGroups: [...plainGroups(rows), noneGroup] });
    fireEvent.click(gridCell('r1-sat3')!.querySelector('input[type="radio"]')!);
    fireEvent.click(noneBox());
    const afterNone = plain.lastValue();
    fireEvent.click(gridCell('r2-sat0')!.querySelector('input[type="radio"]')!);
    const afterPick = plain.lastValue();
    plain.unmount();

    const { lastValue } = draw({ tableRows: withNone, choiceGroups: [...satGroups(rows), noneGroup] });
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    fireEvent.click(noneBox());
    expect(lastValue()).toEqual(afterNone);
    expect(lastValue()).toEqual({ __choiceGroups: { none: ['rx-none'] } });
    // 단독 선택이 비운 묶음의 트랙에는 손잡이가 없다
    expect(within(sliderOf('g-sat-r1')!).queryByTestId('scale-slider-thumb')).toBeNull();
    fireEvent.click(tickRadio('g-sat-r2', '① 매우 불만족'));
    expect(lastValue()).toEqual(afterPick);
    expect(lastValue()).toEqual({ __choiceGroups: { sat_r2: 'r2-sat0' } });
  });

  it('끄는 동안에는 응답이 바뀌지 않고 손을 뗄 때 한 번 쓰인다', () => {
    const { onValue } = draw();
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
    expect(onValue).toHaveBeenLastCalledWith({ __choiceGroups: { sat_r1: 'r1-sat4' } });
  });
});

describe('표 문항 격자 — 필수 강조 · 잠금 · 낭독 이름', () => {
  it('오류 칸 집합에 묶음의 칸이 하나라도 있으면 그 행의 트랙만 강조한다', () => {
    draw({ extra: { errorCellIds: new Set(['r2-sat2']) } });
    expect(sliderOf('g-sat-r2')).toHaveAttribute('data-invalid', 'true');
    expect(within(sliderOf('g-sat-r2')!.parentElement!).getByRole('radiogroup')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(sliderOf('g-sat-r1')).not.toHaveAttribute('data-invalid');
  });

  it('병합 칸에는 오류 링 · 보기 그룹 외곽선을 따로 그리지 않는다 — 강조는 트랙이 한 번 그린다', () => {
    const groupCells = satCells('r2').map((cell) => cell.id);
    draw({ extra: { errorCellIds: new Set(groupCells) } });
    const merged = mergedCell('r2-sat0')!;
    expect(classesOf(merged)).not.toContain('ring-2');
    expect(merged.style.boxShadow).toBe('');
    expect(sliderOf('g-sat-r2')).toHaveAttribute('data-invalid', 'true');
  });

  it('원본 칸으로 남은 폴백 행의 미충족 묶음은 종전대로 그 칸들에 표시된다', () => {
    const groupCells = satCells('r3').map((cell) => cell.id);
    draw({ extra: { errorCellIds: new Set(groupCells) } });
    expect(gridCell('r3-sat0')!.style.boxShadow).not.toBe('');
  });

  it('오류 문구의 「위치로 이동」이 찾는 칸 표식은 묶음의 첫 칸 id 다', () => {
    draw();
    expect(mergedCell('r2-sat0')).toHaveAttribute('data-cell-id', 'r2-sat0');
  });

  it('잠긴 문항(fieldset disabled)에서는 눌러도 쓰이지 않는다', () => {
    const { onValue } = draw({ locked: true });
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    fireEvent.click(tickRadio('g-sat-r1', '이용한 적 없음'));
    expect(onValue).not.toHaveBeenCalled();
    expect(radiosIn(sliderOf('g-sat-r1')!).every((input) => input.matches(':disabled'))).toBe(true);
  });

  it('라디오 묶음의 이름은 그 행의 제목 칸이다 — 문서에 실제로 있는 요소를 가리킨다', () => {
    // 응답 묶음이 슬라이더 하나뿐인 표(「개선 의견」 입력칸 열이 없다) — 행 제목만으로 족하다
    draw({ tableColumns: columns.slice(0, -1), tableRows: scaleOnlyRows });
    for (const row of scaleOnlyRows.slice(0, 2)) {
      const group = within(mergedCell(`${row.id}-sat0`)!).getByRole('radiogroup');
      expect(resolveAriaReferences(group, 'aria-labelledby')).toEqual([gridCell(`${row.id}-item`)]);
      expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual([row.label]);
      expect(group).not.toHaveAttribute('aria-label');
      expect(screen.getByRole('radiogroup', { name: row.label })).toBe(group);
    }
  });

  it('같은 행에 입력칸이 있으면 이름은 「행 제목, 묶음 이름」이다 — 행 단위 배치의 슬라이더와 같은 기준', () => {
    draw();
    for (const row of rows.slice(0, 2)) {
      const group = within(mergedCell(`${row.id}-sat0`)!).getByRole('radiogroup');
      expect(resolveAriaReferences(group, 'aria-labelledby')[0]).toBe(gridCell(`${row.id}-item`));
      expect(ariaReferenceTexts(group, 'aria-labelledby')).toEqual([row.label, '만족도']);
      expect(group).not.toHaveAttribute('aria-label');
    }
  });

  it('병합이 없는 행의 제목 칸에는 id 를 달지 않는다', () => {
    draw();
    expect(gridCell('r1-item')!.id).not.toBe('');
    expect(gridCell('r3-item')!.id).toBe('');
  });

  it('같은 표가 한 화면에 둘 그려져도 제목 칸의 id 가 겹치지 않는다', () => {
    render(
      <div>
        <Harness />
        <Harness />
      </div>,
    );
    const groups = screen.getAllByRole('radiogroup');
    expect(groups).toHaveLength(4);
    // 문서에 같은 id 가 둘이면 던진다(가리키는 것은 행 제목 칸과 묶음 이름 — 입력칸이 같은 행에 있다)
    for (const group of groups) expect(resolveAriaReferences(group, 'aria-labelledby')).toHaveLength(2);
  });

  it('제목 칸이 없는 행은 글자 이름으로 받는다 — 행 라벨', () => {
    // 구분 열이 없는 표 — 행 라벨만 있다(응답 묶음은 슬라이더 하나뿐)
    const bare = rows.slice(0, 2).map((row) => ({ ...row, cells: row.cells.slice(1, -1) }));
    draw({ tableColumns: columns.slice(1, -1), tableRows: bare, extra: { mobileDrilldownOmitLeadingColumns: 0 } });
    const group = within(mergedCell('r1-sat0')!).getByRole('radiogroup');
    expect(group).not.toHaveAttribute('aria-labelledby');
    expect(group).toHaveAttribute('aria-label', '1) 주차/접근성');
    expect(mergedCell('r1-sat0')!.style.gridColumn).toBe('1 / span 6');
  });

  it('제목 칸도 행 라벨도 없는 행은 묶음 이름이 낭독 이름이다', () => {
    const bare = rows.slice(0, 2).map((row) => ({ ...row, label: '', cells: row.cells.slice(1) }));
    draw({ tableColumns: columns.slice(1), tableRows: bare, extra: { mobileDrilldownOmitLeadingColumns: 0 } });
    expect(within(mergedCell('r1-sat0')!).getByRole('radiogroup')).toHaveAttribute(
      'aria-label',
      '만족도',
    );
  });
});

describe('표 문항 격자 — 좌측 고정 열', () => {
  it('제목 열을 고정한 표에서 병합 칸은 고정되지 않는다 — 고정 영역에 걸치지 않는다', () => {
    draw({ extra: { stickyColumnCount: 1 } });
    expect(gridCell('r1-item')!.style.position).toBe('sticky');
    const merged = mergedCell('r1-sat0')!;
    expect(merged.style.position).toBe('');
    expect(merged.style.left).toBe('');
  });

  it('고정 열이 척도 열까지 들어오게 지정한 표는 그 묶음을 병합하지 않는다 — 원본 칸이 종전대로 고정된다', () => {
    draw({ extra: { stickyColumnCount: 3 } });
    expect(mergedCells()).toHaveLength(0);
    expect(sliderOf('g-sat-r1')).toBeNull();
    expect(gridCell('r1-sat0')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat1')!.style.position).toBe('sticky');
    expect(gridCell('r1-sat2')!.style.position).toBe('');
    expect(gridCell('r1-sat0')!.querySelectorAll('input[type="radio"]')).toHaveLength(1);
  });
});

describe('표 문항 격자 — 조건으로 숨은 열 · 행', () => {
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
    allQuestions: [sourceQuestion],
    allResponses: { [SOURCE_Q]: picked },
  });

  it('표시 조건으로 척도 밖 열이 숨으면 병합 칸은 남은 눈금 열만 걸친다', () => {
    const conditional = columns.map((column) =>
      column.id === 'na' ? { ...column, displayCondition: whenPicked('옵션1') } : column,
    );
    const shown = draw({ tableColumns: conditional, extra: conditionProps('옵션1') });
    expect(mergedCell('r1-sat0')).toHaveAttribute('aria-colspan', '6');
    shown.unmount();

    draw({ tableColumns: conditional, extra: conditionProps('옵션2') });
    const merged = mergedCell('r1-sat0')!;
    expect(merged).toHaveAttribute('aria-colspan', '5');
    expect(merged.style.gridColumn).toBe('2 / span 5');
    expect(radiosIn(merged)).toHaveLength(5);
    // 입력칸은 한 열 앞으로 당겨진 제자리다
    expect(gridCell('r1-memo')!.style.gridColumn).toBe('7');
  });

  it('표시 조건으로 숨은 행은 병합 칸도 없다', () => {
    const conditional = rows.map((row) =>
      row.id === 'r2' ? { ...row, displayCondition: whenPicked('옵션1') } : row,
    );
    draw({ tableRows: conditional, extra: conditionProps('옵션2') });
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1']);
    expect(sliderOf('g-sat-r2')).toBeNull();
  });
});

describe('표 문항 격자 — 응답자가 고른 동적 행', () => {
  // 고른 동적 행은 본문 격자가 아니라 선택 줄 아래 펼친 자리에 그려진다 — 같은 격자, 같은 행 칸 렌더다
  const dynamicRows = rows.map((row) => ({ ...row, dynamicGroupId: 'dg1' }));

  it('선택 줄 아래 펼친 행에도 병합 칸과 트랙이 서고 같은 값이 쓰인다', () => {
    const { lastValue } = draw({
      tableRows: dynamicRows,
      initialValue: { __selectedRowIds: ['r1', 'r3'] },
      extra: { dynamicRowConfigs: [{ groupId: 'dg1', enabled: true }] },
    });
    fireEvent.click(screen.getByRole('button', { name: '펼치기' }));
    expect(mergedCells().map((cell) => cell.dataset['rowId'])).toEqual(['r1']);
    expect(mergedCell('r1-sat0')).toHaveAttribute('aria-colspan', '6');
    // 폴백 행은 펼친 자리에서도 원본 칸이다
    expect(gridCell('r3-sat0')!.querySelectorAll('input[type="radio"]')).toHaveLength(1);
    fireEvent.click(tickRadio('g-sat-r1', '④ 만족'));
    expect(lastValue()).toMatchObject({ __choiceGroups: { sat_r1: 'r1-sat3' } });
  });
});

describe('표 문항 격자 — 행이 많은 표(가상화 본문)', () => {
  const manyRows: TableRow[] = Array.from({ length: 120 }, (_, n) =>
    scaleRow(`m${n}`, `${n + 1}) 항목`),
  );

  it('가상화 본문에서도 행마다 병합 칸과 트랙이 그려진다', () => {
    draw({ tableRows: manyRows });
    expect(mergedCells()).toHaveLength(120);
    const merged = mergedCell('m57-sat0')!;
    expect(merged).toHaveAttribute('aria-colspan', '6');
    expect(merged.style.gridColumn).toBe('2 / span 6');
    expect(gridCell('m57-sat1')).toBeNull();
    expect(radiosIn(merged)).toHaveLength(6);
    const group = within(merged).getByRole('radiogroup');
    expect(resolveAriaReferences(group, 'aria-labelledby')[0]).toBe(gridCell('m57-item'));
  });

  it('가상화 본문의 트랙을 눌러도 같은 응답 키 · 값이 쓰인다', () => {
    const { lastValue } = draw({ tableRows: manyRows });
    fireEvent.click(tickRadio('g-sat-m57', '④ 만족'));
    expect(lastValue()).toEqual({ __choiceGroups: { sat_m57: 'm57-sat3' } });
    expect(tickRadio('g-sat-m57', '④ 만족').checked).toBe(true);
  });

  it('가상화 본문에서도 미충족 묶음의 트랙이 강조된다', () => {
    draw({ tableRows: manyRows, extra: { errorCellIds: new Set(['m57-sat0']) } });
    expect(sliderOf('g-sat-m57')).toHaveAttribute('data-invalid', 'true');
    expect(sliderOf('g-sat-m58')).not.toHaveAttribute('data-invalid');
  });

  describe('화면 밖 행', () => {
    /** 아무 행도 화면에 들어왔다고 알리지 않는 관찰자 — 처음 몇 행만 그려진 채로 남는다 */
    const observed: Element[] = [];
    beforeEach(() => {
      observed.length = 0;
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          observe(element: Element) {
            observed.push(element);
          }
          unobserve() {}
          disconnect() {}
        },
      );
    });

    it('화면 밖 행은 병합 칸의 자리만 잡고 트랙은 그리지 않는다 — 열 걸침은 같다', () => {
      draw({ tableRows: manyRows });
      expect(mergedCells()).toHaveLength(120);
      expect(sliderOf('g-sat-m0')).not.toBeNull();
      const offscreen = mergedCell('m110-sat0')!;
      expect(offscreen).toHaveAttribute('aria-colspan', '6');
      expect(offscreen.style.gridColumn).toBe('2 / span 6');
      expect(sliderOf('g-sat-m110')).toBeNull();
      expect(offscreen.querySelector('input')).toBeNull();
    });

    it('제목 열이 없어 병합 칸이 행의 첫 칸이어도 그 칸으로 화면 진입을 살핀다', () => {
      const bare = manyRows.map((row) => ({ ...row, cells: row.cells.slice(1) }));
      draw({
        tableColumns: columns.slice(1),
        tableRows: bare,
        extra: { mobileDrilldownOmitLeadingColumns: 0 },
      });
      const offscreen = mergedCell('m110-sat0')!;
      expect(offscreen.style.gridColumn).toBe('1 / span 6');
      expect(observed).toContain(offscreen);
    });
  });
});
