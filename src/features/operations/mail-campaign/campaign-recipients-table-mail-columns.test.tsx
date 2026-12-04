import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CampaignRecipientsTable } from '@/features/operations/mail-campaign/campaign-recipients-table';
import type { MailDisplayColumn } from '@/lib/contacts/mail-display-columns';
import type { CampaignRecipientRow } from '@/shared/contracts/mail-io';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/surveys/sv-1/operations/mail/campaigns/c-1',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } } },
}));

function recipient(overrides: Partial<CampaignRecipientRow>): CampaignRecipientRow {
  return {
    id: 'r-1',
    contactTargetId: 'ct-1',
    contactResid: 1,
    contactAttrs: {},
    contactPiiMasks: {},
    contactAssignmentName: null,
    latestResultCode: null,
    emailMasked: 'lsj...@meg...',
    status: 'sent',
    unsubscribedAt: null,
    resendMessageId: null,
    errorReason: null,
    sentAt: null,
    deliveredAt: null,
    openedAt: null,
    bouncedAt: null,
    complainedAt: null,
    linkClicks: [],
    ...overrides,
  };
}

function renderTable(
  rows: CampaignRecipientRow[],
  mailColumns: MailDisplayColumn[],
  showResid = true,
  droppedFilterCount = 0,
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CampaignRecipientsTable
        surveyId="sv-1"
        campaignId="c-1"
        rows={rows}
        total={rows.length}
        page={1}
        pageSize={25}
        currentStatuses={[]}
        currentQuery=""
        headerEntries={[]}
        droppedFilterCount={droppedFilterCount}
        errorOptions={[]}
        resultOptions={[]}
        mailColumns={mailColumns}
        showResid={showResid}
      />
    </QueryClientProvider>,
  );
}

function headerLabels(): string[] {
  return screen.getAllByRole('columnheader').map((h) => h.textContent?.trim() ?? '');
}

function columnCells(label: string): string[] {
  const idx = headerLabels().indexOf(label);
  expect(idx).toBeGreaterThanOrEqual(0);
  const [, ...bodyRows] = screen.getAllByRole('row');
  return bodyRows.map((row) => within(row).getAllByRole('cell')[idx]?.textContent?.trim() ?? '');
}

describe('CampaignRecipientsTable 메일 표시 컬럼', () => {
  it('시스템ID 다음 헤더로 붙고, 행마다 contactAttrs 값을 그린다 — 값이 없으면 —', () => {
    renderTable(
      [
        recipient({ id: 'r-1', contactResid: 1, contactAttrs: { 리스트ID: 'L-001' } }),
        recipient({ id: 'r-2', contactTargetId: null, contactResid: null, contactAttrs: {} }),
      ],
      [{ key: '리스트ID', label: '리스트 ID', kind: 'attrs', source: 'attrs.리스트ID' }],
    );

    // [0] 시스템ID, [1] 리스트 ID
    expect(headerLabels().indexOf('리스트 ID')).toBe(1);
    expect(columnCells('리스트 ID')).toEqual(['L-001', '—']);
  });

  it('메일 표시 컬럼이 없으면 고정 9열이다 — 그룹 칸은 없다', () => {
    renderTable([recipient({ contactAttrs: { 리스트ID: 'L-001' } })], []);

    expect(headerLabels()).toHaveLength(9);
    expect(headerLabels().some((l) => l.includes('그룹'))).toBe(false);
    expect(screen.queryByText('L-001')).not.toBeInTheDocument();
  });

  it('개인정보 열은 마스킹 힌트를 그린다 — attrs 에 같은 키가 있어도 힌트를 쓴다', () => {
    renderTable(
      [
        recipient({ id: 'x-1', contactAttrs: { 대표자명: '평문' }, contactPiiMasks: { 대표자명: '김*수' } }),
        recipient({ id: 'x-2', contactPiiMasks: {} }),
      ],
      [{ key: '대표자명', label: '대표자', kind: 'pii', source: 'pii.대표자명' }],
    );

    expect(columnCells('대표자')).toEqual(['김*수', '—']);
  });

  it('시스템ID 를 끄면 그 열이 빠진다', () => {
    renderTable([recipient({})], [], false);

    expect(headerLabels()).toHaveLength(8);
    expect(headerLabels()).not.toContain('시스템ID');
  });
  it('주소의 조건이 빠졌으면 명단이 넓다고 경고한다 — 없어진 그룹 조건이 든 옛 주소', () => {
    renderTable([recipient({ id: 'r-1' })], [], true, 1);
    expect(screen.getByRole('alert')).toHaveTextContent('적용할 수 없는 조건 1개가 빠져');
  });

  it('빠진 조건이 없으면 경고가 없다', () => {
    renderTable([recipient({ id: 'r-1' })], []);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
