import { eq } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { billingTeamSurveys, billingTeams } from '@/db/schema';
import { InternalFailure } from '@/server/internal-failure';

import type { SendForecastBasis } from '../domain/send-forecast';
import { computeCycleSummary, listBillingPeriods } from './billing-cycle-summary';
import { cycleStartFor, toPeriodSpecs } from './billing-cycles';

/**
 * 단체 메일 발송 확인 창의 정산 예측 재료 — 지금 주기의 팀별 정산(PRD §7).
 *
 * 메일 비용 화면과 같은 집계·같은 정산 규칙에서 지금 주기 **하나만** 구한다(`computeCycleSummary` —
 * 「발송 시작」마다 지금까지의 발송 기록을 전부 세지 않게). 지금 주기는 발송이 없어도 만들어진다.
 */
export async function loadSendForecastBasis(args: { surveyId: string; now?: Date }): Promise<SendForecastBasis> {
  const now = args.now ?? new Date();
  const periods = toPeriodSpecs(await listBillingPeriods());
  const currentKey = cycleStartFor(now, periods).toISOString();
  const [current, surveyTeamRows] = await Promise.all([
    computeCycleSummary(currentKey, { now }),
    db
      .select({ teamId: billingTeams.id, name: billingTeams.name })
      .from(billingTeamSurveys)
      .innerJoin(billingTeams, eq(billingTeamSurveys.teamId, billingTeams.id))
      .where(eq(billingTeamSurveys.surveyId, args.surveyId))
      .limit(1),
  ]);
  if (!current) throw new InternalFailure(`지금 주기(${currentKey})를 구하지 못했다`);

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
    surveyTeam: surveyTeamRows[0] ?? null,
    shareStatus: current.shareStatus,
  };
}
