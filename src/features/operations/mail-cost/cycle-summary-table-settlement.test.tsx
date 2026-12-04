import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

const rpc = vi.hoisted(() => ({ confirm: vi.fn(), cancel: vi.fn() }));
vi.mock('@/shared/lib/rpc', () => ({
  client: { mail: { billing: { settlements: { confirm: rpc.confirm, cancel: rpc.cancel } } } },
}));

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import type { CycleSettlementRef, CycleSummary } from '@/shared/contracts/mail-io';

const ENDED = new Date('2026-12-21T00:00:00Z');

const base: CycleSummary = {
  cycleKey: '2026-11-21T00:00:00.000Z',
  startedAt: new Date('2026-11-21T00:00:00Z'),
  endsAt: ENDED,
  startLabel: '2026-11-21 09:00',
  endLabel: '2026-12-21 08:59',
  planLabel: 'Pro 50K',
  billingDayOfMonth: 21,
  includedEmails: 50_000,
  overagePer1kKrw: 1_300,
  isCurrent: false,
  totalBillable: 52_000,
  overageCount: 2_000,
  overageBundles: 2,
  overageCostKrw: 2_600,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 30_600,
  teams: [
    { teamId: 't1', name: '1팀', archived: false, share: 25_000, sent: 40_000, overShare: 15_000, costKrw: 2_600 },
    { teamId: 't3', name: '3팀', archived: false, share: 25_000, sent: 9_000, overShare: 0, costKrw: 0 },
  ],
  unassigned: { sent: 3_000, receivedCount: 10, forwardedCount: 5, surveys: [] },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: true,
  confirmRecommendedAfter: new Date(ENDED.getTime() + 24 * 60 * 60 * 1000),
  settlementFingerprint: 'fp-test',
  campaigns: [],
};

const settled = (over: Partial<CycleSettlementRef> = {}): CycleSettlementRef => ({
  id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8',
  confirmedAt: new Date('2026-12-22T03:00:00Z'),
  confirmedByEmail: 'staff@example.com',
  isLatestConfirmed: true,
  surveys: [
    { surveyId: 's1', title: '형사사법포털', teamName: '1팀', bulkCount: 39_000, singleCount: 900, fallbackCount: 100 },
    { surveyId: null, title: '지운 설문', teamName: null, bulkCount: 3_000, singleCount: 0, fallbackCount: 0 },
  ],
  ...over,
});

