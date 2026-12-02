/**
 * 팀별 정산 — 한 결제 주기의 초과 비용을 팀에 나누는 순수 규칙 (ADR 0045, CONTEXT.md 「팀별 정산」).
 *
 * - 주기 전체가 포함 통수 안이면 아무도 내지 않는다. 한 팀이 몫의 두 배를 써도 실제로 나간 돈이 없다.
 * - 넘으면 실제 초과 비용(1,000통 묶음 올림 × 단가)을 **몫을 넘긴 팀끼리 넘긴 양의 비율로** 나눈다.
 *   「넘긴 양 × 단가」로 매기지 않는다 — 덜 쓴 팀의 남은 몫만큼은 돈이 나가지 않았다.
 * - 미배정(팀 없는 설문의 발송·받은 메일)은 통수와 초과량에 들고 청구는 없다.
 * - 몫을 넘긴 팀이 하나도 없는데 초과가 났으면(미배정이 넘긴 주기) 그 비용은 공통비로 남는다(PRD 결정 A).
 *
 * server-only·DB 의존 없음 — 화면 계약이 이 결과를 그대로 싣는다.
 */

/** 초과 요금이 매겨지는 묶음 크기 — Resend 는 1,000통 묶음 올림으로 청구한다. */
export const OVERAGE_BUNDLE_SIZE = 1_000;

export interface SettlementPlan {
  includedEmails: number;
  overagePer1kKrw: number;
  monthlyFeeKrw: number;
}

export interface SettlementTeamInput {
  teamId: string;
  name: string;
  /** 나머지 배분·동률 처리의 순서. 작을수록 앞. */
  sortOrder: number;
  /** 이 주기의 팀 몫(통). */
  share: number;
  /** 이 주기에 이 팀 설문이 보낸 통수. */
  sent: number;
}

export interface SettledTeam extends SettlementTeamInput {
  /** 몫을 넘긴 양 — 몫 안이면 0. */
  overShare: number;
  /** 이 팀이 내는 초과 비용(원). */
  costKrw: number;
}

export interface CycleSettlement {
  totalBillable: number;
  overageCount: number;
  overageBundles: number;
  overageCostKrw: number;
  /** 몫을 넘긴 팀이 없어 아무 팀에도 매기지 못한 초과 비용(원). */
  commonOverageCostKrw: number;
  teams: SettledTeam[];
  /** 기본료 + 초과 비용(원). */
  totalCostKrw: number;
}

const nonNegative = (n: number): number => Math.max(0, Math.trunc(n));

export function settleCycle(args: {
  plan: SettlementPlan;
  teams: readonly SettlementTeamInput[];
  unassignedSent: number;
}): CycleSettlement {
  const { plan, unassignedSent } = args;
  const teams = args.teams.map((t) => ({ ...t, share: nonNegative(t.share), sent: nonNegative(t.sent) }));

  const totalBillable = teams.reduce((sum, t) => sum + t.sent, 0) + nonNegative(unassignedSent);
  const overageCount = Math.max(0, totalBillable - nonNegative(plan.includedEmails));
  const overageBundles = Math.ceil(overageCount / OVERAGE_BUNDLE_SIZE);
  const overageCostKrw = overageBundles * nonNegative(plan.overagePer1kKrw);

  const overShares = teams.map((t) => Math.max(0, t.sent - t.share));
  const totalOverShare = overShares.reduce((sum, n) => sum + n, 0);

  const costs =
    overageCostKrw > 0 && totalOverShare > 0
      ? splitByLargestRemainder(overageCostKrw, overShares, teams)
      : teams.map(() => 0);
  const commonOverageCostKrw = overageCostKrw > 0 && totalOverShare === 0 ? overageCostKrw : 0;

  return {
    totalBillable,
    overageCount,
    overageBundles,
    overageCostKrw,
    commonOverageCostKrw,
    teams: teams.map((t, i) => ({ ...t, overShare: overShares[i] ?? 0, costKrw: costs[i] ?? 0 })),
    totalCostKrw: nonNegative(plan.monthlyFeeKrw) + overageCostKrw,
  };
}

