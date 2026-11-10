import 'server-only';

import { type SQL, and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { db } from '@/db';
import { contactPii, contactTargets } from '@/db/schema/contacts';
import { smsCampaigns, smsRecipients } from '@/db/schema/sms';
import {
  buildContactsFilterSql,
  latestResultCodeExpr,
  matchedResponseSubquery,
} from '@/lib/operations/contacts-filter-sql.server';
import { type OperationsDataScope, targetScopeCondition, testFlagForScope } from '@/server/data-scope';
import type { ResolvedContactFilter } from '@/server/read-models/contact-filter-resolution';
import type {
  SmsCampaignDetail,
  SmsCampaignListRow,
  SmsCandidateRow,
  SmsRecipientRow,
} from '@/shared/contracts/sms-io';

/**
 * 문자 회차 읽기 — 마법사의 대상 표, 회차 목록, 회차 상세와 수신자 표.
 *
 * 번호는 어느 읽기도 평문으로 내지 않는다. 마법사는 명단의 마스킹 힌트(contact_pii.mask_hint)를,
 * 수신자 표는 수신자 기록의 가린 표시(phone_mask)를 싣는다 — 복호화하는 읽기는 없다.
 * 파티션은 호출부가 넘긴 스코프로 가른다(콘솔이 보는 파티션, `loadOperationsDataScope`).
 */

const smsCampaignScopeCondition = (scope: OperationsDataScope) =>
  eq(smsCampaigns.isTest, testFlagForScope(scope));

// ─────────────────────────────────────────────────────────────────────────────
// 마법사 — 대상 후보
// ─────────────────────────────────────────────────────────────────────────────

interface CandidateArgs {
  surveyId: string;
  scope: OperationsDataScope;
  /** 조사 대상 필터 해석 결과 — 해석을 거친 조건만 받는다 */
  filter: ResolvedContactFilter;
  unrespondedOnly: boolean;
}

/**
 * 후보 WHERE — 조사 대상 목록과 같은 조건 해석 + 「미응답자만」.
 * 번호가 없는 대상도 목록에는 남긴다(가린 번호 칸이 비어 보인다) — 발송 때 번호 판정이 뺀다.
 */
function candidateWhere(args: CandidateArgs): SQL {
  const parts: SQL[] = [
    eq(contactTargets.surveyId, args.surveyId),
    targetScopeCondition(args.scope),
    buildContactsFilterSql(args.filter.clauses),
  ];
  if (args.unrespondedOnly) parts.push(isNull(contactTargets.respondedAt));
  return and(...parts)!;
}

/** 대상마다 첫 휴대폰 열(열 키 오름차순)의 마스킹 힌트. */
async function loadPhoneMaskHints(targetIds: readonly string[]): Promise<Map<string, string>> {
  const hints = new Map<string, string>();
  if (targetIds.length === 0) return hints;
  const rows = await db
    .select({
      contactTargetId: contactPii.contactTargetId,
      maskHint: contactPii.maskHint,
    })
    .from(contactPii)
    .where(and(inArray(contactPii.contactTargetId, [...targetIds]), eq(contactPii.fieldType, 'mobile')))
    .orderBy(asc(contactPii.contactTargetId), asc(contactPii.columnKey));
  for (const row of rows) {
    if (!hints.has(row.contactTargetId)) hints.set(row.contactTargetId, row.maskHint ?? '');
  }
  return hints;
}

export interface SmsCandidatesResult {
  rows: SmsCandidateRow[];
  total: number;
  page: number;
}

export async function listSmsCandidates(
  args: CandidateArgs & { page: number; pageSize: number },
): Promise<SmsCandidatesResult> {
  const where = candidateWhere(args);
  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(contactTargets)
    .where(where);
  const total = countRow?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / args.pageSize));
  const page = Math.min(Math.max(1, args.page), totalPages);

  const rows = await db
    .select({
      id: contactTargets.id,
      resid: contactTargets.resid,
      attrs: contactTargets.attrs,
      respondedAt: contactTargets.respondedAt,
      // 표시와 필터가 같은 응답 매칭을 봐야 한다 — 갈라지면 거른 행이 다른 상태로 보인다.
      responseStatus: sql<string | null>`${matchedResponseSubquery(sql`status`)}`.as('response_status'),
      progressPct: sql<number | null>`${matchedResponseSubquery(sql`progress_pct`)}`.as('progress_pct'),
      latestResultCode: latestResultCodeExpr.as('latest_result_code'),
    })
    .from(contactTargets)
    .where(where)
    .orderBy(asc(contactTargets.resid), asc(contactTargets.id))
    .limit(args.pageSize)
    .offset((page - 1) * args.pageSize);

  const hints = await loadPhoneMaskHints(rows.map((r) => r.id));
  return {
    rows: rows.map((r) => ({
      id: r.id,
      resid: r.resid,
      attrs: (r.attrs ?? {}) as Record<string, string>,
      phoneMasked: hints.get(r.id) ?? '',
      respondedAt: r.respondedAt,
      responseStatus: r.responseStatus,
      progressPct: r.progressPct,
      latestResultCode: r.latestResultCode,
    })),
    total,
    page,
  };
}

/** 조건에 해당하는 조사 대상 id — 「필터 결과 전체 선택」. limit 보다 많으면 limit 건까지만 준다. */
export async function listSmsCandidateIds(
  args: CandidateArgs & { limit: number },
): Promise<string[]> {
  const rows = await db
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(candidateWhere(args))
    .orderBy(asc(contactTargets.resid), asc(contactTargets.id))
    .limit(args.limit);
  return rows.map((r) => r.id);
}

