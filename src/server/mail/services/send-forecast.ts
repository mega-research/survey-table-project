import { asc, eq } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { billingTeamShares, billingTeamSurveys, billingTeams } from '@/db/schema';
import type { ShareStatus } from '@/shared/contracts/mail-io';

import type { SendForecastBasis } from '../domain/send-forecast';
import { equalShares, type SettlementTeamInput } from '../domain/team-settlement';
import { computeCycleBreakdown } from './billing-cycle-summary';
import { cycleStartFor, findPeriodFor, toPeriodSpecs } from './billing-cycles';

/**
 * 단체 메일 발송 확인 창의 정산 예측 재료 — 지금 주기의 팀별 정산(PRD §7).
 *
 * 메일 비용 화면과 같은 `computeCycleBreakdown` 에서 지금 주기를 골라 쓴다(판정 단일화).
 * 지금 주기에 나간 메일이 한 통도 없으면 그 집계에 주기가 없다 — 그때는 보낸 통수가 전부 0 이고,
 * 몫만 그 요금제 기간에서 같은 규칙(저장한 몫 → 활성 팀 균등 → 팀 없음)으로 읽는다.
 */
export async function loadSendForecastBasis(args: { surveyId: string; now?: Date }): Promise<SendForecastBasis> {
  const now = args.now ?? new Date();
  const [breakdown, surveyTeamRows] = await Promise.all([
    computeCycleBreakdown({ now }),
    db
      .select({ teamId: billingTeams.id, name: billingTeams.name })
      .from(billingTeamSurveys)
      .innerJoin(billingTeams, eq(billingTeamSurveys.teamId, billingTeams.id))
      .where(eq(billingTeamSurveys.surveyId, args.surveyId))
      .limit(1),
  ]);
  const surveyTeam = surveyTeamRows[0] ?? null;

  const current = breakdown.cycles.find((c) => c.isCurrent);
  if (current) {
    return {
      plan: {
        includedEmails: current.includedEmails,
        overagePer1kKrw: current.overagePer1kKrw,
        monthlyFeeKrw: current.monthlyFeeKrw,
      },
      // 팀 줄은 이미 순서대로다 — 순서는 나머지 1원 배분에만 쓰이고 예측은 팀별 금액을 싣지 않는다.
      teams: current.teams.map((t, i) => ({
        teamId: t.teamId,
        name: t.name,
        sortOrder: i,
        share: t.share,
        sent: t.sent,
      })),
      unassignedSent: current.unassigned.sent,
      surveyTeam,
      shareStatus: current.shareStatus,
    };
  }

  // 지금 주기에 나간 메일이 없다 — 보낸 통수 0, 몫은 그 요금제 기간의 것.
  const periods = toPeriodSpecs(breakdown.periods);
  const period = findPeriodFor(cycleStartFor(now, periods), periods);
  const periodId = breakdown.periods.find((p) => p.startDate === period.startDateLabel)?.id ?? null;
  const { teams, shareStatus } = await loadEmptyCycleTeams(periodId, period.includedEmails);
  return {
    plan: {
      includedEmails: period.includedEmails,
      overagePer1kKrw: period.overagePer1kKrw,
      monthlyFeeKrw: period.monthlyFeeKrw,
    },
    teams,
    unassignedSent: 0,
    surveyTeam,
    shareStatus,
  };
}

/**
 * 보낸 통수가 0인 주기의 정산 팀과 몫 — `computeCycleBreakdown` 의 몫 규칙과 같다
 * (저장한 몫이 있으면 그것, 없으면 활성 팀 균등, 팀이 없으면 no-teams). 보낸 통수가 0이라 보관 팀은
 * 저장한 몫이 있을 때만 든다.
 */
async function loadEmptyCycleTeams(
  periodId: string | null,
  includedEmails: number,
): Promise<{ teams: SettlementTeamInput[]; shareStatus: ShareStatus }> {
  const [teamRows, shareRows] = await Promise.all([
    db
      .select({
        id: billingTeams.id,
        name: billingTeams.name,
        sortOrder: billingTeams.sortOrder,
        archivedAt: billingTeams.archivedAt,
      })
      .from(billingTeams)
      .orderBy(asc(billingTeams.sortOrder), asc(billingTeams.name)),
    periodId
      ? db
          .select({ teamId: billingTeamShares.teamId, shareEmails: billingTeamShares.shareEmails })
          .from(billingTeamShares)
          .where(eq(billingTeamShares.periodId, periodId))
      : Promise.resolve([]),
  ]);

  const activeTeams = teamRows.filter((t) => t.archivedAt === null);
  const saved = new Map(shareRows.map((s) => [s.teamId, s.shareEmails]));
  let shareStatus: ShareStatus;
  let shareOf: (teamId: string) => number;
  if (saved.size > 0) {
    shareStatus = 'saved';
    shareOf = (teamId) => saved.get(teamId) ?? 0;
  } else if (activeTeams.length > 0) {
    shareStatus = 'provisional-equal';
    const equal = equalShares(
      includedEmails,
      activeTeams.map((t) => ({ teamId: t.id, sortOrder: t.sortOrder })),
    );
    shareOf = (teamId) => equal.get(teamId) ?? 0;
  } else {
    shareStatus = 'no-teams';
    shareOf = () => 0;
  }

  const teams = teamRows
    .filter((t) => t.archivedAt === null || shareOf(t.id) > 0)
    .map((t) => ({ teamId: t.id, name: t.name, sortOrder: t.sortOrder, share: shareOf(t.id), sent: 0 }));
  return { teams, shareStatus };
}
