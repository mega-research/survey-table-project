import { useState } from 'react';

import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import { ChoiceTableResponse } from './choice-table-response';

/**
 * 보기 소스 표(radio·checkbox 문항 + 내장 표) — 「표 안 슬라이더」를 켠 표의 배치(CONTEXT.md 「표 안 슬라이더」).
 *
 * 켜면 넓은 화면(PC · 패드)은 행 단위 배치로 바꾸지 않고 **원본 표(격자)** 를 그린다. 격자 전용 장치(좌측 고정
 * 열 · 화면 폭에 맞춰 표 줄이기)도 원본 표와 같이 적용된다. 슬라이더로 그려지는 행이 없으면 켜 두어도 아무 일이
 * 없고, 끄면 지금 화면 그대로다. 좁은 화면의 배치(행 단위 · 그룹 카드)는 꺼진 표와 같다. 보기 그룹이 있는 표와
 * 그룹 없는 라디오 표(문항 설정으로 켠 슬라이더) 둘 다 본다.
 *
 * 이 파일은 **배치만** 본다 — 격자 안 척도 칸의 모양(표 안 트랙)과 좁은 화면의 척도 막대는 그 측면의 파일이 본다.
 * 창 폭은 matchMedia 로 흉내 낸다(휴대폰 390 · 패드 900 · PC 1280).
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

const PHONE = 390;
const PAD = 900;
const DESKTOP = 1280;

/** 흉내 낼 창 폭 — matchMedia 가 이 값으로 min-width·max-width 를 판정한다 */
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

/** 보기 그룹이 있는 표의 행 — 행마다 「만족도」 그룹 하나 */
function groupedRow(
  id: string,
  title: string,
  edit: (cell: TableCell) => TableCell = (c) => c,
): TableRow {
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
      { id: `${id}-memo`, type: 'input', content: '', placeholder: '개선 의견' },
    ],
  };
}

const TITLES: Array<[string, string]> = [
  ['r1', '1) 주차/접근성'],
  ['r2', '2) 도보통행 편의성'],
];
const rows: TableRow[] = TITLES.map(([id, title]) => groupedRow(id, title));
/** 상세 기재 보기가 낀 행 — 슬라이더로 그릴 수 없다(폴백) */
const fallbackRows: TableRow[] = TITLES.map(([id, title]) =>
  groupedRow(id, title, (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  ),
);

const SLIDER: Partial<ChoiceGroup> = { scaleSlider: 'positive-right' };
const NO_SLIDER: Partial<ChoiceGroup> = {};

interface QuestionOptions {
  satGroup?: Partial<ChoiceGroup>;
  tableRows?: TableRow[];
  extra?: Partial<Question>;
}

/** 보기 그룹이 있는 표 — 그룹의 보기 모양이 슬라이더를 켠다 */
function grouped({ satGroup = SLIDER, tableRows = rows, extra = {} }: QuestionOptions = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '시설 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    choiceGroups: tableRows.map(
      (row): ChoiceGroup => ({
        id: `g-sat-${row.id}`,
        groupKey: `sat_${row.id}`,
        type: 'radio',
        label: '만족도',
        ...satGroup,
      }),
    ),
    tableColumns: columns,
    tableRowsData: tableRows,
    ...extra,
  } as unknown as Question;
}

/** 그룹 없는 라디오 표 — 문항 설정(`scaleSlider`)이 슬라이더를 켠다. 행은 하나(문항 전체가 단일 선택) */
function ungrouped(extra: Partial<Question> = {}): Question {
  return {
    id: 'q1',
    type: 'radio',
    title: '전반 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSlider: 'positive-right',
    tableColumns: columns.slice(0, 6),
    tableRowsData: [
      {
        id: 'r1',
        label: '전반 만족도',
        cells: [
          { id: 'r1-item', type: 'text', content: '전반 만족도' },
          ...CIRC.map(
            (content, n): TableCell => ({
              id: `r1-sat${n}`,
              type: 'choice_opt',
              content,
              choiceLabel: NAMES[n]!,
            }),
          ),
        ],
      },
    ],
    ...extra,
  } as unknown as Question;
}

function Harness({ q }: { q: Question }) {
  const [value, setValue] = useState<unknown>(undefined);
  return <ChoiceTableResponse question={q} value={value} onChange={setValue} />;
}

