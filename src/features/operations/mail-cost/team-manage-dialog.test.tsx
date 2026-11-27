import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import { TeamManageButton, TeamManageProvider } from '@/features/operations/mail-cost/team-manage-dialog';
import type { CycleSummary, TeamManageOverview } from '@/shared/contracts/mail-io';

const { assignMock, reorderMock, refreshMock } = vi.hoisted(() => ({
  assignMock: vi.fn(),
  reorderMock: vi.fn(),
  refreshMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    mail: {
      billing: {
        teams: {
          create: vi.fn(),
          rename: vi.fn(),
          setArchived: vi.fn(),
          reorder: reorderMock,
          assignSurveys: assignMock,
        },
      },
    },
  },
}));

beforeAll(() => {
  // Radix Select 가 jsdom 에 없는 포인터 캡처·스크롤 API 를 부른다.
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

const overview: TeamManageOverview = {
  teams: [
    { id: 't1', name: '1팀', sortOrder: 0, archivedAt: null, surveyCount: 1 },
    { id: 't3', name: '3팀', sortOrder: 1, archivedAt: null, surveyCount: 0 },
    { id: 't9', name: '옛 9팀', sortOrder: 2, archivedAt: new Date('2026-10-01T00:00:00Z'), surveyCount: 1 },
  ],
  surveys: [
    { surveyId: 's1', title: '형사사법포털 조사', createdAt: new Date('2026-10-01T00:00:00Z'), teamId: null, lastSentAt: new Date('2026-11-25T00:00:00Z') },
    { surveyId: 's2', title: '게임산업 만족도', createdAt: new Date('2026-09-01T00:00:00Z'), teamId: 't1', lastSentAt: new Date('2026-11-20T00:00:00Z') },
    { surveyId: 's3', title: '옛 조사', createdAt: new Date('2026-01-01T00:00:00Z'), teamId: 't9', lastSentAt: null },
  ],
  periods: [],
};

function renderDialog(data: TeamManageOverview = overview) {
  render(
    <TeamManageProvider overview={data}>
      <TeamManageButton />
    </TeamManageProvider>,
  );
}

async function openTab(name: '팀' | '설문') {
  await userEvent.click(screen.getByRole('button', { name: '팀 관리' }));
  const dialog = await screen.findByRole('dialog');
  if (name === '설문') await userEvent.click(within(dialog).getByRole('tab', { name: '설문' }));
  return dialog;
}

function surveyRows(dialog: HTMLElement): string[] {
  return within(dialog)
    .getAllByRole('rowheader')
    .map((th) => th.textContent ?? '');
}

describe('팀 관리 창', () => {
  beforeEach(() => vi.clearAllMocks());

  it('탭 셋(팀·몫·설문)을 그린다', async () => {
    renderDialog();
    const dialog = await openTab('팀');
    expect(within(dialog).getAllByRole('tab').map((t) => t.textContent)).toEqual(['팀', '몫', '설문']);
  });

  describe('설문 탭', () => {
    it('보관된 팀은 지정할 팀 목록에서 고를 수 없다', async () => {
      renderDialog();
      const dialog = await openTab('설문');
      fireEvent.keyDown(within(dialog).getByRole('combobox', { name: '지정할 팀' }), { key: 'Enter' });
      const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
      expect(options).toEqual(['1팀', '3팀', '미배정으로 되돌리기']);
      expect(options).not.toContain('옛 9팀');
    });

    it('「미배정만」을 켜면 팀이 없는 설문만 남는다', async () => {
      renderDialog();
      const dialog = await openTab('설문');
      expect(surveyRows(dialog)).toEqual(['형사사법포털 조사', '게임산업 만족도', '옛 조사']);
      await userEvent.click(within(dialog).getByRole('checkbox', { name: /미배정만/ }));
      expect(surveyRows(dialog)).toEqual(['형사사법포털 조사']);
    });

    it('검색어로 제목을 거르고, 거른 뒤에도 고른 설문은 남는다', async () => {
      renderDialog();
      const dialog = await openTab('설문');
      await userEvent.click(within(dialog).getByRole('checkbox', { name: '「게임산업 만족도」 고르기' }));
      await userEvent.type(within(dialog).getByRole('searchbox', { name: '설문 제목 검색' }), '형사');
      expect(surveyRows(dialog)).toEqual(['형사사법포털 조사']);
      expect(within(dialog).getByText(/설문 1개 고름/)).toHaveTextContent('지금 목록 밖 1개 포함');
    });

    it('지정에 실패하면 고른 설문이 풀리지 않고 오류를 보인다', async () => {
      assignMock.mockRejectedValueOnce(new Error('보관된 팀에는 설문을 새로 지정할 수 없습니다.'));
      renderDialog();
      const dialog = await openTab('설문');
      const box = within(dialog).getByRole('checkbox', { name: '「형사사법포털 조사」 고르기' });
      await userEvent.click(box);
      fireEvent.keyDown(within(dialog).getByRole('combobox', { name: '지정할 팀' }), { key: 'Enter' });
      await userEvent.click(await screen.findByRole('option', { name: '3팀' }));
      await userEvent.click(within(dialog).getByRole('button', { name: '지정' }));

      expect(await within(dialog).findByRole('alert')).toHaveTextContent('보관된 팀에는');
      expect(assignMock).toHaveBeenCalledWith({ surveyIds: ['s1'], teamId: 't3' });
      expect(box).toBeChecked();
      expect(within(dialog).getByRole('button', { name: '지정' })).toBeEnabled();
      expect(refreshMock).not.toHaveBeenCalled();
    });

    it('지정에 성공하면 선택을 비우고 화면을 새로 받는다', async () => {
      assignMock.mockResolvedValueOnce({ ok: true });
      renderDialog();
      const dialog = await openTab('설문');
      const box = within(dialog).getByRole('checkbox', { name: '「게임산업 만족도」 고르기' });
      await userEvent.click(box);
      fireEvent.keyDown(within(dialog).getByRole('combobox', { name: '지정할 팀' }), { key: 'Enter' });
      await userEvent.click(await screen.findByRole('option', { name: '미배정으로 되돌리기' }));
      await userEvent.click(within(dialog).getByRole('button', { name: '지정' }));

      await waitFor(() => expect(refreshMock).toHaveBeenCalled());
      expect(assignMock).toHaveBeenCalledWith({ surveyIds: ['s2'], teamId: null });
      expect(box).not.toBeChecked();
      expect(within(dialog).getByRole('status')).toHaveTextContent('설문 1개를 미배정으로 되돌렸습니다.');
    });
  });

  describe('팀 탭', () => {
    it('보관된 팀은 맨 아래에 순서 없이 흐리게 놓이고 되살리기만 있다', async () => {
      renderDialog();
      const dialog = await openTab('팀');
      expect(surveyRows(dialog)).toEqual(['1팀', '3팀', '옛 9팀보관됨']);
      expect(within(dialog).queryByRole('button', { name: '「옛 9팀」 위로' })).toBeNull();
      expect(within(dialog).getByRole('button', { name: '「옛 9팀」 되살리기' })).toBeInTheDocument();
    });

    it('순서를 바꾸면 보관 팀까지 포함한 전체 목록을 보내고 먼저 옮겨 보인다', async () => {
      reorderMock.mockResolvedValueOnce({ ok: true });
      renderDialog();
      const dialog = await openTab('팀');
      const down = within(dialog).getByRole('button', { name: '「1팀」 아래로' });
      await userEvent.click(down);
      expect(reorderMock).toHaveBeenCalledWith({ ids: ['t3', 't1', 't9'] });
      expect(surveyRows(dialog)).toEqual(['3팀', '1팀', '옛 9팀보관됨']);
      // 맨 아래에 닿아 아래로 버튼이 막혔으니 같은 팀의 위로 버튼에 포커스가 간다
      await waitFor(() => expect(within(dialog).getByRole('button', { name: '「1팀」 위로' })).toHaveFocus());
    });

    it('순서 저장이 실패하면 원래 순서로 되돌린다', async () => {
      reorderMock.mockRejectedValueOnce(new Error('그사이 팀 목록이 바뀌었습니다.'));
      renderDialog();
      const dialog = await openTab('팀');
      await userEvent.click(within(dialog).getByRole('button', { name: '「1팀」 아래로' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('그사이 팀 목록이 바뀌었습니다.');
      expect(surveyRows(dialog)).toEqual(['1팀', '3팀', '옛 9팀보관됨']);
    });
  });
});

describe('미배정 경고 띠의 「팀 관리에서 지정」', () => {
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
    totalBillable: 100,
    overageCount: 0,
    overageBundles: 0,
    overageCostKrw: 0,
    commonOverageCostKrw: 0,
    monthlyFeeKrw: 28_000,
    totalCostKrw: 28_000,
    teams: [],
    unassigned: { sent: 100, receivedCount: 0, forwardedCount: 0, surveys: [{ surveyId: 's1', title: '형사사법포털 조사', count: 100 }] },
    shareStatus: 'saved',
    settlement: null,
    canConfirm: false,
    confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
    settlementFingerprint: 'fp-test',
    campaigns: [],
  };

  it('설문 탭을 「미배정만」 켠 채로 연다', async () => {
    render(
      <TeamManageProvider overview={overview}>
        <CycleSummaryTable cycle={cycle} />
      </TeamManageProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: '팀 관리에서 지정' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: '설문' })).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('checkbox', { name: /미배정만/ })).toBeChecked();
    expect(surveyRows(dialog)).toEqual(['형사사법포털 조사']);
  });

  it('창이 없는 자리에서는 버튼을 그리지 않는다', () => {
    render(<CycleSummaryTable cycle={cycle} />);
    expect(screen.queryByRole('button', { name: '팀 관리에서 지정' })).toBeNull();
  });
});
