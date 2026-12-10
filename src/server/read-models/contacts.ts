import { cache } from 'react';

import {
  type AnyColumn,
  type SQL,
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import 'server-only';

import { type DbOrTx, db } from '@/db';
import {
  contactTargets,
  contactUploads,
  mailCampaigns,
  mailRecipients,
  questions,
  responseEditLogs,
  surveyResponses,
  surveys,
} from '@/db/schema';
// ─────────────────────────────────────────────────────────────────────────────
// 컨택 단건 편집 (slice 3 detail page) — 0016 마이그레이션 활용
// ─────────────────────────────────────────────────────────────────────────────

import { contactAttempts } from '@/db/schema';
import {
  decryptForTarget,
  decryptPiiForTargets,
  getMaskHintsForTargets,
} from '@/lib/crypto/contact-pii-repo';
import type { PiiFieldType } from '@/lib/crypto/pii-fields';
import {
  type ContactsSortDir,
  type ContactsSortKey,
  attrsSortKey,
  normalizeContactColumnScheme,
  type NormalizedContactColumnScheme,
} from '@/lib/operations/contacts-format';
import {
  attrsNaturalSortExprs,
  naturalTextSortExprs,
  effectiveMailStatusExpr,
  linkClickStateExpr,
  latestResultCodeExpr,
  latestSmsStatusExpr,
  latestSmsStatusRankExpr,
  mailStatusRankExpr,
  matchedResponseSubquery,
} from '@/lib/operations/contacts-filter-sql.server';
import type { SmsMobileOrder } from '@/lib/contacts/sms-mobile-order';
import {
  type ColumnCandidateWithPii,
  FILTER_SOURCE,
  contactColumnDefinitionOf,
} from '@/lib/operations/filter-shared';
import { mergeChangeLabels } from '@/lib/operations/response-edit-diff';
import {
  type OperationsDataScope,
  responseScopeCondition,
  targetScopeCondition,
} from '@/server/data-scope';
import { type ContactColumnScheme, linkEditorLabel } from '@/shared/contracts/contacts';
import {
  CONTACT_METHOD_LABEL,
  type ContactMethod,
  type ContactResultCode,
  DEFAULT_RESULT_CODES,
} from '@/shared/contracts/contacts';
import type {
  ContactAttemptRow,
  ContactUploadRow,
  ContactsRow,
  MailHistoryRow,
  ResponseEditLogRow,
} from '@/shared/contracts/contacts-io';
import type { MailRecipientStatus } from '@/shared/contracts/mail';
import type { LinkClickState } from '@/shared/contracts/mail-io';
import type { SmsLatestStatus } from '@/shared/contracts/sms';

import {
  type FieldworkShare,
  shareTargetCondition,
  withoutShareAttr,
} from '../fieldwork-share-scope';
import { type ResolvedContactFilter, resolvedContactFilterSql } from './contact-filter-resolution';
import type { FieldworkLinkNames } from './fieldwork-link-names';

// 표가 props 로 받는 행 모양은 계약(@/shared/contracts/contacts-io) 소관 — 여기서 다시 내보내
// 기존 호출부(RSC·서비스)의 import 경로를 유지한다.
export type {
  ContactAttemptRow,
  ContactUploadRow,
  ContactsRow,
  MailHistoryRow,
  ResponseEditLogRow,
};

export interface ListContactsArgs {
  surveyId: string;
  scope: OperationsDataScope;
  /** 조사 대상 필터 해석 결과 — 해석을 거친 조건만 받는다 */
  filter: ResolvedContactFilter;
  page: number;
  sort: ContactsSortKey;
  dir: ContactsSortDir;
  pageSize: number;
  /**
   * 그룹(업로드 시점의 `group_value`) 한 값으로 좁힌다 — 필터 DSL 밖의 축이다 (티켓 26).
   *
   * DSL(`FILTER_SOURCE`)에 넣지 않은 이유는 그쪽이 **컬럼 스킴 위에** 서 있기 때문이다:
   * 소스는 `attrs.*`·`pii.*`·system 넷이고 전부 스킴이 그리는 열이다. 그룹은 열이 아니라
   * 컨택 행 자체의 속성이라 후보 목록에도 헤더 팝오버에도 자리가 없다. 실사 화면의
   * 「그룹 · 전체」 드롭다운(.pen 10-2)이 첫 소비자다.
   */
  groupValue?: string;
  /**
   * 컨택원(지금 맡은 배정)을 행에 싣는가. 외부 계정·링크 목록은 false — 내부 실사 운영 정보라
   * 열·값 모두 외부 주체에게 보내지 않는다. 기본 true.
   */
  includeAssignment?: boolean;
  /**
   * 평문으로 실을 개인정보 열(column_key). 조사 대상 목록 화면만 표시 중인 열을 넘긴다
   * (`visiblePiiColumnKeys`). 넘기지 않거나 비면 평문을 싣지 않는다 — 기본은 마스킹 힌트뿐.
   */
  plainPiiKeys?: readonly string[];
  /**
   * 「문자」 열(최근 문자 상태)을 싣고 그 열로 정렬할 수 있게 하는가 — 싣는다면 그 파티션 스킴의 문자 발송 순서
   * (해석 컨텍스트의 `smsMobileOrder`, null 이면 휴대폰 열 전부)를 넘긴다. 넘기지 않으면(메일을 못 보는 주체 ·
   * 게스트 · 실사 계정 목록) 행에 값을 싣지 않고 `smsStatus` 정렬은 시스템ID 순으로 접는다.
   */
  smsStatus?: { order: SmsMobileOrder };
}

export interface ListContactsResult {
  rows: ContactsRow[];
  total: number;
  page: number;
}

// 최신 회차 subquery — latestResultCodeExpr 는 contacts-filter-sql 로 이관(필터·SELECT 공유).
// outer correlation 은 명시적 qualifier 필수 — Drizzle 의 sql template literal 안에서
// ${contactTargets.id} 는 unqualified "id" 로 렌더되어 inner contact_attempts.id 와
// 충돌 (둘 다 id 컬럼 보유) → 항상 NULL. "contact_targets"."id" 직접 박는다.
const latestAttemptNoExpr = sql<number | null>`(
  SELECT attempt_no FROM contact_attempts
  WHERE contact_target_id = "contact_targets"."id"
  ORDER BY attempt_no DESC LIMIT 1
)`;

// web 컬럼용 매칭 응답 1건 — 매칭 규칙(역참조 + 확정 링크 우선)은 정렬
// (responseStatusRankExpr)과 공유하는 matchedResponseSubquery 주석 참조.
// 인덱스: idx_survey_responses_contact (contact_target_id, partial NOT NULL).
const matchedResponseFieldExpr = <T>(field: 'progress_pct' | 'status') =>
  sql<T>`${matchedResponseSubquery(sql.raw(field))}`;

const progressPctExpr = matchedResponseFieldExpr<number | null>('progress_pct');

// web 컬럼 정렬 축 — 매칭 응답의 활동 시각. 완료면 완료 시각, 미완료(진행중·이탈)면
// 마지막 활동 시각. 응답없음은 NULL(NULLS LAST) 이라 방향과 무관하게 항상 마지막.
// 상태별 골라보기는 web 필터(WEB_FILTER_OPTIONS) 소관 — 정렬은 시간축만 맡는다.
const responseActivityAtExpr = matchedResponseSubquery(
  sql`COALESCE(completed_at, last_activity_at)`,
);

// web 컬럼 상태 배지용 — 매칭 응답의 status (completed/in_progress/drop 등).
const responseStatusExpr = matchedResponseFieldExpr<string | null>('status');

// 최신 메일 수신 상태 표현식은 contacts-filter-sql 로 이관 — 필터·정렬과 공유.

// 지금 맡은 컨택원 이름 — 목록 「컨택원」 열. 배정 없음이면 NULL.
const assignmentNameExpr = sql<string | null>`(
  SELECT name FROM contact_assignments
  WHERE contact_assignments.id = "contact_targets".assignment_id
)`;

// 「컨택원」 열 정렬 축 — 컨택원 순서. 배정 없음은 NULL(NULLS LAST)이라 방향과 무관하게 끝.
const assignmentOrderExpr = sql<number | null>`(
  SELECT "order" FROM contact_assignments
  WHERE contact_assignments.id = "contact_targets".assignment_id
)`;

function orderExpr(col: AnyColumn | SQL, direction: ContactsSortDir): SQL {
  return direction === 'asc' ? sql`${col} ASC NULLS LAST` : sql`${col} DESC NULLS LAST`;
}

/**
 * 컨택리스트 메인 어댑터.
 *
 * 핵심:
 * - contact_targets 베이스 + 최신 contact_attempts (correlated subquery) 조인
 * - 조사 대상 필터 해석 결과의 다중 조건 필터 (buildContactsFilterSql)
 * - page 클램프 (profiles.server.ts 패턴)
 * - 개인정보 열은 마스킹 힌트가 기본, `plainPiiKeys` 를 받으면 그 열만 이 쪽 행에 한해 복호화해 함께 싣는다
 *
 * 인덱스: idx_contact_attempts_target (contact_target_id, attempt_no DESC) INCLUDE (result_code)
 *   덕분에 latestResultCode subquery 가 index-only scan 으로 동작.
 */
export async function listContactsForSurvey(args: ListContactsArgs): Promise<ListContactsResult> {
  const {
    surveyId,
    scope,
    page,
    pageSize,
    filter,
    sort,
    dir,
    groupValue,
    includeAssignment = true,
    plainPiiKeys = [],
    smsStatus,
  } = args;

  const whereParts: SQL[] = [eq(contactTargets.surveyId, surveyId), targetScopeCondition(scope)];

  if (groupValue !== undefined) whereParts.push(eq(contactTargets.groupValue, groupValue));

  // 사용자 조건 + 강제 절(담당 범위) — 강제 절은 화면이 지울 수 없다.
  whereParts.push(resolvedContactFilterSql(filter));

  const whereClause = and(...whereParts)!;

  // 카운트
  const [countRow] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(contactTargets)
    .where(whereClause);
  const total = countRow?.total ?? 0;

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const clampedPage = Math.min(Math.max(1, page), totalPages);
  const offset = (clampedPage - 1) * pageSize;

  // 정렬 컬럼 — 시스템 키는 fixed 매핑, attrs.<key> 는 JSONB 추출. PII 정렬 불가.
  const SYSTEM_SORT_MAP = {
    resid: contactTargets.resid,
    respondedAt: contactTargets.respondedAt,
    createdAt: contactTargets.createdAt,
    group: contactTargets.groupValue,
  } as const;

  // attrs 정렬은 자연 정렬 — 숫자 값(NO 등)은 숫자순, 비숫자는 뒤에 텍스트순.
  // webActivity 정렬은 매칭 응답 활동 시각 축 — 내림차순 = 최근 응답 순,
  // 오름차순 = 처음 응답 순. 응답없음은 NULL(NULLS LAST) 이라 방향과 무관하게
  // 항상 마지막. 같은 시각(응답없음 블록 등)은 기본 순서(시스템ID 오름차순) 유지.
  const attrsKey = attrsSortKey(sort);
  // attrs 값이 같거나 빈 대상끼리는 시스템ID 순 — 기본 정렬 열(컬럼 설정)로 목록 첫 화면이 이 정렬을
  // 타므로, 자체 ID 가 겹치는 대상(공장이 여럿인 업체 등)이 페이지마다 같은 차례로 나와야 한다.
  const orderExprs: SQL[] = attrsKey
    ? [...attrsNaturalSortExprs(attrsKey).map((c) => orderExpr(c, dir)), asc(contactTargets.resid)]
    : sort === 'webActivity'
      ? [orderExpr(responseActivityAtExpr, dir), asc(contactTargets.resid)]
      : sort === 'mailStatus'
        ? // 메일 상태 순위 축 — 오름차순 열람 → 전달 완료 → … → 실패,
          // 발송 이력 없음(NULL)은 방향 무관 항상 마지막. 같은 상태 안은 시스템ID 순.
          [orderExpr(mailStatusRankExpr, dir), asc(contactTargets.resid)]
        : sort === 'owner'
          ? // 컨택원 순서 → 이름, 배정 없음은 끝. 같은 컨택원 안은 시스템ID 순.
            [
              orderExpr(assignmentOrderExpr, dir),
              orderExpr(assignmentNameExpr, dir),
              asc(contactTargets.resid),
            ]
          : sort === 'smsStatus' && smsStatus
            ? // 최근 문자 상태 순서(보낸 적 없음 → … → 수신거부) — 표시 · 거르기와 같은 식. 같은 상태 안은 시스템ID 순.
              [orderExpr(latestSmsStatusRankExpr(smsStatus.order), dir), asc(contactTargets.resid)]
          : sort === 'group'
            ? // 그룹도 명단에서 온 글자 값이다 — 명단 열과 같은 자연 정렬(숫자로 된 그룹명은 숫자순).
              naturalTextSortExprs(sql`${contactTargets.groupValue}`).map((c) => orderExpr(c, dir))
            : [
                orderExpr(
                  SYSTEM_SORT_MAP[sort as keyof typeof SYSTEM_SORT_MAP] ?? contactTargets.resid,
                  dir,
                ),
              ];

  const dataRows = await db
    .select({
      id: contactTargets.id,
      resid: contactTargets.resid,
      groupValue: contactTargets.groupValue,
      attrs: contactTargets.attrs,
      respondedAt: contactTargets.respondedAt,
      inviteToken: contactTargets.inviteToken,
      createdAt: contactTargets.createdAt,
      latestResultCode: latestResultCodeExpr.as('latest_result_code'),
      latestAttemptNo: latestAttemptNoExpr.as('latest_attempt_no'),
      progressPct: progressPctExpr.as('progress_pct'),
      responseStatus: responseStatusExpr.as('response_status'),
      latestMailStatus: effectiveMailStatusExpr.as('latest_mail_status'),
      unsubscribedAt: contactTargets.unsubscribedAt,
      linkClick: linkClickStateExpr.as('link_click'),
      assignmentId: contactTargets.assignmentId,
      assignmentName: assignmentNameExpr.as('assignment_name'),
      // 싣지 않는 목록은 식을 돌리지 않는다(대상마다 상관 서브쿼리 둘).
      latestSmsStatus: smsStatus
        ? latestSmsStatusExpr(smsStatus.order).as('latest_sms_status')
        : sql<SmsLatestStatus | null>`NULL`.as('latest_sms_status'),
    })
    .from(contactTargets)
    .where(whereClause)
    .orderBy(...orderExprs, asc(contactTargets.id))
    .limit(pageSize)
    .offset(offset);

  // PII 마스킹 힌트 일괄 조회 (cipher 미포함, 비용 낮음). 평문은 요청한 열만, 이 쪽 행(pageSize)만 복호화한다 —
  // 복호화에 실패한 칸은 결과에서 빠져 표가 힌트로 그린다.
  const targetIds = dataRows.map((r) => r.id);
  const [maskHintsMap, plainMap] = await Promise.all([
    getMaskHintsForTargets(targetIds),
    plainPiiKeys.length > 0 ? decryptPiiForTargets(targetIds, plainPiiKeys) : null,
  ]);

  const rows: ContactsRow[] = dataRows.map((r) => ({
    id: r.id,
    resid: r.resid,
    groupValue: r.groupValue,
    // 범위를 가르는 열의 값은 범위 게스트의 화면에 싣지 않는다(열도 스킴에서 빠져 있다).
    attrs: withoutShareAttr((r.attrs ?? {}) as Record<string, string>, filter.share),
    piiMaskHints: maskHintsMap.get(r.id) ?? {},
    ...(plainMap ? { piiPlain: plainMap.get(r.id) ?? {} } : {}),
    latestResultCode: r.latestResultCode,
    latestAttemptNo: r.latestAttemptNo,
    respondedAt: r.respondedAt,
    progressPct: r.progressPct,
    responseStatus: r.responseStatus,
    latestMailStatus: r.latestMailStatus,
    unsubscribedAt: r.unsubscribedAt,
    linkClick: r.linkClick,
    ...(smsStatus && r.latestSmsStatus ? { latestSmsStatus: r.latestSmsStatus } : {}),
    inviteToken: r.inviteToken,
    createdAt: r.createdAt,
    assignment:
      includeAssignment && r.assignmentId != null && r.assignmentName != null
        ? { id: r.assignmentId, name: r.assignmentName }
        : null,
  }));

  return { rows, total, page: clampedPage };
}

/** 다운로드 상한 — 초과 시 라우트가 400 반환 */
export const MAX_CONTACT_EXPORT_ROWS = 50000;

export interface ContactExportSourceRow {
  id: string;
  resid: number;
  attrs: Record<string, string>;
  inviteCode: string;
  latestResultCode: string | null;
  latestAttemptNo: number | null;
  progressPct: number | null;
  responseStatus: string | null;
  latestMailStatus: MailRecipientStatus | null;
  linkClick: LinkClickState | null;
  /** 최근 문자 상태 — `smsStatus` 를 넘긴 조회만 채운다(아니면 null) */
  latestSmsStatus?: SmsLatestStatus | null;
}

/**
 * 조사 대상 엑셀 다운로드용 전체 조회 — listContactsForSurvey 와 동일한
 * 최신 회차/응답 상태/진행율/메일 상태 표현식 재사용, 페이지네이션 없이 resid 오름차순.
 * 상한 초과 감지를 위해 MAX_CONTACT_EXPORT_ROWS + 1 건까지 읽는다.
 */
export async function listContactsForExport(
  surveyId: string,
  scope: OperationsDataScope,
  /**
   * 담당 범위 — **필수다**(빠뜨리면 열리는 쪽이라 tsc 가 잡게 한다). 외주 링크 다운로드는
   * `resolveFieldworkShare(actor, surveyId)`, 내부 계정 다운로드는 `FIELDWORK_SHARE_ALL`.
   */
  share: FieldworkShare,
  /**
   * 「문자」 열을 내보낼 때만 넘긴다 — 그 파티션 스킴의 문자 발송 순서. 없으면 최근 문자 식을 돌리지 않는다.
   */
  opts: { smsStatus?: { order: SmsMobileOrder } } = {},
): Promise<ContactExportSourceRow[]> {
  const rows = await db
    .select({
      id: contactTargets.id,
      resid: contactTargets.resid,
      attrs: contactTargets.attrs,
      inviteCode: contactTargets.inviteCode,
      latestResultCode: latestResultCodeExpr.as('latest_result_code'),
      latestAttemptNo: latestAttemptNoExpr.as('latest_attempt_no'),
      progressPct: progressPctExpr.as('progress_pct'),
      responseStatus: responseStatusExpr.as('response_status'),
      latestMailStatus: effectiveMailStatusExpr.as('latest_mail_status'),
      linkClick: linkClickStateExpr.as('link_click'),
      latestSmsStatus: opts.smsStatus
        ? latestSmsStatusExpr(opts.smsStatus.order).as('latest_sms_status')
        : sql<SmsLatestStatus | null>`NULL`.as('latest_sms_status'),
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.surveyId, surveyId),
        targetScopeCondition(scope),
        shareTargetCondition(share),
      ),
    )
    .orderBy(asc(contactTargets.resid))
    .limit(MAX_CONTACT_EXPORT_ROWS + 1);

  return rows.map((r) => ({
    ...r,
    attrs: (r.attrs ?? {}) as Record<string, string>,
  }));
}

