import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('channel=sms'),
}));

import type {
  SmsMonthOverview,
  SmsMonthSummary,
  SmsTeamUsageRow,
  SmsUsageCounts,
} from '@/shared/contracts/sms-io';

import { BillingChannelTabs } from './billing-channel-tabs';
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

const team = (over: Partial<SmsTeamUsageRow> & Pick<SmsTeamUsageRow, 'teamId' | 'name'>): SmsTeamUsageRow => ({
  archived: false,
  ...zero,
  ...over,
});

function summary(over: Partial<SmsMonthSummary> = {}): SmsMonthSummary {
  return {
    monthKey: '2026-11',
    monthStart: new Date('2026-10-31T15:00:00Z'),
    monthEnd: new Date('2026-11-30T15:00:00Z'),
    startLabel: '2026-11-01',
    endLabel: '2026-11-30',
    isCurrent: false,
    teams: [
      team({
        teamId: 't1',
        name: '1팀',
        sent: 4210,
        deliveredRcs: 2560,
        deliveredLms: 1500,
        failed: 150,
        testSent: 20,
        costKrw: 183_900,
        provisionalBatches: 2,
        averageUnitPriceKrw: 44.66,
      }),
      team({ teamId: 't5', name: '5팀' }),
    ],
    unassigned: {
      ...zero,
      sent: 120,
      deliveredLms: 116,
      failed: 4,
      costKrw: 5400,
      averageUnitPriceKrw: 45,
      surveys: [{ surveyId: 's9', title: '공공기관 고객만족도', sent: 120 }],
    },
    total: { ...zero, sent: 4330, deliveredRcs: 2560, deliveredLms: 1616, failed: 154, testSent: 20, resultPending: 0, costKrw: 189_300, provisionalBatches: 2, averageUnitPriceKrw: 44.7 },
    pendingBatches: 3,
    overdueBatches: 1,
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
        firstSentAt: new Date('2026-11-29T01:00:00Z'),
        sent: 620,
        costKrw: 27_900,
        provisional: true,
        provisionalBatches: 2,
      },
      {
        campaignId: 'cs',
        surveyId: 's1',
        surveyTitle: '2026 중소기업 실태조사',
        surveyDeleted: true,
        teamName: '1팀',
        kind: 'single',
        runNumber: 1_000_001,
        isTest: true,
        status: 'completed',
        firstSentAt: new Date('2026-11-08T07:00:00Z'),
        sent: 12,
        costKrw: 540,
        provisional: false,
        provisionalBatches: 0,
      },
    ],
    surveys: [],
    canConfirm: false,
    confirmBlock: 'pending_batches',
    ...over,
  };
}

function overview(over: Partial<SmsMonthSummary> = {}, hasAnySms = true): SmsMonthOverview {
  const s = summary(over);
  return {
    months: [
      { monthKey: '2026-12', startLabel: '2026-12-01', endLabel: '2026-12-31', isCurrent: true, totalCostKrw: 0, provisional: false },
      { monthKey: s.monthKey, startLabel: s.startLabel, endLabel: s.endLabel, isCurrent: s.isCurrent, totalCostKrw: s.total.costKrw, provisional: true },
    ],
    summary: s,
    hasAnySms,
  };
}

const OK_PRICE = { kind: 'ok', lms: 45, rcsLms: 45 } as const;

describe('BillingChannelTabs — 메일 | 문자 탭은 주소 링크다', () => {
  it('지금 탭에 aria-current 를 달고, 문자 탭은 같은 주소의 channel=sms 다', () => {
    render(<BillingChannelTabs active="sms" />);
    const nav = screen.getByRole('navigation', { name: '발송 채널' });
    const mail = within(nav).getByRole('link', { name: '메일' });
    const sms = within(nav).getByRole('link', { name: '문자' });
    expect(mail).toHaveAttribute('href', '/billing/mail-cost');
    expect(mail).not.toHaveAttribute('aria-current');
    expect(sms).toHaveAttribute('href', '/billing/mail-cost?channel=sms');
    expect(sms).toHaveAttribute('aria-current', 'page');
  });

  it('메일 탭이 지금 탭이면 메일 링크에 aria-current 가 붙는다', () => {
    render(<BillingChannelTabs active="mail" />);
    expect(screen.getByRole('link', { name: '메일' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: '문자' })).not.toHaveAttribute('aria-current');
  });
});

