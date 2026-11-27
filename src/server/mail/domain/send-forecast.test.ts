import { describe, expect, it } from 'vitest';

import { forecastSend, type SendForecastBasis } from './send-forecast';

const PLAN = { includedEmails: 50_000, overagePer1kKrw: 1_300, monthlyFeeKrw: 28_000 };

function basis(overrides: Partial<SendForecastBasis> = {}): SendForecastBasis {
  return {
    plan: PLAN,
    teams: [
      { teamId: 't1', name: '1팀', sortOrder: 0, share: 25_000, sent: 10_000 },
      { teamId: 't3', name: '3팀', sortOrder: 1, share: 25_000, sent: 5_000 },
    ],
    unassignedSent: 1_000,
    surveyTeam: { teamId: 't1', name: '1팀' },
    shareStatus: 'saved',
    ...overrides,
  };
}

describe('forecastSend — 단체 메일 발송 확인 창의 정산 예측', () => {
  it('포함 통수 안이면 남은 포함 통수·팀 남은 몫을 보이고 예상 초과는 0', () => {
    const f = forecastSend(basis(), 2_000);
    expect(f.remainingIncluded).toBe(34_000); // 50,000 − (10,000 + 5,000 + 1,000)
    expect(f.team).toEqual({ name: '1팀', remainingShare: 15_000 });
    expect(f.projectedOverage).toBe(0);
    expect(f.projectedOverageBundles).toBe(0);
    expect(f.projectedOverageCostKrw).toBe(0);
    expect(f.shareStatus).toBe('saved');
  });

  it('남은 포함 통수는 0 에서 멈춘다 — 이미 넘긴 주기', () => {
    const f = forecastSend(basis({ unassignedSent: 40_000 }), 10);
    expect(f.remainingIncluded).toBe(0);
    // 55,000 + 10 − 50,000
    expect(f.projectedOverage).toBe(5_010);
    expect(f.projectedOverageBundles).toBe(6);
    expect(f.projectedOverageCostKrw).toBe(7_800);
  });

  it('몫을 이미 넘긴 팀은 남은 몫이 음수다', () => {
    const f = forecastSend(
      basis({
        teams: [
          { teamId: 't1', name: '1팀', sortOrder: 0, share: 25_000, sent: 26_200 },
          { teamId: 't3', name: '3팀', sortOrder: 1, share: 25_000, sent: 0 },
        ],
        unassignedSent: 0,
      }),
      100,
    );
    expect(f.team).toEqual({ name: '1팀', remainingShare: -1_200 });
    // 주기 전체는 아직 포함 통수 안 — 몫을 넘겨도 돈이 안 나간다
    expect(f.projectedOverage).toBe(0);
    expect(f.projectedOverageCostKrw).toBe(0);
  });

  it('이번 발송으로 묶음 경계를 넘으면 묶음이 하나 는다', () => {
    // 지금 51,000 → 이미 1묶음. 1통만 더 보내도 51,001 → 2묶음.
    const atEdge = basis({ unassignedSent: 36_000 });
    expect(forecastSend(atEdge, 0).projectedOverageBundles).toBe(1);
    const f = forecastSend(atEdge, 1);
    expect(f.projectedOverage).toBe(1_001);
    expect(f.projectedOverageBundles).toBe(2);
    expect(f.projectedOverageCostKrw).toBe(2_600);
  });

  it('포함 통수 정확히 50,000 까지는 초과가 없고 50,001 부터 1묶음', () => {
    const b = basis({ unassignedSent: 35_000 }); // 지금 50,000
    expect(forecastSend(b, 0).projectedOverage).toBe(0);
    expect(forecastSend(b, 0).remainingIncluded).toBe(0);
    const f = forecastSend(b, 1);
    expect(f.projectedOverage).toBe(1);
    expect(f.projectedOverageBundles).toBe(1);
    expect(f.projectedOverageCostKrw).toBe(1_300);
  });

  it('팀 없는 설문은 team 이 null 이고 이번 발송은 미배정으로 더한다', () => {
    const f = forecastSend(basis({ surveyTeam: null, unassignedSent: 35_000 }), 2_500);
    expect(f.team).toBeNull();
    expect(f.projectedOverage).toBe(2_500);
    expect(f.projectedOverageBundles).toBe(3);
  });

  it('정산 줄에 없는 팀(보낸 것도 몫도 없는 보관 팀)은 몫 0 · 보낸 0 으로 본다', () => {
    const f = forecastSend(basis({ surveyTeam: { teamId: 't-archived', name: '옛 2팀' } }), 300);
    expect(f.team).toEqual({ name: '옛 2팀', remainingShare: 0 });
    expect(f.remainingIncluded).toBe(34_000);
  });

  it('몫 출처를 그대로 싣는다 — 몫 미정이면 균등 임시 계산', () => {
    expect(forecastSend(basis({ shareStatus: 'provisional-equal' }), 1).shareStatus).toBe('provisional-equal');
  });

  it('보낼 통수가 음수·소수로 와도 0 이상 정수로 접는다', () => {
    expect(forecastSend(basis({ unassignedSent: 35_000 }), -5).projectedOverage).toBe(0);
    expect(forecastSend(basis({ unassignedSent: 35_000 }), 1.7).projectedOverage).toBe(1);
  });
});
