import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 표 문항 — 「표 안 슬라이더」의 트랙 글자와 **열 라벨 숨김**.
 *
 * 보기 칸은 비우고 머리글에만 이름(「매우 불만족 … 매우 만족」 · 「모름」)을 둔 표는 머리글이 그 이름을 보인다.
 * 그 표의 열 라벨을 숨기면 머리글이 없다 — 트랙이 눈금 · 척도 밖 체크의 이름을 직접 적어야 점과 체크만 남지
 * 않는다. 머리글이 보이는 표는 종전대로 다시 적지 않는다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));
// 가상화 본문의 행 높이 추정은 canvas 로 글자를 잰다 — jsdom 에는 canvas 가 없어 고정 높이로 바꿔 둔다
vi.mock('@/features/question-renderer/hooks/use-row-heights', () => ({
  useRowHeights: ({ displayRows }: { displayRows: readonly unknown[] }) => displayRows.map(() => 44),
}));

const DESKTOP = 1280;
const stubResizeObserver = () =>
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
beforeAll(() => {
  stubResizeObserver();
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => {
      const min = /\(min-width:\s*(\d+)px\)/.exec(query);
      const max = /\(max-width:\s*(\d+)px\)/.exec(query);
      const matches = !(min && DESKTOP < Number(min[1])) && !(max && DESKTOP > Number(max[1]));
      return { matches, addEventListener() {}, removeEventListener() {} };
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  stubResizeObserver();
});

const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];

// 구분 | 만족도 5칸 | 모름(척도 밖) — 이름은 머리글에만 있고 보기 칸은 비어 있다
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...NAMES.map((label, n) => ({ id: `s${n}`, label, width: 80 })),
  { id: 'dk', label: '모름', width: 90 },
];

function scaleRow(id: string, title: string, more: Partial<TableRow> = {}): TableRow {
  const choice = (suffix: string, extra: Partial<TableCell> = {}): TableCell => ({
    id: `${id}-${suffix}`,
    type: 'choice_opt',
    content: '',
    choiceGroupId: `g-sat-${id}`,
    ...extra,
  });
  return {
    id,
    label: title,
    cells: [
      { id: `${id}-item`, type: 'text', content: title },
      ...NAMES.map((_, n) => choice(`sat${n}`)),
      choice('dk', { excludeFromMean: true }),
    ],
    ...more,
  };
}

const groupsOf = (tableRows: TableRow[]): ChoiceGroup[] =>
  tableRows.map((row) => ({
    id: `g-sat-${row.id}`,
    groupKey: `sat_${row.id}`,
    type: 'radio',
    label: '만족도',
    scaleSlider: 'positive-right',
  }));

type HostProps = React.ComponentProps<typeof InteractiveTableResponse>;

function draw(tableRows: TableRow[], extra: Partial<HostProps> = {}) {
  return render(
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={tableRows}
      choiceGroups={groupsOf(tableRows)}
      mobileDrilldownOmitLeadingColumns={1}
      scaleSliderInTable
      value={{}}
      onChange={() => {}}
      {...extra}
    />,
  );
}

const sliderOf = (rowId: string) => screen.getByTestId(`scale-slider-g-sat-${rowId}`);
/** 그 행의 트랙에 보이는 글자(낭독 전용 글자는 뺀다) — 눈금 열 순서, 그다음 척도 밖 열 */
const marksOf = (rowId: string) =>
  [...sliderOf(rowId).querySelectorAll('[data-scale-slider-mark]')]
    .map((mark) => mark.textContent)
    .filter(Boolean);

const rows = [scaleRow('r1', '1) 주차/접근성'), scaleRow('r2', '2) 도보통행 편의성')];

describe('머리글이 보이는 표', () => {
  it('머리글이 이름을 보이고 트랙은 그 글자를 다시 적지 않는다', () => {
    draw(rows);
    expect(
      within(screen.getByRole('grid'))
        .getAllByRole('columnheader')
        .map((header) => header.textContent),
    ).toEqual(['구분', ...NAMES, '모름']);
    expect(marksOf('r1')).toEqual([]);
    expect(marksOf('r2')).toEqual([]);
  });
});

describe('열 라벨을 숨긴 표', () => {
  it('머리글이 없고 트랙이 눈금 이름과 척도 밖 보기의 이름을 적는다', () => {
    draw(rows, { hideColumnLabels: true });
    expect(within(screen.getByRole('grid')).queryAllByRole('columnheader')).toEqual([]);
    expect(marksOf('r1')).toEqual([...NAMES, '모름']);
    expect(marksOf('r2')).toEqual([...NAMES, '모름']);
  });

  it('낭독 이름은 그대로다', () => {
    draw(rows, { hideColumnLabels: true });
    for (const name of [...NAMES, '모름']) {
      expect(within(sliderOf('r1')).getByRole('radio', { name })).toBeInTheDocument();
    }
  });

  it('행이 많은 표(가상화 본문)에서도 적는다', () => {
    const many = Array.from({ length: 120 }, (_, n) => scaleRow(`m${n}`, `${n + 1}) 항목`));
    draw(many, { hideColumnLabels: true });
    expect(marksOf('m57')).toEqual([...NAMES, '모름']);
  });

  it('선택 줄 아래 펼친 동적 행의 트랙에도 적는다', () => {
    const dynamic = rows.map((row) => ({ ...row, dynamicGroupId: 'dg1' }));
    draw(dynamic, {
      hideColumnLabels: true,
      value: { __selectedRowIds: ['r1'] },
      dynamicRowConfigs: [{ groupId: 'dg1', enabled: true }],
    });
    fireEvent.click(screen.getByRole('button', { name: '펼치기' }));
    expect(marksOf('r1')).toEqual([...NAMES, '모름']);
  });
});

describe('행이 많은 표(가상화 본문) — 머리글이 보이는 표', () => {
  it('종전대로 다시 적지 않는다', () => {
    const many = Array.from({ length: 120 }, (_, n) => scaleRow(`m${n}`, `${n + 1}) 항목`));
    draw(many);
    expect(marksOf('m57')).toEqual([]);
  });
});
