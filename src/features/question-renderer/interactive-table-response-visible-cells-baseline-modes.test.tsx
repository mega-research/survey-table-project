/**
 * 표 문항 화면 기준선의 둘째 묶음 — 옆 파일(`…-visible-cells-baseline.test.tsx`)이 첫 화면만 적어 들어가지 못한 곳.
 *
 * - 드릴다운 계열은 목록 카드를 눌러야 상세(입력칸)가 그려진다 — 모바일 표시 방식마다 화면의 버튼을 두 단계까지
 *   하나씩 눌러 들어가(매번 새로 그린다) 그 자리에서 그려진 칸 · 컨트롤 수를 적는다.
 * - 보기 그룹 정의가 있어야 들어가는 분기(행 단위 그룹 카드 · 그룹 섹션)는 대상 칸과 도우미 칸을 한 보기 그룹의
 *   보기 칸으로 둔 표로 그린다.
 *
 * 스냅샷은 보이는 칸 티켓 04 의 갈아 끼우기 **전** 코드(68810d350 의 렌더러)에서 찍었다(Codex 4차 medium) — 빨개지면
 * 화면 결과가 바뀐 것이니 스냅샷을 고치지 말고 원인을 본다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { MOBILE_TABLE_DISPLAY_MODES, type MobileTableDisplayMode } from '@/types/mobile-table-display';
import type { ChoiceGroup, TableCell } from '@/types/survey';

import {
  HELPER,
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
  Element.prototype.scrollTo = () => {};
  Element.prototype.scrollIntoView = () => {};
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

const choiceCell = (id: string, label: string): TableCell => ({
  id,
  type: 'choice_opt',
  content: '',
  choiceLabel: label,
  choiceGroupId: 'g',
});
const choiceCase: ValidatorCase = {
  name: '보기 그룹',
  target: choiceCell(TARGET, '대상 보기'),
  helper: choiceCell(HELPER, '도우미 보기'),
  helperValue: '',
};
const choiceGroups: ChoiceGroup[] = [{ id: 'g', groupKey: 'g', type: 'radio', label: '고르기' }];

/** 누르지 않는 버튼 — 세션 범위(옆 파일이 본다) · 접기 · 설명 · 뒤로 */
const SKIP = /추가$|삭제|펼치기|접기|설명|이전|뒤로|목록|처음/;

