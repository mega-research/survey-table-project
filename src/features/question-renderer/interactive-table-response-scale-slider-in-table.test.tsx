import { useState } from 'react';

import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 표 문항 — 「표 안 슬라이더」를 켠 표의 배치(CONTEXT.md 「표 안 슬라이더」).
 *
 * 켜면 넓은 화면(PC · 패드)은 행 단위 배치로 바꾸지 않고 **원본 표(격자)** 를 그린다. 격자 전용 장치(좌측 고정
 * 열 · 화면 폭에 맞춰 표 줄이기)도 원본 표와 같이 적용된다. 슬라이더로 그려지는 행이 없으면 켜 두어도 아무 일이
 * 없고, 끄면 지금 화면 그대로다. 좁은 화면의 배치(행 단위 · 그룹 카드)는 꺼진 표와 같다.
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
  scaleRow('r3', '3) 화장실/휴게시설'),
];
/** 상세 기재 보기가 낀 행 — 슬라이더로 그릴 수 없다(폴백) */
const fallbackRows: TableRow[] = rows.map((row) =>
  scaleRow(row.id, row.label, (cell) =>
    cell.id.endsWith('-sat4') ? { ...cell, allowTextInput: true } : cell,
  ),
);

const SLIDER: Partial<ChoiceGroup> = { scaleSlider: 'positive-right' };
const NO_SLIDER: Partial<ChoiceGroup> = {};

interface HarnessProps {
  inTable?: boolean | undefined;
  satGroup?: Partial<ChoiceGroup>;
  tableRows?: TableRow[];
  extra?: Partial<React.ComponentProps<typeof InteractiveTableResponse>>;
}

function Harness({ inTable, satGroup = SLIDER, tableRows = rows, extra }: HarnessProps) {
  const [value, setValue] = useState<Record<string, unknown>>({});
  return (
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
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
      {...(inTable !== undefined ? { scaleSliderInTable: inTable } : {})}
      value={value}
      onChange={setValue}
      {...extra}
    />
  );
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

function htmlOf(props: HarnessProps): string {
  const { container, unmount } = render(<Harness {...props} />);
  // useId 가 낸 id 는 렌더마다 번호가 달라진다 — 번호를 지우고 구조만 견준다
  const html = container.innerHTML.replace(/_r_[0-9a-z]+_/g, '_r_');
  unmount();
  return html;
}

describe('표 문항 — 표 안 슬라이더를 켠 넓은 화면', () => {
  it.each([
    ['PC', DESKTOP],
    ['패드', PAD],
  ])('%s: 행 단위 배치가 아니라 원본 표(격자)를 그린다', (_name, width) => {
    viewportWidth = width;
    render(<Harness inTable />);
    expect(tableGrids()).toHaveLength(1);
    expect(sheet()).not.toBeInTheDocument();
    expect(rowBlocks()).toHaveLength(0);
  });

  it('모바일 표시 방식을 무엇으로 골랐어도 넓은 화면은 격자 표다', () => {
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = render(<Harness inTable extra={{ mobileTableDisplayMode: mode }} />);
      expect(tableGrids(), mode).toHaveLength(1);
      expect(sheet(), mode).not.toBeInTheDocument();
      unmount();
    }
  });

  it('행 제목 · 입력칸 같은 다른 칸이 격자의 제자리에 있다', () => {
    render(<Harness inTable />);
    for (const row of rows) {
      expect(gridCell(`${row.id}-item`)).toHaveTextContent(row.label);
      expect(gridCell(`${row.id}-memo`)?.querySelector('input, textarea')).not.toBeNull();
    }
  });

  it('머리글이 격자와 함께 그려진다 — 열 이름이 제 열에 선다', () => {
    render(<Harness inTable />);
    const grid = tableGrids()[0]!;
    for (const name of ['구분', ...NAMES, '이용한 적 없음', '개선 의견']) {
      expect(grid).toHaveTextContent(name);
    }
  });
});

