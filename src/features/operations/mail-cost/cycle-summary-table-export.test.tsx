import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/shared/lib/rpc', () => ({
  client: { mail: { billing: { settlements: { confirm: vi.fn(), cancel: vi.fn() } } } },
}));

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import type { CycleSummary } from '@/shared/contracts/mail-io';

const cycle: CycleSummary = {
  cycleKey: '2026-11-21T00:00:00.000Z',
  startedAt: new Date('2026-11-21T00:00:00Z'),
  endsAt: new Date('2026-12-21T00:00:00Z'),
  startLabel: '2026-11-21 09:00',
  endLabel: '2026-12-21 08:59',
  planLabel: 'Pro 50K',
  billingDayOfMonth: 21,
  includedEmails: 50_000,
  overagePer1kKrw: 1_300,
  isCurrent: true,
  totalBillable: 10,
  overageCount: 0,
  overageBundles: 0,
  overageCostKrw: 0,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 28_000,
  teams: [],
  unassigned: { sent: 10, receivedCount: 0, forwardedCount: 0, surveys: [] },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: false,
  confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
  settlementFingerprint: 'fp-test',
  campaigns: [],
};

describe('CycleSummaryTable — 정산 엑셀', () => {
  it('주기 머리에 그 주기의 엑셀 내려받기 링크가 있다 — 진행 중 주기에도', () => {
    render(<CycleSummaryTable cycle={cycle} canManage />);
    const link = screen.getByRole('link', { name: '엑셀' });
    expect(link).toHaveAttribute('href', `/api/billing/mail-cost/export?cycle=${encodeURIComponent(cycle.cycleKey)}`);
    expect(link).toHaveAttribute('download');
  });

  it('끝난 미확정 주기에서는 정산 확정 버튼과 나란히 있다', () => {
    render(<CycleSummaryTable cycle={{ ...cycle, isCurrent: false, canConfirm: true }} canManage />);
    const link = screen.getByRole('link', { name: '엑셀' });
    const confirm = screen.getByRole('button', { name: '정산 확정' });
    expect(link.parentElement).toBe(confirm.closest('header')?.querySelector('[data-cycle-actions]'));
  });
});