/** 행 단위 배치의 시트 */
const sheet = () => screen.queryByTestId('mobile-row-wise-original-sheet');
/** 원본 표 격자 — 행 단위 배치 안의 원본 표 조각(한 줄짜리 격자)은 세지 않는다 */
const tableGrids = () => screen.queryAllByRole('grid').filter((grid) => !sheet()?.contains(grid));
const rowBlocks = () => document.querySelectorAll('[data-row-question-id]');
const gridCell = (cellId: string) =>
  tableGrids()[0]?.querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`) ?? null;
/** 행 단위 그룹 카드의 섹션 */
const groupCardSections = () => document.querySelectorAll('[data-testid^="choice-group-section-"]');

function htmlOf(q: Question): string {
  const { container, unmount } = render(<Harness q={q} />);
  // useId 가 낸 id 는 렌더마다 번호가 달라진다 — 번호를 지우고 구조만 견준다
  const html = container.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
  unmount();
  return html;
}

const ON: Partial<Question> = { scaleSliderInTable: true };

describe.each([
  ['보기 그룹이 있는 표', (extra: Partial<Question> = {}) => grouped({ extra })],
  ['그룹 없는 라디오 표(문항 설정)', (extra: Partial<Question> = {}) => ungrouped(extra)],
] as const)('보기 소스 표 — 표 안 슬라이더: %s', (_name, make) => {
  it.each([
    ['PC', DESKTOP],
    ['패드', PAD],
  ])('켜면 %s 는 행 단위 배치가 아니라 원본 표(격자)를 그린다', (_width, width) => {
    viewportWidth = width;
    render(<Harness q={make(ON)} />);
    expect(tableGrids()).toHaveLength(1);
    expect(sheet()).not.toBeInTheDocument();
    expect(rowBlocks()).toHaveLength(0);
  });

  it('켜면 모바일 표시 방식을 무엇으로 골랐어도 넓은 화면은 격자 표다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = render(<Harness q={make({ ...ON, mobileTableDisplayMode: mode })} />);
      expect(tableGrids(), mode).toHaveLength(1);
      expect(sheet(), mode).not.toBeInTheDocument();
      unmount();
    }
  });

  it('끄면 지금 화면 그대로다 — false 는 값이 없는 것과 같고 넓은 화면은 행 단위 배치다', () => {
    for (const width of [DESKTOP, PAD, PHONE]) {
      viewportWidth = width;
      expect(htmlOf(make({ scaleSliderInTable: false })), `${width}`).toBe(htmlOf(make()));
    }
    viewportWidth = DESKTOP;
    render(<Harness q={make({ scaleSliderInTable: false })} />);
    expect(sheet()).toBeInTheDocument();
    expect(tableGrids()).toHaveLength(0);
  });

  it('켠 좁은 화면의 배치는 꺼진 표와 같다 — 「행 단위 그룹 카드」는 그 카드 안, 그 밖은 행 단위 배치', () => {
    viewportWidth = PHONE;
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = render(<Harness q={make({ ...ON, mobileTableDisplayMode: mode })} />);
      expect(tableGrids(), mode).toHaveLength(0);
      if (mode === 'row-group-cards') {
        expect(sheet(), mode).not.toBeInTheDocument();
        expect(groupCardSections().length, mode).toBeGreaterThan(0);
      } else {
        expect(sheet(), mode).toBeInTheDocument();
        expect(rowBlocks().length, mode).toBeGreaterThan(0);
      }
      unmount();
    }
  });
});

describe('보기 소스 표 — 표 안 슬라이더를 켠 넓은 화면의 격자', () => {
  it('행 제목 · 입력칸 같은 다른 칸이 격자의 제자리에 있다', () => {
    render(<Harness q={grouped({ extra: ON })} />);
    for (const row of rows) {
      expect(gridCell(`${row.id}-item`)).toHaveTextContent(row.label);
      expect(gridCell(`${row.id}-memo`)?.querySelector('input, textarea')).not.toBeNull();
    }
  });

  it('좌측 고정 열이 원본 표와 같이 적용된다', () => {
    render(<Harness q={grouped({ extra: { ...ON, stickyColumnCount: 1 } })} />);
    expect(gridCell('r1-item')?.style.position).toBe('sticky');
    expect(gridCell('r1-memo')?.style.position).not.toBe('sticky');
  });

  it('화면 폭에 맞춰 표 줄이기가 패드 폭에서 원본 표와 같이 적용된다', () => {
    viewportWidth = PAD;
    const pad = render(<Harness q={grouped({ extra: { ...ON, fitTableToWidth: true } })} />);
    expect(pad.container.querySelector('[data-fit-table]')).not.toBeNull();
    pad.unmount();

    // 끈 표의 행 단위 배치에는 격자 전용 장치가 없다
    const off = render(<Harness q={grouped({ extra: { fitTableToWidth: true } })} />);
    expect(sheet()).toBeInTheDocument();
    expect(off.container.querySelector('[data-fit-table]')).toBeNull();
  });
});

describe('보기 소스 표 — 표 안 슬라이더를 켰지만 슬라이더로 그려지는 행이 없는 표', () => {
  it.each([
    ['슬라이더 설정이 없는 그룹 표', (extra: Partial<Question>) => grouped({ satGroup: NO_SLIDER, extra })],
    ['모든 행이 폴백인 그룹 표', (extra: Partial<Question>) => grouped({ tableRows: fallbackRows, extra })],
    ['문항 설정이 꺼진 그룹 없는 표', (extra: Partial<Question>) => ungrouped({ scaleSlider: null, ...extra })],
    [
      '체크박스 문항의 표 — 문항 설정을 읽지 않는다',
      (extra: Partial<Question>) => ungrouped({ type: 'checkbox', ...extra }),
    ],
  ] as const)('%s: 어느 폭 · 어느 표시 방식에서도 꺼진 표와 같은 화면이다', (_name, make) => {
    for (const width of [DESKTOP, PAD, PHONE]) {
      for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
        viewportWidth = width;
        const base = { mobileTableDisplayMode: mode };
        expect(htmlOf(make({ ...base, ...ON })), `${width} ${mode}`).toBe(htmlOf(make(base)));
      }
    }
  });
});
