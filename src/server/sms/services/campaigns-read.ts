import 'server-only';

import { type SQL, and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { db } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { smsCampaigns, smsRecipients } from '@/db/schema/sms';
import { getPiiMasksForTargets } from '@/lib/crypto/contact-pii-repo';
import {
  buildContactsFilterSql,
  contactAssignmentNameExpr,
  latestResultCodeExpr,
  latestResultUnsubscribedSql,
  latestSmsDeliveryChannelExpr,
  latestSmsStatusExpr,
  latestSmsStatusInSql,
  matchedResponseSubquery,
} from '@/lib/operations/contacts-filter-sql.server';
import type { SmsMobileOrder } from '@/lib/contacts/sms-mobile-order';
import { type OperationsDataScope, targetScopeCondition, testFlagForScope } from '@/server/data-scope';
import type { ResolvedContactFilter } from '@/server/read-models/contact-filter-resolution';
import { buildNegativeCodeExists, getResultCodeStatuses } from '@/server/read-models/result-code-statuses';
import { loadMobileMaskHints, loadSmsMobileOrder } from '@/server/read-models/sms-send-number';
import type { SmsLatestStatus } from '@/shared/contracts/sms';
import type {
  SmsCampaignDetail,
  SmsCampaignListRow,
  SmsCandidateRow,
  SmsRecipientRow,
} from '@/shared/contracts/sms-io';

/**
 * 문자 회차 읽기 — 마법사의 대상 표, 회차 목록, 회차 상세와 수신자 표.
 *
 * 번호는 어느 읽기도 평문으로 내지 않는다. 마법사는 명단의 마스킹 힌트(contact_pii.mask_hint — 번호
 * 판정 모듈 `server/read-models/sms-send-number` 가 문자 발송 순서대로 읽는다)를,
 * 수신자 표는 수신자 기록의 가린 표시(phone_mask)를 싣는다 — 복호화하는 읽기는 없다.
 *
 * 대상 표와 수신자 표의 「발송 표 표시」 열은 메일 표와 같은 재료다 — 개인정보 열은 가린 값
 * (`getPiiMasksForTargets`)만, 컨택원은 지금 맡겨진 이름(`contactAssignmentNameExpr`, 켠 호출만 읽는다).
 * 어느 열을 실을지는 페이지가 `resolveMailDisplayColumns` 로 정해 `piiMaskKeys` · `includeAssignment` 로 넘긴다.
 *
 * 대상 표의 「최근 문자」 칸과 머리글 조건은 최근 문자 상태 식(`latestSmsStatusExpr`) 하나다 — 표시 · 거르기 ·
 * 「필터 결과 전체 선택」이 같은 식 · 같은 파티션의 문자 발송 순서를 본다. 그 조건은 조사 대상 필터 해석이 아는
 * 열이 아니라서 `latestSmsStatuses` 로 따로 받는다(주소 · 스냅샷에서 떼는 일은 `lib/sms/latest-status-filter`).
 * 파티션은 호출부가 넘긴 스코프로 가른다(콘솔이 보는 파티션, `loadOperationsDataScope`).
 */

/** 대체 수신자의 출처 수신자(자기 표 조인) */
const sourceRecipients = alias(smsRecipients, 'source_recipients');

const smsCampaignScopeCondition = (scope: OperationsDataScope) =>
  eq(smsCampaigns.isTest, testFlagForScope(scope));

// ─────────────────────────────────────────────────────────────────────────────
// 마법사 — 대상 후보
// ─────────────────────────────────────────────────────────────────────────────

/** 「발송 표 표시」 열의 재료 — 페이지가 `mailPiiMaskKeys` · `mailShowsContactOwner` 로 정한다. */
interface DisplayColumnArgs {
  /** 가린 값을 실을 개인정보 column_key — 비면 읽지 않는다 */
  piiMaskKeys?: readonly string[];
  /** 컨택원 이름을 읽는가 — 외부 주체 화면은 끈다 */
  includeAssignment?: boolean;
}

interface CandidateArgs {
  surveyId: string;
  scope: OperationsDataScope;
  /** 조사 대상 필터 해석 결과 — 해석을 거친 조건만 받는다 */
  filter: ResolvedContactFilter;
  unrespondedOnly: boolean;
  /** 「최근 문자」 머리글 조건 — 이 값 중 하나인 대상만. 없거나 null 이면 거르지 않는다 */
  latestSmsStatuses?: readonly SmsLatestStatus[] | null;
}

/**
 * 필터 base — 조사 대상 목록과 같은 조건 해석 + 「미응답자만」 + 「최근 문자」. 자동 제외는 아직 걸지 않는다.
 * `order` 는 그 파티션의 문자 발송 순서 — 「최근 문자」의 수신거부 덮기가 후보 번호를 이것으로 정한다.
 */
function candidateBaseParts(args: CandidateArgs, order: SmsMobileOrder): SQL[] {
  const parts: SQL[] = [
    eq(contactTargets.surveyId, args.surveyId),
    targetScopeCondition(args.scope),
    buildContactsFilterSql(args.filter.clauses),
  ];
  if (args.unrespondedOnly) parts.push(isNull(contactTargets.respondedAt));
  if (args.latestSmsStatuses) parts.push(latestSmsStatusInSql(order, args.latestSmsStatuses));
  return parts;
}

/**
 * 컨택 결과로 문자 대상에서 빠지는가 — 메일 발송과 같은 조건이다. 최근 결과코드가 「수신거부」이거나
 * (코드의 상태와 무관) 부정적 결과코드를 한 번이라도 받은 대상. 메일 수신거부(조사 대상 단위)는
 * 보지 않는다 — 메일을 거부한 대상에게도 문자는 갈 수 있다.
 */
function excludedByContactResultSql(negativeCodes: string[]): SQL {
  return sql`(${latestResultUnsubscribedSql} OR ${buildNegativeCodeExists(
    negativeCodes,
    sql`"contact_targets"."id"`,
  )})`;
}

/**
 * 후보 WHERE — 필터 base + 컨택 결과 자동 제외.
 * 번호가 없는 대상은 목록에 남긴다(휴대폰 칸이 「번호 없음」으로 보인다) — 번호 사정으로 빠지는
 * 대상은 발송 확인 창의 사전 점검이 이유별로 센다.
 */
function candidateWhere(args: CandidateArgs, order: SmsMobileOrder, negativeCodes: string[]): SQL {
  return and(
    ...candidateBaseParts(args, order),
    sql`NOT ${excludedByContactResultSql(negativeCodes)}`,
  )!;
}

export interface SmsCandidatesResult {
  rows: SmsCandidateRow[];
  total: number;
  page: number;
  /** 필터에는 걸리지만 컨택 결과(수신거부 · 부정적 결과)로 목록에서 빠진 인원 */
  excludedByContactResult: number;
}

export async function listSmsCandidates(
  args: CandidateArgs & DisplayColumnArgs & { page: number; pageSize: number },
): Promise<SmsCandidatesResult> {
  const { negative: negativeCodes } = await getResultCodeStatuses(args.surveyId);
  // 문자 발송 순서 — 「최근 문자」의 후보 번호와 휴대폰 칸이 같은 순서를 본다(번호 판정 모듈이 읽는다).
  const order = await loadSmsMobileOrder(db, args.surveyId, testFlagForScope(args.scope));
  const where = candidateWhere(args, order, negativeCodes);
  const excludedCond = excludedByContactResultSql(negativeCodes);
  // 한 번에 센다 — 목록에 남는 인원과 컨택 결과로 빠진 인원.
  const [countRow] = await db
    .select({
      total: sql<number>`count(*) FILTER (WHERE NOT ${excludedCond})::int`,
      excluded: sql<number>`count(*) FILTER (WHERE ${excludedCond})::int`,
    })
    .from(contactTargets)
    .where(and(...candidateBaseParts(args, order))!);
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
      assignmentName: contactAssignmentNameExpr(args.includeAssignment).as('assignment_name'),
      latestSmsStatus: latestSmsStatusExpr(order).as('latest_sms_status'),
      latestSmsChannel: latestSmsDeliveryChannelExpr.as('latest_sms_channel'),
    })
    .from(contactTargets)
    .where(where)
    .orderBy(asc(contactTargets.resid), asc(contactTargets.id))
    .limit(args.pageSize)
    .offset((page - 1) * args.pageSize);

  // 휴대폰 칸은 문자 발송 순서상 첫 열의 가린 값이다.
  const ids = rows.map((r) => r.id);
  const [hints, piiMasks] = await Promise.all([
    loadMobileMaskHints(db, ids, order),
    getPiiMasksForTargets(ids, args.piiMaskKeys),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      resid: r.resid,
      attrs: (r.attrs ?? {}) as Record<string, string>,
      phoneMasked: hints.get(r.id) ?? '',
      piiMasks: piiMasks.get(r.id) ?? {},
      assignmentName: r.assignmentName,
      respondedAt: r.respondedAt,
      responseStatus: r.responseStatus,
      progressPct: r.progressPct,
      latestResultCode: r.latestResultCode,
      latestSmsStatus: r.latestSmsStatus,
      // 받은 방식은 상태가 받음일 때만 — 수신거부가 덮은 대상에 지난 한 통의 방식을 붙이지 않는다.
      latestSmsChannel: r.latestSmsStatus === 'delivered' ? r.latestSmsChannel : null,
    })),
    total,
    page,
    excludedByContactResult: countRow?.excluded ?? 0,
  };
}

