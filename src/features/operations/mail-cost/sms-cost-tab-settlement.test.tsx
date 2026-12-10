import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('channel=sms'),
}));

const rpc = vi.hoisted(() => ({ confirm: vi.fn(), cancel: vi.fn() }));
vi.mock('@/shared/lib/rpc', () => ({
  client: { sms: { billing: { confirm: rpc.confirm, cancel: rpc.cancel } } },
}));

import type {
  SmsMonthOverview,
  SmsMonthSettlementRef,
  SmsMonthSummary,
  SmsUsageCounts,
} from '@/shared/contracts/sms-io';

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

const SETTLEMENT_ID = '7231b5bc-c40e-4605-92cc-b4ded7afeff8';

function summary(over: Partial<SmsMonthSummary> = {}): SmsMonthSummary {
  return {
    monthKey: '2026-10',
    monthStart: new Date('2026-09-30T15:00:00Z'),
    monthEnd: new Date('2026-10-31T15:00:00Z'),
    startLabel: '2026-10-01',
    endLabel: '2026-10-31',
    isCurrent: false,
    teams: [
      { teamId: 't1', name: '1팀', archived: false, ...zero, sent: 2950, deliveredRcs: 1800, deliveredLms: 1060, failed: 90, testSent: 8, costKrw: 131_200, averageUnitPriceKrw: 44.5 },
      { teamId: 't5', name: '5팀', archived: false, ...zero, sent: 310, deliveredRcs: 190, deliveredLms: 110, failed: 10, costKrw: 13_800, averageUnitPriceKrw: 44.5 },
    ],
    unassigned: { ...zero, sent: 40, deliveredLms: 40, costKrw: 1_800, surveys: [{ surveyId: 's9', title: '공공기관 고객만족도', sent: 40 }] },
    total: { ...zero, sent: 3300, deliveredRcs: 1990, deliveredLms: 1210, failed: 100, testSent: 8, costKrw: 146_800 },
    pendingBatches: 0,
    overdueBatches: 0,
    campaigns: [
      {
        campaignId: 'c5',
        surveyId: 's1',
        surveyTitle: '2026 중소기업 실태조사',
        surveyDeleted: false,
        teamName: '1팀',
        kind: 'bulk',
        runNumber: 5,
        isTest: false,
        status: 'completed',
        firstSentAt: new Date('2026-10-29T01:00:00Z'),
        sent: 2700,
        costKrw: 120_000,
        provisional: false,
        provisionalBatches: 0,
      },
    ],
    surveys: [
      { surveyId: 's1', surveyTitle: '2026 중소기업 실태조사', teamId: 't1', teamName: '1팀', bulkSent: 2700, singleSent: 40, fallbackSent: 210, testSent: 8, failed: 90, chargedFailed: 2, sent: 2950, costKrw: 131_200, provisional: false },
      { surveyId: null, surveyTitle: '지운 조사', teamId: 't5', teamName: '5팀', bulkSent: 300, singleSent: 10, fallbackSent: 0, testSent: 0, failed: 10, chargedFailed: 0, sent: 310, costKrw: 13_800, provisional: false },
    ],
    canConfirm: true,
    confirmBlock: null,
    settlement: null,
    ...over,
  };
}

function overview(s: SmsMonthSummary): SmsMonthOverview {
  return {
    months: [{ monthKey: s.monthKey, startLabel: s.startLabel, endLabel: s.endLabel, isCurrent: false, totalCostKrw: s.total.costKrw, provisional: false }],
    summary: s,
    hasAnySms: true,
  };
}

const settled = (over: Partial<SmsMonthSettlementRef> = {}): Partial<SmsMonthSummary> => ({
  campaigns: [],
  canConfirm: false,
  confirmBlock: 'already_confirmed',
  settlement: {
    id: SETTLEMENT_ID,
    confirmedAt: new Date('2026-11-04T01:12:00Z'),
    confirmedByEmail: 'admin@example.com',
    isLatestConfirmed: true,
    ...over,
  },
});

const PRICE = { kind: 'not_connected' } as const;

