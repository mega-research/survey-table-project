import { render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChoiceGroup, Question, QuestionConditionGroup, TableColumn, TableRow } from '@/types/survey';

import { InteractiveTableResponse } from './interactive-table-response';

/**
 * 표 문항 모바일 「행 단위 그룹 카드」 — 보기 칸이 없는 행(입력 · 선택형 칸만 있는 행)도 카드로 그린다
 * (2026-12-04 사용자 결정, 대기열 10번 Q2). 그리지 않으면 그 행의 필수 입력이 이 표시 방식에서 고칠 자리 없이
 * 「다음」을 막는다 — 차단 검증은 보이는 칸 판정을 읽고 표시 방식을 모른다. 보기 소스 표의 같은 표시 방식은
 * 이미 그런 행을 카드로 그린다(`choice-table-response` 의 `renderMobileOptionCards`).
 * 답할 칸이 없는 행(글자뿐인 설명 행)은 지금처럼 카드가 되지 않는다.
 */

vi.mock('@/hooks/use-media-query', () => ({
  useMobileView: () => true,
  useMediaQuery: () => true,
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

const columns: TableColumn[] = [
  { id: 'c0', label: '구분', width: 150 },
  { id: 'c1', label: '예', width: 100 },
  { id: 'c2', label: '아니오', width: 100 },
];

const choiceGroups: ChoiceGroup[] = [
  { id: 'g1', groupKey: 'g1', type: 'radio', label: '이용 여부' },
];

const rows: TableRow[] = [
  {
    id: 'r1',
    label: '',
    cells: [
      { id: 'r1-item', type: 'text', content: '온라인 교육' },
      { id: 'r1-yes', type: 'choice_opt', content: '', choiceLabel: '예', choiceGroupId: 'g1' },
      { id: 'r1-no', type: 'choice_opt', content: '', choiceLabel: '아니오', choiceGroupId: 'g1' },
    ],
  },
  {
    id: 'r2',
    label: '',
    cells: [
      { id: 'r2-item', type: 'text', content: '이용 시간' },
      { id: 'r2-hours', type: 'input', content: '', colspan: 2, required: true },
      { id: 'r2-covered', type: 'text', content: '', isHidden: true },
    ],
  },
  {
    id: 'r3',
    label: '',
    cells: [
      { id: 'r3-item', type: 'text', content: '참고 설명' },
      { id: 'r3-a', type: 'text', content: '', colspan: 2 },
      { id: 'r3-covered', type: 'text', content: '', isHidden: true },
    ],
  },
];

const host = () => (
  <InteractiveTableResponse
    questionId="q1"
    columns={columns}
    rows={rows}
    choiceGroups={choiceGroups}
    mobileTableDisplayMode="row-group-cards"
    value={{}}
    onChange={() => {}}
  />
);

describe('행 단위 그룹 카드 — 보기 칸 없는 행', () => {
  it('보기 칸이 있는 행은 지금처럼 카드로 그린다', () => {
    render(host());
    expect(screen.getByTestId('row-card-r1')).toBeInTheDocument();
  });

  it('입력 칸만 있는 행도 카드로 그려 그 칸을 채울 수 있다', () => {
    render(host());
    const card = screen.getByTestId('row-card-r2');
    expect(within(card).getByText('이용 시간')).toBeInTheDocument();
    expect(within(card).getByRole('textbox')).toBeInTheDocument();
    // 「위치로 이동」이 오류 칸을 찾는 표식
    expect(card.querySelector('[data-cell-id="r2-hours"]')).not.toBeNull();
  });

  it('답할 칸이 없는 글자뿐인 행은 카드가 되지 않는다', () => {
    render(host());
    expect(screen.queryByTestId('row-card-r3')).toBeNull();
  });
});

describe('행 단위 그룹 카드 — 고른 동적 행과 소계 행 (Codex 6차 high)', () => {
  const whenQ0Is1 = {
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
  const dynRows: TableRow[] = [
    rows[0]!,
    {
      id: 'd1',
      label: '',
      dynamicGroupId: 'dg',
      displayCondition: whenQ0Is1,
      cells: [
        { id: 'd1-item', type: 'text', content: '동적 항목' },
        { id: 'd1-hours', type: 'input', content: '', colspan: 2, required: true },
        { id: 'd1-covered', type: 'text', content: '', isHidden: true },
      ],
    },
    {
      id: 'd2',
      label: '',
      dynamicGroupId: 'dg',
      cells: [
        { id: 'd2-item', type: 'text', content: '고르지 않은 항목' },
        { id: 'd2-yes', type: 'choice_opt', content: '', choiceLabel: '예', choiceGroupId: 'g1' },
        { id: 'd2-no', type: 'choice_opt', content: '', choiceLabel: '아니오', choiceGroupId: 'g1' },
      ],
    },
    {
      id: 'sub',
      label: '',
      showWhenDynamicGroupId: 'dg',
      cells: [
        { id: 'sub-item', type: 'text', content: '소계' },
        { id: 'sub-val', type: 'input', content: '', colspan: 2, required: true },
        { id: 'sub-covered', type: 'text', content: '', isHidden: true },
      ],
    },
  ];
  const dynHost = (allResponses: Record<string, unknown>) => (
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={dynRows}
      choiceGroups={choiceGroups}
      dynamicRowConfigs={[{ groupId: 'dg', enabled: true }]}
      mobileTableDisplayMode="row-group-cards"
      value={{ __selectedRowIds: ['d1'] }}
      onChange={() => {}}
      allResponses={allResponses}
      allQuestions={[q0]}
    />
  );

  it('고른 동적 행과 그 소계 행이 카드로 그려져 필수 입력을 채울 수 있다', () => {
    render(dynHost({ q0: '1' }));
    expect(within(screen.getByTestId('row-card-d1')).getByRole('textbox')).toBeInTheDocument();
    expect(within(screen.getByTestId('row-card-sub')).getByRole('textbox')).toBeInTheDocument();
    expect(screen.queryByTestId('row-card-d2')).toBeNull();
  });

  it('고른 행이 행 조건으로 숨으면 그 행과 소계 행 카드가 함께 사라진다', () => {
    render(dynHost({}));
    expect(screen.queryByTestId('row-card-d1')).toBeNull();
    expect(screen.queryByTestId('row-card-sub')).toBeNull();
    expect(screen.getByTestId('row-card-r1')).toBeInTheDocument();
  });
});
