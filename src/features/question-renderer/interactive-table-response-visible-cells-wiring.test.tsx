/**
 * 표 문항 화면이 공급하는 「보이는 칸」(`GatingTableCellsProvider` 의 `visibleCellIds` — 중복 불가 묶음의 구성원과
 * 따라 선택이 건너뛸 칸)이 판정(`lib/survey/visible-cells`)에서 오고, 세션으로 연 빈 범위만 더해지는가 — 배선 확인.
 *
 * 장치마다의 「무엇이 보이는가」는 판정 표(`visible-cells.test.ts`)가, 화면이 그리는 칸은 기준선
 * (`interactive-table-response-visible-cells-baseline.test.tsx`)이 지킨다. 여기서는 화면이 판정을 읽는지만 본다 —
 * 예전에는 화면이 따로 계산해 장치 × 기기마다 검증과 대조했다(2026-11-12 데스크톱 동적 행에서 실제로 갈렸다).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { resolveVisibleCells } from '@/lib/survey/visible-cells';

import {
  HELPER,
  MECHANISMS,
  type Scenario,
  TARGET,
  type ValidatorCase,
  q0,
  select,
} from '../../../tests/helpers/hidden-cell-scenarios';

const view = vi.hoisted(() => ({ mobile: false }));
const captured = vi.hoisted(() => ({ visibleCellIds: undefined as ReadonlySet<string> | null | undefined }));

vi.mock('@/hooks/use-media-query', () => ({
  useMobileView: () => view.mobile,
  useMediaQuery: () => view.mobile,
}));
vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));
// 화면이 공급하는 집합을 그대로 받아 적는다 — 공급자 본체는 원본 그대로 그린다.
vi.mock('@/features/question-renderer/cells/gating-table-cells-context', async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import('@/features/question-renderer/cells/gating-table-cells-context')
    >();
  return {
    ...original,
    GatingTableCellsProvider: (props: Parameters<typeof original.GatingTableCellsProvider>[0]) => {
      captured.visibleCellIds = props.visibleCellIds;
      return original.GatingTableCellsProvider(props);
    },
  };
});

beforeAll(() => {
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
  captured.visibleCellIds = undefined;
});

// 화면은 중복 불가 묶음(또는 따라 선택)이 있는 표에서만 집합을 만든다 — 대상 칸과 도우미 칸을 한 묶음에 둔다.
const distinctPair: ValidatorCase = {
  name: '중복 불가 묶음',
  target: select(TARGET, 'd'),
  helper: select(HELPER, 'd'),
  helperValue: 'a',
};

function drawScreen({ question, values, allResponses }: Scenario): void {
  render(
    <InteractiveTableResponse
      questionId={question.id}
      columns={question.tableColumns}
      rows={question.tableRowsData}
      value={values}
      onChange={() => {}}
      allResponses={{ ...allResponses, [question.id]: values }}
      allQuestions={[q0, question]}
      dynamicRowConfigs={question.dynamicRowConfigs}
      rowRepeatConfig={question.rowRepeatConfig}
      stagedRowsConfig={question.stagedRowsConfig}
      enableSticky={false}
    />,
  );
}

function screenVisibleIds(): string[] {
  expect(
    captured.visibleCellIds,
    '화면이 보이는 칸 집합을 공급하지 않았다 — 시나리오에 중복 불가 묶음이 빠졌거나 공급 자리가 바뀌었다',
  ).toBeInstanceOf(Set);
  return [...(captured.visibleCellIds as ReadonlySet<string>)].sort();
}

/** 차단 판정이 읽는 것과 같은 호출 — 화면 상태 없이 */
function verdictVisibleIds({ question, values, allResponses }: Scenario): string[] {
  return [
    ...resolveVisibleCells({
      question,
      response: values,
      allResponses: { ...allResponses, [question.id]: values },
      allQuestions: [q0, question],
    })!.visibleCellIds,
  ].sort();
}

describe('화면이 공급하는 보이는 칸은 판정의 보이는 칸이다', () => {
  describe.each([
    ['데스크톱', false],
    ['모바일', true],
  ] as const)('%s', (_viewName, mobile) => {
    it.each([
      ['숨었을 때', true],
      ['보일 때', false],
    ] as const)('장치 전부 — %s', (_state, hidden) => {
      view.mobile = mobile;
      for (const mechanism of Object.values(MECHANISMS)) {
        const scenario = mechanism.build(distinctPair, hidden);
        drawScreen(scenario);
        const verdict = verdictVisibleIds(scenario);
        // 시나리오가 실제로 대상 칸을 숨기고 보이는지 — 빈 대조로 통과하지 않게
        expect(verdict.includes(TARGET)).toBe(!hidden);
        expect(screenVisibleIds()).toEqual(verdict);
        document.body.innerHTML = '';
      }
    });
  });
});

describe('세션으로 연 빈 범위만 더해진다', () => {
  it.each([['staged-rows'], ['staged-columns'], ['unopened-repeat-bundles']] as const)(
    '%s — 「+」로 연 칸이 판정의 보이는 칸 위에 더해진다',
    (key) => {
      const scenario = MECHANISMS[key].build(distinctPair, true);
      drawScreen(scenario);
      const verdict = verdictVisibleIds(scenario);
      expect(screenVisibleIds()).toEqual(verdict);

      fireEvent.click(screen.getByRole('button', { name: /추가$/ }));

      const opened = screenVisibleIds();
      // 넓히는 쪽만 — 판정의 칸은 그대로 있고, 연 범위의 칸(대상 칸 포함)만 늘었다
      expect(opened).toEqual(expect.arrayContaining(verdict));
      expect(opened).toContain(TARGET);
      // 판정은 화면 상태를 모른다 — 값이 없으니 차단 판정의 보이는 칸은 그대로다
      expect(verdictVisibleIds(scenario)).toEqual(verdict);
    },
  );
});
