import { asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import {
  billingTeamShares,
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailCampaigns,
  mailRecipients,
  surveys,
  webhookEvents,
} from '@/db/schema';
import type { MailCampaignStatus, MailRecipientStatus } from '@/shared/contracts/mail';
import type {
  BillingPeriodRow,
  CampaignCycleRow,
  CycleSummary,
  ShareStatus,
  TeamSettlementRow,
} from '@/shared/contracts/mail-io';

import {
  REPLY_FORWARD_EVENT_TYPE,
  REPLY_RELAY_DELIVERY_EVENT_TYPE,
} from '../domain/reply-forward';
import { equalShares, settleCycle, type SettlementTeamInput } from '../domain/team-settlement';
import {
  cycleStartFor,
  findPeriodFor,
  kstYmdHm,
  nextCycleStart,
  type PeriodSpec,
  toPeriodSpecs,
} from './billing-cycles';

// 정산 화면이 props 로 받는 행 모양은 계약(@/shared/contracts/mail-io) 소관 — 여기서 다시 내보낸다.
export type { BillingPeriodRow, CampaignCycleRow, CycleSummary };

/**
 * Resend 청구 카운트 — webhook 으로 적재된 mail_recipients.status 에서 'sent' 이상.
 *
 * Resend 는 발송 시도(=email.sent)에 청구하므로, sent 이후 status 는 모두 청구된 메일.
 * 'queued' 만 청구 외, 'skipped_unsubscribed' / 'failed' 는 API 호출 자체가 없거나 거부된 케이스.
 *
 * GET /emails 폴링은 사용하지 않는다 — webhook 적재가 단일 진실원.
 */
const BILLABLE_STATUSES: readonly MailRecipientStatus[] = [
  'sent',
  'delivered',
  'opened',
  'bounced',
  'complained',
];

/**
 * 받은 메일 한 통 = 회신 전달의 결과 줄 하나(결과를 가르기 전의 옛 `email.received` 포함).
 * 자리 줄(`:slot`)은 발송 전 예약이라 세지 않는다.
 */
const RECEIVED_EVENT_TYPES: readonly string[] = [
  'email.received',
  REPLY_FORWARD_EVENT_TYPE.forwarded,
  REPLY_FORWARD_EVENT_TYPE.relayed,
  REPLY_FORWARD_EVENT_TYPE.skipped,
];

/** 나간 전달 메일 = 넘김 결과 줄마다 한 통 + 답장 중계 발송 기록 줄마다 한 통. */
const FORWARDED_EVENT_TYPES: readonly string[] = [
  REPLY_FORWARD_EVENT_TYPE.forwarded,
  REPLY_RELAY_DELIVERY_EVENT_TYPE,
];

/** 확정을 권하는 시각 — 끝난 뒤 이만큼. 늦게 오는 발송 결과(웹훅)를 기다린다. */
const CONFIRM_RECOMMENDED_DELAY_MS = 24 * 60 * 60 * 1000;

export interface BillingBreakdown {
  periods: BillingPeriodRow[];
  /** mail_billing_periods 가 비어있어 fallback period 사용 중이면 true. */
  usingFallbackPeriod: boolean;
  cycles: CycleSummary[]; // 최신 순
}

export async function listBillingPeriods(): Promise<BillingPeriodRow[]> {
  const rows = await db
    .select({
      id: mailBillingPeriods.id,
      startDate: mailBillingPeriods.startDate,
      billingDayOfMonth: mailBillingPeriods.billingDayOfMonth,
      planLabel: mailBillingPeriods.planLabel,
      monthlyFeeKrw: mailBillingPeriods.monthlyFeeKrw,
      includedEmails: mailBillingPeriods.includedEmails,
      overagePer1kKrw: mailBillingPeriods.overagePer1kKrw,
      note: mailBillingPeriods.note,
      createdAt: mailBillingPeriods.createdAt,
    })
    .from(mailBillingPeriods)
    .orderBy(asc(mailBillingPeriods.startDate));
  return rows;
}

/** "YYYY-MM-DD"(UTC 날짜) → 그 날 UTC 0시. 주기 경계가 UTC 자정이라 날짜 단위로 접어도 정확하다. */
function utcDay(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

interface CycleAccumulator {
  start: Date;
  end: Date;
  period: PeriodSpec;
  /** campaignId → 이 주기 통수 */
  campaignCounts: Map<string, number>;
  receivedCount: number;
  forwardedCount: number;
}

/**
 * 메일 비용 화면의 주기 요약 — 주기마다 팀별 정산(PRD §2·§3·§4).
 *
 * 메일 한 통은 수신자의 실제 발송 시각(`sent_at` → `send_attempted_at` → 회차 시작)으로 주기에 든다.
 * 팀은 지금의 설문→팀 연결로 붙인다 — 확정 전 주기는 언제나 지금 설정으로 다시 계산한다.
 */
export async function computeCycleBreakdown(opts: { now?: Date } = {}): Promise<BillingBreakdown> {
  const now = opts.now ?? new Date();
  const periodRows = await listBillingPeriods();
  const periods = toPeriodSpecs(periodRows);
  const usingFallbackPeriod = periodRows.length === 0;
  const periodIdByStart = new Map(periodRows.map((p) => [p.startDate, p.id]));

  const sentAt = sql`coalesce(${mailRecipients.sentAt}, ${mailRecipients.sendAttemptedAt}, ${mailCampaigns.startedAt})`;
  const sentDay = sql<string>`to_char(${sentAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const receivedDay = sql<string>`to_char(${webhookEvents.receivedAt} at time zone 'UTC', 'YYYY-MM-DD')`;

  const [campaignRows, sentRows, eventRows, teamRows, mappingRows, shareRows] = await Promise.all([
    db
      .select({
        id: mailCampaigns.id,
        surveyId: mailCampaigns.surveyId,
        surveyTitle: surveys.title,
        runNumber: mailCampaigns.runNumber,
        kind: mailCampaigns.kind,
        title: mailCampaigns.title,
        status: mailCampaigns.status,
        startedAt: mailCampaigns.startedAt,
        completedAt: mailCampaigns.completedAt,
        isTest: mailCampaigns.isTest,
        archivedAt: mailCampaigns.archivedAt,
      })
      .from(mailCampaigns)
      .innerJoin(surveys, eq(mailCampaigns.surveyId, surveys.id))
      .where(isNotNull(mailCampaigns.startedAt))
      .orderBy(asc(mailCampaigns.startedAt)),
    db
      .select({
        campaignId: mailRecipients.campaignId,
        day: sentDay,
        count: sql<number>`count(*)::int`,
      })
      .from(mailRecipients)
      .innerJoin(mailCampaigns, eq(mailRecipients.campaignId, mailCampaigns.id))
      .where(sql`${inArray(mailRecipients.status, [...BILLABLE_STATUSES])} AND ${sentAt} IS NOT NULL`)
      .groupBy(mailRecipients.campaignId, sentDay),
    db
      .select({
        eventType: webhookEvents.eventType,
        day: receivedDay,
        count: sql<number>`count(*)::int`,
      })
      .from(webhookEvents)
      .where(inArray(webhookEvents.eventType, [...new Set([...RECEIVED_EVENT_TYPES, ...FORWARDED_EVENT_TYPES])]))
      .groupBy(webhookEvents.eventType, receivedDay),
    db
      .select({
        id: billingTeams.id,
        name: billingTeams.name,
        sortOrder: billingTeams.sortOrder,
        archivedAt: billingTeams.archivedAt,
      })
      .from(billingTeams)
      .orderBy(asc(billingTeams.sortOrder), asc(billingTeams.name)),
    db.select({ surveyId: billingTeamSurveys.surveyId, teamId: billingTeamSurveys.teamId }).from(billingTeamSurveys),
    db
      .select({
        periodId: billingTeamShares.periodId,
        teamId: billingTeamShares.teamId,
        shareEmails: billingTeamShares.shareEmails,
      })
      .from(billingTeamShares),
  ]);

  const cycles = new Map<string, CycleAccumulator>();
  const cycleFor = (at: Date): CycleAccumulator => {
    const start = cycleStartFor(at, periods);
    const key = start.toISOString();
    let acc = cycles.get(key);
    if (!acc) {
      acc = {
        start,
        end: nextCycleStart(start, periods),
        period: findPeriodFor(start, periods),
        campaignCounts: new Map(),
        receivedCount: 0,
        forwardedCount: 0,
      };
      cycles.set(key, acc);
    }
    return acc;
  };

  // 회차는 시작한 주기에 0통이어도 한 줄로 남는다(취소·전부 실패한 회차도 목록에 보이게).
  for (const c of campaignRows) {
    if (!c.startedAt) continue;
    const acc = cycleFor(c.startedAt);
    if (!acc.campaignCounts.has(c.id)) acc.campaignCounts.set(c.id, 0);
  }
  for (const r of sentRows) {
    const acc = cycleFor(utcDay(r.day));
    acc.campaignCounts.set(r.campaignId, (acc.campaignCounts.get(r.campaignId) ?? 0) + r.count);
  }
  for (const e of eventRows) {
    const acc = cycleFor(utcDay(e.day));
    if (e.eventType && RECEIVED_EVENT_TYPES.includes(e.eventType)) acc.receivedCount += e.count;
    if (e.eventType && FORWARDED_EVENT_TYPES.includes(e.eventType)) acc.forwardedCount += e.count;
  }

  const campaignById = new Map(campaignRows.map((c) => [c.id, c]));
  const teamById = new Map(teamRows.map((t) => [t.id, t]));
  const teamIdBySurvey = new Map(mappingRows.map((m) => [m.surveyId, m.teamId]));
  const activeTeams = teamRows.filter((t) => t.archivedAt === null);
  const sharesByPeriod = new Map<string, Map<string, number>>();
  for (const s of shareRows) {
    const byTeam = sharesByPeriod.get(s.periodId) ?? new Map<string, number>();
    byTeam.set(s.teamId, s.shareEmails);
    sharesByPeriod.set(s.periodId, byTeam);
  }

  const out: CycleSummary[] = [];
  for (const [cycleKey, acc] of cycles) {
    const { period } = acc;

    // 몫 — 그 요금제 기간에 저장한 몫, 없으면 활성 팀 균등(임시), 팀이 없으면 전부 미배정.
    const periodId = periodIdByStart.get(period.startDateLabel);
    const saved = periodId ? sharesByPeriod.get(periodId) : undefined;
    let shareStatus: ShareStatus;
    let shareOf: (teamId: string) => number;
    if (saved && saved.size > 0) {
      shareStatus = 'saved';
      shareOf = (teamId) => saved.get(teamId) ?? 0;
    } else if (activeTeams.length > 0) {
      shareStatus = 'provisional-equal';
      const equal = equalShares(
        period.includedEmails,
        activeTeams.map((t) => ({ teamId: t.id, sortOrder: t.sortOrder })),
      );
      shareOf = (teamId) => equal.get(teamId) ?? 0;
    } else {
      shareStatus = 'no-teams';
      shareOf = () => 0;
    }

    const sentByTeam = new Map<string, number>();
    const unassignedBySurvey = new Map<string, { surveyId: string; title: string; count: number }>();
    const campaignsOut: CampaignCycleRow[] = [];
    for (const [campaignId, count] of acc.campaignCounts) {
      const c = campaignById.get(campaignId);
      if (!c || !c.startedAt) continue;
      const teamId = teamIdBySurvey.get(c.surveyId);
      if (teamId) {
        sentByTeam.set(teamId, (sentByTeam.get(teamId) ?? 0) + count);
      } else if (count > 0) {
        const u = unassignedBySurvey.get(c.surveyId) ?? { surveyId: c.surveyId, title: c.surveyTitle, count: 0 };
        u.count += count;
        unassignedBySurvey.set(c.surveyId, u);
      }
      campaignsOut.push({
        campaignId: c.id,
        surveyId: c.surveyId,
        surveyTitle: c.surveyTitle,
        teamName: teamId ? (teamById.get(teamId)?.name ?? null) : null,
        runNumber: c.runNumber,
        kind: c.kind,
        title: c.title,
        status: c.status as MailCampaignStatus,
        startedAt: c.startedAt,
        completedAt: c.completedAt,
        billableCount: count,
        isTest: c.isTest,
        archivedAt: c.archivedAt,
      });
    }
    campaignsOut.sort((x, y) => x.startedAt.getTime() - y.startedAt.getTime() || x.campaignId.localeCompare(y.campaignId));

    // 정산에 드는 팀 — 활성 팀 전부 + 몫이 있거나 보낸 보관 팀.
    const settlementTeams: SettlementTeamInput[] = teamRows
      .filter((t) => t.archivedAt === null || shareOf(t.id) > 0 || (sentByTeam.get(t.id) ?? 0) > 0)
      .map((t) => ({
        teamId: t.id,
        name: t.name,
        sortOrder: t.sortOrder,
        share: shareOf(t.id),
        sent: sentByTeam.get(t.id) ?? 0,
      }));
    const unassignedSurveys = [...unassignedBySurvey.values()].sort((a, b) => b.count - a.count);
    const unassignedSurveySent = unassignedSurveys.reduce((sum, u) => sum + u.count, 0);
    const unassignedSent = unassignedSurveySent + acc.receivedCount + acc.forwardedCount;

    const settlement = settleCycle({
      plan: {
        includedEmails: period.includedEmails,
        overagePer1kKrw: period.overagePer1kKrw,
        monthlyFeeKrw: period.monthlyFeeKrw,
      },
      teams: settlementTeams,
      unassignedSent,
    });

    const teamsOut: TeamSettlementRow[] = settlement.teams.map((t) => ({
      teamId: t.teamId,
      name: t.name,
      archived: teamById.get(t.teamId)?.archivedAt != null,
      share: t.share,
      sent: t.sent,
      overShare: t.overShare,
      costKrw: t.costKrw,
    }));

    const ended = now.getTime() >= acc.end.getTime();
    out.push({
      cycleKey,
      startedAt: acc.start,
      endsAt: acc.end,
      // 경계는 UTC 자정이라 한국 시간으로는 결제일 09:00 ~ 다음 결제일 08:59 다.
      startLabel: kstYmdHm(acc.start),
      endLabel: kstYmdHm(new Date(acc.end.getTime() - 60 * 1000)),
      planLabel: period.planLabel,
      billingDayOfMonth: period.billingDay,
      includedEmails: period.includedEmails,
      overagePer1kKrw: period.overagePer1kKrw,
      isCurrent: now.getTime() >= acc.start.getTime() && !ended,
      totalBillable: settlement.totalBillable,
      overageCount: settlement.overageCount,
      overageBundles: settlement.overageBundles,
      overageCostKrw: settlement.overageCostKrw,
      commonOverageCostKrw: settlement.commonOverageCostKrw,
      monthlyFeeKrw: period.monthlyFeeKrw,
      totalCostKrw: settlement.totalCostKrw,
      teams: teamsOut,
      unassigned: {
        sent: unassignedSent,
        receivedCount: acc.receivedCount,
        forwardedCount: acc.forwardedCount,
        surveys: unassignedSurveys,
      },
      shareStatus,
      // 확정 기록 읽기는 정산 확정 티켓(04)이 채운다.
      settlement: null,
      canConfirm: ended && shareStatus === 'saved',
      confirmRecommendedAfter: new Date(acc.end.getTime() + CONFIRM_RECOMMENDED_DELAY_MS),
      campaigns: campaignsOut,
    });
  }

  out.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return { periods: periodRows, usingFallbackPeriod, cycles: out };
}
