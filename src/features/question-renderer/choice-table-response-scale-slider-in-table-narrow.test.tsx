import { useState } from 'react';

import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import { ChoiceTableResponse } from './choice-table-response';

/**
 * 보기 소스 표(radio 문항 + 내장 표) — 「표 안 슬라이더」를 켠 표의 좁은 화면(CONTEXT.md 「표 안 슬라이더」).
 *
 * 배치는 꺼진 표와 같고(「행 단위 그룹 카드」는 그 카드 안, 그 밖은 행 단위 배치) 슬라이더가 서던 자리에
 * **척도 막대**가 선다. 보기 그룹이 있는 표(그룹의 보기 모양)와 그룹 없는 라디오 표(문항 설정으로 켠 슬라이더)
 * 둘 다 본다. 막대는 기존 막대 배선 그대로다 — 고르면 끈 표(슬라이더) · PC 의 표 안 트랙과 같은 응답 키 · 값이
 * 쓰이고, 척도 밖 보기는 막대의 끝 칸으로 붙으며, 행의 입력칸은 지금 좁은 화면과 같은 자리에 있다. 막대로
 * 못 그리는 묶음(13눈금)은 원본 표 조각이다. 구간 띠의 색은 슬라이더의 긍정 방향을 따른다.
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

/** 그 행의 척도 칸(눈금 5 + 척도 밖 1) — `groupId` 가 없으면 그룹 없는 보기 칸이다 */
const satCells = (id: string, groupId?: string): TableCell[] => [
  ...CIRC.map(
    (content, n): TableCell => ({
      id: `${id}-sat${n}`,
      type: 'choice_opt',
      content,
      choiceLabel: NAMES[n]!,
      ...(groupId ? { choiceGroupId: groupId } : {}),
    }),
  ),
  {
    id: `${id}-na`,
    type: 'choice_opt',
    content: '⑨',
    choiceLabel: '이용한 적 없음',
    excludeFromMean: true,
    ...(groupId ? { choiceGroupId: groupId } : {}),
  },
];

const TITLES: Array<[string, string]> = [
  ['r1', '1) 주차/접근성'],
  ['r2', '2) 도보통행 편의성'],
];

interface TableOptions {
  /** 「개선 의견」 입력칸 열을 두는가 */
  memo?: boolean;
  extra?: Partial<Question>;
}

function tableRows(grouped: boolean, memo: boolean): TableRow[] {
  return TITLES.map(([id, title]) => ({
    id,
    label: title,
    cells: [
      { id: `${id}-item`, type: 'text', content: title },
      ...satCells(id, grouped ? `g-sat-${id}` : undefined),
      ...(memo
        ? [{ id: `${id}-memo`, type: 'input', content: '', placeholder: '개선 의견' } as TableCell]
        : []),
    ],
  }));
}

const base = (memo: boolean): Partial<Question> => ({
  id: 'q1',
  type: 'radio',
  title: '시설 만족도',
  required: false,
  order: 0,
  mobileDrilldownOmitLeadingColumns: 1,
  scaleSliderInTable: true,
  tableColumns: memo ? columns : columns.slice(0, -1),
});

/** 보기 그룹이 있는 표 — 행마다 「만족도」 그룹 하나, 그룹의 보기 모양이 슬라이더를 켠다 */
function grouped(
  { memo = true, extra = {} }: TableOptions = {},
  satGroup: Partial<ChoiceGroup> = { scaleSlider: 'positive-right' },
): Question {
  return {
    ...base(memo),
    choiceGroups: TITLES.map(
      ([id]): ChoiceGroup => ({
        id: `g-sat-${id}`,
        groupKey: `sat_${id}`,
        type: 'radio',
        label: '만족도',
        ...satGroup,
      }),
    ),
    tableRowsData: tableRows(true, memo),
    ...extra,
  } as unknown as Question;
}