export async function listContactUploads(surveyId: string): Promise<ContactUploadRow[]> {
  const rows = await db
    .select({
      id: contactUploads.id,
      filename: contactUploads.filename,
      uploadedRows: contactUploads.uploadedRows,
      mergedRows: contactUploads.mergedRows,
      errorRows: contactUploads.errorRows,
      mode: contactUploads.mode,
      skippedRows: contactUploads.skippedRows,
      createdAt: contactUploads.createdAt,
    })
    .from(contactUploads)
    .where(eq(contactUploads.surveyId, surveyId))
    .orderBy(desc(contactUploads.createdAt));
  return rows;
}

/**
 * surveys.contact_columns 캐시 (RSC pass 내 dedupe).
 * NULL 이면 null 반환 — 호출자가 디폴트 스킴 생성.
 *
 * `executor` 는 트랜잭션 안에서 부를 때 그 tx 를 넘긴다 — 공용 db 로 읽으면 연결을 쥔 트랜잭션이
 * 풀에서 연결을 하나 더 기다린다(운영 풀 5개, 동시 적용 다섯이면 서로를 기다린다).
 */
export const getContactColumnScheme = cache(
  async (
    surveyId: string,
    scope: OperationsDataScope,
    executor: DbOrTx = db,
  ): Promise<NormalizedContactColumnScheme | null> => {
    const [row] = await executor
      .select({
        scheme: scope === 'test' ? surveys.testContactColumns : surveys.contactColumns,
      })
      .from(surveys)
      .where(eq(surveys.id, surveyId))
      .limit(1);
    // JSONB 드리프트 보정 — columns 가 배열이 아닌 저장분이 실재한다 (report 페이지
    // 500 의 원인). 소비처는 columns 를 배열로 가정하므로 여기서 한 번만 보정한다.
    return normalizeContactColumnScheme(row?.scheme ?? null);
  },
);