/**
 * 조건에 해당하는 조사 대상 id — 「필터 결과 전체 선택」. 목록과 같은 조건 · 같은 자동 제외를 건다.
 * limit 보다 많으면 limit 건까지만 준다.
 */
export async function listSmsCandidateIds(
  args: CandidateArgs & { limit: number },
): Promise<string[]> {
  const { negative: negativeCodes } = await getResultCodeStatuses(args.surveyId);
  const order = await loadSmsMobileOrder(db, args.surveyId, testFlagForScope(args.scope));
  const rows = await db
    .select({ id: contactTargets.id })
    .from(contactTargets)
    .where(candidateWhere(args, order, negativeCodes))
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
  senderNumber: smsCampaigns.senderNumberSnapshot,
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
  if (!row) return null;

  // 대체 발송의 사슬 — 위(원래 회차)와 아래(이 회차의 대체 회차)를 한 칸씩 잇는다.
  const [parentRows, fallbackRows] = await Promise.all([
    row.parentCampaignId
      ? db
          .select({ id: smsCampaigns.id, runNumber: smsCampaigns.runNumber, kind: smsCampaigns.kind })
          .from(smsCampaigns)
          .where(and(eq(smsCampaigns.id, row.parentCampaignId), eq(smsCampaigns.surveyId, surveyId)))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({ id: smsCampaigns.id, recipientCount: smsCampaigns.recipientCount })
      .from(smsCampaigns)
      .where(and(eq(smsCampaigns.parentCampaignId, row.id), eq(smsCampaigns.kind, 'fallback')))
      .limit(1),
  ]);
  return { ...row, parent: parentRows[0] ?? null, fallbackCampaign: fallbackRows[0] ?? null };
}