describe('CycleSummaryTable — 정산 확정', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('진행 중 주기에는 확정 버튼이 없고 「진행 중」 배지만 있다', () => {
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    render(<CycleSummaryTable cycle={{ ...base, isCurrent: true, canConfirm: false }} canManage />);
    expect(screen.getByText('진행 중')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정산 확정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '확정 취소' })).not.toBeInTheDocument();
  });

  it('끝난 미확정 주기는 「끝남」 배지와 확정 버튼을 보이고, 하루가 지났으면 권고 문구가 없다', () => {
    render(<CycleSummaryTable cycle={base} canManage />);
    expect(screen.getByText('끝남')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '정산 확정' })).toBeInTheDocument();
    expect(screen.queryByText(/하루 뒤 확정을 권합니다/)).not.toBeInTheDocument();
  });

  it('끝난 지 24시간이 안 됐으면 버튼 옆에 권고 문구를 보이되 버튼을 막지 않는다', () => {
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z'));
    render(<CycleSummaryTable cycle={base} canManage />);
    expect(screen.getByText('발송 결과가 늦게 들어올 수 있어 하루 뒤 확정을 권합니다')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '정산 확정' })).toBeEnabled();
  });

  it('몫 미정처럼 서버가 확정 불가로 정한 끝난 주기에는 확정 버튼이 없다', () => {
    render(<CycleSummaryTable cycle={{ ...base, shareStatus: 'provisional-equal', canConfirm: false }} canManage />);
    expect(screen.queryByRole('button', { name: '정산 확정' })).not.toBeInTheDocument();
  });

  it('확정 창은 고정될 숫자 요약과 미배정 경고를 보이고, 확정은 화면이 보던 총 통수를 함께 보낸다', async () => {
    rpc.confirm.mockResolvedValue({ settlementId: 'x' });
    render(
      <CycleSummaryTable
        cycle={{
          ...base,
          unassigned: { ...base.unassigned, surveys: [{ surveyId: 'u1', title: '팀 없는 설문', count: 2_985 }] },
        }}
        canManage
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '정산 확정' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('52,000통');
    expect(dialog).toHaveTextContent('2,000통(2묶음)');
    expect(dialog).toHaveTextContent('30,600원');
    expect(within(dialog).getByRole('row', { name: /1팀/ })).toHaveTextContent('2,600원');
    expect(dialog).toHaveTextContent('팀이 지정되지 않은 설문 1개의 발송 2,985통');

    fireEvent.click(within(dialog).getByRole('button', { name: '확정' }));
    await waitFor(() =>
      expect(rpc.confirm).toHaveBeenCalledWith({ cycleKey: base.cycleKey, expectedFingerprint: 'fp-test' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(await screen.findByRole('status')).toHaveTextContent('정산을 확정했습니다.');
  });

  it('공통비가 생긴 주기는 확정 창에 결정 A 경고를 보인다', async () => {
    render(<CycleSummaryTable cycle={{ ...base, commonOverageCostKrw: 1_300 }} canManage />);
    fireEvent.click(screen.getByRole('button', { name: '정산 확정' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('미배정 발송이 초과를 만들었습니다');
  });

  it('확정이 거부되면 창을 닫지 않고 서버 문구를 보인다', async () => {
    rpc.confirm.mockRejectedValue(new Error('그사이 숫자가 바뀌었습니다 — 새로고침 후 다시 확정해 주세요.'));
    render(<CycleSummaryTable cycle={base} canManage />);
    fireEvent.click(screen.getByRole('button', { name: '정산 확정' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '확정' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('그사이 숫자가 바뀌었습니다');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('확정 주기는 확정 배지(이메일 · 시각)를 달고 회차 표 대신 설문별 통수 표를 보인다', () => {
    render(<CycleSummaryTable cycle={{ ...base, canConfirm: false, settlement: settled() }} canManage />);
    expect(screen.getByText(/staff@example\.com/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '정산 확정' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: '회차별 발송' })).not.toBeInTheDocument();

    const table = screen.getByRole('table', { name: /설문별 통수/ });
    expect(within(table).getByRole('row', { name: /형사사법포털/ })).toHaveTextContent('40,000');
    expect(within(table).getByRole('row', { name: /지운 설문/ })).toHaveTextContent('삭제된 설문');
    expect(within(table).getByRole('row', { name: /받은 메일/ })).toHaveTextContent('10');
    expect(within(table).getByRole('row', { name: /회신 전달/ })).toHaveTextContent('5');
  });

  it('확정 취소는 가장 최근 확정에만 있다', () => {
    const { rerender } = render(
      <CycleSummaryTable cycle={{ ...base, canConfirm: false, settlement: settled({ isLatestConfirmed: false }) }} canManage />,
    );
    expect(screen.queryByRole('button', { name: '확정 취소' })).not.toBeInTheDocument();

    rerender(<CycleSummaryTable cycle={{ ...base, canConfirm: false, settlement: settled() }} canManage />);
    expect(screen.getByRole('button', { name: '확정 취소' })).toBeInTheDocument();
  });

  it('확정 취소 창은 닫기에 먼저 포커스를 두고, 취소하면 확정 id 를 보낸다', async () => {
    rpc.cancel.mockResolvedValue({ ok: true });
    render(<CycleSummaryTable cycle={{ ...base, canConfirm: false, settlement: settled() }} canManage />);
    fireEvent.click(screen.getByRole('button', { name: '확정 취소' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toHaveFocus());

    fireEvent.click(within(dialog).getByRole('button', { name: '확정 취소' }));
    await waitFor(() => expect(rpc.cancel).toHaveBeenCalledWith({ settlementId: settled().id }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