/** 그룹 없는 라디오 표 — 문항 설정(`scaleSlider`)이 슬라이더를 켠다. 문항 전체가 단일 선택이다 */
function ungrouped({ memo = true, extra = {} }: TableOptions = {}): Question {
  return {
    ...base(memo),
    scaleSlider: 'positive-right',
    tableRowsData: tableRows(false, memo),
    ...extra,
  } as unknown as Question;
}

/** 13눈금 척도 한 행 — 슬라이더로는 그려지지만 막대(12칸 상한)로는 못 그린다 */
function thirteen(isGrouped: boolean, extra: Partial<Question> = {}): Question {
  const marks = Array.from({ length: 13 }, (_, n) => `${n}`);
  return {
    ...base(false),
    title: '추천 의향',
    ...(isGrouped
      ? {
          choiceGroups: [
            {
              id: 'g-sat-r1',
              groupKey: 'sat_r1',
              type: 'radio',
              label: '추천 의향',
              scaleSlider: 'positive-right',
            },
          ],
        }
      : { scaleSlider: 'positive-right' }),
    tableColumns: [
      { id: 'item', label: '구분', width: 190 },
      ...marks.map((mark, n) => ({ id: `s${n}`, label: `${mark}점`, width: 40 })),
    ],
    tableRowsData: [
      {
        id: 'r1',
        label: '1) 추천 의향',
        cells: [
          { id: 'r1-item', type: 'text', content: '1) 추천 의향' },
          ...marks.map((content, n) => ({
            id: `r1-sat${n}`,
            type: 'choice_opt',
            content,
            ...(isGrouped ? { choiceGroupId: 'g-sat-r1' } : {}),
          })),
        ],
      },
    ],
    ...extra,
  } as unknown as Question;
}

type HostProps = React.ComponentProps<typeof ChoiceTableResponse>;

function Harness({
  q,
  onValue,
  extra,
}: {
  q: Question;
  onValue?: ((value: unknown) => void) | undefined;
  extra?: Partial<HostProps> | undefined;
}) {
  const [value, setValue] = useState<unknown>(undefined);
  return (
    <ChoiceTableResponse
      question={q}
      value={value}
      onChange={(next) => {
        onValue?.(next);
        setValue(next);
      }}
      {...extra}
    />
  );
}

function draw(q: Question, extra?: Partial<HostProps>) {
  const onValue = vi.fn<(value: unknown) => void>();
  const view = render(<Harness q={q} onValue={onValue} extra={extra} />);
  return {
    ...view,
    /** 마지막으로 쓰인 응답 */
    lastValue: () => onValue.mock.calls.at(-1)?.[0],
  };
}

const sheet = () => screen.queryByTestId('mobile-row-wise-original-sheet');
const rowBlock = (rowId: string) =>
  document.querySelector<HTMLElement>(`[data-row-question-id="${rowId}"]`)!;
const bars = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="choice-group-scale-bar-"]')];
/** 슬라이더(타일 줄 + 트랙 · 표 안 트랙)의 트랙 — 막대에는 없다 */
const sliderTracks = () => document.querySelectorAll('[data-testid="scale-slider-track"]');
const radiosIn = (element: HTMLElement) =>
  within(element).getAllByRole('radio') as HTMLInputElement[];
const stripSidesOf = (bar: HTMLElement) =>
  [...within(bar).getByTestId('scale-bar-strip').children].map((band) =>
    band.getAttribute('data-band-side'),
  );

/** 두 표의 묶음 키 — 보기 그룹은 그룹 id, 그룹 없는 묶음은 첫 칸 id 로 만든다(행 배치 투영의 키) */
const KINDS = [
  {
    name: '보기 그룹이 있는 표',
    make: grouped,
    keyOf: (rowId: string) => `g-sat-${rowId}`,
    /** 그 행의 칸 하나를 고른 응답 */
    valueOf: (rowId: string, cellId: string): unknown => ({ [`sat_${rowId}`]: cellId }),
  },
  {
    name: '그룹 없는 라디오 표(문항 설정)',
    make: ungrouped,
    keyOf: (rowId: string) => `run:${rowId}-sat0`,
    valueOf: (_rowId: string, cellId: string): unknown => cellId,
  },
] as const;

