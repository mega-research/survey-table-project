import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import 'server-only';

import { type DbOrTx, db } from '@/db';
import {
  billingTeamShares,
  mailBillingPeriods,
  mailBillingSettlementSurveys,
  mailBillingSettlementTeams,
  mailBillingSettlements,
  mailCampaigns,
  mailRecipients,
  surveys,
  webhookEvents,
} from '@/db/schema';
import type { MailCampaignStatus, MailRecipientStatus } from '@/shared/contracts/mail';
import type {
  BillingPeriodRow,
  CampaignCycleRow,
  CycleSettlementRef,
  CycleSummary,
  SettledSurveyRow,
  TeamSettlementRow,
} from '@/shared/contracts/mail-io';

import {
  REPLY_FORWARD_EVENT_TYPE,
  REPLY_RELAY_DELIVERY_EVENT_TYPE,
  REPLY_RELAY_DELIVERY_ID_MARKER,
} from '../domain/reply-forward';
import { resolveCycleShares, settleCycle, type SettlementTeamInput } from '../domain/team-settlement';
import { type BillingTeam, loadBillingTeams, loadSurveyTeamLinks, withLinkedTeams } from '@/server/read-models/billing-team-source';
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

/**
 * 나간 전달 메일 = 넘김 결과 줄마다 한 통 + 답장 중계 발송 기록 줄마다 한 통.
 * 대상이 하나인 답장 중계는 발송 기록 줄을 쓰지 않는다(회신 전달과 같다) — 그 한 통은 따로 센다(`singleRelayRows`).
 */
const FORWARDED_EVENT_TYPES: readonly string[] = [
  REPLY_FORWARD_EVENT_TYPE.forwarded,
  REPLY_RELAY_DELIVERY_EVENT_TYPE,
];

/** 빈 주기를 만들 때의 상한 — 잘못 넣은 요금제 시작일(먼 과거)로 끝없이 돌지 않게. 월 단위로 50년. */
const MAX_GENERATED_CYCLES = 600;

/**
 * 한 주기만 구할 때 회차를 고르는 여유 — 회차가 끝난 뒤 늦게 온 상태 알림 시각으로 세는 수신자와, 기록된
 * 시각이 회차 시작보다 앞서는 수신자(시계 어긋남)를 덮는다.
 */
const LATE_EVENT_MARGIN_MS = 24 * 60 * 60 * 1000;

/** 확정을 권하는 시각 — 끝난 뒤 이만큼. 늦게 오는 발송 결과(웹훅)를 기다린다. */
const CONFIRM_RECOMMENDED_DELAY_MS = 24 * 60 * 60 * 1000;

/**
 * 확정 스냅샷 표기 (mail_billing_settlement_teams · _surveys).
 *
 * - 팀 줄: team_id NULL 인 한 줄이 미배정(이름 `UNASSIGNED_TEAM_NAME`).
 * - 설문 줄: team_name 이 **언제나 있다** — 팀 이름, 미배정이면 `UNASSIGNED_TEAM_NAME`. 확정 뒤 설문을 지우면
 *   survey_id 만 NULL 이 되고 제목·팀 이름 사본은 남는다.
 * - 장부 줄(받은 메일 · 회신 전달): survey_id·team_id·team_name 이 모두 NULL 이고 통수는 single_count 에 둔다
 *   (한 통씩 나가는 메일이라 단건 칸). 둘은 제목으로 가른다 — team_name 이 NULL 인 줄은 장부 줄뿐이라
 *   지운 설문의 제목이 우연히 같아도 섞이지 않는다.
 */
export const UNASSIGNED_TEAM_NAME = '미배정';
export const RECEIVED_LEDGER_TITLE = '받은 메일';
export const FORWARDED_LEDGER_TITLE = '회신 전달';

export interface BillingBreakdown {
  periods: BillingPeriodRow[];
  /** mail_billing_periods 가 비어있어 fallback period 사용 중이면 true. */
  usingFallbackPeriod: boolean;
  cycles: CycleSummary[]; // 최신 순
}

