import { describe, expect, it } from 'vitest';

import { equalShares, resolveCycleShares, settleCycle } from './team-settlement';

const PLAN = { includedEmails: 50_000, overagePer1kKrw: 1_300, monthlyFeeKrw: 28_000 };

function team(teamId: string, share: number, sent: number, sortOrder = 0) {
  return { teamId, name: `${teamId}팀`, sortOrder, share, sent };
}

describe('settleCycle — 팀별 정산', () => {
  it('주기 전체가 포함 통수 안이면 한 팀이 몫의 두 배를 써도 아무도 내지 않는다', () => {
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 25_000), team('3', 12_500, 1_000), team('5', 12_500, 0), team('6', 12_500, 0)],
      unassignedSent: 0,
    });

    expect(result.totalBillable).toBe(26_000);
    expect(result.overageCount).toBe(0);
    expect(result.overageCostKrw).toBe(0);
    expect(result.teams.map((t) => t.costKrw)).toEqual([0, 0, 0, 0]);
    expect(result.teams[0]?.overShare).toBe(12_500);
    expect(result.totalCostKrw).toBe(28_000);
  });
});

describe('settleCycle — 묶음 올림', () => {
  const four = (sent: number) => [team('1', 12_500, sent), team('3', 12_500, 0), team('5', 12_500, 0), team('6', 12_500, 0)];

  it.each([
    [50_000, 0, 0],
    [50_001, 1, 1_300],
    [51_000, 1, 1_300],
    [51_001, 2, 2_600],
  ])('총 %i통이면 %i묶음 %i원', (sent, bundles, cost) => {
    const result = settleCycle({ plan: PLAN, teams: four(sent), unassignedSent: 0 });
    expect(result.overageBundles).toBe(bundles);
    expect(result.overageCostKrw).toBe(cost);
    expect(result.teams[0]?.costKrw).toBe(cost);
    expect(result.totalCostKrw).toBe(28_000 + cost);
  });
});

describe('settleCycle — 몫을 넘긴 팀끼리 넘긴 비율로', () => {
  it('몫을 넘긴 팀이 하나면 그 팀이 초과 비용을 다 낸다', () => {
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 40_000), team('3', 12_500, 5_000), team('5', 12_500, 4_000), team('6', 12_500, 2_000)],
      unassignedSent: 0,
    });
    expect(result.overageCount).toBe(1_000);
    expect(result.teams.map((t) => t.costKrw)).toEqual([1_300, 0, 0, 0]);
  });

  it('둘이 넘기면 넘긴 양 비율로 나누고 원 단위 나머지는 나머지가 큰 팀이 갖는다', () => {
    // 넘긴 양 17,500 : 12,500 = 7 : 5, 초과 8,000통 = 8묶음 10,400원 → 6,066.67 / 4,333.33
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 30_000), team('3', 12_500, 25_000), team('5', 12_500, 3_000), team('6', 12_500, 0)],
      unassignedSent: 0,
    });
    expect(result.overageCostKrw).toBe(10_400);
    expect(result.teams.map((t) => t.overShare)).toEqual([17_500, 12_500, 0, 0]);
    expect(result.teams.map((t) => t.costKrw)).toEqual([6_067, 4_333, 0, 0]);
    expect(result.commonOverageCostKrw).toBe(0);
  });

  it('나머지가 같으면 넘긴 양이 큰 팀이 1원을 갖는다', () => {
    // 넘긴 양 17,500 : 2,500 = 7 : 1, 1,300원 → 1,137.5 / 162.5
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 30_000), team('3', 12_500, 15_000), team('5', 12_500, 4_000), team('6', 12_500, 2_000)],
      unassignedSent: 0,
    });
    expect(result.teams.map((t) => t.costKrw)).toEqual([1_138, 162, 0, 0]);
  });

  it('미배정 통수는 초과량에 들고, 비용은 몫을 넘긴 팀이 낸다', () => {
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 13_000), team('3', 12_500, 12_000), team('5', 12_500, 12_000), team('6', 12_500, 12_000)],
      unassignedSent: 2_000,
    });
    expect(result.totalBillable).toBe(51_000);
    expect(result.teams.map((t) => t.costKrw)).toEqual([1_300, 0, 0, 0]);
  });

  it('몫을 넘긴 팀이 없는데 미배정이 주기를 넘기면 초과 비용은 공통비로 남는다', () => {
    const result = settleCycle({
      plan: PLAN,
      teams: [team('1', 12_500, 12_000), team('3', 12_500, 12_000), team('5', 12_500, 12_000), team('6', 12_500, 12_000)],
      unassignedSent: 3_000,
    });
    expect(result.overageCostKrw).toBe(1_300);
    expect(result.teams.map((t) => t.costKrw)).toEqual([0, 0, 0, 0]);
    expect(result.commonOverageCostKrw).toBe(1_300);
  });

  it('팀이 하나도 없으면 전부 미배정이고 초과 비용은 공통비다', () => {
    const result = settleCycle({ plan: PLAN, teams: [], unassignedSent: 52_500 });
    expect(result.overageBundles).toBe(3);
    expect(result.commonOverageCostKrw).toBe(3_900);
    expect(result.teams).toEqual([]);
  });

  it('무작위 입력에서도 팀 부담 합 + 공통비 = 초과 비용이고 몫 안의 팀은 0원이다', () => {
    let seed = 42;
    const rand = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % max;
    };
    for (let round = 0; round < 500; round += 1) {
      const count = rand(6);
      const teams = Array.from({ length: count }, (_, i) => team(`t${i}`, rand(30_000), rand(60_000), rand(3)));
      const result = settleCycle({
        plan: { includedEmails: rand(80_000), overagePer1kKrw: rand(5_000), monthlyFeeKrw: 28_000 },
        teams,
        unassignedSent: rand(20_000),
      });
      const teamSum = result.teams.reduce((sum, t) => sum + t.costKrw, 0);
      expect(teamSum + result.commonOverageCostKrw).toBe(result.overageCostKrw);
      for (const t of result.teams) {
        expect(t.costKrw).toBeGreaterThanOrEqual(0);
        if (t.sent <= t.share) expect(t.costKrw).toBe(0);
      }
    }
  });
});

