import { useState } from 'react';

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 표 문항 — 「표 안 슬라이더」를 켠 표의 좁은 화면(CONTEXT.md 「표 안 슬라이더」).
 *
 * 배치는 꺼진 표와 같고(「행 단위 그룹 카드」는 그 카드 안, 그 밖은 행 단위 배치) 슬라이더가 서던 자리에
 * **척도 막대**가 선다. 막대는 기존 막대 배선 그대로다 — 고르면 끈 표(슬라이더) · PC 의 표 안 트랙과 같은 응답
 * 키 · 값이 쓰이고, 척도 밖 보기는 막대의 끝 칸으로 붙으며, 행의 입력칸은 지금 좁은 화면과 같은 자리에 있다.
 * 막대로 못 그리는 묶음(13눈금)은 원본 표 조각이고, 슬라이더로도 못 그리는 행은 지금처럼 원본 조각이다.
 * 구간 띠의 색은 슬라이더의 긍정 방향을 따른다.
 *
 * 창 폭은 matchMedia 로 흉내 낸다(휴대폰 390 · PC 1280).
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

const PHONE = 390;
const DESKTOP = 1280;

/** 흉내 낼 창 폭 — matchMedia 가 이 값으로 min-width·max-width 를 판정한다 */
let viewportWidth = PHONE;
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
  viewportWidth = PHONE;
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

function scaleRow(id: string, title: string, edit: (cell: TableCell) => TableCell = (c) => c): TableRow {
  return {
    id,
    label: title,
    cells: [
      { id: `${id}-item`, type: 'text', content: title },
      ...CIRC.map((content, n) =>
        edit({
          id: `${id}-sat${n}`,
          type: 'choice_opt',
          content,
          choiceLabel: NAMES[n]!,
          choiceGroupId: `g-sat-${id}`,
        }),
      ),
      {
        id: `${id}-na`,
        type: 'choice_opt',
        content: '⑨',
        choiceLabel: '이용한 적 없음',
        choiceGroupId: `g-sat-${id}`,
        excludeFromMean: true,
      },
      { id: `${id}-memo`, type: 'input', content: '' },
    ],
  };
}

const rows: TableRow[] = [
  scaleRow('r1', '1) 주차/접근성'),
  scaleRow('r2', '2) 도보통행 편의성'),
];
/** 「개선 의견」 입력칸 열을 뺀 같은 표 — 행의 응답 묶음이 척도 하나뿐이다 */
const scaleOnlyColumns = columns.slice(0, -1);
const scaleOnlyRows: TableRow[] = rows.map((row) => ({ ...row, cells: row.cells.slice(0, -1) }));
/** 둘째 행에 상세 기재 보기가 낀 표 — 그 행은 슬라이더로도 그릴 수 없다(폴백) */
const withFallbackRow: TableRow[] = [
  rows[0]!,
  scaleRow('r2', '2) 도보통행 편의성', (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  ),
];

/** 13눈금 척도 표 — 슬라이더로는 그려지지만 막대(12칸 상한)로는 못 그린다 */
const THIRTEEN = Array.from({ length: 13 }, (_, n) => `${n}`);
const thirteenColumns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...THIRTEEN.map((label, n) => ({ id: `s${n}`, label: `${label}점`, width: 40 })),
];
const thirteenRows: TableRow[] = [
  {
    id: 'r1',
    label: '1) 추천 의향',
    cells: [
      { id: 'r1-item', type: 'text', content: '1) 추천 의향' },
      ...THIRTEEN.map(
        (content, n): TableCell => ({
          id: `r1-sat${n}`,
          type: 'choice_opt',
          content,
          choiceGroupId: 'g-sat-r1',
        }),
      ),
    ],
  },
];

const SLIDER: Partial<ChoiceGroup> = { scaleSlider: 'positive-right' };

type HostProps = React.ComponentProps<typeof InteractiveTableResponse>;

interface HarnessProps {
  inTable?: boolean;
  tableColumns?: TableColumn[];
  tableRows?: TableRow[];
  satGroup?: Partial<ChoiceGroup>;
  onValue?: (value: Record<string, unknown>) => void;
  extra?: Partial<HostProps>;
}

