/**
 * 행별 원본 · 행별 척도 시트 — 행 차례로 열기 묶음의 마지막 행에서 아래 일반 행까지 세로 병합된 입력칸은 한 번만
 * 그려진다. 버튼 줄이 묶음 바로 아래에 서므로 그 병합은 버튼 경계에서 잘려(아래 조각은 빈 글자 칸) 그려진다 —
 * 잘리기 전 행 목록을 시트에 넘기면 아래 행 조각이 덮인 칸을 원래 입력칸으로 되살려 같은 응답 키의 입력칸이 둘이
 * 된다(Codex 4차 high — 보이는 칸 티켓 04 의 회귀).
 */
import { render } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import type { TableCell, TableColumn, TableRow } from '@/types/survey';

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

const input = (id: string, more: Partial<TableCell> = {}): TableCell => ({ id, type: 'input', content: '', ...more });
const text = (id: string, content: string): TableCell => ({ id, type: 'text', content });

const columns: TableColumn[] = [
  { id: 'c0', label: '항목' },
  { id: 'c1', label: '값' },
  { id: 'c2', label: '비고' },
];
const rows: TableRow[] = [
  { id: 'ra', label: '가', cells: [text('ra0', '가'), input('ra1'), input('ra2')] },
  { id: 'rb', label: '나', cells: [text('rb0', '나'), input('rb1'), input('M', { rowspan: 2 })] },
  { id: 'rc', label: '다', cells: [text('rc0', '다'), input('rc1'), input('rc2', { isHidden: true })] },
];

describe.each([['row-wise-original'], ['row-wise-scale']] as const)('%s', (mode) => {
  it('묶음 밖까지 세로 병합된 입력칸이 한 번만 그려진다', () => {
    const { container } = render(
      <InteractiveTableResponse
        questionId="q1"
        columns={columns}
        rows={rows}
        value={{}}
        onChange={() => {}}
        stagedRowsConfig={{ enabled: true, rowIds: ['ra', 'rb'], initialVisibleCount: 2 }}
        mobileTableDisplayMode={mode}
        enableSticky={false}
      />,
    );
    expect(container.querySelectorAll('[data-cell-id="M"]').length).toBeGreaterThan(0);
    const editableM = [...container.querySelectorAll('[data-cell-id="M"], [data-cell-id="rc2"]')].filter(
      (el) => el.querySelector('input, textarea') !== null,
    );
    expect(editableM).toHaveLength(1);
  });
});
