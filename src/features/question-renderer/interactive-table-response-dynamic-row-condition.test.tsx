/**
 * 표 문항 격자 — 행 표시 조건이 거짓이 된 **펼친 동적 행**.
 *
 * 응답자가 고른 동적 행은 본문이 아니라 선택 줄 아래 펼친 자리에 그려진다. 그 행에 행 표시 조건이 있고 같은
 * 페이지의 앞 답이 바뀌어 조건이 거짓이 되면, 저장 경계(`resolveTableCellVisibility`)와 차단 검증
 * (`collectVisibleTableCells`)은 그 행을 숨은 것으로 본다 — 화면이 계속 그리면 응답자가 거기에 적은 답이
 * 완료 때 말없이 지워진다. 격자가 펼쳐 그리는 행은 행 표시 조건을 거친 것이어야 한다.
 *
 * 화면이 그리는 칸 id 와 저장 경계의 보이는 칸 id 를 직접 대조하는 것은
 * `survey-response/lib/hidden-cell-grid-parity.test.tsx` 가 한다(렌더러는 응답 feature 를 import 할 수 없다).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import type {
  ChoiceGroup,
  Question,
  QuestionConditionGroup,
  TableCell,
  TableColumn,
  TableRow,
} from '@/types/survey';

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

const whenQ0Is1: QuestionConditionGroup = {
  logicType: 'AND',
  conditions: [
    { id: 'q0-is-1', conditionType: 'value-match', sourceQuestionId: 'q0', requiredValues: ['1'] },
  ],
} as QuestionConditionGroup;
const q0 = {
  id: 'q0',
  type: 'radio',
  title: '조건 문항',
  required: false,
  order: 0,
  options: [{ id: 'o1', label: '예', value: '1' }],
} as Question;

const grid = () => screen.getByRole('grid');
const gridCell = (cellId: string) => grid().querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`);
const expand = () => fireEvent.click(screen.getByRole('button', { name: '펼치기' }));

type HostProps = React.ComponentProps<typeof InteractiveTableResponse>;

describe('보통 격자 — 슬라이더 설정이 없는 표', () => {
  const columns: TableColumn[] = [
    { id: 'c0', label: '항목', width: 150 },
    { id: 'c1', label: '값', width: 200 },
  ];
  const row = (id: string, more: Partial<TableRow> = {}): TableRow => ({
    id,
    label: id,
    cells: [
      { id: `${id}-item`, type: 'text', content: id },
      { id: `${id}-val`, type: 'input', content: '' },
    ],
    ...more,
  });
  const rows: TableRow[] = [
    row('r0'),
    // 고른 동적 행 둘 — 하나는 행 표시 조건이 있다
    row('d1', { dynamicGroupId: 'g' }),
    row('d2', { dynamicGroupId: 'g', displayCondition: whenQ0Is1 }),
  ];
  const host = (allResponses: Record<string, unknown>, more: Partial<HostProps> = {}) => (
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={rows}
      dynamicRowConfigs={[{ groupId: 'g', enabled: true }]}
      value={{ __selectedRowIds: ['d1', 'd2'] }}
      onChange={() => {}}
      allResponses={allResponses}
      allQuestions={[q0]}
      enableSticky={false}
      {...more}
    />
  );

  it('조건이 참이면 펼친 자리에 고른 동적 행이 모두 그려진다', () => {
    render(host({ q0: '1' }));
    expand();
    expect(gridCell('d1-val')).not.toBeNull();
    expect(gridCell('d2-val')).not.toBeNull();
  });

  it('조건이 거짓인 동적 행은 펼친 자리에 그려지지 않는다 — 조건 없는 행은 그대로다', () => {
    render(host({}));
    expand();
    expect(gridCell('d1-val')).not.toBeNull();
    expect(gridCell('d2-val')).toBeNull();
    expect(gridCell('d2-item')).toBeNull();
  });

  it('펼친 뒤 앞 답이 바뀌어 조건이 거짓이 되면 그 행이 사라지고 남은 행의 줄이 당겨진다', () => {
    const view = render(host({ q0: '1' }));
    expand();
    const before = gridCell('d2-val')!.style.gridRow;
    expect(before).not.toBe('');
    view.rerender(host({}));
    expect(gridCell('d2-val')).toBeNull();
    expect(gridCell('d1-val')).not.toBeNull();
    view.rerender(host({ q0: '1' }));
    expect(gridCell('d2-val')!.style.gridRow).toBe(before);
  });

  it('표시 조건을 무시하는 화면(빌더 편집 미리보기)은 조건과 무관하게 그린다', () => {
    render(host({}, { ignoreDisplayConditions: true }));
    expand();
    expect(gridCell('d2-val')).not.toBeNull();
  });
});

describe('소계 행 — 고른 동적 행이 전부 행 조건으로 숨은 그룹 (12/04 사용자 결정: 화면에서도 숨긴다)', () => {
  const columns: TableColumn[] = [
    { id: 'c0', label: '항목', width: 150 },
    { id: 'c1', label: '값', width: 200 },
  ];
  const row = (id: string, more: Partial<TableRow> = {}): TableRow => ({
    id,
    label: id,
    cells: [
      { id: `${id}-item`, type: 'text', content: id },
      { id: `${id}-val`, type: 'input', content: '' },
    ],
    ...more,
  });
  const rows: TableRow[] = [
    row('r0'),
    row('d1', { dynamicGroupId: 'g', displayCondition: whenQ0Is1 }),
    row('d2', { dynamicGroupId: 'g' }),
    row('sub', { showWhenDynamicGroupId: 'g' }),
  ];
  const host = (allResponses: Record<string, unknown>, selected: string[]) => (
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={rows}
      dynamicRowConfigs={[{ groupId: 'g', enabled: true }]}
      value={{ __selectedRowIds: selected }}
      onChange={() => {}}
      allResponses={allResponses}
      allQuestions={[q0]}
      enableSticky={false}
    />
  );

  it('고른 행이 보이면 소계 행이 펼친 자리에 그려진다', () => {
    render(host({ q0: '1' }, ['d1']));
    expand();
    expect(gridCell('sub-val')).not.toBeNull();
  });

  it('고른 행이 전부 행 조건으로 숨으면 소계 행도 그리지 않는다 — 저장 경계가 그 값을 지우는 행이다', () => {
    render(host({}, ['d1']));
    expand();
    expect(gridCell('d1-val')).toBeNull();
    expect(gridCell('sub-val')).toBeNull();
    expect(gridCell('sub-item')).toBeNull();
  });

  it('조건 없는 고른 행이 하나라도 있으면 소계 행은 그대로 그려진다', () => {
    render(host({}, ['d1', 'd2']));
    expand();
    expect(gridCell('d2-val')).not.toBeNull();
    expect(gridCell('sub-val')).not.toBeNull();
  });
});

describe('표 안 슬라이더를 켠 표 — 펼친 동적 행의 트랙', () => {
  const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
  const columns: TableColumn[] = [
    { id: 'item', label: '구분', width: 190 },
    ...NAMES.map((label, n) => ({ id: `s${n}`, label, width: 80 })),
  ];
  const scaleRow = (id: string, more: Partial<TableRow> = {}): TableRow => ({
    id,
    label: id,
    cells: [
      { id: `${id}-item`, type: 'text', content: id },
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
  const rows: TableRow[] = [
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
  const host = (allResponses: Record<string, unknown>) => (
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={rows}
      choiceGroups={choiceGroups}
      scaleSliderInTable
      dynamicRowConfigs={[{ groupId: 'g', enabled: true }]}
      value={{ __selectedRowIds: ['d1', 'd2'] }}
      onChange={() => {}}
      allResponses={allResponses}
      allQuestions={[q0]}
    />
  );
  const mergedRowIds = () =>
    [...grid().querySelectorAll<HTMLElement>('[data-scale-slider-merged-cell]')].map(
      (cell) => cell.dataset['rowId'],
    );

  it('조건이 참이면 펼친 행마다 트랙이 선다', () => {
    render(host({ q0: '1' }));
    expand();
    expect(mergedRowIds()).toEqual(['d1', 'd2']);
  });

  it('조건이 거짓이 된 행에는 트랙이 서지 않는다 — 저장 때 지워질 답을 고를 수 없다', () => {
    const view = render(host({ q0: '1' }));
    expand();
    view.rerender(host({}));
    expect(mergedRowIds()).toEqual(['d1']);
    expect(screen.queryByTestId('scale-slider-g-sat-d2')).toBeNull();
  });
});