function Harness({
  inTable = true,
  tableColumns = columns,
  tableRows = rows,
  satGroup = SLIDER,
  onValue,
  extra,
}: HarnessProps) {
  const [value, setValue] = useState<Record<string, unknown>>({});
  return (
    <InteractiveTableResponse
      questionId="q1"
      columns={tableColumns}
      rows={tableRows}
      choiceGroups={tableRows.map(
        (row): ChoiceGroup => ({
          id: `g-sat-${row.id}`,
          groupKey: `sat_${row.id}`,
          type: 'radio',
          label: '만족도',
          ...satGroup,
        }),
      )}
      mobileDrilldownOmitLeadingColumns={1}
      scaleSliderInTable={inTable}
      value={value}
      onChange={(next) => {
        onValue?.(next);
        setValue(next);
      }}
      {...extra}
    />
  );
}

function draw(props: HarnessProps = {}) {
  const onValue = vi.fn<(value: Record<string, unknown>) => void>();
  const view = render(<Harness {...props} onValue={onValue} />);
  return {
    ...view,
    /** 마지막으로 쓰인 표 응답 */
    lastValue: () => onValue.mock.calls.at(-1)?.[0],
  };
}

const sheet = () => screen.queryByTestId('mobile-row-wise-original-sheet');
const rowBlock = (rowId: string) =>
  document.querySelector<HTMLElement>(`[data-row-question-id="${rowId}"]`)!;
const barOf = (groupId: string) => screen.queryByTestId(`choice-group-scale-bar-${groupId}`);
const bars = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="choice-group-scale-bar-"]')];
const sliderOf = (groupId: string) => screen.queryByTestId(`scale-slider-${groupId}`);
/** 슬라이더(타일 줄 + 트랙 · 표 안 트랙)의 트랙 — 막대에는 없다 */
const sliderTracks = () => document.querySelectorAll('[data-testid="scale-slider-track"]');
const radiosIn = (element: HTMLElement) =>
  within(element).getAllByRole('radio') as HTMLInputElement[];
/** 막대 칸의 라디오 — 입력 id 가 원래 보기 칸 id 를 싣는다 */
const barRadio = (groupId: string, cellId: string) =>
  barOf(groupId)!.querySelector<HTMLInputElement>(`input[type="radio"][id$="-${cellId}-bar"]`)!;
const stripSides = (groupId: string) =>
  [...within(barOf(groupId)!).getByTestId('scale-bar-strip').children].map((band) =>
    band.getAttribute('data-band-side'),
  );

describe('표 문항 — 표 안 슬라이더를 켠 좁은 화면: 슬라이더 자리에 척도 막대', () => {
  it('모바일 표시 방식마다 슬라이더 묶음이 막대로 그려지고 슬라이더는 없다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = draw({ extra: { mobileTableDisplayMode: mode } });
      expect(bars(), mode).toHaveLength(rows.length);
      expect(barOf('g-sat-r1'), mode).toBeInTheDocument();
      expect(barOf('g-sat-r2'), mode).toBeInTheDocument();
      expect(sliderOf('g-sat-r1'), mode).not.toBeInTheDocument();
      expect(sliderTracks(), mode).toHaveLength(0);
      unmount();
    }
  });

  it('행 단위 배치에서는 그 행 블록 안에, 「행 단위 그룹 카드」에서는 그 카드의 섹션 안에 선다', () => {
    const rowWise = draw();
    expect(sheet()).toBeInTheDocument();
    expect(rowBlock('r1').contains(barOf('g-sat-r1'))).toBe(true);
    rowWise.unmount();

    draw({ extra: { mobileTableDisplayMode: 'row-group-cards' } });
    expect(sheet()).not.toBeInTheDocument();
    expect(
      screen.getByTestId('choice-group-section-g-sat-r1').contains(barOf('g-sat-r1')),
    ).toBe(true);
  });

  it('끈 표의 좁은 화면은 지금처럼 슬라이더다 — 막대가 없다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = draw({ inTable: false, extra: { mobileTableDisplayMode: mode } });
      expect(bars(), mode).toHaveLength(0);
      expect(sliderOf('g-sat-r1'), mode).toBeInTheDocument();
      expect(sliderOf('g-sat-r2'), mode).toBeInTheDocument();
      unmount();
    }
  });
});