describe('문자 탭 — 정산 확정 · 취소 · 확정한 달', () => {
  beforeEach(() => vi.clearAllMocks());

  it('확정할 수 있는 달은 켜진 「정산 확정」 버튼이고, 창은 고정될 합계 · 팀별 금액 · 미배정 경고를 보인다', async () => {
    rpc.confirm.mockResolvedValue({ settlementId: SETTLEMENT_ID });
    render(<SmsCostTab overview={overview(summary())} unitPrice={PRICE} canManage />);

    const button = screen.getByRole('button', { name: '정산 확정' });
    expect(button).toBeEnabled();
    fireEvent.click(button);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('정산 확정 — 2026년 10월')).toBeInTheDocument();
    expect(within(dialog).getByText('3,300통')).toBeInTheDocument();
    expect(within(dialog).getByText('146,800원')).toBeInTheDocument();
    expect(within(dialog).getByRole('rowheader', { name: '1팀' })).toBeInTheDocument();
    expect(within(dialog).getByText(/팀이 정해지지 않은 설문 1개의 발송 40통/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '확정' }));
    await waitFor(() => expect(rpc.confirm).toHaveBeenCalledWith({ month: '2026-10' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(refresh).toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('정산을 확정했습니다.');
  });

  it('확정이 거부되면 창을 닫지 않고 서버 문구를 보이며, 진행 중에는 버튼이 꺼진다', async () => {
    let reject: (e: Error) => void = () => {};
    rpc.confirm.mockReturnValue(new Promise((_, r) => (reject = r)));
    render(<SmsCostTab overview={overview(summary())} unitPrice={PRICE} canManage />);
    fireEvent.click(screen.getByRole('button', { name: '정산 확정' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: '확정' }));
    expect(await within(dialog).findByRole('button', { name: '확정 중…' })).toBeDisabled();

    reject(new Error('과금이 정해지지 않은 묶음 1건이 남아 확정할 수 없습니다.'));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('과금이 정해지지 않은 묶음 1건이 남아');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('확정한 달은 확정 배지(이메일)를 달고 회차 표 대신 「확정 때 고정된 숫자」 설문별 통수 표를 보인다', () => {
    render(<SmsCostTab overview={overview(summary(settled()))} unitPrice={PRICE} canManage={false} />);

    expect(screen.getByText(/admin@example\.com/)).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: /회차별 발송/ })).toBeNull();
    const table = screen.getByRole('table', { name: /설문별 통수/ });
    expect(table).toHaveAccessibleName(/확정 때 고정된 숫자/);
    const firstRow = within(table).getByRole('row', { name: /2026 중소기업 실태조사/ });
    expect(within(firstRow).getByText('2,700')).toBeInTheDocument();
    expect(within(firstRow).getByText('131,200원')).toBeInTheDocument();
    expect(within(table).getByText('지운 설문')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: /팀별 사용량/ })).toHaveAccessibleName(/확정 때 고정된 숫자/);
    // 슈퍼어드민이 아니면 취소 · 확정 버튼이 없다
    expect(screen.queryByRole('button', { name: '확정 취소' })).toBeNull();
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
  });

  it('확정 취소는 가장 최근 확정에만 있고, 창은 닫기에 먼저 포커스를 둔 뒤 취소하면 확정 id 를 보낸다', async () => {
    const { unmount } = render(
      <SmsCostTab overview={overview(summary(settled({ isLatestConfirmed: false })))} unitPrice={PRICE} canManage />,
    );
    expect(screen.queryByRole('button', { name: '확정 취소' })).toBeNull();
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
    unmount();

    rpc.cancel.mockResolvedValue({ ok: true });
    render(<SmsCostTab overview={overview(summary(settled()))} unitPrice={PRICE} canManage />);
    fireEvent.click(screen.getByRole('button', { name: '확정 취소' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toHaveFocus());

    fireEvent.click(within(dialog).getByRole('button', { name: '확정 취소' }));
    await waitFor(() => expect(rpc.cancel).toHaveBeenCalledWith({ settlementId: SETTLEMENT_ID }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