/**
 * 필터 컬럼 후보 생성 — 조사대상목록·단체 메일 마법사 공유.
 * 맨 앞 "전체"(system.all) + system.resid / contact_result / web / email_count / link_click + attrs.* + pii.*.
 *
 * 「링크 클릭」(system.link_click)은 includeLinkClick 을 켠 표면(조사 대상 목록·단체 메일 위저드)만 받는다 —
 * 컨택원 교체 적용 조건과 응답 내역은 받지 않는다(범위 밖). 켜지 않으면 빠지는 쪽이 기본이다.
 * 「현재 컨택원」(system.contact_owner)은 includeContactOwner 를 켠 표면(조사 대상 목록·컨택원
 * 수정·단체 메일 위저드)만 받는다 — 셋 다 외부 주체에게는 끈다. 응답 내역은 받지 않는다.
 */
export function buildColumnCandidates(
  scheme: ContactColumnScheme | null,
  opts: { includeContactOwner?: boolean; includeLinkClick?: boolean } = {},
): ColumnCandidateWithPii[] {
  const columns = (scheme?.columns ?? [])
    .filter((c) => {
      // 켜는 조건은 열 정의 표가 답한다 — 내부 전용 열(컨택원)은 includeContactOwner,
      // 컨택원 수정 화면이 받지 않는 열(링크 클릭)은 includeLinkClick 을 켠 표면만 받는다.
      const def = contactColumnDefinitionOf(c.source);
      if (!def) return false;
      if (def.internalOnly && opts.includeContactOwner !== true) return false;
      if (!def.inAssignmentEditor && opts.includeLinkClick !== true) return false;
      return true;
    })
    .map((c) => ({
      source: c.source,
      label: c.label,
      ...(c.piiType !== undefined ? { piiType: c.piiType } : {}),
      ...(c.hidden !== undefined ? { hidden: c.hidden } : {}),
    }));
  if (columns.length === 0) return columns;
  return [{ source: FILTER_SOURCE.ALL, label: '전체' }, ...columns];
}