describe('표 문항 — 슬라이더를 대신하는 막대의 선택 쓰기', () => {
  /** 넷째 눈금(④)을 고른 뒤의 표 응답 — 화면마다 같은 칸을 누른다 */
  const pickFourthTick = {
    bar(mode?: HostProps['mobileTableDisplayMode']) {
      const view = draw(mode ? { extra: { mobileTableDisplayMode: mode } } : {});
      fireEvent.click(barRadio('g-sat-r1', 'r1-sat3'));
      const value = view.lastValue();
      view.unmount();
      return value;
    },
    /** 끈 표의 좁은 화면 — 슬라이더 */
    narrowSlider() {
      const view = draw({ inTable: false });
      fireEvent.click(radiosIn(sliderOf('g-sat-r1')!)[3]!);
      const value = view.lastValue();
      view.unmount();
      return value;
    },
    /** 켠 표의 PC — 표 안 트랙 */
    desktopTrack() {
      viewportWidth = DESKTOP;
      const view = draw();
      fireEvent.click(radiosIn(sliderOf('g-sat-r1')!)[3]!);
      const value = view.lastValue();
      view.unmount();
      viewportWidth = PHONE;
      return value;
    },
  };

  it('막대로 고른 값이 끈 표(슬라이더) · PC 의 표 안 트랙과 같은 응답 키 · 값이다', () => {
    const fromBar = pickFourthTick.bar();
    expect(fromBar).toEqual({ __choiceGroups: { sat_r1: 'r1-sat3' } });
    expect(pickFourthTick.narrowSlider()).toEqual(fromBar);
    expect(pickFourthTick.desktopTrack()).toEqual(fromBar);
  });

  it('「행 단위 그룹 카드」의 막대로 고른 값도 같다', () => {
    expect(pickFourthTick.bar('row-group-cards')).toEqual(pickFourthTick.narrowSlider());
  });

  it('고른 칸이 선택된 채로 그려지고 다른 칸을 누르면 바뀐다 — 행마다 답이 따로다', () => {
    const view = draw();
    fireEvent.click(barRadio('g-sat-r1', 'r1-sat3'));
    fireEvent.click(barRadio('g-sat-r2', 'r2-sat0'));
    expect(barRadio('g-sat-r1', 'r1-sat3')).toBeChecked();
    fireEvent.click(barRadio('g-sat-r1', 'r1-sat1'));
    expect(barRadio('g-sat-r1', 'r1-sat1')).toBeChecked();
    expect(barRadio('g-sat-r1', 'r1-sat3')).not.toBeChecked();
    expect(view.lastValue()).toEqual({
      __choiceGroups: { sat_r1: 'r1-sat1', sat_r2: 'r2-sat0' },
    });
  });
});

