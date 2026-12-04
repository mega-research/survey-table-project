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

import {
  MECHANISMS,
  type Scenario,
  TARGET,
  type ValidatorCase,
  horizontalMerge,
  q0,
  verticalMerge,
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

const plainCase: ValidatorCase = { name: '글자 입력', target: { id: TARGET, type: 'input', content: '' } };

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
