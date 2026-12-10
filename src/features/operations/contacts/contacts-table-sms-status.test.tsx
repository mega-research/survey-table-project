import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => '/surveys/sv-1/operations/contacts',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn(), nonNumericCount: vi.fn(async () => 0) } } },
}));

import { ContactsTable } from '@/features/operations/contacts/contacts-table';
import { ValueWidget } from '@/features/operations/contacts/value-widget';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';
import type { ContactsRow } from '@/shared/contracts/contacts-io';

/**
 * 조사 대상 목록 「문자」 열 — 칸 배지 · 열 머리 깔때기 · 정렬 버튼 · 조건 줄 값 위젯(시안 장면 ④, PRD S3).
 * 기대 글자는 PRD 에서 손으로 옮겼다.
 */

const SIX = ['보낸 적 없음', '발송 중', '받음', '실패', '건너뜀', '수신거부'];

const scheme: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 2 },
  ],
};

function row(overrides: Partial<ContactsRow>): ContactsRow {
  return {
    id: Math.random().toString(36).slice(2),
    resid: 1,
    groupValue: null,
    attrs: {},
    piiMaskHints: {},
    latestResultCode: null,
    latestAttemptNo: null,
    respondedAt: null,
    progressPct: null,
    latestMailStatus: null,
    linkClick: null,
    responseStatus: null,
    inviteToken: 'tok',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    assignment: null,
    ...overrides,
  };
}

function renderTable(rows: ContactsRow[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ContactsTable
        rows={rows}
        total={rows.length}
        page={1}
        pageSize={20}
        scheme={scheme}
        sort="resid"
        dir="asc"
        surveyId="00000000-0000-4000-8000-000000000001"
        resultCodeOptions={[]}
      />
    </QueryClientProvider>,
  );
}

function smsCells(): string[] {
  const headers = screen.getAllByRole('columnheader');
  const idx = headers.findIndex((h) => h.textContent?.includes('문자'));
  expect(idx).toBeGreaterThanOrEqual(0);
  const [, ...bodyRows] = screen.getAllByRole('row');
  return bodyRows.map((r) => within(r).getAllByRole('cell')[idx]?.textContent?.trim() ?? '');
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false) as never;
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

describe('ContactsTable 「문자」 열', () => {
  it('칸은 최근 문자 상태 배지 — 보낸 적 없음과 값이 실리지 않은 행은 —', () => {
    renderTable([
      row({ resid: 1, latestSmsStatus: 'failed' }),
      row({ resid: 2, latestSmsStatus: 'delivered' }),
      row({ resid: 3, latestSmsStatus: 'optout' }),
      row({ resid: 4, latestSmsStatus: 'pending' }),
      row({ resid: 5, latestSmsStatus: 'skipped' }),
      row({ resid: 6, latestSmsStatus: 'none' }),
      row({ resid: 7 }),
    ]);
    // 받은 방식(RCS · LMS)은 목록에 붙이지 않는다 — 대상 상세의 문자 이력에서 본다(시안 ④).
    expect(smsCells()).toEqual(['실패', '받음', '수신거부', '발송 중', '건너뜀', '—', '—']);
  });

  it('열 머리 깔때기는 값 여섯 — 정렬 순서와 같은 차례', async () => {
    const user = userEvent.setup();
    renderTable([row({ latestSmsStatus: 'failed' })]);
    await user.click(screen.getByRole('button', { name: '문자 필터' }));
    const panel = (await screen.findByText('문자 필터', { selector: 'div' })).parentElement!;
    await waitFor(() =>
      expect(
        within(panel)
          .getAllByRole('checkbox')
          .map((c) => c.getAttribute('aria-label')),
      ).toEqual(SIX),
    );
  });

  it('머리글 정렬 버튼은 smsStatus 정렬을 건다', async () => {
    const user = userEvent.setup();
    renderTable([row({ latestSmsStatus: 'failed' })]);
    const th = screen.getAllByRole('columnheader').find((h) => h.textContent?.includes('문자'))!;
    const sortButton = within(th)
      .getAllByRole('button')
      .find((b) => !b.getAttribute('aria-label'))!;
    pushMock.mockClear();
    await user.click(sortButton);
    const url = String(pushMock.mock.calls.at(-1)?.[0] ?? '');
    expect(new URLSearchParams(url.split('?')[1] ?? '').get('sort')).toBe('smsStatus');
  });
});

describe('조건 줄 값 위젯 — 「문자」', () => {
  function renderWidget(value: string) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <ValueWidget
          source="system.sms_status"
          value={value}
          onChange={() => {}}
          resultCodeOptions={[]}
          surveyId="00000000-0000-4000-8000-000000000001"
        />
      </QueryClientProvider>,
    );
  }

  it('고른 직후 값(실패)의 글자를 보인다', () => {
    renderWidget('failed');
    expect(screen.getByRole('combobox')).toHaveTextContent('실패');
  });

  it('값이 비면 자리표시자를 보인다', () => {
    renderWidget('');
    expect(screen.getByRole('combobox')).toHaveTextContent('문자 상태 선택');
  });

  it('선택지는 값 여섯', async () => {
    const user = userEvent.setup();
    renderWidget('failed');
    await user.click(screen.getByRole('combobox'));
    const listed = (await screen.findAllByRole('option')).map((o) => o.textContent?.trim());
    expect(listed).toEqual(SIX);
  });

  it('여러 값은 칩 글자로 보인다', () => {
    renderWidget('\u001ffailed\u001foptout\u001f');
    expect(
      screen.getAllByRole('button').map((b) => b.getAttribute('aria-label')?.replace(/ 빼기$/, '')),
    ).toEqual(['실패', '수신거부']);
  });
});