describe.each(KINDS)('보기 소스 표 — 표 안 슬라이더를 켠 좁은 화면: $name', ({ make, keyOf, valueOf }) => {
  const barOf = (rowId: string) => screen.queryByTestId(`choice-group-scale-bar-${keyOf(rowId)}`);
  const sliderOf = (rowId: string) => screen.queryByTestId(`scale-slider-${keyOf(rowId)}`);
  const barRadio = (rowId: string, cellId: string) =>
    barOf(rowId)!.querySelector<HTMLInputElement>(`input[type="radio"][id$="-${cellId}-bar"]`)!;

  it('모바일 표시 방식마다 슬라이더 묶음이 막대로 그려지고 슬라이더는 없다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = draw(make({ extra: { mobileTableDisplayMode: mode } }));
      expect(bars(), mode).toHaveLength(TITLES.length);
      expect(barOf('r1'), mode).toBeInTheDocument();
      expect(barOf('r2'), mode).toBeInTheDocument();
      expect(sliderOf('r1'), mode).not.toBeInTheDocument();
      expect(sliderTracks(), mode).toHaveLength(0);
      unmount();
    }
  });

  it('행 단위 배치에서는 그 행 블록 안에, 「행 단위 그룹 카드」에서는 그 행의 카드 안에 선다', () => {
    const rowWise = draw(make());
    expect(sheet()).toBeInTheDocument();
    expect(rowBlock('r1').contains(barOf('r1'))).toBe(true);
    rowWise.unmount();

    draw(make({ extra: { mobileTableDisplayMode: 'row-group-cards' } }));
    expect(sheet()).not.toBeInTheDocument();
    expect(screen.getByTestId('row-card-r1').contains(barOf('r1'))).toBe(true);
  });

  it('끈 표의 좁은 화면은 지금처럼 슬라이더다 — 막대가 없다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = draw(
        make({ extra: { scaleSliderInTable: false, mobileTableDisplayMode: mode } }),
      );
      expect(bars(), mode).toHaveLength(0);
      expect(sliderOf('r1'), mode).toBeInTheDocument();
      unmount();
    }
  });

  it('막대로 고른 값이 끈 표(슬라이더) · PC 의 표 안 트랙과 같은 응답 키 · 값이다', () => {
    const bar = draw(make());
    fireEvent.click(barRadio('r1', 'r1-sat3'));
    const fromBar = bar.lastValue();
    expect(fromBar).toEqual(valueOf('r1', 'r1-sat3'));
    expect(barRadio('r1', 'r1-sat3')).toBeChecked();
    bar.unmount();

    // 「행 단위 그룹 카드」의 막대
    const card = draw(make({ extra: { mobileTableDisplayMode: 'row-group-cards' } }));
    fireEvent.click(barRadio('r1', 'r1-sat3'));
    expect(card.lastValue()).toEqual(fromBar);
    card.unmount();

    // 끈 표의 좁은 화면 — 슬라이더
    const slider = draw(make({ extra: { scaleSliderInTable: false } }));
    fireEvent.click(radiosIn(sliderOf('r1')!)[3]!);
    expect(slider.lastValue()).toEqual(fromBar);
    slider.unmount();

    // 켠 표의 PC — 표 안 트랙
    viewportWidth = DESKTOP;
    const track = draw(make());
    fireEvent.click(radiosIn(sliderOf('r1')!)[3]!);
    expect(track.lastValue()).toEqual(fromBar);
  });

  it('척도 밖 보기가 막대의 끝 칸으로 붙는다 — 눌러 고르면 끈 표의 체크와 같은 값이다', () => {
    const on = draw(make());
    const radios = radiosIn(barOf('r1')!);
    // 눈금 5칸 + 척도 밖 보기 1칸이 한 막대(같은 이름의 라디오 묶음)다
    expect(radios).toHaveLength(6);
    expect(new Set(radios.map((input) => input.name)).size).toBe(1);
    expect(radios.at(-1)).toBe(barRadio('r1', 'r1-na'));
    expect(radios.at(-1)).toHaveAccessibleName(expect.stringContaining('이용한 적 없음'));
    fireEvent.click(radios.at(-1)!);
    const fromBar = on.lastValue();
    expect(fromBar).toEqual(valueOf('r1', 'r1-na'));
    on.unmount();

    const off = draw(make({ extra: { scaleSliderInTable: false } }));
    fireEvent.click(within(sliderOf('r1')!).getByRole('radio', { name: '이용한 적 없음' }));
    expect(off.lastValue()).toEqual(fromBar);
  });

  it('행의 입력칸은 지금 좁은 화면과 같은 자리에 있다 — 막대 뒤의 원본 조각', () => {
    /** 척도 조각(막대 · 슬라이더)을 뺀 그 행의 나머지 마크업 */
    const restOfRow = (inTable: boolean) => {
      const view = draw(make({ extra: { scaleSliderInTable: inTable } }));
      const block = rowBlock('r1');
      const scale = inTable ? barOf('r1')! : sliderOf('r1')!;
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

  it('필수인데 답하지 않은 묶음의 막대가 오류 상태다', () => {
    const groupId = keyOf('r1').startsWith('g-') ? 'g-sat-r1' : undefined;
    draw(make(), {
      unfilledGroupCellIds: new Set(satCells('r1', groupId).map((cell) => cell.id)),
    });
    expect(within(barOf('r1')!).getByRole('radiogroup')).toHaveAttribute('aria-invalid', 'true');
    expect(within(barOf('r2')!).getByRole('radiogroup')).not.toHaveAttribute('aria-invalid');
  });

  it('막대 묶음의 이름은 행 제목이다(그 행의 응답 묶음이 척도 하나뿐일 때)', () => {
    draw(make({ memo: false }));
    expect(within(barOf('r1')!).getByRole('radiogroup')).toHaveAccessibleName('1) 주차/접근성');
    expect(within(barOf('r2')!).getByRole('radiogroup')).toHaveAccessibleName(
      '2) 도보통행 편의성',
    );
  });

  it('잠긴 문항(fieldset disabled)의 막대 칸은 전부 비활성이다 — 막대의 라디오는 native 라 브라우저가 막는다', () => {
    render(
      <fieldset disabled>
        <Harness q={make()} />
      </fieldset>,
    );
    for (const radio of radiosIn(barOf('r1')!)) expect(radio).toBeDisabled();
  });

  /** 긍정 방향을 정한 같은 표(입력칸 열 없음) */
  const directed = (direction: 'positive-right' | 'positive-left') =>
    make === grouped
      ? grouped({ memo: false }, { scaleSlider: direction })
      : ungrouped({ memo: false, extra: { scaleSlider: direction } });

  it('구간 띠의 색은 슬라이더의 긍정 방향을 따른다 — 눈금만의 한가운데가 중립이고 척도 밖 칸은 쪽이 없다', () => {
    // 눈금 5칸(매우 불만족 … 매우 만족) + 척도 밖 한 칸(이용한 적 없음)
    const right = draw(directed('positive-right'));
    expect(stripSidesOf(barOf('r1')!)).toEqual([
      'negative',
      'negative',
      'neutral',
      'positive',
      'positive',
      'neutral',
    ]);
    right.unmount();

    for (const mode of ['row-wise-scale', 'row-group-cards'] as const) {
      const left = draw({ ...directed('positive-left'), mobileTableDisplayMode: mode });
      expect(stripSidesOf(barOf('r1')!), mode).toEqual([
        'positive',
        'positive',
        'neutral',
        'negative',
        'negative',
        'neutral',
      ]);
      left.unmount();
    }
  });

  it.each(['positive-right', 'positive-left'] as const)(
    '%s: 띠의 쪽이 PC 의 머리글 쪽 색과 같다 — 기기에 따라 같은 칸의 색이 달라지지 않는다',
    (direction) => {
      // PC — 머리글 칸의 쪽 표식(쪽이 없는 칸은 표식이 없다)
      viewportWidth = DESKTOP;
      const desktop = draw(directed(direction));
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
      draw(directed(direction));
      expect(stripSidesOf(barOf('r1')!)).toEqual(headerSides.map((side) => side ?? 'neutral'));
    },
  );
});

describe('보기 소스 표 — 표 안 슬라이더를 켠 좁은 화면의 13눈금 척도', () => {
  it.each([
    ['보기 그룹이 있는 표', true, 'g-sat-r1'],
    ['그룹 없는 라디오 표', false, 'run:r1-sat0'],
  ] as const)('%s: 막대로 못 그려 원본 표 조각이다 — 끈 표는 슬라이더다', (_name, isGrouped, key) => {
    const on = draw(thirteen(isGrouped));
    expect(bars()).toHaveLength(0);
    expect(sliderTracks()).toHaveLength(0);
    // 그 행의 원본 표 조각 — 보기 칸 13개가 라디오로 선다
    const piece = within(rowBlock('r1')).getByRole('grid');
    expect(within(piece).getAllByRole('radio')).toHaveLength(13);
    fireEvent.click(within(piece).getAllByRole('radio')[12]!);
    expect(on.lastValue()).toEqual(isGrouped ? { sat_r1: 'r1-sat12' } : 'r1-sat12');
    on.unmount();

    draw(thirteen(isGrouped, { scaleSliderInTable: false }));
    expect(screen.getByTestId(`scale-slider-${key}`)).toBeInTheDocument();
    expect(within(rowBlock('r1')).queryByRole('grid')).not.toBeInTheDocument();
  });

  it.each([
    ['보기 그룹이 있는 표', true, 'choice-group-section-g-sat-r1'],
    ['그룹 없는 라디오 표', false, 'choice-group-section-none'],
  ] as const)('%s: 「행 단위 그룹 카드」의 섹션은 원본 한 줄이다', (_name, isGrouped, sectionId) => {
    const view = draw(thirteen(isGrouped, { mobileTableDisplayMode: 'row-group-cards' }));
    expect(bars()).toHaveLength(0);
    expect(sliderTracks()).toHaveLength(0);
    const section = screen.getByTestId(sectionId);
    const line = within(section).getByRole('grid');
    expect(within(line).getAllByRole('radio')).toHaveLength(13);
    fireEvent.click(within(line).getAllByRole('radio')[12]!);
    expect(view.lastValue()).toEqual(isGrouped ? { sat_r1: 'r1-sat12' } : 'r1-sat12');
  });
});

describe('보기 소스 표 — 기존 척도 막대는 그대로다', () => {
  it('보기 모양이 척도 막대인 묶음의 막대에는 쪽 표식이 없다', () => {
    draw(
      grouped(
        { memo: false, extra: { scaleSliderInTable: false, mobileTableDisplayMode: 'row-wise-scale' } },
        { mobileScaleBar: true },
      ),
    );
    const bar = screen.getByTestId('choice-group-scale-bar-g-sat-r1');
    expect(stripSidesOf(bar).every((side) => side === null)).toBe(true);
  });

  it('슬라이더가 없는 그룹 없는 표의 「행별 척도」 막대에도 쪽 표식이 없다', () => {
    draw(
      ungrouped({
        memo: false,
        extra: { scaleSlider: null, mobileTableDisplayMode: 'row-wise-scale' },
      }),
    );
    const bar = screen.getByTestId('choice-group-scale-bar-run:r1-sat0');
    expect(stripSidesOf(bar).every((side) => side === null)).toBe(true);
  });
});
