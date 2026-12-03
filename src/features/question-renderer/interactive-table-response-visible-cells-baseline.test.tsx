/**
 * 표 문항 화면이 그리는 칸의 기준선 — 「보이는 칸」 판정으로 화면 계산을 갈아 끼워도 그려지는 것이 그대로인가
 * (스펙 `.scratch/visible-cells/PRD.md` Testing Decisions 「화면 결과 무변경의 증명」, 티켓 04).
 *
 * 숨김 장치 전부(`tests/helpers/hidden-cell-scenarios` 의 `MECHANISMS`) × 숨음/보임, 병합 × 숨김 조합, 세션으로 연 빈 범위
 * (「+」를 누른 뒤) 를 데스크톱 격자와 모바일 표시 방식 전부에서 그려, 그려진 칸(`data-cell-id` — 데스크톱 격자 · 모바일
 * 카드 · 시트가 모두 싣는다)의 순서와 머리글 칸 글자를 스냅샷으로 적는다. 스냅샷은 갈아 끼우기 **전** 화면에서 찍었다 —
 * 이 파일이 빨개지면 화면 결과가 바뀐 것이니 스냅샷을 고치지 말고 원인을 본다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { MOBILE_TABLE_DISPLAY_MODES, type MobileTableDisplayMode } from '@/types/mobile-table-display';
import type { Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import {
  MECHANISMS,
  type Scenario,
  TARGET,
  type ValidatorCase,
  q0,
  whenQ0Is1,
} from '../../../tests/helpers/hidden-cell-scenarios';

const view = vi.hoisted(() => ({ mobile: false }));

vi.mock('@/hooks/use-media-query', () => ({
  useMobileView: () => view.mobile,
  useMediaQuery: () => view.mobile,
}));
vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

beforeAll(() => {
  // 열 단계를 열면 새 열로 가로 스크롤한다 — jsdom 에는 scrollTo 가 없다
  Element.prototype.scrollTo = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  view.mobile = false;
});

const input = (id: string): TableCell => ({ id, type: 'input', content: '' });
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });
const plainCase: ValidatorCase = { name: '글자 입력', target: input(TARGET) };

function tableQuestion(parts: Partial<Question>): Question {
  return { id: 'q1', type: 'table', title: '표', required: false, order: 1, ...parts } as Question;
}

/** 가로 병합 — A 가 c1 · c2 를 덮고 B 는 덮인 입력 칸. c1 이 조건 또는 열 단계로 빠진다 */
function horizontalMerge(hider: 'condition' | 'staged', hidden: boolean): Scenario {
  const columns: TableColumn[] = [
    { id: 'c0', label: '항목' },
    {
      id: 'c1',
      label: '가',
      ...(hider === 'condition' ? { displayCondition: whenQ0Is1 } : hidden ? { revealStep: 2 } : {}),
    },
    { id: 'c2', label: '나' },
  ];
  const rows: TableRow[] = [
    { id: 'r0', label: '앞', cells: [text('r0c0', '앞'), input('r0c1'), input('r0c2')] },
    {
      id: 'rm',
      label: '병합',
      cells: [text('rmc0', '병합'), { ...input('A'), colspan: 2 }, { ...input('B'), isHidden: true }],
    },
  ];
  return {
    question: tableQuestion({ tableColumns: columns, tableRowsData: rows }),
    values: { r0c2: '1' },
    allResponses: hider === 'condition' && !hidden ? { q0: '1' } : {},
  };
}

/** 세로 병합 — rs 의 A 가 아래 rt 의 칸까지 덮는다. rs 가 조건 또는 행 차례로 열기로 빠진다 */
function verticalMerge(hider: 'condition' | 'staged', hidden: boolean): Scenario {
  const columns: TableColumn[] = [
    { id: 'c0', label: '항목' },
    { id: 'c1', label: '값' },
  ];
  const rows: TableRow[] = [
    { id: 'r0', label: '앞', cells: [text('r0c0', '앞'), input('r0c1')] },
    {
      id: 'rs',
      label: '시작',
      cells: [text('rsc0', '시작'), { ...input('A'), rowspan: 2 }],
      ...(hider === 'condition' ? { displayCondition: whenQ0Is1 } : {}),
    },
    { id: 'rt', label: '아래', cells: [text('rtc0', '아래'), { ...input('B'), isHidden: true }] },
  ];
  return {
    question: tableQuestion({
      tableColumns: columns,
      tableRowsData: rows,
      ...(hider === 'staged'
        ? { stagedRowsConfig: { enabled: true, rowIds: ['rs', 'rt'], initialVisibleCount: hidden ? 0 : 2 } }
        : {}),
    }),
    values: { r0c1: '1' },
    allResponses: hider === 'condition' && !hidden ? { q0: '1' } : {},
  };
}

