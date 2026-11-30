/**
 * 격자가 **실제로 그리는 칸**과 저장 쪽의 「보이는 칸」이 같은 집합인가.
 *
 * 옆 파일 `hidden-cell-screen-parity.test.tsx` 는 화면이 공급하는 집합(`visibleCellIds`)을 대조한다. 여기서는
 * 데스크톱 격자의 DOM 을 본다 — 그려진 칸에는 답을 적을 수 있고, 저장 쪽이 그 칸을 숨은 것으로 보면 적은 답이
 * 완료 때 말없이 지워진다(차단 검증 `collectVisibleTableCells` · 저장 경계 strip `resolveTableCellVisibility`).
 * 2026-11-30 에 실제로 갈려 있었다: 선택 줄 아래 펼친 동적 행이 행 표시 조건을 보지 않고 그려졌다.
 *
 * 응답자가 고른 동적 행은 그룹을 펼쳐야 격자에 그려지므로, 그리고 나서 접힌 그룹을 전부 펼친 뒤 견준다.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import { resolveTableCellVisibility } from '@/lib/survey/table-cell-visibility';
import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

import { collectVisibleTableCells } from './numeric-validation';
import {
  MECHANISMS,
  type Scenario,
  type ValidatorCase,
  TARGET,
  q0,
  whenQ0Is1,
} from '../../../../tests/helpers/hidden-cell-scenarios';

vi.mock('@/hooks/use-media-query', () => ({
  useMobileView: () => false,
  useMediaQuery: () => false,
}));
vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

/** 응답 페이지(question-input 의 table 분기)가 넘기는 것과 같은 props 로 그리고, 접힌 동적 그룹을 전부 펼친다 */
function drawGrid({ question, values, allResponses }: Scenario): HTMLElement {
  render(
    <InteractiveTableResponse
      questionId={question.id}
      columns={question.tableColumns}
      rows={question.tableRowsData}
      choiceGroups={question.choiceGroups}
      scaleSliderInTable={question.scaleSliderInTable}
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
  for (const button of screen.queryAllByRole('button', { name: '펼치기' })) fireEvent.click(button);
  return screen.getByRole('grid');
}

/**
 * 격자에 그려진 칸 id — 원본 칸은 제 요소(`data-cell-id`)로, 표 안 트랙으로 합쳐진 보기 칸은 그 트랙의
 * 라디오(입력 id 가 `…-<칸 id>-slider`)로 화면에 있다.
 */
function drawnCellIds(scenario: Scenario): string[] {
  const grid = drawGrid(scenario);
  const authored = (scenario.question.tableRowsData ?? []).flatMap((row) => row.cells);
  return authored
    .filter(
      (cell) =>
        grid.querySelector(`[data-cell-id="${cell.id}"]`) !== null ||
        grid.querySelector(`input[type="radio"][id$="-${cell.id}-slider"]`) !== null,
    )
    .map((cell) => cell.id)
    .sort();
}

const ctxOf = ({ question, values, allResponses }: Scenario) => ({
  allResponses: { ...allResponses, [question.id]: values },
  allQuestions: [q0, question],
});

function validationVisibleIds(scenario: Scenario): string[] {
  return collectVisibleTableCells(scenario.question, scenario.values, ctxOf(scenario))
    .map((cell) => cell.id)
    .sort();
}

/** 저장 경계 strip 이 보이는 것으로 보는 칸 — 숨김이 생길 수 없는 표는 판정이 없다(null) */
function stripVisibleIds(scenario: Scenario): string[] | null {
  const ctx = ctxOf(scenario);
  const visibility = resolveTableCellVisibility(
    scenario.question,
    ctx.allResponses,
    ctx.allQuestions,
  );
  return visibility ? [...visibility.visibleCellIds].sort() : null;
}

const input = (id: string): TableCell => ({ id, type: 'input', content: '' });
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });

const plainCase: ValidatorCase = { name: '글자 입력', target: input(TARGET) };

describe('숨기는 장치마다 — 격자가 그리는 칸과 차단 검증의 보이는 칸', () => {
  describe.each(Object.entries(MECHANISMS))('%s', (_name, mechanism) => {
    it.each([
      ['숨었을 때', true],
      ['보일 때', false],
    ] as const)('%s 같은 칸이다', (_state, hidden) => {
      const scenario = mechanism.build(plainCase, hidden);
      const validation = validationVisibleIds(scenario);
      // 시나리오가 실제로 대상 칸을 숨기고 보이는지 — 빈 대조로 통과하지 않게
      expect(validation.includes(TARGET)).toBe(!hidden);
      expect(drawnCellIds(scenario)).toEqual(validation);
    });
  });
});