describe('SmsCostTab — 문자 달 카드', () => {
  it('팀별 사용량 표 — 팀 · 미배정 · 합계와 잠정 표시 · 평균 단가', () => {
    render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage />);
    const table = screen.getByRole('table', { name: /팀별 사용량/ });

    const one = within(table).getByRole('row', { name: /1팀/ });
    expect(one).toHaveTextContent('4,210');
    expect(one).toHaveTextContent('183,900원');
    expect(one).toHaveTextContent('잠정 포함');
    expect(one).toHaveTextContent('44.7원');

    const five = within(table).getByRole('row', { name: /5팀/ });
    expect(five).toHaveTextContent('0원');
    expect(five).not.toHaveTextContent('잠정 포함');

    expect(within(table).getByRole('row', { name: /미배정/ })).toHaveTextContent('5,400원');
    const total = within(table).getByRole('row', { name: /합계/ });
    expect(total).toHaveTextContent('189,300원');
    expect(total).toHaveTextContent('잠정 3묶음 · 미정 1');
  });

  it('끝난 달에 잠정이 남으면 잠정 · 과금 미정 · 미배정 알림을 보인다', () => {
    render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage />);
    const notes = screen.getAllByRole('note').map((n) => n.textContent ?? '');
    expect(notes.some((t) => t.includes('발송 묶음 3건이 있어 정산을 확정할 수 없습니다'))).toBe(true);
    expect(notes.some((t) => t.includes('5회차(1팀) 2건'))).toBe(true);
    expect(notes.some((t) => t.includes('과금 미정 1건'))).toBe(true);
    expect(notes.some((t) => t.includes('팀이 정해지지 않은 설문 1개가 보냈습니다') && t.includes('공공기관 고객만족도'))).toBe(true);
  });

  it('진행 중인 달의 잠정은 알림 없이 「잠정 포함」 표시만 둔다', () => {
    render(
      <SmsCostTab
        overview={overview({ isCurrent: true, overdueBatches: 0, confirmBlock: 'month_not_ended', unassigned: { ...zero, surveys: [] } })}
        unitPrice={OK_PRICE}
        canManage
      />,
    );
    expect(screen.queryAllByRole('note')).toHaveLength(0);
    const table = screen.getByRole('table', { name: /팀별 사용량/ });
    expect(within(table).getByRole('row', { name: /1팀/ })).toHaveTextContent('잠정 포함');
  });

  it('슈퍼어드민에게는 꺼진 확정 버튼과 꺼진 이유가 글자로 보인다', () => {
    render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage />);
    const button = screen.getByRole('button', { name: '정산 확정' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('과금이 정해지지 않은 묶음 3건이 남아 확정할 수 없습니다');
  });

  it('진행 중인 달은 「달이 끝난 뒤 확정」 이유를 보인다', () => {
    render(
      <SmsCostTab overview={overview({ isCurrent: true, confirmBlock: 'month_not_ended' })} unitPrice={OK_PRICE} canManage />,
    );
    expect(screen.getByRole('button', { name: '정산 확정' })).toHaveAccessibleDescription(
      '진행 중인 달은 확정할 수 없습니다 — 달이 끝난 뒤 확정합니다',
    );
  });

  it('슈퍼어드민이 아니면 확정 버튼이 없다', () => {
    render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage={false} />);
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
  });

  it('회차별 발송 — 회차 이름 · 테스트 · 지운 설문 · 잠정', () => {
    render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage />);
    const table = screen.getByRole('table', { name: /회차별 발송/ });
    const five = within(table).getByRole('row', { name: /5회차/ });
    expect(within(five).getByRole('link', { name: '2026 중소기업 실태조사' })).toHaveAttribute(
      'href',
      '/surveys/s1/operations/sms/campaigns/c5',
    );
    expect(five).toHaveTextContent('27,900원잠정');
    const single = within(table).getByRole('row', { name: /단건/ });
    expect(single).toHaveTextContent('테스트');
    expect(single).toHaveTextContent('지운 설문');
    expect(within(single).queryByRole('link')).toBeNull();
  });

  it('지금 단가 한 줄 — 단가 · 연결 전 · 조회 실패', () => {
    const { unmount } = render(<SmsCostTab overview={overview()} unitPrice={OK_PRICE} canManage={false} />);
    expect(screen.getByText(/지금 솔라피 단가/)).toHaveTextContent('LMS 45원 · RCS LMS 45원');
    unmount();

    const second = render(<SmsCostTab overview={overview()} unitPrice={{ kind: 'unavailable' }} canManage={false} />);
    expect(screen.getByText(/지금 단가를 불러오지 못했습니다/)).toBeInTheDocument();
    // 단가를 못 불러와도 표는 그린다
    expect(screen.getByRole('table', { name: /팀별 사용량/ })).toBeInTheDocument();
    second.unmount();

    render(<SmsCostTab overview={overview()} unitPrice={{ kind: 'not_connected' }} canManage={false} />);
    expect(screen.getByText(/솔라피 연결 전이라/)).toBeInTheDocument();
  });

  it('문자를 보낸 적이 없으면 빈 상태 문구만 보인다', () => {
    render(<SmsCostTab overview={overview({}, false)} unitPrice={{ kind: 'not_connected' }} canManage />);
    expect(screen.getByText(/아직 보낸 문자가 없습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: '정산 확정' })).toBeNull();
  });
});