export interface ContactDetailRow {
  id: string;
  surveyId: string;
  resid: number;
  groupValue: string | null;
  attrs: Record<string, string>;
  /**
   * PII 컬럼 복호화 결과 (columnKey → { fieldType, plain, failed }).
   * 상세 페이지는 RLS owner check 를 통과한 사용자만 접근하므로 평문 노출 OK.
   * failed=true 인 항목은 UI 가 readonly 처리해야 함 (cipher 덮어쓰기 방지).
   */
  piiDecrypted: Record<string, { fieldType: PiiFieldType; plain: string; failed: boolean }>;
  memo: string | null;
  contactMethod: ContactMethod | null;
  inviteToken: string;
  inviteCode: string;
  respondedAt: Date | null;
  unsubscribedAt: Date | null;
  responseId: string | null;
  /** 지금 맡은 컨택원 id (배정 없음이면 null). 외부 주체 화면에는 내리지 않는다. */
  assignmentId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContactDetailResult {
  contact: ContactDetailRow;
  attempts: ContactAttemptRow[];
}

/**
 * 컨택 단건 편집 페이지용 — 컨택 본체 + 회차 이력 (최근순).
 */
export async function getContactDetailById(
  id: string,
  /**
   * 이 컨택이 속해야 하는 설문 — **조회 조건이지 사후 확인이 아니다** (티켓 15).
   *
   * 예전에는 id 로만 찾은 뒤 호출측이 `detail.contact.surveyId !== surveyId` 를 봤다.
   * 그 사이에 `decryptForTarget` 이 이미 돌아 **타 팀 컨택의 PII 가 복호화**됐다 —
   * 화면에는 안 나가지만 서버 안에서 팀 경계를 넘은 것이고, "권한 확인 후에만 복호화"
   * 라는 contact-pii-repo 의 전제가 깨진다. 조건을 WHERE 로 내려 아예 못 찾게 한다.
   */
  surveyId: string,
  scope: OperationsDataScope,
  /**
   * 주체의 담당 범위 — 설문처럼 **조회 조건이다** (fieldwork-multi-company 티켓 05). 범위 밖 대상은 없는
   * 대상과 같은 null 이라 화면이 notFound 로 접고, PII 복호화·회차 조회까지 가지 않는다. 내부 콘솔은
   * `FIELDWORK_SHARE_ALL`, `/fw` 는 `resolveFieldworkShare(actor, surveyId)`.
   */
  share: FieldworkShare,
  /**
   * 내부 콘솔만 넘긴다 — 외주 링크가 남긴 회차의 기록자를 「외주 · <링크 이름>」으로 읽는다
   * (fieldwork-multi-company 티켓 02). 없으면 저장된 글자(「외주」) 그대로다.
   */
  linkNames?: FieldworkLinkNames,
): Promise<ContactDetailResult | null> {
  const [contact] = await db
    .select({
      id: contactTargets.id,
      surveyId: contactTargets.surveyId,
      resid: contactTargets.resid,
      groupValue: contactTargets.groupValue,
      attrs: contactTargets.attrs,
      memo: contactTargets.memo,
      contactMethod: contactTargets.contactMethod,
      inviteToken: contactTargets.inviteToken,
      inviteCode: contactTargets.inviteCode,
      respondedAt: contactTargets.respondedAt,
      unsubscribedAt: contactTargets.unsubscribedAt,
      responseId: contactTargets.responseId,
      assignmentId: contactTargets.assignmentId,
      createdAt: contactTargets.createdAt,
      updatedAt: contactTargets.updatedAt,
    })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.id, id),
        eq(contactTargets.surveyId, surveyId),
        targetScopeCondition(scope),
        shareTargetCondition(share),
      ),
    )
    .limit(1);

  if (!contact) return null;

  const [piiDecrypted, attemptRows] = await Promise.all([
    decryptForTarget(id),
    db
      .select({
        id: contactAttempts.id,
        attemptNo: contactAttempts.attemptNo,
        resultCode: contactAttempts.resultCode,
        note: contactAttempts.note,
        createdByEmail: contactAttempts.createdByEmail,
        fieldworkLinkId: contactAttempts.fieldworkLinkId,
        createdAt: contactAttempts.createdAt,
      })
      .from(contactAttempts)
      .where(eq(contactAttempts.contactTargetId, id))
      .orderBy(desc(contactAttempts.attemptNo)),
  ]);
  // 링크 id 는 행 모양에 싣지 않는다 — 이름으로 바꾸는 데만 쓴다(외주 콘솔에 다른 링크 id 가 실리지 않게).
  const attempts = attemptRows.map(({ fieldworkLinkId, ...row }) => ({
    ...row,
    createdByEmail:
      linkNames && fieldworkLinkId ? linkEditorLabel(linkNames.get(fieldworkLinkId)) : row.createdByEmail,
  }));

  return {
    contact: {
      ...contact,
      // 범위를 가르는 열의 값은 범위 게스트에게 내리지 않는다 — 저장 때 서비스가 다시 찍는다(`withShareStamp`).
      attrs: withoutShareAttr((contact.attrs ?? {}) as Record<string, string>, share),
      piiDecrypted,
      contactMethod: contact.contactMethod as ContactMethod | null,
    },
    attempts,
  };
}

