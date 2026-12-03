import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExportDataModal } from './export-data-modal';

// 분할 미리보기 숫자는 내려받기 옵션 둘(미응답자 · 이월 응답)에 따라 달라진다(Q12) — 옵션이 요청과 조회 키에 실려
// 바꾸면 다시 세는지, 다시 세는 동안 옵션 영역이 사라지지 않는지 본다.

const fetchMock = vi.fn();

function summary(totalVars: number) {
  return { totalVars, softLimit: 3000, excelLimit: 16384, candidates: [], hasContacts: true };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    const prior = new URL(url, 'http://localhost').searchParams.get('includePriorAnswers') === '1';
    return new Response(JSON.stringify(summary(prior ? 5000 : 100)), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function previewUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/split-preview'));
}

describe('ExportDataModal — 분할 미리보기 옵션', () => {
  it('「이월 응답 포함」을 켜면 그 옵션을 실어 다시 세고, 그동안 옵션 영역은 그대로 있다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ExportDataModal surveyId="s1" surveyTitle="설문" />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /엑셀 다운로드/ }));
    await screen.findByText('이월 응답 포함');
    expect(previewUrls()).toEqual(['/api/surveys/s1/export/split-preview']);

    fireEvent.click(screen.getByRole('checkbox', { name: /이월 응답 포함/ }));
    // 다시 세는 사이에도 옵션 영역이 남는다(앞 숫자를 둔다)
    expect(screen.getByText('이월 응답 포함')).toBeTruthy();
    await waitFor(() =>
      expect(previewUrls()).toContain('/api/surveys/s1/export/split-preview?includePriorAnswers=1'),
    );
    // 새 숫자가 「분할 권장」 안내를 연다(softLimit 3000 초과)
    await screen.findByText(/변수가 5,000개/);
  });
});