function renderTable({ question, values, allResponses }: Scenario, mode: MobileTableDisplayMode | null) {
  return render(
    <InteractiveTableResponse
      questionId={question.id}
      columns={question.tableColumns}
      rows={question.tableRowsData}
      tableHeaderGrid={question.tableHeaderGrid ?? undefined}
      choiceGroups={question.choiceGroups}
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
}

function pressable(): string[] {
  return screen
    .queryAllByRole('button')
    .filter((button) => !(button as HTMLButtonElement).disabled)
    .map((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim())
    .filter((name) => name !== '' && !SKIP.test(name));
}

function snapshotOf(container: HTMLElement) {
  const cells: string[] = [];
  for (const el of container.querySelectorAll('[data-cell-id]')) {
    const id = el.getAttribute('data-cell-id')!;
    if (cells.at(-1) !== id) cells.push(id);
  }
  const controls = [
    ...container.querySelectorAll(
      'input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radio"], [role="checkbox"]',
    ),
  ];
  // 보기 컨트롤은 이름까지 DOM 순서대로 — data-cell-id 를 싣지 않는 카드에서도 어느 보기가 남았는지 보이게
  const choiceNames = controls
    .filter((el) => /radio|checkbox/.test(el.getAttribute('type') ?? el.getAttribute('role') ?? ''))
    .map((el) => controlName(el));
  const groupSections = [...container.querySelectorAll('[data-testid^="choice-group-section"]')].length;
  return `${cells.join(',')} | ${controls.length} | ${choiceNames.join(',')} | 그룹 섹션 ${groupSections}`;
}

function controlName(el: Element): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return aria;
  const id = el.getAttribute('id');
  const label = id ? el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
  return (label ?? el.closest('label'))?.textContent?.trim() || '(이름 없음)';
}

function clickByName(name: string): void {
  const button = screen
    .queryAllByRole('button')
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
  if (button) fireEvent.click(button);
}

/** 첫 화면과, 버튼을 두 단계까지 하나씩 눌러 들어간 화면마다 그려진 칸 */
function explore(
  scenario: Scenario,
  mode: MobileTableDisplayMode | null,
  openSession = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  // 세션으로 연 빈 범위 — 같은 마운트에서 「… 추가」를 먼저 누르고 들어간다
  const renderOpened = () => {
    const result = renderTable(scenario, mode);
    if (openSession) {
      for (const button of screen.queryAllByRole('button', { name: /추가$/ })) {
        if (!(button as HTMLButtonElement).disabled) fireEvent.click(button);
      }
    }
    return result;
  };
  const first = renderOpened();
  out['(첫 화면)'] = snapshotOf(first.container);
  const level1 = [...new Set(pressable())];
  first.unmount();
  for (const a of level1) {
    const r1 = renderOpened();
    clickByName(a);
    out[a] = snapshotOf(r1.container);
    const level2 = [...new Set(pressable())].filter((name) => !level1.includes(name));
    r1.unmount();
    for (const b of level2) {
      const r2 = renderOpened();
      clickByName(a);
      clickByName(b);
      out[`${a} > ${b}`] = snapshotOf(r2.container);
      r2.unmount();
    }
  }
  return out;
}

const MOBILE_VIEWS = MOBILE_TABLE_DISPLAY_MODES.map((mode): [string, MobileTableDisplayMode] => [mode, mode]);

describe('드릴다운 · 카드 안까지 — 글자 입력 대상', () => {
  describe.each(Object.entries(MECHANISMS))('%s', (_name, mechanism) => {
    it.each(MOBILE_VIEWS)('모바일 %s', (_viewName, mode) => {
      view.mobile = true;
      expect({
        숨었을때: explore(mechanism.build(plainCase, true), mode),
        보일때: explore(mechanism.build(plainCase, false), mode),
      }).toMatchSnapshot();
    });
  });
});

describe('병합 조합 — 드릴다운 · 카드 안까지, 「+」를 누른 뒤 포함', () => {
  describe.each([
    ['가로 병합 시작 열 — 조건', (hidden: boolean) => horizontalMerge('condition', hidden)],
    ['가로 병합 시작 열 — 열 단계', (hidden: boolean) => horizontalMerge('staged', hidden)],
    ['세로 병합 시작 행 — 조건', (hidden: boolean) => verticalMerge('condition', hidden)],
    ['세로 병합 시작 행 — 행 차례로 열기', (hidden: boolean) => verticalMerge('staged', hidden)],
  ] as const)('%s', (_name, build) => {
    it.each(MOBILE_VIEWS)('모바일 %s', (_viewName, mode) => {
      view.mobile = true;
      expect({
        숨었을때: explore(build(true), mode),
        보일때: explore(build(false), mode),
        숨은채_추가누른뒤: explore(build(true), mode, true),
      }).toMatchSnapshot();
    });
  });
});

describe('세션으로 연 빈 범위 — 드릴다운 · 카드 안까지', () => {
  describe.each([['staged-rows'], ['staged-columns'], ['unopened-repeat-bundles']] as const)('%s', (key) => {
    it.each(MOBILE_VIEWS)('모바일 %s', (_viewName, mode) => {
      view.mobile = true;
      expect(explore(MECHANISMS[key].build(plainCase, true), mode, true)).toMatchSnapshot();
    });
  });
});

describe('보기 그룹 표 — 그룹 카드 분기', () => {
  describe.each(Object.entries(MECHANISMS))('%s', (_name, mechanism) => {
    const build = (hidden: boolean): Scenario => {
      const scenario = mechanism.build(choiceCase, hidden);
      return { ...scenario, question: { ...scenario.question, choiceGroups } };
    };
    it.each([['데스크톱', null] as [string, MobileTableDisplayMode | null], ...MOBILE_VIEWS])(
      '%s',
      (_viewName, mode) => {
        view.mobile = mode !== null;
        expect({ 숨었을때: explore(build(true), mode), 보일때: explore(build(false), mode) }).toMatchSnapshot();
      },
    );
  });
});
