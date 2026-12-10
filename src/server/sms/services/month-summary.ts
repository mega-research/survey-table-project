import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import 'server-only';

import { db, type DbOrTx } from '@/db';
import {
  smsBillingSettlementSurveys,
  smsBillingSettlementTeams,
  smsBillingSettlements,
  surveys,
} from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import {
  loadBillingTeams,
  loadSurveyTeamLinks,
  withLinkedTeams,
} from '@/server/read-models/billing-team-source';
import type {
  SmsMonthOption,
  SmsMonthOverview,
  SmsMonthSummary,
  SmsUnitPriceLine,
} from '@/shared/contracts/sms-io';

import { type SmsGateway, SmsGatewayError } from '../domain/sms-gateway';
import {
  type SmsMonthBatchInput,
  estimateProvisionalBatchCostKrw,
  parseSmsMonthKey,
  smsMonthKeyOf,
  smsMonthLabels,
  smsMonthRange,
  summarizeSettledSmsMonth,
  summarizeSmsMonth,
} from '../domain/sms-month-settlement';
import { smsBatchBillableSql, smsBatchChargeStateSql } from './charge-state';
import { getRealSmsGateway } from './gateway';

/**
 * 문자 달 정산의 읽기 — 비용 화면 「문자」 탭(ADR-0048, PRD §4 · §7). RSC 가 직접 부른다.
 *
 *  - **묶음 단위로 센다.** 그 달 = 묶음 `sent_at` 이 한국 시간 그달 1일 0시 이상 · 다음 달 1일 0시 미만.
 *    대체 묶음도 자기 달에 든다.
 *  - **과금 대상 · 잠정 · 과금 미정 판정은 `charge-state` 한 곳**(점검과 같은 식) — 가짜 회차 · 나간 문자가 없는
 *    묶음은 통수 · 비용 · 확정 막기에서 모두 빠진다. 과금 미정의 기준은 지금 시각이다.
 *  - 수신자 집계(보냄 · 받음 RCS/LMS · 실패 · 3054 실패)는 그 묶음들의 수신자 중 **실제로 나간 것**(`sent_at`)만.
 *    받음인데 받은 방식이 비어 있으면 LMS 로 센다(RCS 는 브랜드를 켠 뒤에만 생긴다).
 *  - 팀은 설문의 지금 팀(`read-models/billing-team-source`). 지운 설문도 그 팀의 발송이다.
 *  - 계산은 순수 함수 `domain/sms-month-settlement` 의 `summarizeSmsMonth` 가 한다 — 여기는 재료만 읽는다.
 *
 * 확정한 달(살아 있는 확정 줄이 있는 달)은 확정 표의 고정 숫자를 읽는다 — 지금 팀으로 다시 세지 않는다. 숫자 밖에서
 * 지금을 보는 것은 설문의 소프트 삭제 하나다(지운 설문은 설문별 줄의 id 를 비운다 — 링크 없음). 확정 · 취소는
 * `services/settlements` 가 하고, 트랜잭션 안 재계산은 확정 기록과 무관하게 `computeLiveSmsMonth` 를 부른다.
 */

/** 스팸 실패 — 솔라피가 환급하지 않는다(엑셀 「그중 과금 실패」). */
const SMS_NON_REFUNDED_FAILURE_CODE = '3054';

const parentCampaigns = alias(smsCampaigns, 'parent_campaigns');

/** 회차 예상 단가 — 예상 비용 ÷ 수신자 수. 대체 회차는 예상 비용이 없어 부모 회차의 것을 쓴다. */
const estimatedUnitPriceSql = sql<string | null>`COALESCE(
  ${smsCampaigns.estimatedCost}::numeric / NULLIF(${smsCampaigns.recipientCount}, 0),
  ${parentCampaigns.estimatedCost}::numeric / NULLIF(${parentCampaigns.recipientCount}, 0)
)`;