describe('equalShares', () => {
  it('나머지는 순서가 앞인 팀부터 1통씩 받는다', () => {
    const shares = equalShares(50_000, [
      { teamId: 'c', sortOrder: 2 },
      { teamId: 'a', sortOrder: 0 },
      { teamId: 'b', sortOrder: 1 },
    ]);
    expect([...shares.entries()]).toEqual([
      ['a', 16_667],
      ['b', 16_667],
      ['c', 16_666],
    ]);
  });

  it('네 팀이면 12,500씩이고 팀이 없으면 비어 있다', () => {
    const four = ['1', '3', '5', '6'].map((teamId, sortOrder) => ({ teamId, sortOrder }));
    expect([...equalShares(50_000, four).values()]).toEqual([12_500, 12_500, 12_500, 12_500]);
    expect(equalShares(50_000, []).size).toBe(0);
  });
});

describe('resolveCycleShares — 주기의 팀 몫', () => {
  const teams = [
    { teamId: 'a', sortOrder: 0, archived: false },
    { teamId: 'b', sortOrder: 1, archived: false },
    { teamId: 'z', sortOrder: 2, archived: true },
  ];

  it('저장한 몫이 있으면 그것을 쓰고 빠진 팀은 0이다', () => {
    const { shareStatus, shareOf } = resolveCycleShares({
      includedEmails: 50_000,
      saved: new Map([['a', 30_000], ['b', 20_000]]),
      teams,
    });
    expect(shareStatus).toBe('saved');
    expect([shareOf('a'), shareOf('b'), shareOf('z')]).toEqual([30_000, 20_000, 0]);
  });

  it('저장한 몫이 없으면 보관하지 않은 팀끼리 균등이다', () => {
    const { shareStatus, shareOf } = resolveCycleShares({ includedEmails: 50_000, saved: new Map(), teams });
    expect(shareStatus).toBe('provisional-equal');
    expect([shareOf('a'), shareOf('b'), shareOf('z')]).toEqual([25_000, 25_000, 0]);
  });

  it('보관하지 않은 팀이 없으면 no-teams 이고 몫은 모두 0이다', () => {
    const { shareStatus, shareOf } = resolveCycleShares({
      includedEmails: 50_000,
      saved: undefined,
      teams: [{ teamId: 'z', sortOrder: 0, archived: true }],
    });
    expect(shareStatus).toBe('no-teams');
    expect(shareOf('z')).toBe(0);
  });
});