// ─────────────────────────────────────────────────────────────────────────────
// 회차 목록 · 상세
// ─────────────────────────────────────────────────────────────────────────────

const listColumns = {
  id: smsCampaigns.id,
  runNumber: smsCampaigns.runNumber,
  title: smsCampaigns.titleSnapshot,
  status: smsCampaigns.status,
  simulated: smsCampaigns.simulated,
  isTest: smsCampaigns.isTest,
  recipientCount: smsCampaigns.recipientCount,
  sentCount: smsCampaigns.sentCount,
  deliveredCount: smsCampaigns.deliveredCount,
  failedCount: smsCampaigns.failedCount,
  skippedUnsubscribedCount: smsCampaigns.skippedUnsubscribedCount,
  estimatedCost: smsCampaigns.estimatedCost,
  actualCost: smsCampaigns.actualCost,
  costConfirmedAt: smsCampaigns.costConfirmedAt,
  createdAt: smsCampaigns.createdAt,
  completedAt: smsCampaigns.completedAt,
};

/** 단체 문자 회차 목록 — 최신순. 단건 · 대체 회차는 이 목록에 나오지 않는다. */
export async function listSmsCampaigns(
  surveyId: string,
  scope: OperationsDataScope,
): Promise<SmsCampaignListRow[]> {
  return db
    .select(listColumns)
    .from(smsCampaigns)
    .where(
      and(
        eq(smsCampaigns.surveyId, surveyId),
        smsCampaignScopeCondition(scope),
        eq(smsCampaigns.kind, 'bulk'),
      ),
    )
    .orderBy(desc(smsCampaigns.runNumber));
}

/** 회차 상세 머리. 다른 설문 · 다른 파티션의 회차는 없는 것으로 본다. */
export async function getSmsCampaignDetail(
  surveyId: string,
  campaignId: string,
  scope: OperationsDataScope,
): Promise<SmsCampaignDetail | null> {
  const [row] = await db
    .select({
      ...listColumns,
      kind: smsCampaigns.kind,
      parentCampaignId: smsCampaigns.parentCampaignId,
      titleSnapshot: smsCampaigns.titleSnapshot,
      bodySnapshot: smsCampaigns.bodySnapshot,
      buttonLabelSnapshot: smsCampaigns.buttonLabelSnapshot,
      fallbackEnabled: smsCampaigns.fallbackEnabled,
      rejectReason: smsCampaigns.rejectReason,
      deliveredRcsCount: smsCampaigns.deliveredRcsCount,
      deliveredLmsCount: smsCampaigns.deliveredLmsCount,
      startedAt: smsCampaigns.startedAt,
    })
    .from(smsCampaigns)
    .where(
      and(
        eq(smsCampaigns.id, campaignId),
        eq(smsCampaigns.surveyId, surveyId),
        smsCampaignScopeCondition(scope),
      ),
    )
    .limit(1);
  return row ?? null;
}

export interface SmsCampaignRecipientsResult {
  rows: SmsRecipientRow[];
  total: number;
  page: number;
}

/**
 * 회차 상세의 수신자 표 — 서버 페이지. 조사 대상이 지워진 수신자도 남는다(시스템ID 없이).
 * 회차가 이 설문 것인지는 호출부가 `getSmsCampaignDetail` 로 먼저 확인한다.
 */
export async function listSmsCampaignRecipients(args: {
  campaignId: string;
  page: number;
  pageSize: number;
}): Promise<SmsCampaignRecipientsResult> {
  const where = eq(smsRecipients.campaignId, args.campaignId);
  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(where);
  const total = countRow?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / args.pageSize));
  const page = Math.min(Math.max(1, args.page), totalPages);

  const rows = await db
    .select({
      id: smsRecipients.id,
      contactTargetId: smsRecipients.contactTargetId,
      resid: contactTargets.resid,
      attrs: contactTargets.attrs,
      phoneMask: smsRecipients.phoneMask,
      phoneColumnKey: smsRecipients.phoneColumnKey,
      status: smsRecipients.status,
      statusCode: smsRecipients.statusCode,
      failureCategory: smsRecipients.failureCategory,
      deliveryChannel: smsRecipients.deliveryChannel,
      errorReason: smsRecipients.errorReason,
      sentAt: smsRecipients.sentAt,
      deliveredAt: smsRecipients.deliveredAt,
      failedAt: smsRecipients.failedAt,
    })
    .from(smsRecipients)
    .leftJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
    .where(where)
    // 시스템ID 순 — 지워진 대상은 맨 뒤.
    .orderBy(sql`${contactTargets.resid} ASC NULLS LAST`, asc(smsRecipients.id))
    .limit(args.pageSize)
    .offset((page - 1) * args.pageSize);

  return {
    rows: rows.map((r) => ({
      id: r.id,
      contactTargetId: r.contactTargetId,
      resid: r.resid,
      attrs: (r.attrs ?? {}) as Record<string, string>,
      phoneMask: r.phoneMask,
      phoneColumnKey: r.phoneColumnKey,
      status: r.status,
      statusCode: r.statusCode,
      failureCategory: r.failureCategory,
      deliveryChannel: r.deliveryChannel,
      errorReason: r.errorReason,
      sentAt: r.sentAt,
      deliveredAt: r.deliveredAt,
      failedAt: r.failedAt,
    })),
    total,
    page,
  };
}
