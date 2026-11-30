import { render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import { ChoiceTableResponse } from './choice-table-response';

/**
 * 보기 소스 표(radio 문항 + 내장 표) — 「표 안 슬라이더」의 트랙 글자와 **열 라벨 숨김**.
 *
 * 보기 칸은 비우고 머리글에만 이름을 둔 표의 열 라벨을 숨기면 머리글이 없다 — 트랙이 눈금 · 척도 밖 체크의
 * 이름을 직접 적는다. 머리글이 보이는 표는 종전대로 다시 적지 않는다. 그룹이 있는 표 · 그룹 없는 라디오 표 둘 다.
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

const DESKTOP = 1280;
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
    value: (query: string) => {
      const min = /\(min-width:\s*(\d+)px\)/.exec(query);
      const max = /\(max-width:\s*(\d+)px\)/.exec(query);
      const matches = !(min && DESKTOP < Number(min[1])) && !(max && DESKTOP > Number(max[1]));
      return { matches, addEventListener() {}, removeEventListener() {} };
    },
  });
});

const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];

// 구분 | 만족도 5칸 | 모름(척도 밖) — 이름은 머리글에만 있고 보기 칸은 비어 있다
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...NAMES.map((label, n) => ({ id: `s${n}`, label, width: 80 })),
  { id: 'dk', label: '모름', width: 90 },
];

function scaleRow(id: string, title: string, groupId: string | undefined): TableRow {
  const choice = (suffix: string, extra: Partial<TableCell> = {}): TableCell => ({
    id: `${id}-${suffix}`,
    type: 'choice_opt',
    content: '',
    ...(groupId ? { choiceGroupId: groupId } : {}),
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
  };
}

const groupedRows = [
  scaleRow('r1', '1) 주차/접근성', 'g-sat-r1'),
  scaleRow('r2', '2) 도보통행 편의성', 'g-sat-r2'),
];
const choiceGroups: ChoiceGroup[] = groupedRows.map((row) => ({
  id: `g-sat-${row.id}`,
  groupKey: `sat_${row.id}`,
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
}));

/** 보기 그룹이 있는 표 — 그룹의 보기 모양이 슬라이더를 켠다 */
const grouped = (extra: Partial<Question> = {}): Question =>
  ({
    id: 'q1',
    type: 'radio',
    title: '시설 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSliderInTable: true,
    choiceGroups,
    tableColumns: columns,
    tableRowsData: groupedRows,
    ...extra,
  }) as unknown as Question;

/** 그룹 없는 라디오 표 — 문항 설정(`scaleSlider`)이 슬라이더를 켠다 */
const ungrouped = (extra: Partial<Question> = {}): Question =>
  ({
    id: 'q1',
    type: 'radio',
    title: '전반 만족도',
    required: false,
    order: 0,
    mobileDrilldownOmitLeadingColumns: 1,
    scaleSlider: 'positive-right',
    scaleSliderInTable: true,
    tableColumns: columns,
    tableRowsData: [scaleRow('r1', '올해 만족도', undefined)],
    ...extra,
  }) as unknown as Question;

const draw = (question: Question) =>
  render(<ChoiceTableResponse question={question} value={undefined} onChange={() => {}} />);

const sliders = () => [...document.querySelectorAll<HTMLElement>('[data-face="in-table"]')];
/** 트랙에 보이는 글자(낭독 전용 글자는 뺀다) — 눈금 열 순서, 그다음 척도 밖 열 */
const marksOf = (slider: HTMLElement) =>
  [...slider.querySelectorAll('[data-scale-slider-mark]')]
    .map((mark) => mark.textContent)
    .filter(Boolean);
const headers = () =>
  within(screen.getByRole('grid'))
    .queryAllByRole('columnheader')
    .map((header) => header.textContent);

describe.each([
  ['보기 그룹이 있는 표', grouped, 2],
  ['그룹 없는 라디오 표', ungrouped, 1],
] as const)('%s', (_name, build, trackCount) => {
  it('머리글이 보이면 트랙은 머리에서 온 글자를 다시 적지 않는다', () => {
    draw(build());
    expect(headers()).toEqual(['구분', ...NAMES, '모름']);
    expect(sliders()).toHaveLength(trackCount);
    for (const slider of sliders()) expect(marksOf(slider)).toEqual([]);
  });

  it('열 라벨을 숨기면 머리글이 없고 트랙이 눈금 이름과 척도 밖 보기의 이름을 적는다', () => {
    draw(build({ hideColumnLabels: true }));
    expect(headers()).toEqual([]);
    expect(sliders()).toHaveLength(trackCount);
    for (const slider of sliders()) expect(marksOf(slider)).toEqual([...NAMES, '모름']);
  });

  it('열 라벨을 숨겨도 낭독 이름은 그대로다', () => {
    draw(build({ hideColumnLabels: true }));
    for (const name of [...NAMES, '모름']) {
      expect(within(sliders()[0]!).getByRole('radio', { name })).toBeInTheDocument();
    }
  });
});