export async function listBillingPeriods(executor: DbOrTx = db): Promise<BillingPeriodRow[]> {
  const rows = await executor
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

/** 확정 때 설문 줄로 굳힐 재료 — 지금 집계에서 설문 × 회차 종류로 접은 통수. */
export interface LiveSurveyCount {
  surveyId: string;
  title: string;
  teamId: string | null;
  teamName: string | null;
  bulkCount: number;
  singleCount: number;
  fallbackCount: number;
}

/** 확정 전 주기의 지금 계산 — 화면 요약 + 확정이 굳힐 재료. */
export interface LiveCycle {
  summary: CycleSummary;
  /** 이 주기의 요금제 행 id. 요금제가 하나도 없어 임시 요금제로 계산했으면 null */
  periodId: string | null;
  surveyCounts: LiveSurveyCount[];
}

type TeamRow = BillingTeam;

interface LiveComputation {
  periodRows: BillingPeriodRow[];
  periods: PeriodSpec[];
  usingFallbackPeriod: boolean;
  teamRows: TeamRow[];
  cycles: LiveCycle[];
}

/**
 * 주기마다 팀별 정산을 지금 설정으로 계산한다(PRD §2·§3·§4) — 확정 기록은 보지 않는다.
 *
 * 메일 한 통은 수신자의 실제 발송 시각(`sent_at` → `send_attempted_at` → 회차 시작)으로 주기에 든다.
 * 팀은 지금의 설문→팀 연결로 붙인다.
 */
/**
 * 주기 집계. `onlyCycleKey` 를 주면 그 주기 하나만 구한다 — 그 주기에 돌던 회차(그 주기가 끝난 뒤 하루 안에 시작했고,
 * 아직 안 끝났거나 그 주기 시작 하루 전 이후에 끝난 회차)의 수신자와 그 기간의 장부 줄만 읽는다. 고른 회차 안에서도
 * 수신자는 발송 시각이 그 주기 안인 것만 센다 — 회차를 넓게 고르는 것은 빠뜨리지 않기 위해서다. 발송 확인 창·
 * 정산 확정·엑셀이 주기 하나를 위해 지금까지의 발송 기록을 전부 세지 않게(2026-11-27 사용자 결정).
 * 하루 여유는 발송 시각이 비어 상태 알림 시각으로 셀 때 그 알림이 회차가 끝난 뒤 늦게 오는 경우를 덮는다.
 * 주기 시작이 아닌 키면 빈 결과다.
 */
async function computeLiveCycles(
  executor: DbOrTx,
  now: Date,
  onlyCycleKey?: string,
): Promise<LiveComputation> {
  const periodRows = await listBillingPeriods(executor);
  const periods = toPeriodSpecs(periodRows);
  const usingFallbackPeriod = periodRows.length === 0;

  let range: { start: Date; end: Date } | null = null;
  if (onlyCycleKey !== undefined) {
    const start = new Date(onlyCycleKey);
    if (Number.isNaN(start.getTime()) || cycleStartFor(start, periods).getTime() !== start.getTime()) {
      return { periodRows, periods, usingFallbackPeriod, teamRows: [], cycles: [] };
    }
    range = { start, end: nextCycleStart(start, periods) };
  }
  const periodIdByStart = new Map(periodRows.map((p) => [p.startDate, p.id]));

  // 발송 시각 — 발송 결과 저장보다 상태 알림이 먼저 오면(sending → delivered) 시도 시각이 지워지고 sent_at 은
  // 비어 있다(recipient-status-transition). 그때는 가장 이른 알림 시각, 그것도 없으면 회차 시작 시각이다.
  const sentAt = sql`coalesce(
    ${mailRecipients.sentAt},
    ${mailRecipients.sendAttemptedAt},
    least(${mailRecipients.deliveredAt}, ${mailRecipients.openedAt}, ${mailRecipients.bouncedAt}, ${mailRecipients.complainedAt}),
    ${mailCampaigns.startedAt}
  )`;
  const sentDay = sql<string>`to_char(${sentAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const receivedDay = sql<string>`to_char(${webhookEvents.receivedAt} at time zone 'UTC', 'YYYY-MM-DD')`;

  const campaignInRange = range
    ? and(
        lt(mailCampaigns.startedAt, new Date(range.end.getTime() + LATE_EVENT_MARGIN_MS)),
        or(
          isNull(mailCampaigns.completedAt),
          gte(mailCampaigns.completedAt, new Date(range.start.getTime() - LATE_EVENT_MARGIN_MS)),
        ),
      )
    : undefined;

  const [campaignRows, sentRows, eventRows, singleRelayRows, listedTeams, mappingRows, shareRows] = await Promise.all([
    executor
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
      .where(and(isNotNull(mailCampaigns.startedAt), campaignInRange))
      .orderBy(asc(mailCampaigns.startedAt)),
    executor
      .select({
        campaignId: mailRecipients.campaignId,
        day: sentDay,
        count: sql<number>`count(*)::int`,
      })
      .from(mailRecipients)
      .innerJoin(mailCampaigns, eq(mailRecipients.campaignId, mailCampaigns.id))
      .where(
        and(
          inArray(mailRecipients.status, [...BILLABLE_STATUSES]),
          sql`${sentAt} IS NOT NULL`,
          campaignInRange,
          range ? sql`${sentAt} >= ${range.start.toISOString()}::timestamptz AND ${sentAt} < ${range.end.toISOString()}::timestamptz` : undefined,
        ),
      )
      .groupBy(mailRecipients.campaignId, sentDay),
    executor
      .select({
        eventType: webhookEvents.eventType,
        day: receivedDay,
        count: sql<number>`count(*)::int`,
      })
      .from(webhookEvents)
      .where(
        and(
          inArray(webhookEvents.eventType, [...new Set([...RECEIVED_EVENT_TYPES, ...FORWARDED_EVENT_TYPES])]),
          range ? and(gte(webhookEvents.receivedAt, range.start), lt(webhookEvents.receivedAt, range.end)) : undefined,
        ),
      )
      .groupBy(webhookEvents.eventType, receivedDay),
    // 발송 기록 줄이 하나도 없는 중계 결과 줄 — 대상이 하나라 한 통이 나갔다. 같은 표를 두 번 읽어 별칭이 필요하다
    // (drizzle 은 한 표 select 안의 sql 조각에서 열의 표 이름을 떼어 상관 부분질의가 엉뚱한 열에 묶인다).
    executor.execute<{ day: string; count: number }>(sql`
      SELECT to_char(r.received_at at time zone 'UTC', 'YYYY-MM-DD') AS day, count(*)::int AS count
      FROM webhook_events r
      WHERE r.event_type = ${REPLY_FORWARD_EVENT_TYPE.relayed}
        ${range ? sql`AND r.received_at >= ${range.start.toISOString()}::timestamptz AND r.received_at < ${range.end.toISOString()}::timestamptz` : sql``}
        AND NOT EXISTS (
          SELECT 1 FROM webhook_events d
          WHERE d.event_type = ${REPLY_RELAY_DELIVERY_EVENT_TYPE}
            AND split_part(d.id, ${REPLY_RELAY_DELIVERY_ID_MARKER}, 1) = r.id
        )
      GROUP BY 1
    `),
    loadBillingTeams(executor),
    loadSurveyTeamLinks(executor),
    executor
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

  // 등록한 요금제의 첫 시작일부터 지금 주기까지는 발송·수신이 하나도 없어도 주기를 만든다 — 기본료는 나가므로
  // 빈 달도 목록·확정·엑셀에 있어야 한다(Codex 리뷰 2026-11-27). 아직 오지 않은 주기는 만들지 않는다.
  // 요금제를 하나도 등록하지 않았으면(대체 요금제) 만들지 않는다 — 1970년부터 셀 일이 아니다.
  if (range) {
    cycleFor(range.start);
  } else if (!usingFallbackPeriod) {
    let at = new Date(periods[0]!.startUtcMs);
    for (let guard = 0; guard < MAX_GENERATED_CYCLES && at.getTime() <= now.getTime(); guard += 1) {
      at = cycleFor(at).end;
    }
  }

  // 회차는 시작한 주기에 0통이어도 한 줄로 남는다(취소·전부 실패한 회차도 목록에 보이게).
  for (const c of campaignRows) {
    if (!c.startedAt) continue;
    // 한 주기만 구할 때 앞 주기에 시작한 회차는 그 주기에서 센 통수로만 든다(시작 주기 줄을 만들지 않는다).
    if (range && (c.startedAt < range.start || c.startedAt >= range.end)) continue;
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
  for (const r of singleRelayRows) {
    cycleFor(utcDay(r.day)).forwardedCount += Number(r.count);
  }

  const campaignById = new Map(campaignRows.map((c) => [c.id, c]));
  const teamRows = withLinkedTeams(listedTeams, mappingRows);
  const teamById = new Map(teamRows.map((t) => [t.id, t]));
  const teamIdBySurvey = new Map(mappingRows.map((m) => [m.surveyId, m.teamId]));
  const sharesByPeriod = new Map<string, Map<string, number>>();
  for (const s of shareRows) {
    const byTeam = sharesByPeriod.get(s.periodId) ?? new Map<string, number>();
    byTeam.set(s.teamId, s.shareEmails);
    sharesByPeriod.set(s.periodId, byTeam);
  }

  const out: LiveCycle[] = [];
  for (const [cycleKey, acc] of cycles) {
    const { period } = acc;

    // 몫 — 그 요금제 기간에 저장한 몫, 없으면 활성 팀 균등(임시), 팀이 없으면 전부 미배정.
    const periodId = periodIdByStart.get(period.startDateLabel) ?? null;
    const saved = periodId ? sharesByPeriod.get(periodId) : undefined;
    const { shareStatus, shareOf } = resolveCycleShares({
      includedEmails: period.includedEmails,
      saved,
      teams: teamRows.map((t) => ({ teamId: t.id, sortOrder: t.sortOrder, archived: t.archivedAt !== null })),
    });

    const sentByTeam = new Map<string, number>();
    const unassignedBySurvey = new Map<string, { surveyId: string; title: string; count: number }>();
    const surveyCounts = new Map<string, LiveSurveyCount>();
    const campaignsOut: CampaignCycleRow[] = [];
    for (const [campaignId, count] of acc.campaignCounts) {
      const c = campaignById.get(campaignId);
      if (!c || !c.startedAt) continue;
      const teamId = teamIdBySurvey.get(c.surveyId);
      const teamName = teamId ? (teamById.get(teamId)?.name ?? null) : null;
      if (teamId) {
        sentByTeam.set(teamId, (sentByTeam.get(teamId) ?? 0) + count);
      } else if (count > 0) {
        const u = unassignedBySurvey.get(c.surveyId) ?? { surveyId: c.surveyId, title: c.surveyTitle, count: 0 };
        u.count += count;
        unassignedBySurvey.set(c.surveyId, u);
      }
      if (count > 0) {
        const sc = surveyCounts.get(c.surveyId) ?? {
          surveyId: c.surveyId,
          title: c.surveyTitle,
          teamId: teamId ?? null,
          teamName,
          bulkCount: 0,
          singleCount: 0,
          fallbackCount: 0,
        };
        if (c.kind === 'single') sc.singleCount += count;
        else if (c.kind === 'fallback') sc.fallbackCount += count;
        else sc.bulkCount += count;
        surveyCounts.set(c.surveyId, sc);
      }
      campaignsOut.push({
        campaignId: c.id,
        surveyId: c.surveyId,
        surveyTitle: c.surveyTitle,
        teamName,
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
    const sortedSurveyCounts = [...surveyCounts.values()].sort(
      (a, b) =>
        b.bulkCount + b.singleCount + b.fallbackCount - (a.bulkCount + a.singleCount + a.fallbackCount) ||
        a.surveyId.localeCompare(b.surveyId),
    );
    out.push({
      periodId,
      surveyCounts: sortedSurveyCounts,
      summary: withSettlementFingerprint(sortedSurveyCounts, {
        cycleKey,
        startedAt: acc.start,
        endsAt: acc.end,
        ...cycleLabels(acc.start, acc.end),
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
        settlement: null,
        canConfirm: ended && shareStatus === 'saved',
        confirmRecommendedAfter: new Date(acc.end.getTime() + CONFIRM_RECOMMENDED_DELAY_MS),
        campaigns: campaignsOut,
      }),
    });
  }

  return { periodRows, periods, usingFallbackPeriod, teamRows, cycles: out };
}

/** 경계는 UTC 자정이라 한국 시간으로는 결제일 09:00 ~ 다음 결제일 08:59 다. */
/**
 * 정산 지문 — 확정 창이 본 숫자와 확정이 굳히는 숫자가 같은지 대조하는 재료(PRD 결정 C).
 * 주기 · 요금제 · 팀별 몫·통수·넘긴 양·부담액 · 미배정(통수·받은 메일·전달·설문 목록) · 합계를 정해진 순서로
 * 늘어놓아 해시한다. 총 통수만 보면 설문이 다른 팀으로 옮겨 부담액이 바뀌어도 굳는다(Codex 리뷰 2026-11-27).
 * 설문별 귀속(설문 · 팀 · 단체·단건·대체 통수)도 넣는다 — 확정이 설문별 통수를 굳히므로, 통수가 같은 두 설문의 팀이
 * 맞바뀌면 팀별 숫자는 그대로여도 다른 명세가 굳는다(Codex 리뷰 2026-12-02).
 * 회차 표·표시용 글자는 넣지 않는다 — 금액과 무관한 변화로 확정이 막히지 않게. 같은 이유로 몫·발송·부담이 모두 0 인
 * 팀도 넣지 않는다 — 팀 관리에서 빈 팀이 생기거나 해산돼도 금액은 그대로다(몫을 저장한 주기만 확정되므로 팀 수가 균등
 * 임시 몫을 바꾸는 일도 없다).
 */
/** 정산에서 무게가 있는 팀 줄인가 — 몫·발송·부담 중 하나라도 0 이 아니다. 지문과 확정 스냅샷이 같은 기준을 쓴다. */
export function hasSettlementWeight(t: Pick<TeamSettlementRow, 'share' | 'sent' | 'costKrw'>): boolean {
  return t.share > 0 || t.sent > 0 || t.costKrw > 0;
}

function withSettlementFingerprint(
  surveyAttribution: ReadonlyArray<{
    surveyId: string;
    teamId: string | null;
    bulkCount: number;
    singleCount: number;
    fallbackCount: number;
  }>,
  summary: Omit<CycleSummary, 'settlementFingerprint'>,
): CycleSummary {
  const material = JSON.stringify([
    summary.cycleKey,
    summary.endsAt.toISOString(),
    summary.planLabel,
    summary.monthlyFeeKrw,
    summary.includedEmails,
    summary.overagePer1kKrw,
    summary.totalBillable,
    summary.overageCount,
    summary.overageBundles,
    summary.overageCostKrw,
    summary.commonOverageCostKrw,
    [...summary.teams]
      .filter(hasSettlementWeight)
      .sort((a, b) => a.teamId.localeCompare(b.teamId))
      .map((t) => [t.teamId, t.share, t.sent, t.overShare, t.costKrw]),
    summary.unassigned.sent,
    summary.unassigned.receivedCount,
    summary.unassigned.forwardedCount,
    [...summary.unassigned.surveys]
      .sort((a, b) => a.surveyId.localeCompare(b.surveyId))
      .map((u) => [u.surveyId, u.count]),
    [...surveyAttribution]
      .sort((a, b) => a.surveyId.localeCompare(b.surveyId))
      .map((a) => [a.surveyId, a.teamId, a.bulkCount, a.singleCount, a.fallbackCount]),
  ]);
  return { ...summary, settlementFingerprint: createHash('sha256').update(material).digest('hex') };
}

function cycleLabels(start: Date, end: Date): { startLabel: string; endLabel: string } {
  return { startLabel: kstYmdHm(start), endLabel: kstYmdHm(new Date(end.getTime() - 60 * 1000)) };
}

/**
 * 확정이 굳힐 주기 하나를 지금 설정으로 계산한다. 그런 주기가 없으면 null.
 * 확정 기록과 무관하게 언제나 다시 계산한 값이다 — 확정 서비스(billing-settlements)가 트랜잭션 안에서 부른다.
 */
export async function computeLiveCycle(
  executor: DbOrTx,
  cycleKey: string,
  now: Date,
): Promise<LiveCycle | null> {
  const { cycles } = await computeLiveCycles(executor, now, cycleKey);
  return cycles.find((c) => c.summary.cycleKey === cycleKey) ?? null;
}

interface ActiveSettlementSnapshot {
  row: typeof mailBillingSettlements.$inferSelect;
  teams: Array<typeof mailBillingSettlementTeams.$inferSelect>;
  surveys: Array<typeof mailBillingSettlementSurveys.$inferSelect>;
}

async function loadActiveSettlements(executor: DbOrTx): Promise<ActiveSettlementSnapshot[]> {
  const rows = await executor
    .select()
    .from(mailBillingSettlements)
    .where(isNull(mailBillingSettlements.cancelledAt))
    .orderBy(asc(mailBillingSettlements.cycleStart));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [teamRows, surveyRows] = await Promise.all([
    executor.select().from(mailBillingSettlementTeams).where(inArray(mailBillingSettlementTeams.settlementId, ids)),
    executor.select().from(mailBillingSettlementSurveys).where(inArray(mailBillingSettlementSurveys.settlementId, ids)),
  ]);
  return rows.map((row) => ({
    row,
    teams: teamRows.filter((t) => t.settlementId === row.id),
    surveys: surveyRows.filter((s) => s.settlementId === row.id),
  }));
}

/** 확정 스냅샷 → 화면 요약. 지금의 팀·설문·발송 기록은 보지 않는다(팀 보관 여부와 정렬만 지금 팀 표를 본다). */
function snapshotSummary(
  snap: ActiveSettlementSnapshot,
  ctx: { periods: PeriodSpec[]; teamById: Map<string, TeamRow>; isLatestConfirmed: boolean },
): CycleSummary {
  const { row } = snap;
  const ledger = snap.surveys.filter((s) => s.teamName === null);
  const surveyRows = snap.surveys.filter((s) => s.teamName !== null);
  const ledgerCount = (title: string) =>
    ledger.filter((s) => s.surveyTitle === title).reduce((sum, s) => sum + s.bulkCount + s.singleCount + s.fallbackCount, 0);

  const sortKey = (teamId: string | null) => ctx.teamById.get(teamId ?? '')?.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const teams: TeamSettlementRow[] = snap.teams
    .filter((t): t is typeof t & { teamId: string } => t.teamId !== null)
    .sort((a, b) => sortKey(a.teamId) - sortKey(b.teamId) || a.teamName.localeCompare(b.teamName))
    .map((t) => ({
      teamId: t.teamId,
      name: t.teamName,
      archived: ctx.teamById.get(t.teamId)?.archivedAt != null,
      share: t.shareEmails,
      sent: t.sentCount,
      overShare: t.overShareCount,
      costKrw: t.costKrw,
    }));
  const unassignedTeam = snap.teams.find((t) => t.teamId === null);

  const surveyTotal = (s: (typeof surveyRows)[number]) => s.bulkCount + s.singleCount + s.fallbackCount;
  const settledSurveys: SettledSurveyRow[] = [...surveyRows]
    .sort((a, b) => surveyTotal(b) - surveyTotal(a) || a.surveyTitle.localeCompare(b.surveyTitle))
    .map((s) => ({
      surveyId: s.surveyId,
      title: s.surveyTitle,
      teamName: s.teamId === null ? null : s.teamName,
      bulkCount: s.bulkCount,
      singleCount: s.singleCount,
      fallbackCount: s.fallbackCount,
    }));

  const settlementRef: CycleSettlementRef = {
    id: row.id,
    confirmedAt: row.confirmedAt,
    confirmedByEmail: row.confirmedByEmail,
    isLatestConfirmed: ctx.isLatestConfirmed,
    surveys: settledSurveys,
  };

  const end = row.cycleEnd;
  return withSettlementFingerprint(
    surveyRows.map((r) => ({
      surveyId: r.surveyId ?? `title:${r.surveyTitle}`,
      teamId: r.teamId,
      bulkCount: r.bulkCount,
      singleCount: r.singleCount,
      fallbackCount: r.fallbackCount,
    })),
    {
    cycleKey: row.cycleStart.toISOString(),
    startedAt: row.cycleStart,
    endsAt: end,
    ...cycleLabels(row.cycleStart, end),
    planLabel: row.planLabel,
    billingDayOfMonth: findPeriodFor(row.cycleStart, ctx.periods).billingDay,
    includedEmails: row.includedEmails,
    overagePer1kKrw: row.overagePer1kKrw,
    isCurrent: false,
    totalBillable: row.totalBillable,
    overageCount: row.overageCount,
    overageBundles: row.overageBundles,
    overageCostKrw: row.overageCostKrw,
    commonOverageCostKrw: row.commonOverageCostKrw,
    monthlyFeeKrw: row.monthlyFeeKrw,
    totalCostKrw: row.monthlyFeeKrw + row.overageCostKrw,
    teams,
    unassigned: {
      sent: unassignedTeam?.sentCount ?? 0,
      receivedCount: ledgerCount(RECEIVED_LEDGER_TITLE),
      forwardedCount: ledgerCount(FORWARDED_LEDGER_TITLE),
      surveys: surveyRows
        .filter((s) => s.teamId === null && surveyTotal(s) > 0)
        .sort((a, b) => surveyTotal(b) - surveyTotal(a))
        .map((s) => ({ surveyId: s.surveyId ?? s.id, title: s.surveyTitle, count: surveyTotal(s) })),
    },
    shareStatus: 'saved',
    settlement: settlementRef,
    canConfirm: false,
    confirmRecommendedAfter: new Date(end.getTime() + CONFIRM_RECOMMENDED_DELAY_MS),
    campaigns: [],
  });
}

/**
 * 주기 하나의 요약 — 확정된 주기면 굳힌 숫자만 읽고(발송 기록을 세지 않는다), 아니면 그 주기 하나만 센다
 * (`computeLiveCycles` 의 한 주기 모드). 엑셀과 단체 메일 발송 확인 창이 쓴다 — 주기 하나를 위해 지금까지의
 * 발송 기록을 전부 세지 않는다(2026-11-27 사용자 결정). 목록 화면은 모든 주기가 필요해 `computeCycleBreakdown`.
 * 주기 시작이 아닌 키·등록 범위 밖 키는 null.
 */
export async function computeCycleSummary(
  cycleKey: string,
  opts: { now?: Date; executor?: DbOrTx } = {},
): Promise<CycleSummary | null> {
  const now = opts.now ?? new Date();
  const executor = opts.executor ?? db;
  const start = new Date(cycleKey);
  if (Number.isNaN(start.getTime())) return null;

  const [active] = await executor
    .select({ id: mailBillingSettlements.id })
    .from(mailBillingSettlements)
    .where(and(eq(mailBillingSettlements.cycleStart, start), isNull(mailBillingSettlements.cancelledAt)))
    .limit(1);
  if (active) {
    const [periodRows, settlements, teamRows] = await Promise.all([
      listBillingPeriods(executor),
      loadActiveSettlements(executor),
      loadBillingTeams(executor),
    ]);
    const snap = settlements.find((x) => x.row.id === active.id);
    if (snap) {
      const latestStartMs = settlements.reduce((max, x) => Math.max(max, x.row.cycleStart.getTime()), -Infinity);
      return snapshotSummary(snap, {
        periods: toPeriodSpecs(periodRows),
        teamById: new Map(teamRows.map((t) => [t.id, t])),
        isLatestConfirmed: snap.row.cycleStart.getTime() === latestStartMs,
      });
    }
  }

  const live = await computeLiveCycle(executor, cycleKey, now);
  return live?.summary ?? null;
}

/**
 * 메일 비용 화면의 주기 요약 — 주기마다 팀별 정산.
 *
 * 확정 전 주기는 언제나 지금 설정으로 다시 계산하고(결정 13), **확정된 주기는 스냅샷을 읽는다** — 확정 뒤
 * 설문의 팀을 바꾸거나 설문을 지우거나 늦은 웹훅이 와도 숫자가 바뀌지 않는다. 확정 뒤 발송 기록이 모두
 * 지워져 지금 집계에 없는 주기도 스냅샷으로 남는다. 회차 표는 설문 단위 스냅샷(`settlement.surveys`)이 대신한다.
 */
export async function computeCycleBreakdown(
  opts: { now?: Date; executor?: DbOrTx } = {},
): Promise<BillingBreakdown> {
  const now = opts.now ?? new Date();
  const executor = opts.executor ?? db;
  const [live, settlements] = await Promise.all([computeLiveCycles(executor, now), loadActiveSettlements(executor)]);

  const teamById = new Map(live.teamRows.map((t) => [t.id, t]));
  const latestStartMs = settlements.reduce((max, s) => Math.max(max, s.row.cycleStart.getTime()), -Infinity);
  const byKey = new Map<string, CycleSummary>(live.cycles.map((c) => [c.summary.cycleKey, c.summary]));
  for (const snap of settlements) {
    const summary = snapshotSummary(snap, {
      periods: live.periods,
      teamById,
      isLatestConfirmed: snap.row.cycleStart.getTime() === latestStartMs,
    });
    byKey.set(summary.cycleKey, summary);
  }

  const cycles = [...byKey.values()].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
  return { periods: live.periodRows, usingFallbackPeriod: live.usingFallbackPeriod, cycles };
}
