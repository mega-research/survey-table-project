import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('channel=sms'),
}));
vi.mock('@/shared/lib/rpc', () => ({
  client: { sms: { billing: { confirm: vi.fn(), cancel: vi.fn() } } },
}));

import type { SmsMonthOverview, SmsMonthSummary, SmsUsageCounts } from '@/shared/contracts/sms-io';

import { SmsCostTab } from './sms-cost-tab';

const zero: SmsUsageCounts = {
  sent: 0,
  deliveredRcs: 0,
  deliveredLms: 0,
  failed: 0,
  chargedFailed: 0,
  testSent: 0,
  resultPending: 0,
  costKrw: 0,
  provisionalBatches: 0,
  averageUnitPriceKrw: null,
};

function summary(over: Partial<SmsMonthSummary> = {}): SmsMonthSummary {
  return {
    monthKey: '2026-11',
    monthStart: new Date('2026-10-31T15:00:00Z'),
    monthEnd: new Date('2026-11-30T15:00:00Z'),
    startLabel: '2026-11-01',
    endLabel: '2026-11-30',
    isCurrent: false,
    teams: [{ teamId: 't1', name: '1팀', archived: false, ...zero, sent: 10, deliveredLms: 10, costKrw: 450 }],
    unassigned: { ...zero, surveys: [] },
    total: { ...zero, sent: 10, deliveredLms: 10, costKrw: 450 },
    pendingBatches: 0,
    overdueBatches: 0,
    campaigns: [],
    surveys: [],
    canConfirm: true,
    confirmBlock: null,
    settlement: null,
    ...over,
  };
}

function overview(s: SmsMonthSummary): SmsMonthOverview {
  return {
    months: [{ monthKey: s.monthKey, startLabel: s.startLabel, endLabel: s.endLabel, isCurrent: s.isCurrent, totalCostKrw: s.total.costKrw, provisional: false }],
    summary: s,
    hasAnySms: true,
  };
}

const PRICE = { kind: 'not_connected' } as const;
const HREF = '/api/billing/sms-cost/export?month=2026-11';

describe('문자 탭 — 비용 엑셀', () => {
  it('달 카드 머리에 그 달의 엑셀 내려받기 링크가 있고, 정산 확정 버튼과 같은 자리에 먼저 선다', () => {
    render(<SmsCostTab overview={overview(summary())} unitPrice={PRICE} canManage />);
    const link = screen.getByRole('link', { name: '엑셀' });
    expect(link).toHaveAttribute('href', HREF);
    expect(link).toHaveAttribute('download');
    const actions = link.closest('[data-month-actions]');
    expect(actions).not.toBeNull();
    const confirm = screen.getByRole('button', { name: '정산 확정' });
    expect(actions).toContainElement(confirm);
    // 시안 ⑥ — 엑셀이 왼쪽, 정산 확정이 오른쪽
    expect(link.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('슈퍼어드민이 아니어도 엑셀은 받는다(보기 권한과 같다) — 확정 단추는 없다', () => {
    render(<SmsCostTab overview={overview(summary())} unitPrice={PRICE} canManage={false} />);
    expect(screen.getByRole('link', { name: '엑셀' })).toHaveAttribute('href', HREF);
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
  });

  it('진행 중인 달 · 확정한 달에도 링크가 있다', () => {
    const current = summary({ monthKey: '2026-12', startLabel: '2026-12-01', endLabel: '2026-12-31', isCurrent: true, canConfirm: false, confirmBlock: 'month_not_ended' });
    const { unmount } = render(<SmsCostTab overview={overview(current)} unitPrice={PRICE} canManage={false} />);
    expect(screen.getByRole('link', { name: '엑셀' })).toHaveAttribute('href', '/api/billing/sms-cost/export?month=2026-12');
    unmount();

    const settled = summary({
      canConfirm: false,
      confirmBlock: 'already_confirmed',
      settlement: { id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8', confirmedAt: new Date('2026-12-02T01:00:00Z'), confirmedByEmail: null, isLatestConfirmed: true },
    });
    render(<SmsCostTab overview={overview(settled)} unitPrice={PRICE} canManage={false} />);
    expect(screen.getByRole('link', { name: '엑셀' })).toHaveAttribute('href', HREF);
  });

  it('보낸 문자가 없으면(빈 상태) 달 카드도 엑셀도 없다', () => {
    render(<SmsCostTab overview={{ ...overview(summary()), hasAnySms: false }} unitPrice={PRICE} canManage />);
    expect(screen.queryByRole('link', { name: '엑셀' })).toBeNull();
  });
});
