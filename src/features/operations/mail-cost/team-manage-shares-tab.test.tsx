import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import { TeamManageProvider } from '@/features/operations/mail-cost/team-manage-dialog';
import { TeamManageSharesTab } from '@/features/operations/mail-cost/team-manage-shares-tab';
import type {
  BillingTeamRow,
  CycleSummary,
  TeamManageOverview,
  TeamSharePeriodRow,
} from '@/shared/contracts/mail-io';

const { saveMock, refreshMock } = vi.hoisted(() => ({
  saveMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { mail: { billing: { shares: { save: saveMock } } } },
}));

beforeAll(() => {
  // Radix Select 가 jsdom 에 없는 포인터 캡처·스크롤 API 를 부른다.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const teams: BillingTeamRow[] = [
  { id: 't1', name: '1팀', sortOrder: 0, archivedAt: null, surveyCount: 1 },
  { id: 't3', name: '3팀', sortOrder: 1, archivedAt: null, surveyCount: 0 },
  { id: 't5', name: '5팀', sortOrder: 2, archivedAt: null, surveyCount: 0 },
  { id: 't9', name: '옛 9팀', sortOrder: 3, archivedAt: new Date('2026-10-01T00:00:00Z'), surveyCount: 1 },
];

const EQUAL = [
  { teamId: 't1', shareEmails: 16_667 },
  { teamId: 't3', shareEmails: 16_667 },
  { teamId: 't5', shareEmails: 16_666 },
];

const currentPeriod: TeamSharePeriodRow = {
  periodId: 'p-now',
  startDate: '2026-05-21',
  planLabel: 'Pro 50K',
  includedEmails: 50_000,
  isCurrent: true,
  savedShares: null,
  equalShares: EQUAL,
  hasConfirmedCycle: false,
};

const oldPeriod: TeamSharePeriodRow = {
  periodId: 'p-old',
  startDate: '2026-01-15',
  planLabel: 'Pro 50K',
  includedEmails: 50_000,
  isCurrent: false,
  savedShares: [
    { teamId: 't1', shareEmails: 20_000 },
    { teamId: 't3', shareEmails: 20_000 },
    { teamId: 't5', shareEmails: 0 },
    { teamId: 't9', shareEmails: 10_000 },
  ],
  equalShares: EQUAL,
  hasConfirmedCycle: true,
};

function shareInput(name: string): HTMLInputElement {
  return screen.getByRole('textbox', { name });
}

const saveButton = () => screen.getByRole('button', { name: '몫 저장' });

describe('팀 관리 창 — 몫 탭', () => {
  beforeEach(() => vi.clearAllMocks());

  it('몫을 저장하지 않은 기간은 균등 분할로 채워 두고, 몫 미정 안내를 보인다', () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod, oldPeriod]} />);
    expect(shareInput('1팀')).toHaveValue('16,667');
    expect(shareInput('5팀')).toHaveValue('16,666');
    // 몫이 없는 보관 팀은 줄이 없다
    expect(screen.queryByRole('textbox', { name: '옛 9팀' })).toBeNull();
    expect(screen.getByText(/임시 계산 중입니다/)).toBeInTheDocument();
    expect(screen.getByText(/— 맞습니다/)).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it('합이 포함 통수와 다르면 저장이 막히고 모자란 양을 보인다', async () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod]} />);
    const input = shareInput('1팀');
    await userEvent.clear(input);
    await userEvent.type(input, '16665');
    expect(input).toHaveValue('16,665');
    expect(screen.getByText(/2통 모자랍니다/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    await userEvent.clear(input);
    await userEvent.type(input, '16669');
    expect(screen.getByText(/2통 넘습니다/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('숫자가 아닌 글자는 몫 칸에 들어가지 않는다', async () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod]} />);
    const input = shareInput('3팀');
    await userEvent.clear(input);
    await userEvent.type(input, '-1.5a');
    expect(input).toHaveValue('15');
  });

  it('「균등으로 채우기」는 고친 값을 균등 분할로 되돌려 저장을 연다', async () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod]} />);
    await userEvent.clear(shareInput('1팀'));
    expect(saveButton()).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: '균등으로 채우기' }));
    expect(shareInput('1팀')).toHaveValue('16,667');
    expect(saveButton()).toBeEnabled();
  });

  it('저장하면 보이는 팀의 몫을 모두 보내고 화면을 새로 받는다', async () => {
    saveMock.mockResolvedValue({ ok: true });
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod]} />);
    await userEvent.clear(shareInput('1팀'));
    await userEvent.type(shareInput('1팀'), '20000');
    await userEvent.clear(shareInput('5팀'));
    await userEvent.type(shareInput('5팀'), '13333');
    await userEvent.click(saveButton());

    expect(saveMock).toHaveBeenCalledWith({
      periodId: 'p-now',
      shares: [
        { teamId: 't1', shareEmails: 20_000 },
        { teamId: 't3', shareEmails: 16_667 },
        { teamId: 't5', shareEmails: 13_333 },
      ],
    });
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(await screen.findByText(/몫을 저장했습니다/)).toBeInTheDocument();
  });

  it('저장에 실패해도 고친 입력이 남고 오류를 보인다', async () => {
    saveMock.mockRejectedValue(new Error('합이 포함 통수 50,000과 같아야 합니다(지금 49,999).'));
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod]} />);
    await userEvent.clear(shareInput('1팀'));
    await userEvent.type(shareInput('1팀'), '20000');
    await userEvent.clear(shareInput('5팀'));
    await userEvent.type(shareInput('5팀'), '13333');
    await userEvent.click(saveButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('지금 49,999');
    expect(shareInput('1팀')).toHaveValue('20,000');
    expect(shareInput('5팀')).toHaveValue('13,333');
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it('저장한 기간은 저장한 몫을 보이고, 몫이 남은 보관 팀도 줄로 보이며, 확정 주기 안내를 보인다', () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod, oldPeriod]} defaultPeriodId="p-old" />);
    expect(shareInput('1팀')).toHaveValue('20,000');
    expect(shareInput('옛 9팀')).toHaveValue('10,000');
    expect(screen.getByText(/확정된 주기 숫자는 바뀌지 않습니다/)).toBeInTheDocument();
    expect(screen.queryByText(/임시 계산 중입니다/)).toBeNull();
  });

  it('기간을 바꿨다 돌아와도 고친 값이 남는다', async () => {
    render(<TeamManageSharesTab teams={teams} periods={[currentPeriod, oldPeriod]} />);
    await userEvent.clear(shareInput('1팀'));
    await userEvent.type(shareInput('1팀'), '1');

    await userEvent.click(screen.getByRole('combobox', { name: '요금제 기간' }));
    await userEvent.click(await screen.findByRole('option', { name: /2026-01-15부터/ }));
    expect(shareInput('1팀')).toHaveValue('20,000');

    await userEvent.click(screen.getByRole('combobox', { name: '요금제 기간' }));
    await userEvent.click(await screen.findByRole('option', { name: /2026-05-21부터/ }));
    expect(shareInput('1팀')).toHaveValue('1');
  });

  it('요금제 기간이 없으면 등록을 안내한다', () => {
    render(<TeamManageSharesTab teams={teams} periods={[]} />);
    expect(screen.getByText(/요금제 기간이 없습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '몫 저장' })).toBeNull();
  });
});