interface Drawn {
  cells: string[];
  /** 응답 컨트롤 수 — `data-cell-id` 를 싣지 않는 카드(행 단위 카드)도 잡히게 */
  controls: number;
  headers: string[];
}

function draw({ question, values, allResponses }: Scenario, mode: MobileTableDisplayMode | null, openSession: boolean): Drawn {
  const { container, unmount } = render(
    <InteractiveTableResponse
      questionId={question.id}
      columns={question.tableColumns}
      rows={question.tableRowsData}
      tableHeaderGrid={question.tableHeaderGrid ?? undefined}
      value={values}
      onChange={() => {}}
      allResponses={{ ...allResponses, [question.id]: values }}
      allQuestions={[q0, question]}
      dynamicRowConfigs={question.dynamicRowConfigs}
      rowRepeatConfig={question.rowRepeatConfig}
      stagedRowsConfig={question.stagedRowsConfig}
      {...(mode ? { mobileTableDisplayMode: mode } : {})}
      enableSticky={false}
    />,
  );
  // 세션으로 연 빈 범위 — 「… 추가」 버튼(행 · 열 차례로 열기, 반복 벌)을 하나씩 누른다
  if (openSession) {
    for (const button of screen.queryAllByRole('button', { name: /추가$/ })) {
      if (!(button as HTMLButtonElement).disabled) fireEvent.click(button);
    }
  }
  // 접힌 동적 그룹을 펼친다 — 고른 동적 행은 펼쳐야 그려진다
  for (const button of screen.queryAllByRole('button', { name: '펼치기' })) fireEvent.click(button);
  const cells: string[] = [];
  for (const el of container.querySelectorAll('[data-cell-id]')) {
    const id = el.getAttribute('data-cell-id')!;
    if (cells.at(-1) !== id) cells.push(id);
  }
  const headers = [...container.querySelectorAll('[role="columnheader"]')].map((el) =>
    (el.textContent ?? '').trim(),
  );
  const controls = container.querySelectorAll(
    'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"]',
  ).length;
  unmount();
  return { cells, controls, headers };
}

const SCENARIOS: [string, (hidden: boolean) => Scenario][] = [
  ...Object.entries(MECHANISMS).map(
    ([name, mechanism]): [string, (hidden: boolean) => Scenario] => [name, (hidden) => mechanism.build(plainCase, hidden)],
  ),
  ['가로 병합 시작 열 — 조건', (hidden) => horizontalMerge('condition', hidden)],
  ['가로 병합 시작 열 — 열 단계', (hidden) => horizontalMerge('staged', hidden)],
  ['세로 병합 시작 행 — 조건', (hidden) => verticalMerge('condition', hidden)],
  ['세로 병합 시작 행 — 행 차례로 열기', (hidden) => verticalMerge('staged', hidden)],
];

const VIEWS: [string, boolean, MobileTableDisplayMode | null][] = [
  ['데스크톱', false, null],
  ...MOBILE_TABLE_DISPLAY_MODES.map((mode): [string, boolean, MobileTableDisplayMode] => [`모바일 ${mode}`, true, mode]),
];

describe.each(SCENARIOS)('%s', (_name, build) => {
  it.each(VIEWS)('%s — 그려진 칸과 머리글', (_viewName, mobile, mode) => {
    view.mobile = mobile;
    expect({
      숨었을때: draw(build(true), mode, false),
      보일때: draw(build(false), mode, false),
      숨은채_추가누른뒤: draw(build(true), mode, true),
    }).toMatchSnapshot();
  });
});