describe('응답자가 고른 동적 행에 행 표시 조건이 있을 때', () => {
  const columns: TableColumn[] = [
    { id: 'c0', label: '항목' },
    { id: 'c1', label: '값' },
  ];
  const row = (id: string, more: Partial<TableRow> = {}): TableRow => ({
    id,
    label: id,
    cells: [text(`${id}-item`, id), input(`${id}-val`)],
    ...more,
  });
  /** 고른 동적 행 둘(하나는 조건부) + 늘 보이는 행 */
  const build = (conditionMet: boolean): Scenario => ({
    question: {
      id: 'q1',
      type: 'table',
      title: '표',
      required: false,
      order: 1,
      tableColumns: columns,
      tableRowsData: [
        row('r0'),
        row('d1', { dynamicGroupId: 'g' }),
        row('d2', { dynamicGroupId: 'g', displayCondition: whenQ0Is1 }),
      ],
      dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
    } as Question,
    values: { __selectedRowIds: ['d1', 'd2'] },
    allResponses: conditionMet ? { q0: '1' } : {},
  });

  it.each([
    ['조건이 거짓', false],
    ['조건이 참', true],
  ] as const)('%s — 격자 · 차단 검증 · 저장 경계 strip 이 같은 칸을 본다', (_name, conditionMet) => {
    const scenario = build(conditionMet);
    const validation = validationVisibleIds(scenario);
    expect(validation.includes('d2-val')).toBe(conditionMet);
    expect(validation).toContain('d1-val');
    expect(stripVisibleIds(scenario)).toEqual(validation);
    expect(drawnCellIds(scenario)).toEqual(validation);
  });
});

describe('표 안 슬라이더를 켠 표 — 펼친 동적 행의 트랙', () => {
  const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
  const columns: TableColumn[] = [
    { id: 'item', label: '구분' },
    ...NAMES.map((label, n) => ({ id: `s${n}`, label })),
  ];
  const scaleRow = (id: string, more: Partial<TableRow> = {}): TableRow => ({
    id,
    label: id,
    cells: [
      text(`${id}-item`, id),
      ...NAMES.map(
        (name, n): TableCell => ({
          id: `${id}-sat${n}`,
          type: 'choice_opt',
          content: '',
          choiceLabel: name,
          choiceGroupId: `g-sat-${id}`,
        }),
      ),
    ],
    ...more,
  });
  const rows = [
    scaleRow('d1', { dynamicGroupId: 'g' }),
    scaleRow('d2', { dynamicGroupId: 'g', displayCondition: whenQ0Is1 }),
  ];
  const choiceGroups: ChoiceGroup[] = rows.map((r) => ({
    id: `g-sat-${r.id}`,
    groupKey: `sat_${r.id}`,
    type: 'radio',
    label: '만족도',
    scaleSlider: 'positive-right',
  }));
  const build = (conditionMet: boolean): Scenario => ({
    question: {
      id: 'q1',
      type: 'table',
      title: '표',
      required: false,
      order: 1,
      tableColumns: columns,
      tableRowsData: rows,
      choiceGroups,
      scaleSliderInTable: true,
      dynamicRowConfigs: [{ groupId: 'g', enabled: true }],
    } as Question,
    values: { __selectedRowIds: ['d1', 'd2'] },
    allResponses: conditionMet ? { q0: '1' } : {},
  });

  it.each([
    ['조건이 거짓', false],
    ['조건이 참', true],
  ] as const)(
    '%s — 트랙으로 고를 수 있는 보기 칸이 저장 경계의 보이는 칸과 같다',
    (_name, conditionMet) => {
      const scenario = build(conditionMet);
      const validation = validationVisibleIds(scenario);
      expect(validation.includes('d2-sat0')).toBe(conditionMet);
      expect(stripVisibleIds(scenario)).toEqual(validation);
      const drawn = drawnCellIds(scenario);
      expect(drawn).toEqual(validation);
      // 트랙이 실제로 선 표인지 — 원본 칸만으로 통과하지 않게
      expect(
        screen.getByRole('grid').querySelectorAll('[data-scale-slider-merged-cell]'),
      ).toHaveLength(conditionMet ? 2 : 1);
    },
  );
});