/**
 * 컨택의 수정 가능 응답 — 완료·진행중·이탈 응답 중 가장 최근 건의 id 와 status.
 * contact_targets.responseId(완료 시에만 링크)에 의존하지 않아, 완료 후 다시
 * 진입한 진행중 응답이 있으면 그 최신 건이 열린다. 조사 대상 단건 편집의
 * "응답 수정" 버튼용이며, status 는 "재응답 허용" 버튼 노출 판정에 쓴다 —
 * 컨택의 respondedAt(best-effort 링크라 누락 가능)이 아닌 실제 응답 상태 기준.
 */
export async function getEditableResponseIdForTarget(
  contactTargetId: string,
  scope: OperationsDataScope,
): Promise<{ id: string; status: string } | null> {
  const [row] = await db
    .select({ id: surveyResponses.id, status: surveyResponses.status })
    .from(surveyResponses)
    .where(
      and(
        eq(surveyResponses.contactTargetId, contactTargetId),
        inArray(surveyResponses.status, ['completed', 'in_progress', 'drop']),
        isNull(surveyResponses.deletedAt),
        responseScopeCondition(scope),
      ),
    )
    .orderBy(desc(surveyResponses.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * 결과코드 조회 — surveys.contact_result_codes 가 NULL 이면 DEFAULT_RESULT_CODES 반환.
 * RSC dedupe 위해 React.cache 적용. `executor` 는 `getContactColumnScheme` 와 같은 이유다.
 */
export const getContactResultCodes = cache(
  async (surveyId: string, executor: DbOrTx = db): Promise<ContactResultCode[]> => {
    const [row] = await executor
      .select({ codes: surveys.contactResultCodes })
      .from(surveys)
      .where(eq(surveys.id, surveyId))
      .limit(1);
    const codes = (row?.codes as ContactResultCode[] | null) ?? null;
    return codes ?? DEFAULT_RESULT_CODES;
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// 단건 편집 — 이메일 발송 현황 / 수정·편집 현황 카드용 조회
// ─────────────────────────────────────────────────────────────────────────────

/** 조사 대상에게 발송된 메일 수신 이력 (최근순). 캠페인 제목/회차 조인. */
export async function getMailRecipientsForTarget(
  contactTargetId: string,
  scope: OperationsDataScope,
): Promise<MailHistoryRow[]> {
  return db
    .select({
      id: mailRecipients.id,
      campaignTitle: mailCampaigns.title,
      runNumber: mailCampaigns.runNumber,
      kind: mailCampaigns.kind,
      status: mailRecipients.status,
      sentAt: mailRecipients.sentAt,
      deliveredAt: mailRecipients.deliveredAt,
      openedAt: mailRecipients.openedAt,
      bouncedAt: mailRecipients.bouncedAt,
      errorReason: mailRecipients.errorReason,
      createdAt: mailRecipients.createdAt,
    })
    .from(mailRecipients)
    .innerJoin(mailCampaigns, eq(mailRecipients.campaignId, mailCampaigns.id))
    .innerJoin(contactTargets, eq(mailRecipients.contactTargetId, contactTargets.id))
    .where(
      and(
        eq(mailRecipients.contactTargetId, contactTargetId),
        targetScopeCondition(scope),
        sql`${mailCampaigns.isTest} = ${contactTargets.isTest}`,
        isNull(mailRecipients.archivedAt),
        isNull(mailCampaigns.archivedAt),
      ),
    )
    .orderBy(desc(mailRecipients.createdAt));
}

/**
 * 응답 편집 audit 이력 (최근순).
 * 일반 수정 로그는 responseId, 초기화 마커(action:'reset')는 응답 삭제 후에도
 * 남도록 contactTargetId 로 연결된다 — 둘 다 있으면 OR 로 합쳐 조회한다.
 */
export async function getResponseEditLogs(
  responseId: string | null,
  contactTargetId?: string | null,
  /** 내부 콘솔만 넘긴다 — 링크가 고친 행의 기록자를 「외주 · <링크 이름>」으로 읽는다(티켓 02). */
  linkNames?: FieldworkLinkNames,
): Promise<ResponseEditLogRow[]> {
  const conds: SQL[] = [];
  if (responseId) conds.push(eq(responseEditLogs.responseId, responseId));
  if (contactTargetId) conds.push(eq(responseEditLogs.contactTargetId, contactTargetId));
  if (conds.length === 0) return [];
  const rows = await db
    .select({
      id: responseEditLogs.id,
      action: responseEditLogs.action,
      surveyId: responseEditLogs.surveyId,
      editorEmail: responseEditLogs.editorEmail,
      fieldworkLinkId: responseEditLogs.fieldworkLinkId,
      changedQuestions: responseEditLogs.changedQuestions,
      changedCount: responseEditLogs.changedCount,
      createdAt: responseEditLogs.createdAt,
    })
    .from(responseEditLogs)
    .where(or(...conds))
    .orderBy(desc(responseEditLogs.createdAt));
  if (rows.length === 0) return [];

  // 라벨 보강: 기록 시점에 version_id 부재로 questionId 로 폴백된 라벨을
  // 현재 questions 테이블의 code/title 로 복구. 삭제된 질문은 저장값 유지.
  // uuid 형식이 아닌 키(__optTexts__ 사이드카 등)는 uuid 컬럼 조회에 넣으면
  // invalid input syntax 로 500 이 나므로 제외한다 — 라벨은 mergeChangeLabels 가 처리.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const surveyId = rows[0]!.surveyId;
  const questionIds = [
    ...new Set(rows.flatMap((r) => r.changedQuestions.map((c) => c.questionId))),
  ].filter((id) => UUID_RE.test(id));
  const labelMap = new Map<string, { code: string | null; title: string }>();
  if (questionIds.length > 0) {
    const qs = await db
      .select({ id: questions.id, code: questions.questionCode, title: questions.title })
      .from(questions)
      .where(and(eq(questions.surveyId, surveyId), inArray(questions.id, questionIds)));
    for (const q of qs) labelMap.set(q.id, { code: q.code, title: q.title });
  }

  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    editorEmail:
      linkNames && r.fieldworkLinkId ? linkEditorLabel(linkNames.get(r.fieldworkLinkId)) : r.editorEmail,
    byFieldworkLink: r.fieldworkLinkId !== null,
    changedQuestions: mergeChangeLabels(r.changedQuestions, labelMap),
    changedCount: r.changedCount,
    createdAt: r.createdAt,
  }));
}

export { CONTACT_METHOD_LABEL };
