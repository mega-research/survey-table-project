import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import { TeamSharesButton, TeamSharesProvider } from '@/features/operations/mail-cost/team-shares-dialog';
import type { CycleSummary, TeamShareOverview } from '@/shared/contracts/mail-io';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { mail: { billing: { shares: { save: vi.fn() } } } },
}));

beforeAll(() => {
  // Select 가 jsdom 에 없는 포인터 캡처·스크롤 API 를 부른다.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const overview: TeamShareOverview = {
  teams: [
    { id: 't1', name: '연구1본부 1팀', sortOrder: 0, archivedAt: null },
    { id: 't3', name: '연구2본부 3팀', sortOrder: 1, archivedAt: null },
  ],
  periods: [
    {
      periodId: 'p-now',
      startDate: '2026-05-21',
      planLabel: 'Pro 50K',
      includedEmails: 50_000,
      isCurrent: true,
      savedShares: null,
      equalShares: [
        { teamId: 't1', shareEmails: 25_000 },
        { teamId: 't3', shareEmails: 25_000 },
      ],
      hasConfirmedCycle: false,
    },
  ],
};

const baseCycle: CycleSummary = {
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
  totalBillable: 100,
  overageCount: 0,
  overageBundles: 0,
  overageCostKrw: 0,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 28_000,
  teams: [],
  unassigned: { sent: 0, receivedCount: 0, forwardedCount: 0, surveys: [] },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: false,
  confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
  settlementFingerprint: 'fp-test',
  campaigns: [],
};

describe('「팀 몫」 창', () => {
  it('요금제 버튼 옆 「팀 몫」이 몫 입력만 있는 창을 연다 — 팀·설문 탭이 없다', async () => {
    render(
      <TeamSharesProvider overview={overview}>
        <TeamSharesButton />
      </TeamSharesProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: '팀 몫' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '팀 몫' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('tab')).toBeNull();
    expect(within(dialog).getByRole('combobox', { name: '요금제 기간' })).toBeInTheDocument();
    expect(within(dialog).getByText('연구1본부 1팀')).toBeInTheDocument();
  });

  it('창이 없는 자리에서는 버튼을 그리지 않는다', () => {
    render(<TeamSharesButton />);
    expect(screen.queryByRole('button', { name: '팀 몫' })).toBeNull();
  });
});

describe('주기 카드의 팀 안내 — 팀과 설문의 팀은 이 화면에서 정하지 않는다', () => {
  it('팀이 정해지지 않은 설문의 발송은 재배치 센터를 안내하고 창을 여는 버튼이 없다', () => {
    const cycle: CycleSummary = {
      ...baseCycle,
      unassigned: {
        sent: 100,
        receivedCount: 0,
        forwardedCount: 0,
        surveys: [{ surveyId: 's1', title: '형사사법포털 조사', count: 100 }],
      },
    };
    render(
      <TeamSharesProvider overview={overview}>
        <CycleSummaryTable cycle={cycle} canManage />
      </TeamSharesProvider>,
    );
    expect(screen.getByText(/팀이 정해지지 않은 설문 1개가 보냈습니다/)).toBeInTheDocument();
    expect(screen.getByText(/재배치 센터에서 정합니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /지정/ })).toBeNull();
  });

  it('팀이 하나도 없으면 팀 관리·재배치 센터를 안내한다', () => {
    render(<CycleSummaryTable cycle={{ ...baseCycle, shareStatus: 'no-teams' }} canManage />);
    expect(screen.getByText('아직 팀이 없어 모든 발송을 미배정으로 셉니다.')).toBeInTheDocument();
    expect(screen.getByText(/팀 관리에서 팀을 만들고 재배치 센터에서 설문의 팀을 정하면/)).toBeInTheDocument();
  });
});

describe('슈퍼어드민이 아닌 내부 계정 — 숫자만 본다', () => {
  it('「팀 몫」·「몫 정하기」·정산 확정 버튼이 없고, 몫은 슈퍼어드민이 정한다고 알린다', () => {
    render(
      <TeamSharesProvider overview={null} enabled={false}>
        <TeamSharesButton />
        <CycleSummaryTable
          cycle={{ ...baseCycle, isCurrent: false, canConfirm: true, shareStatus: 'provisional-equal' }}
          canManage={false}
        />
      </TeamSharesProvider>,
    );
    expect(screen.queryByRole('button', { name: '팀 몫' })).toBeNull();
    expect(screen.queryByRole('button', { name: '몫 정하기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
    expect(screen.getByText(/몫은 슈퍼어드민이 정합니다/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '엑셀' })).toBeInTheDocument();
  });
});