describe('표 문항 — 슬라이더를 대신하는 막대의 칸', () => {
  it('척도 밖 보기가 막대의 끝 칸으로 붙는다 — 눌러 고르면 끈 표의 체크와 같은 값이다', () => {
    const view = draw();
    const radios = radiosIn(barOf('g-sat-r1')!);
    // 눈금 5칸 + 척도 밖 보기 1칸이 한 막대(같은 이름의 라디오 묶음)다
    expect(radios).toHaveLength(6);
    expect(new Set(radios.map((input) => input.name)).size).toBe(1);
    expect(radios.at(-1)).toBe(barRadio('g-sat-r1', 'r1-na'));
    expect(radios.at(-1)).toHaveAccessibleName(expect.stringContaining('이용한 적 없음'));
    fireEvent.click(radios.at(-1)!);
    const fromBar = view.lastValue();
    expect(fromBar).toEqual({ __choiceGroups: { sat_r1: 'r1-na' } });
    view.unmount();

    const off = draw({ inTable: false });
    fireEvent.click(within(sliderOf('g-sat-r1')!).getByRole('radio', { name: '이용한 적 없음' }));
    expect(off.lastValue()).toEqual(fromBar);
  });

  it('행의 입력칸은 지금 좁은 화면과 같은 자리에 있다 — 막대 뒤의 원본 조각', () => {
    /** 척도 조각(막대 · 슬라이더)을 뺀 그 행의 나머지 마크업 */
    const restOfRow = (inTable: boolean) => {
      const view = draw({ inTable });
      const block = rowBlock('r1');
      const scale = inTable ? barOf('g-sat-r1')! : sliderOf('g-sat-r1')!;
      const memo = block.querySelector<HTMLElement>('[data-cell-id="r1-memo"]')!;
      expect(memo.querySelector('input, textarea')).not.toBeNull();
      // 입력칸은 척도 조각 뒤에 온다
      expect(scale.compareDocumentPosition(memo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // 척도 조각을 감싼 줄(조각 목록의 직계 자식)을 걷어 낸다
      let wrapper: HTMLElement = scale;
      while (!wrapper.parentElement!.contains(memo)) wrapper = wrapper.parentElement!;
      wrapper.remove();
      const html = block.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
      view.unmount();
      return html;
    };
    expect(restOfRow(true)).toBe(restOfRow(false));
  });

  it('13눈금 척도는 막대로 못 그려 원본 표 조각이다 — 끈 표는 슬라이더다', () => {
    const props = { tableColumns: thirteenColumns, tableRows: thirteenRows };
    const on = draw(props);
    expect(bars()).toHaveLength(0);
    expect(sliderTracks()).toHaveLength(0);
    // 그 행의 원본 표 조각 — 보기 칸 13개가 라디오로 선다
    const piece = within(rowBlock('r1')).getByRole('grid');
    expect(within(piece).getAllByRole('radio')).toHaveLength(13);
    fireEvent.click(within(piece).getAllByRole('radio')[12]!);
    expect(on.lastValue()).toEqual({ __choiceGroups: { sat_r1: 'r1-sat12' } });
    on.unmount();

    draw({ ...props, inTable: false });
    expect(sliderOf('g-sat-r1')).toBeInTheDocument();
    expect(within(rowBlock('r1')).queryByRole('grid')).not.toBeInTheDocument();
  });

  it('「행 단위 그룹 카드」의 13눈금 섹션은 원본 한 줄이다', () => {
    draw({
      tableColumns: thirteenColumns,
      tableRows: thirteenRows,
      extra: { mobileTableDisplayMode: 'row-group-cards' },
    });
    expect(bars()).toHaveLength(0);
    expect(sliderTracks()).toHaveLength(0);
    const line = screen.getByTestId('choice-group-original-line-g-sat-r1');
    expect(within(line).getAllByRole('radio')).toHaveLength(13);
  });

  it('슬라이더로도 못 그리는 행은 지금처럼 원본 조각이다 — 막대를 시도하지 않는다', () => {
    const on = draw({ tableRows: withFallbackRow });
    expect(barOf('g-sat-r1')).toBeInTheDocument();
    expect(barOf('g-sat-r2')).not.toBeInTheDocument();
    const fallbackRadios = within(rowBlock('r2')).getAllByRole('radio');
    expect(fallbackRadios).toHaveLength(6);
    const onHtml = rowBlock('r2').innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
    on.unmount();

    // 끈 표의 같은 행과 한 글자도 다르지 않다
    draw({ tableRows: withFallbackRow, inTable: false });
    expect(rowBlock('r2').innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_')).toBe(onHtml);
  });
});

describe('표 문항 — 슬라이더를 대신하는 막대의 필수 강조 · 낭독', () => {
  it('필수인데 답하지 않은 묶음의 막대가 오류 상태다 — 답한 행은 아니다', () => {
    draw({
      extra: { errorCellIds: new Set(rows[0]!.cells.slice(1, 7).map((cell) => cell.id)) },
    });
    expect(within(barOf('g-sat-r1')!).getByRole('radiogroup')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(within(barOf('g-sat-r2')!).getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
  });

  it('막대 묶음의 이름은 행 제목이다 — 그 행에 응답 묶음이 여럿이면 그룹 이름이다', () => {
    const single = draw({ tableColumns: scaleOnlyColumns, tableRows: scaleOnlyRows });
    expect(within(barOf('g-sat-r1')!).getByRole('radiogroup')).toHaveAccessibleName(
      '1) 주차/접근성',
    );
    single.unmount();

    // 입력칸 조각이 같은 행에 있다 — 머리에 그룹 이름을 보이고 그것이 이름이다
    draw();
    expect(within(barOf('g-sat-r1')!).getByRole('radiogroup')).toHaveAccessibleName('만족도');
  });

  it('잠긴 문항(fieldset disabled)의 막대 칸은 전부 비활성이다 — 막대의 라디오는 native 라 브라우저가 막는다', () => {
    render(
      <fieldset disabled>
        <Harness />
      </fieldset>,
    );
    for (const radio of radiosIn(barOf('g-sat-r1')!)) expect(radio).toBeDisabled();
  });
});

describe('표 문항 — 슬라이더를 대신하는 막대의 구간 띠 색 방향', () => {
  it('긍정이 오른쪽이면 왼쪽이 부정, 오른쪽이 긍정이다 — 눈금만의 한가운데(「보통」)가 중립이고 척도 밖 칸은 쪽이 없다', () => {
    draw({ tableColumns: scaleOnlyColumns, tableRows: scaleOnlyRows });
    // 눈금 5칸(매우 불만족 … 매우 만족) + 척도 밖 한 칸(이용한 적 없음)
    expect(stripSides('g-sat-r1')).toEqual([
      'negative',
      'negative',
      'neutral',
      'positive',
      'positive',
      'neutral',
    ]);
  });

  it('긍정이 왼쪽이면 뒤집힌다 — 왼쪽이 긍정이고, 가운데와 척도 밖 칸은 그대로다', () => {
    draw({
      tableColumns: scaleOnlyColumns,
      tableRows: scaleOnlyRows,
      satGroup: { scaleSlider: 'positive-left' },
    });
    expect(stripSides('g-sat-r1')).toEqual([
      'positive',
      'positive',
      'neutral',
      'negative',
      'negative',
      'neutral',
    ]);
  });

  it.each(['positive-right', 'positive-left'] as const)(
    '%s: 띠의 쪽이 PC 의 머리글 쪽 색과 같다 — 기기에 따라 같은 칸의 색이 달라지지 않는다',
    (direction) => {
      const props = {
        tableColumns: scaleOnlyColumns,
        tableRows: scaleOnlyRows,
        satGroup: { scaleSlider: direction },
      };
      // PC — 머리글 칸의 쪽 표식(쪽이 없는 칸은 표식이 없다)
      viewportWidth = DESKTOP;
      const desktop = draw(props);
      const headerSides = [...NAMES, '이용한 적 없음'].map(
        (label) =>
          within(screen.getByRole('grid'))
            .getAllByRole('columnheader')
            .find((header) => header.textContent === label)!
            .getAttribute('data-scale-side'),
      );
      desktop.unmount();
      expect(headerSides.slice(0, 5).every((side) => side !== null)).toBe(true);
      expect(headerSides[5]).toBeNull();

      // 휴대폰 — 막대의 띠. 머리글에 쪽이 없는 칸(척도 밖)은 중립이다
      viewportWidth = PHONE;
      draw(props);
      expect(stripSides('g-sat-r1')).toEqual(headerSides.map((side) => side ?? 'neutral'));
    },
  );

  it('「행 단위 그룹 카드」의 막대도 방향을 따른다', () => {
    draw({
      satGroup: { scaleSlider: 'positive-left' },
      extra: { mobileTableDisplayMode: 'row-group-cards' },
    });
    expect(stripSides('g-sat-r1')[0]).toBe('positive');
  });

  it('보기 모양이 척도 막대인 묶음의 막대에는 쪽 표식이 없다 — 기존 막대는 그대로다', () => {
    // 슬라이더가 없는 표의 「행별 척도」 — 척도 막대 묶음
    draw({
      satGroup: { mobileScaleBar: true },
      extra: { mobileTableDisplayMode: 'row-wise-scale' },
    });
    expect(barOf('g-sat-r1')).toBeInTheDocument();
    expect(stripSides('g-sat-r1').every((side) => side === null)).toBe(true);
  });
});
