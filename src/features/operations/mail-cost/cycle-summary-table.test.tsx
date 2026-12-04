import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import type { CampaignCycleRow, CycleSummary, TeamSettlementRow } from '@/shared/contracts/mail-io';

const campaign: CampaignCycleRow = {
  campaignId: 'campaign-archived',
  surveyId: 'survey-1',
  surveyTitle: '정산 설문',
  teamName: '1팀',
  runNumber: 3,
  kind: 'bulk',
  title: '삭제된 테스트 발송',
  status: 'cancelled',
  startedAt: new Date('2026-07-22T00:00:00Z'),
  completedAt: null,
  billableCount: 1,
  isTest: true,
  archivedAt: new Date('2026-07-22T01:00:00Z'),
};

const team = (over: Partial<TeamSettlementRow> & Pick<TeamSettlementRow, 'teamId' | 'name'>): TeamSettlementRow => ({
  archived: false,
  share: 12_500,
  sent: 0,
  overShare: 0,
  costKrw: 0,
  ...over,
});

const base: CycleSummary = {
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
  totalBillable: 52_000,
  overageCount: 2_000,
  overageBundles: 2,
  overageCostKrw: 2_600,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 30_600,
  teams: [
    team({ teamId: 't1', name: '1팀', sent: 40_000, overShare: 27_500, costKrw: 2_600 }),
    team({ teamId: 't3', name: '3팀', sent: 9_000 }),
  ],
  unassigned: { sent: 3_000, receivedCount: 10, forwardedCount: 5, surveys: [] },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: false,
  confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
  settlementFingerprint: 'fp-test',
  campaigns: [campaign],
};

describe('CycleSummaryTable — 팀별 정산 표', () => {
  it('팀마다 몫·보낸 통수·몫 대비·부담 금액을 보이고 미배정은 청구 없이 통수만 보인다', () => {
    render(<CycleSummaryTable cycle={base} canManage />);
    const table = screen.getByRole('table', { name: '팀별 정산' });

    const one = within(table).getByRole('row', { name: /1팀/ });
    expect(one).toHaveTextContent('12,500');
    expect(one).toHaveTextContent('40,000');
    expect(one).toHaveTextContent('27,500통 넘김');
    expect(one).toHaveTextContent('2,600원');

    const three = within(table).getByRole('row', { name: /3팀/ });
    expect(three).toHaveTextContent('3,500통 남음');
    expect(three).toHaveTextContent('0원');

    const unassigned = within(table).getByRole('row', { name: /미배정/ });
    expect(unassigned).toHaveTextContent('3,000');
    expect(unassigned).toHaveTextContent('청구 없음');

    expect(table).toHaveTextContent('2묶음');
    expect(table).toHaveTextContent('30,600원');
  });

  it('팀 없는 설문이 보냈으면 그 설문 이름과 함께 경고한다', () => {
    render(
      <CycleSummaryTable
        cycle={{
          ...base,
          unassigned: { ...base.unassigned, surveys: [{ surveyId: 's9', title: '팀 없는 조사', count: 2_985 }] },
        }}
        canManage
      />,
    );
    const alert = screen.getByText(/팀이 정해지지 않은 설문 1개가 보냈습니다/).closest('[role="note"]');
    expect(alert).toHaveTextContent('팀 없는 조사');
    expect(alert).toHaveTextContent('2,985통');
  });

  it('몫을 저장하지 않은 기간이면 균등으로 계산 중이라고 알린다', () => {
    render(<CycleSummaryTable cycle={{ ...base, shareStatus: 'provisional-equal' }} canManage />);
    expect(screen.getByText(/몫을 아직 정하지 않아 팀마다 균등으로 계산하고 있습니다/)).toBeInTheDocument();
  });

  it('몫을 넘긴 팀 없이 초과가 나면 그 비용을 공통비로 보이고 알린다', () => {
    render(
      <CycleSummaryTable
        cycle={{
          ...base,
          teams: [team({ teamId: 't1', name: '1팀', sent: 12_000 })],
          commonOverageCostKrw: 2_600,
        }}
        canManage
      />,
    );
    const unassigned = within(screen.getByRole('table', { name: '팀별 정산' })).getByRole('row', { name: /미배정/ });
    expect(unassigned).toHaveTextContent('공통비 2,600원');
    expect(screen.getByText(/몫을 넘긴 팀이 없는데 미배정 발송으로 포함 통수를 넘었습니다/)).toBeInTheDocument();
  });

  it('팀이 없으면 전부 미배정으로 센다고 알린다', () => {
    render(<CycleSummaryTable cycle={{ ...base, teams: [], shareStatus: 'no-teams' }} canManage />);
    expect(screen.getByText(/아직 팀이 없어 모든 발송을 미배정으로 셉니다/)).toBeInTheDocument();
  });
});

describe('CycleSummaryTable — 회차 표', () => {
  it('회차마다 팀과 이 주기 통수를 보이고 선착순 금액 열은 없다', () => {
    render(<CycleSummaryTable cycle={base} canManage />);
    const table = screen.getByRole('table', { name: '회차별 발송' });
    expect(within(table).getByRole('columnheader', { name: '팀' })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: '이 주기 통수' })).toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '평균단가' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '비용' })).not.toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /삭제된 테스트 발송/ })).toHaveTextContent('1팀');
  });

  it('보관된 테스트 회차는 테스트 배지를 달고 운영 상세 링크는 만들지 않는다', () => {
    render(<CycleSummaryTable cycle={base} canManage />);
    expect(screen.getByText('테스트')).toBeInTheDocument();
    expect(screen.getByText('정산 설문')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '정산 설문' })).not.toBeInTheDocument();
  });

  it('kind=single 회차는 내부 회차번호 대신 단건으로 표시한다', () => {
    render(<CycleSummaryTable cycle={{ ...base, campaigns: [{ ...campaign, kind: 'single', runNumber: 1000001 }] }} canManage />);
    expect(screen.getByText('단건')).toBeInTheDocument();
    expect(screen.queryByText('1000001')).not.toBeInTheDocument();
  });

  it('미배정 설문의 회차는 팀 칸에 미배정이라고 쓴다', () => {
    render(<CycleSummaryTable cycle={{ ...base, campaigns: [{ ...campaign, teamName: null }] }} canManage />);
    const row = within(screen.getByRole('table', { name: '회차별 발송' })).getByRole('row', { name: /삭제된 테스트 발송/ });
    expect(row).toHaveTextContent('미배정');
  });
});
