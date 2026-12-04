import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExportDataModal } from './export-data-modal';

// 분할 미리보기 숫자는 내려받기 옵션 둘(미응답자 · 이월 응답)에 따라 달라질 수 있다(Q12) — 달라질 수 있는 설문만
// 옵션을 실어 다시 세고, 다시 세는 동안이나 실패해도 옵션 영역(선택값)이 사라지지 않는지 본다.

const fetchMock = vi.fn();

function summary(totalVars: number, varsDependOnRows: boolean) {
  return { totalVars, softLimit: 3000, excelLimit: 16384, candidates: [], hasContacts: true, varsDependOnRows };
}

function previewUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('/split-preview'));
}

function respond(varsDependOnRows: boolean, failRecount = false) {
  fetchMock.mockImplementation(async (url: string) => {
    const prior = new URL(url, 'http://localhost').searchParams.get('includePriorAnswers') === '1';
    if (prior && failRecount) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify(summary(prior ? 5000 : 100, varsDependOnRows)), { status: 200 });
  });
}

async function openAndTogglePrior() {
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
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ExportDataModal — 분할 미리보기 옵션', () => {
  it('옵션이 변수 수를 바꾸는 설문은 「이월 응답 포함」을 실어 다시 세고, 그동안 옵션 영역은 그대로 있다', async () => {
    respond(true);
    await openAndTogglePrior();
    expect(screen.getByText('이월 응답 포함')).toBeTruthy();
    await waitFor(() =>
      expect(previewUrls()).toContain('/api/surveys/s1/export/split-preview?includePriorAnswers=1'),
    );
    await screen.findByText(/변수가 5,000개/);
  });

  it('줄일 열이 없는 설문은 옵션을 바꿔도 다시 세지 않는다', async () => {
    respond(false);
    await openAndTogglePrior();
    await new Promise((r) => setTimeout(r, 20));
    expect(previewUrls()).toEqual(['/api/surveys/s1/export/split-preview']);
  });

  it('다시 세기에 실패해도 선택한 옵션이 화면에 남고 다시 셀 수 있다', async () => {
    respond(true, true);
    await openAndTogglePrior();
    await screen.findByText(/변수 수를 다시 세지 못했습니다/);
    const prior = screen.getByRole('checkbox', { name: /이월 응답 포함/ });
    expect(prior.getAttribute('aria-checked') ?? (prior as HTMLInputElement).checked.toString()).toBe('true');
    expect(screen.getByRole('button', { name: '다시 세기' })).toBeTruthy();
  });

  // 8번 Q-B(사용자 12/04): 두 옵션은 같은 수명 — 다이얼로그를 닫으면 「미응답자 포함」과 함께 「이월 응답 포함」도 풀린다.
  it.each([
    ['Escape', () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })],
    ['하단 「닫기」', () => fireEvent.click(screen.getByRole('button', { name: '닫기' }))],
  ])('%s 로 닫았다 다시 열면 「이월 응답 포함」과 「미응답자 포함」이 모두 풀려 있다', async (_how, close) => {
    respond(false);
    await openAndTogglePrior();
    fireEvent.click(screen.getByRole('checkbox', { name: /미응답자 포함/ }));
    const checked = (name: RegExp) => screen.getByRole('checkbox', { name }).getAttribute('aria-checked');
    expect(checked(/이월 응답 포함/)).toBe('true');
    expect(checked(/미응답자 포함/)).toBe('true');

    close();
    await waitFor(() => expect(screen.queryByText('이월 응답 포함')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: /엑셀 다운로드/ }));
    await screen.findByText('이월 응답 포함');
    expect(checked(/이월 응답 포함/)).toBe('false');
    expect(checked(/미응답자 포함/)).toBe('false');
  });
});
