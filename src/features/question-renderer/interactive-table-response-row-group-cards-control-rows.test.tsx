import { render, screen, within } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { ChoiceGroup, TableColumn, TableRow } from '@/types/survey';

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
  });

  it('답할 칸이 없는 글자뿐인 행은 카드가 되지 않는다', () => {
    render(host());
    expect(screen.queryByTestId('row-card-r3')).toBeNull();
  });
});