describe('몫 미정 경고 띠의 「몫 정하기」', () => {
  const cycle: CycleSummary = {
    cycleKey: '2026-02-15T00:00:00.000Z',
    startedAt: new Date('2026-02-15T00:00:00Z'),
    endsAt: new Date('2026-03-15T00:00:00Z'),
    startLabel: '2026-02-15 09:00',
    endLabel: '2026-03-15 08:59',
    planLabel: 'Pro 50K',
    billingDayOfMonth: 15,
    includedEmails: 50_000,
    overagePer1kKrw: 1_300,
    isCurrent: false,
    totalBillable: 0,
    overageCount: 0,
    overageBundles: 0,
    overageCostKrw: 0,
    commonOverageCostKrw: 0,
    monthlyFeeKrw: 28_000,
    totalCostKrw: 28_000,
    teams: [],
    unassigned: { sent: 0, receivedCount: 0, forwardedCount: 0, surveys: [] },
    shareStatus: 'provisional-equal',
    settlement: null,
    canConfirm: false,
    confirmRecommendedAfter: new Date('2026-03-16T00:00:00Z'),
    settlementFingerprint: 'fp-test',
    campaigns: [],
  };

  const overview: TeamManageOverview = {
    teams,
    surveys: [],
    periods: [currentPeriod, { ...oldPeriod, savedShares: null, hasConfirmedCycle: false }],
  };

  it('몫 탭을 그 주기가 든 요금제 기간으로 연다', async () => {
    render(
      <TeamManageProvider overview={overview}>
        <CycleSummaryTable cycle={cycle} />
      </TeamManageProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: '몫 정하기' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: '몫' })).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('combobox', { name: '요금제 기간' })).toHaveTextContent('2026-01-15부터');
  });
});