function toNumberOrNull(v: string | number | null): number | null {
  if (v === null) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 문자를 보낸 달 목록(최근순, 지금 달 포함) — 달마다 합계 금액 · 잠정 여부. */
async function loadSmsMonthOptions(
  executor: DbOrTx,
  now: Date,
  settledTotals: ReadonlyMap<string, number>,
): Promise<{ months: SmsMonthOption[]; hasAnySms: boolean }> {
  // 금액이 정해진 묶음은 과금 합만 읽고, 잠정 묶음만 나간 통수를 센다(CASE 가 그때만 서브쿼리를 돈다).
  const rows = await executor
    .select({
      monthKey: sql<string>`to_char(${smsSendBatches.sentAt} AT TIME ZONE 'Asia/Seoul', 'YYYY-MM')`,
      chargedAmount: smsSendBatches.chargedAmount,
      pendingSent: sql<number | null>`CASE WHEN ${smsSendBatches.chargedAmount} IS NULL THEN (
        SELECT count(*)::int FROM sms_recipients AS month_r
         WHERE month_r.batch_id = ${smsSendBatches.id} AND month_r.sent_at IS NOT NULL
      ) END`,
      estimatedUnitPrice: estimatedUnitPriceSql,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsCampaigns.id, smsSendBatches.campaignId))
    .leftJoin(parentCampaigns, eq(parentCampaigns.id, smsCampaigns.parentCampaignId))
    .where(and(smsBatchBillableSql, sql`${smsSendBatches.sentAt} IS NOT NULL`));

  const byMonth = new Map<string, { cost: number; provisional: boolean }>();
  for (const r of rows) {
    const m = byMonth.get(r.monthKey) ?? { cost: 0, provisional: false };
    if (r.chargedAmount !== null) {
      m.cost += r.chargedAmount;
    } else {
      m.cost += estimateProvisionalBatchCostKrw(Number(r.pendingSent ?? 0), toNumberOrNull(r.estimatedUnitPrice));
      m.provisional = true;
    }
    byMonth.set(r.monthKey, m);
  }

  const currentKey = smsMonthKeyOf(now);
  const keys = new Set([...byMonth.keys(), ...settledTotals.keys(), currentKey]);
  const months = [...keys]
    .sort((a, b) => b.localeCompare(a))
    .map((monthKey) => {
      const m = byMonth.get(monthKey);
      // 확정한 달의 금액은 확정 때 고정된 합계다(그 뒤 늦은 과금 · 팀 변경과 무관)
      const settled = settledTotals.get(monthKey);
      return {
        monthKey,
        ...smsMonthLabels(monthKey),
        isCurrent: monthKey === currentKey,
        totalCostKrw: settled ?? m?.cost ?? 0,
        provisional: settled === undefined && (m?.provisional ?? false),
      };
    });
  return { months, hasAnySms: byMonth.size > 0 };
}

/** 그 달의 과금 대상 묶음을 묶음마다 센 행. */
async function loadSmsMonthBatches(
  executor: DbOrTx,
  monthKey: string,
  now: Date,
): Promise<SmsMonthBatchInput[]> {
  const { start, end } = smsMonthRange(monthKey);
  const batchRows = await executor
    .select({
      batchId: smsSendBatches.id,
      campaignId: smsSendBatches.campaignId,
      sentAt: smsSendBatches.sentAt,
      chargedAmount: smsSendBatches.chargedAmount,
      chargeState: smsBatchChargeStateSql(now),
      surveyId: smsCampaigns.surveyId,
      surveyTitle: surveys.title,
      surveyDeletedAt: surveys.deletedAt,
      kind: smsCampaigns.kind,
      runNumber: smsCampaigns.runNumber,
      isTest: smsCampaigns.isTest,
      campaignStatus: smsCampaigns.status,
      estimatedUnitPrice: estimatedUnitPriceSql,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsCampaigns.id, smsSendBatches.campaignId))
    .innerJoin(surveys, eq(surveys.id, smsCampaigns.surveyId))
    .leftJoin(parentCampaigns, eq(parentCampaigns.id, smsCampaigns.parentCampaignId))
    .where(
      and(
        smsBatchBillableSql,
        gte(smsSendBatches.sentAt, start),
        lt(smsSendBatches.sentAt, end),
      ),
    );
  if (batchRows.length === 0) return [];

  const counts = await executor
    .select({
      batchId: smsRecipients.batchId,
      sent: sql<number>`count(*)::int`,
      deliveredRcs: sql<number>`count(*) FILTER (WHERE ${smsRecipients.status} = 'delivered' AND ${smsRecipients.deliveryChannel} = 'rcs')::int`,
      deliveredLms: sql<number>`count(*) FILTER (WHERE ${smsRecipients.status} = 'delivered' AND ${smsRecipients.deliveryChannel} IS DISTINCT FROM 'rcs')::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${smsRecipients.status} = 'failed')::int`,
      chargedFailed: sql<number>`count(*) FILTER (WHERE ${smsRecipients.status} = 'failed' AND ${smsRecipients.statusCode} = ${SMS_NON_REFUNDED_FAILURE_CODE})::int`,
    })
    .from(smsRecipients)
    .where(
      and(
        inArray(
          smsRecipients.batchId,
          batchRows.map((b) => b.batchId),
        ),
        sql`${smsRecipients.sentAt} IS NOT NULL`,
      ),
    )
    .groupBy(smsRecipients.batchId);
  const countsByBatch = new Map(counts.map((c) => [c.batchId, c]));

  const out: SmsMonthBatchInput[] = [];
  for (const b of batchRows) {
    // 과금 대상 식이 sent 단계 · 나간 문자를 이미 걸렀다 — excluded 나 시각 없는 묶음은 오지 않는다.
    if (b.chargeState === 'excluded' || b.sentAt === null) continue;
    const c = countsByBatch.get(b.batchId);
    out.push({
      batchId: b.batchId,
      campaignId: b.campaignId,
      surveyId: b.surveyId,
      surveyTitle: b.surveyTitle,
      surveyDeleted: b.surveyDeletedAt !== null,
      kind: b.kind,
      runNumber: b.runNumber,
      isTest: b.isTest,
      campaignStatus: b.campaignStatus,
      sentAt: b.sentAt,
      sent: c?.sent ?? 0,
      deliveredRcs: c?.deliveredRcs ?? 0,
      deliveredLms: c?.deliveredLms ?? 0,
      failed: c?.failed ?? 0,
      chargedFailed: c?.chargedFailed ?? 0,
      chargeState: b.chargeState,
      chargedAmount: b.chargedAmount,
      estimatedUnitPriceKrw: toNumberOrNull(b.estimatedUnitPrice),
    });
  }
  return out;
}

/**
 * 한 달을 지금 계산으로 센다 — 확정 기록과 무관하다. 확정 서비스가 트랜잭션 안에서(잠금 뒤) 다시 셀 때 부른다.
 * 과금 미정이 있으면 경고 로그 1줄(일회성 스크립트로 채워야 확정할 수 있다 — Q19).
 */
export async function computeLiveSmsMonth(executor: DbOrTx, monthKey: string, now: Date): Promise<SmsMonthSummary> {
  const [batches, teamRows, links] = await Promise.all([
    loadSmsMonthBatches(executor, monthKey, now),
    loadBillingTeams(executor),
    loadSurveyTeamLinks(executor),
  ]);
  const teams = withLinkedTeams(teamRows, links);

  const summary = summarizeSmsMonth({ monthKey, now, teams, links, batches });
  if (summary.overdueBatches > 0) {
    // 정상 흐름에서는 생기지 않는다 — 생기면 일회성 스크립트로 과금 합을 채운다(Q19).
    logger.warn(
      { monthKey, overdueBatches: summary.overdueBatches },
      '[sms-billing] 과금 미정 묶음이 있는 달을 열었다 — 과금 합을 채워야 확정할 수 있다',
    );
  }
  return summary;
}

interface ActiveSmsSettlement {
  id: string;
  monthKey: string;
  totalCostKrw: number;
  confirmedAt: Date;
  confirmedByEmail: string | null;
}

/** 살아 있는 확정 전부(달 순서) — 달 목록 금액 · 「가장 최근 확정」 판정의 재료. 확정은 달마다 하나라 적다. */
async function loadActiveSmsSettlements(executor: DbOrTx): Promise<ActiveSmsSettlement[]> {
  const rows = await executor
    .select({
      id: smsBillingSettlements.id,
      monthStart: smsBillingSettlements.monthStart,
      totalCostKrw: smsBillingSettlements.totalCostKrw,
      confirmedAt: smsBillingSettlements.confirmedAt,
      confirmedByEmail: smsBillingSettlements.confirmedByEmail,
    })
    .from(smsBillingSettlements)
    .where(isNull(smsBillingSettlements.cancelledAt))
    .orderBy(asc(smsBillingSettlements.monthStart));
  return rows.map((r) => ({
    id: r.id,
    monthKey: smsMonthKeyOf(r.monthStart),
    totalCostKrw: r.totalCostKrw,
    confirmedAt: r.confirmedAt,
    confirmedByEmail: r.confirmedByEmail,
  }));
}

/** 확정한 달의 요약 — 확정 표의 줄만 읽는다. 지금 팀 표는 줄 순서 · 해산 표시에만 쓴다. */
async function loadSettledSmsMonth(
  executor: DbOrTx,
  active: ActiveSmsSettlement,
  isLatestConfirmed: boolean,
): Promise<SmsMonthSummary> {
  const [teamRows, surveyRows, currentTeams, links] = await Promise.all([
    executor.select().from(smsBillingSettlementTeams).where(eq(smsBillingSettlementTeams.settlementId, active.id)),
    // 확정 표의 survey_id 는 설문 행이 실제로 지워질 때만 NULL 이다 — 소프트 삭제(deleted_at)는 여기서 본다.
    // 지운 설문은 id 를 비워 돌려준다(화면은 링크 없이 「지운 설문」, 엑셀은 「(지운 설문)」). 되살리면 다시 링크가 선다.
    executor
      .select({
        row: smsBillingSettlementSurveys,
        surveyDeletedAt: surveys.deletedAt,
      })
      .from(smsBillingSettlementSurveys)
      .leftJoin(surveys, eq(surveys.id, smsBillingSettlementSurveys.surveyId))
      .where(eq(smsBillingSettlementSurveys.settlementId, active.id)),
    loadBillingTeams(executor),
    loadSurveyTeamLinks(executor),
  ]);
  return summarizeSettledSmsMonth({
    monthKey: active.monthKey,
    settlement: {
      id: active.id,
      confirmedAt: active.confirmedAt,
      confirmedByEmail: active.confirmedByEmail,
      isLatestConfirmed,
    },
    teams: teamRows,
    surveys: surveyRows.map(({ row, surveyDeletedAt }) => ({
      ...row,
      rowId: row.id,
      surveyId: surveyDeletedAt === null ? row.surveyId : null,
    })),
    currentTeams: withLinkedTeams(currentTeams, links),
  });
}

export interface ComputeSmsMonthSummaryInput {
  /** `YYYY-MM`. 없거나 모르는 값(문자를 보낸 달 목록에 없음)이면 지금 달 */
  month?: string | null;
  /** 판정 시각 — 안 주면 서버 시계(진행 중 · 과금 미정의 기준) */
  now?: Date;
  executor?: DbOrTx;
}

/**
 * 문자 탭 한 벌 — 달 목록 + 고른 달의 요약. 화면 · 엑셀이 같은 계산을 부른다. 확정한 달은 확정 표의 고정 숫자,
 * 아니면 지금 계산(`computeLiveSmsMonth`).
 */
export async function computeSmsMonthSummary(input: ComputeSmsMonthSummaryInput = {}): Promise<SmsMonthOverview> {
  const executor = input.executor ?? db;
  const now = input.now ?? new Date();

  const settlements = await loadActiveSmsSettlements(executor);
  const settledTotals = new Map(settlements.map((s) => [s.monthKey, s.totalCostKrw]));
  const { months, hasAnySms } = await loadSmsMonthOptions(executor, now, settledTotals);
  const requested = parseSmsMonthKey(input.month) ? input.month : null;
  const monthKey =
    requested && months.some((m) => m.monthKey === requested) ? requested : smsMonthKeyOf(now);

  const active = settlements.find((s) => s.monthKey === monthKey);
  const summary = active
    ? await loadSettledSmsMonth(executor, active, settlements[settlements.length - 1]?.id === active.id)
    : await computeLiveSmsMonth(executor, monthKey, now);
  return { months, summary, hasAnySms };
}

/**
 * 지금 솔라피 단가 한 줄 — 보여 주기만 한다(금액 계산에 쓰지 않는다, Q17). 연결 전이면 조회하지 않고,
 * 조회가 실패해도 던지지 않는다(화면은 나머지를 그린다).
 */
export async function loadSmsUnitPriceLine(deps: { gateway?: SmsGateway | null } = {}): Promise<SmsUnitPriceLine> {
  const gateway = deps.gateway === undefined ? getRealSmsGateway() : deps.gateway;
  if (!gateway) return { kind: 'not_connected' };
  try {
    const price = await gateway.getUnitPrice();
    return { kind: 'ok', lms: price.lms, rcsLms: price.rcsLms };
  } catch (error) {
    logger.warn(
      { gatewayKind: gateway.kind, errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected' },
      '[sms-billing] 지금 단가 조회 실패 — 단가 줄만 비운다',
    );
    return { kind: 'unavailable' };
  }
}