describe('표 문항 — 표 안 슬라이더와 격자 전용 장치', () => {
  it('좌측 고정 열이 원본 표와 같이 적용된다', () => {
    render(<Harness inTable extra={{ stickyColumnCount: 1 }} />);
    expect(gridCell('r1-item')?.style.position).toBe('sticky');
    expect(gridCell('r1-memo')?.style.position).not.toBe('sticky');
  });

  it('화면 폭에 맞춰 표 줄이기가 패드 폭에서 원본 표와 같이 적용된다', () => {
    viewportWidth = PAD;
    const { container, unmount } = render(<Harness inTable extra={{ fitTableToWidth: true }} />);
    expect(container.querySelector('[data-fit-table]')).not.toBeNull();
    expect(
      container.querySelector<HTMLElement>('[style*="grid-template-columns"]')!.style
        .gridTemplateColumns,
    ).toContain('fr');
    unmount();

    // PC 는 켜 두어도 지정한 px 그대로다 — 원본 표와 같은 규칙
    viewportWidth = DESKTOP;
    const desktop = render(<Harness inTable extra={{ fitTableToWidth: true }} />);
    expect(desktop.container.querySelector('[data-fit-table]')).toBeNull();
  });

  it('끈 표의 행 단위 배치에는 격자 전용 장치가 없다 — 표 줄이기 표식이 붙지 않는다', () => {
    viewportWidth = PAD;
    const { container } = render(<Harness extra={{ fitTableToWidth: true }} />);
    expect(sheet()).toBeInTheDocument();
    expect(container.querySelector('[data-fit-table]')).toBeNull();
  });
});

describe('표 문항 — 표 안 슬라이더를 켰지만 슬라이더로 그려지는 행이 없는 표', () => {
  it.each([
    ['슬라이더 설정이 없는 표', { satGroup: NO_SLIDER }],
    ['모든 행이 폴백인 표', { tableRows: fallbackRows }],
  ] as const)('%s: 어느 폭 · 어느 표시 방식에서도 꺼진 표와 같은 화면이다', (_name, props) => {
    for (const width of [DESKTOP, PAD, PHONE]) {
      for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
        viewportWidth = width;
        const extra = { mobileTableDisplayMode: mode };
        expect(htmlOf({ ...props, inTable: true, extra }), `${width} ${mode}`).toBe(
          htmlOf({ ...props, extra }),
        );
      }
    }
  });
});

describe('표 문항 — 표 안 슬라이더를 끈 표', () => {
  it('false 는 값이 없는 것과 같다 — 넓은 화면은 지금처럼 행 단위 배치다', () => {
    for (const width of [DESKTOP, PAD, PHONE]) {
      viewportWidth = width;
      expect(htmlOf({ inTable: false }), `${width}`).toBe(htmlOf({}));
    }
    viewportWidth = DESKTOP;
    render(<Harness inTable={false} />);
    expect(sheet()).toBeInTheDocument();
    expect(tableGrids()).toHaveLength(0);
    expect(rowBlocks()).toHaveLength(rows.length);
  });
});

describe('표 문항 — 표 안 슬라이더를 켠 좁은 화면', () => {
  it('배치는 꺼진 표와 같다 — 「행 단위 그룹 카드」는 그 카드 안, 그 밖은 행 단위 배치', () => {
    viewportWidth = PHONE;
    for (const mode of MOBILE_TABLE_DISPLAY_MODES) {
      const { unmount } = render(<Harness inTable extra={{ mobileTableDisplayMode: mode }} />);
      expect(tableGrids(), mode).toHaveLength(0);
      if (mode === 'row-group-cards') {
        expect(sheet(), mode).not.toBeInTheDocument();
        expect(groupCardSections().length, mode).toBeGreaterThan(0);
      } else {
        expect(sheet(), mode).toBeInTheDocument();
        expect(rowBlocks(), mode).toHaveLength(rows.length);
      }
      unmount();
    }
  });
});