/**
 * `total` 을 `weights` 비율로 원 단위에 나눈다 — 몫의 내림 합에서 모자란 원은 나머지가 큰 쪽부터,
 * 같으면 넘긴 양이 큰 팀 → `sortOrder` → `teamId` 순으로 1원씩. 합은 언제나 `total` 이다.
 */
function splitByLargestRemainder(
  total: number,
  weights: readonly number[],
  teams: readonly SettlementTeamInput[],
): number[] {
  const weightSum = weights.reduce((sum, w) => sum + w, 0);
  const floors = weights.map((w) => Math.floor((total * w) / weightSum));
  // 나머지는 (total * w) mod weightSum 으로 정수 비교한다 — 부동소수 오차로 순서가 뒤집히지 않게.
  const remainders = weights.map((w) => (total * w) % weightSum);
  let left = total - floors.reduce((sum, n) => sum + n, 0);
  const order = weights
    .map((_, i) => i)
    .filter((i) => (weights[i] ?? 0) > 0)
    .sort(
      (a, b) =>
        (remainders[b] ?? 0) - (remainders[a] ?? 0) ||
        (weights[b] ?? 0) - (weights[a] ?? 0) ||
        (teams[a]?.sortOrder ?? 0) - (teams[b]?.sortOrder ?? 0) ||
        (teams[a]?.teamId ?? '').localeCompare(teams[b]?.teamId ?? ''),
    );
  for (const i of order) {
    if (left <= 0) break;
    floors[i] = (floors[i] ?? 0) + 1;
    left -= 1;
  }
  return floors;
}

/** 몫의 출처 — 계약 `ShareStatus` 와 같은 세 값. */
export type CycleShareStatus = 'saved' | 'provisional-equal' | 'no-teams';

/**
 * 한 주기의 팀 몫을 정한다 — 그 요금제 기간에 저장한 몫이 있으면 그것(빠진 팀은 0), 없으면 활성 팀 균등(임시),
 * 활성 팀도 없으면 no-teams. 메일 비용 화면의 주기 집계와 단체 메일 발송 예측이 이 한 곳을 부른다.
 */
export function resolveCycleShares(args: {
  includedEmails: number;
  saved: ReadonlyMap<string, number> | undefined;
  teams: ReadonlyArray<{ teamId: string; sortOrder: number; archived: boolean }>;
}): { shareStatus: CycleShareStatus; shareOf: (teamId: string) => number } {
  const { saved } = args;
  if (saved && saved.size > 0) {
    return { shareStatus: 'saved', shareOf: (teamId) => saved.get(teamId) ?? 0 };
  }
  const active = args.teams.filter((t) => !t.archived);
  if (active.length > 0) {
    const equal = equalShares(args.includedEmails, active);
    return { shareStatus: 'provisional-equal', shareOf: (teamId) => equal.get(teamId) ?? 0 };
  }
  return { shareStatus: 'no-teams', shareOf: () => 0 };
}

/**
 * 포함 통수를 팀 수로 균등 분할한다 — 나머지는 `sortOrder` 앞 팀부터 1통씩.
 * 몫을 저장하지 않은 요금제 기간의 임시 계산과 「팀 몫」 창의 「균등으로 채우기」가 함께 쓴다.
 */
export function equalShares(
  includedEmails: number,
  teams: ReadonlyArray<{ teamId: string; sortOrder: number }>,
): Map<string, number> {
  const ordered = [...teams].sort((a, b) => a.sortOrder - b.sortOrder || a.teamId.localeCompare(b.teamId));
  const result = new Map<string, number>();
  if (ordered.length === 0) return result;
  const included = nonNegative(includedEmails);
  const base = Math.floor(included / ordered.length);
  let rest = included - base * ordered.length;
  for (const t of ordered) {
    result.set(t.teamId, base + (rest > 0 ? 1 : 0));
    if (rest > 0) rest -= 1;
  }
  return result;
}