/**
 * 다음 순위 발송을 기다리는 수신자 수 — 「없는 번호」로 정해져 표식(`fallback_pending_at`)이 찍혔고
 * 아직 대체 발송이 처리되지 않은 수신자. 대체 발송이 야간 · 한도 · 잔액에 걸려 보류되면 이 표식이
 * 남는다(스위퍼가 풀리면 보내고 지운다) — 회차 상세가 「보류」로 보인다.
 */
export async function countSmsFallbackPending(campaignId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(and(eq(smsRecipients.campaignId, campaignId), isNotNull(smsRecipients.fallbackPendingAt)));
  return row?.n ?? 0;
}

export interface SmsCampaignRecipientsResult {
  rows: SmsRecipientRow[];
  total: number;
  page: number;
}

/**
 * 회차 상세의 수신자 표 — 서버 페이지. 조사 대상이 지워진 수신자도 남는다(시스템ID 없이).
 * 회차가 이 설문 것인지는 호출부가 `getSmsCampaignDetail` 로 먼저 확인한다.
 * 응답 칸은 대상 표와 같은 응답 매칭(`matchedResponseSubquery`)의 지금 값이다.
 */
export async function listSmsCampaignRecipients(
  args: DisplayColumnArgs & {
    campaignId: string;
    page: number;
    pageSize: number;
  },
): Promise<SmsCampaignRecipientsResult> {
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
      // 대상이 지워진 수신자는 LEFT JOIN 이 비어 세 칸 모두 NULL 이다(상관 식이 "contact_targets" 를 본다).
      assignmentName: contactAssignmentNameExpr(args.includeAssignment).as('assignment_name'),
      responseStatus: sql<string | null>`${matchedResponseSubquery(sql`status`)}`.as('response_status'),
      progressPct: sql<number | null>`${matchedResponseSubquery(sql`progress_pct`)}`.as('progress_pct'),
      sourcePhoneMask: sourceRecipients.phoneMask,
      sourcePhoneColumnKey: sourceRecipients.phoneColumnKey,
    })
    .from(smsRecipients)
    .leftJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
    // 대체 회차의 수신자면 원래 수신자(없는 번호로 확정된 줄) — 가린 표시와 열 이름만 읽는다.
    .leftJoin(sourceRecipients, eq(smsRecipients.sourceRecipientId, sourceRecipients.id))
    .where(where)
    // 시스템ID 순 — 지워진 대상은 맨 뒤.
    .orderBy(sql`${contactTargets.resid} ASC NULLS LAST`, asc(smsRecipients.id))
    .limit(args.pageSize)
    .offset((page - 1) * args.pageSize);

  // 이 쪽의 수신자에게서 이어진 대체 수신자 — 대체 회차는 부모당 하나라 그 회차 안에서만 찾는다.
  const fallbackBySource = new Map<string, { phoneMask: string; phoneColumnKey: string }>();
  if (rows.length > 0) {
    const fallbackRows = await db
      .select({
        sourceRecipientId: smsRecipients.sourceRecipientId,
        phoneMask: smsRecipients.phoneMask,
        phoneColumnKey: smsRecipients.phoneColumnKey,
      })
      .from(smsRecipients)
      .innerJoin(smsCampaigns, eq(smsRecipients.campaignId, smsCampaigns.id))
      .where(
        and(
          eq(smsCampaigns.parentCampaignId, args.campaignId),
          eq(smsCampaigns.kind, 'fallback'),
          inArray(
            smsRecipients.sourceRecipientId,
            rows.map((r) => r.id),
          ),
        ),
      );
    for (const f of fallbackRows) {
      if (f.sourceRecipientId) {
        fallbackBySource.set(f.sourceRecipientId, {
          phoneMask: f.phoneMask,
          phoneColumnKey: f.phoneColumnKey,
        });
      }
    }
  }

  const piiMasks = await getPiiMasksForTargets(
    rows.flatMap((r) => (r.contactTargetId ? [r.contactTargetId] : [])),
    args.piiMaskKeys,
  );

  return {
    rows: rows.map((r) => ({
      id: r.id,
      contactTargetId: r.contactTargetId,
      resid: r.resid,
      attrs: (r.attrs ?? {}) as Record<string, string>,
      piiMasks: (r.contactTargetId && piiMasks.get(r.contactTargetId)) || {},
      assignmentName: r.assignmentName,
      responseStatus: r.responseStatus,
      progressPct: r.progressPct,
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
      source:
        r.sourcePhoneMask !== null && r.sourcePhoneColumnKey !== null
          ? { phoneMask: r.sourcePhoneMask, phoneColumnKey: r.sourcePhoneColumnKey }
          : null,
      fallback: fallbackBySource.get(r.id) ?? null,
    })),
    total,
    page,
  };
}
