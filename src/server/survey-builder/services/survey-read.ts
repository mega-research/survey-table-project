import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import {
  contactTargets,
  surveyDocumentAnchors,
  surveyDocuments,
  surveyVersions,
  surveys,
  users,
} from '@/db/schema';
import { logger } from '@/lib/logger';
import { normalizeQuestions } from '@/lib/question';
import { buildQuotaLanguageBridge, quotaQuestionIds } from '@/lib/quota/language-bridge';
import { buildQuotaGate } from '@/lib/quota/quota-gate-build';
import { getR2PublicUrl } from '@/lib/r2-env';
import { normalizeResponseHeaderConfig } from '@/lib/survey/response-header-config';
import { isValidUUID } from '@/lib/utils';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { toAnchorSnapshot } from '@/server/read-models/anchor-row';
import { getFieldworkCompletedCounts } from '@/server/read-models/fieldwork-completions';
import { findContactByInviteToken } from '@/server/read-models/invite-lookup';
import { getAllTags } from '@/server/read-models/library-taxonomy';
import {
  getResponseCountsGroupedBySurvey,
  hasOpenResponseForContact,
} from '@/server/read-models/responses';
import { isValidTestToken } from '@/server/read-models/survey-control';
import {
  type SurveyListSource,
  querySurveyListPage,
  querySurveySuggestions,
  selectOwnedTagIds,
} from '@/server/read-models/survey-list-page';
import { getSurveyOwnerEmail } from '@/server/read-models/survey-owner-email';
import { countDeletedSurveys, getDeletedSurveys } from '@/server/read-models/survey-structure';
import {
  getQuestionGroupsBySurvey,
  getQuestionsBySurvey,
  getScopedSurveySummaries,
  getScopedSurveys,
  getSurveyById,
  getSurveyWithDetails,
} from '@/server/read-models/survey-structure';
import { getActiveTeamMemberships } from '@/server/read-models/team-memberships';
import { listActiveTeams } from '@/server/read-models/teams';
import { getVariableCatalog } from '@/server/read-models/variable-catalog';
import {
  SurveyAccessError,
  type SurveyAccessUser,
  loadAccountAccessSubject,
} from '@/server/survey-access';
import { buildSurveyScopeFilter, resolveWorkScopeFor } from '@/server/work-scope';
import { ensureTestVersion } from '@/server/workflows/test-version';
import {
  type SurveyListItem,
  type SurveyListPageInput,
  type SurveyListPageResult,
  type SurveyListWhose,
  defaultSurveyListWhose,
  normalizeSurveyStatus,
  remembersSurveyListWhose,
} from '@/shared/contracts/survey-builder-io';
import type { QuotaConfig } from '@/shared/contracts/quota';
import type { SurveyAnchorSnapshot } from '@/shared/contracts/survey-document';
import type { VariableDef } from '@/shared/contracts/template-variables';
import type { QuestionGroup, Question as QuestionType, Survey as SurveyType } from '@/types/survey';
import { generateAllCellCodes } from '@/utils/table-cell-code-generator';

import {
  type SlugAvailableInput,
  type SurveyByPreviewTokenInput,
  type SurveyByPrivateTokenInput,
  type SurveyBySlugInput,
  type SurveyDocumentView,
  type SurveyForResponseInput,
  type SurveyForResponseResult,
  type SurveyIdRow,
  SurveyListQueryError,
  type SurveyListResult,
  type SurveySuggestInput,
  type SurveySuggestion,
  type SurveySummaryItem,
} from '../domain/survey-read';

// 이 service 는 actions/query-actions 의 requireAuth 를 제거한다.
// 관리(빌더) 경로는 procedure 의 authed 미들웨어가 인증을 대체하고,
// 공개(응답자) 경로는 pub 미들웨어로 남겨 인증 강도를 byte 보존한다.
//
// 코드 복원(generateAllOptionCodes/generateAllCellCodes)·snapshot 우선+fallback·React.cache
// 불변식(E·G)은 유지한다. getSurveyWithDetails 본문은 publish/analytics 가 공유하는
// server/read-models/survey-structure.ts 단일 구현에 위임해 매핑 로직 중복(신규 컬럼 누락 위험)을 제거한다.

// 설문·그룹·질문 조회와 보관함 태그는 read-models 가 단일 구현을 소유한다.
// 이 service 는 그것을 자기 도메인 표면으로 다시 내보낼 뿐이다 —
// 사본을 두면 getSurveyById 처럼 React cache() 가 둘로 갈려 dedupe 불변식이 깨진다.
export {
  getAllTags,
  getQuestionGroupsBySurvey,
  getQuestionsBySurvey,
  getSurveyById,
  getSurveyWithDetails,
};

// ========================
// 설문 조회 (authed)
// ========================

/**
 * 슬러그 사용 가능 여부 확인.
 *
 * **삭제된 설문의 슬러그도 「사용 중」이다 — 일부러 그렇다**(티켓 17). `surveys.slug` 는
 * UNIQUE 라, 삭제됐다는 이유로 내주면 다른 설문이 그 값을 가져가고 그때부터 복구가 제약
 * 위반으로 영영 실패한다. soft delete 의 값어치가 복구인 이상 슬러그는 함께 예약된다.
 *
 * 다른 조회 경로들과 방향이 반대인 유일한 자리다 — 저쪽은 「삭제된 것을 감춘다」이고 여기는
 * 「삭제된 것도 자리를 지킨다」다. 화면에는 이름을 왜 못 쓰는지 보이지 않으므로(그 설문은
 * 안 보인다) 슈퍼어드민이 휴지통에서 확인해야 한다.
 */
export async function isSlugAvailable(input: SlugAvailableInput): Promise<boolean> {
  const { slug, excludeSurveyId } = input;
  const existing = await db.query.surveys.findFirst({
    where: excludeSurveyId
      ? and(eq(surveys.slug, slug), ne(surveys.id, excludeSurveyId))
      : eq(surveys.slug, slug),
  });
  return !existing;
}

// ========================
// 복합 조회 (authed)
// ========================

/**
 * 작업 범위로 좁힌 설문 목록 (역할 모델 v2 티켓 07).
 *
 * 판정은 전부 코어(work-scope)가 하고 여기는 조회를 잇는다. 범위를 해석한 결과를 함께
 * 돌려주는 이유는 화면이 요청한 범위와 서버가 해석한 범위가 다를 수 있어서다 — 해산된 팀이
 * 쿠키에 남은 경우가 그렇다.
 */
export async function getSurveyListWithCounts(
  user: SurveyAccessUser,
  requestedScope?: string | null,
  options: { deleted?: boolean } = {},
): Promise<SurveyListResult> {
  const subject = await loadAccountAccessSubject(user);
  const scope = resolveWorkScopeFor(subject, requestedScope ?? null);
  const filter = buildSurveyScopeFilter(subject, scope);

  // 휴지통은 슈퍼어드민의 시스템 전체 보기에만 있다(티켓 17). 삭제된 설문은 팀 경계로
  // 좁힐 수 없어 — 해산된 팀의 것일 수도 있다 — 팀 화면에 두면 그 순간 전사 열람이 된다
  // (재배치 인박스가 슈퍼어드민 전용인 것과 같은 근거).
  const canSeeDeleted = subject.isSuperadmin && scope.kind === 'system';
  // 요청은 접지 않고 **거부한다**. 조용히 일반 목록으로 접으면 "휴지통이 비었다" 와
  // "휴지통을 볼 수 없다" 가 화면에서 같은 그림이 되고, 삭제된 설문이 없다고 오해한다.
  if (options.deleted && !canSeeDeleted) throw new SurveyAccessError('forbidden');

  const [surveyList, teams, deletedCount] = await Promise.all([
    options.deleted ? getDeletedSurveys() : getScopedSurveys(filter),
    listSelectableTeams(subject),
    canSeeDeleted ? countDeletedSurveys() : Promise.resolve(null),
  ]);
  const surveyIds = surveyList.map((survey) => survey.id);
  // 목록은 실데이터만 센다 — 응답 수(notTestResponse)와 같은 파티션.
  const [responseCounts, fieldworkCounts] = await Promise.all([
    getResponseCountsGroupedBySurvey(surveyIds),
    getFieldworkCompletedCounts(surveyIds, false, FIELDWORK_SHARE_ALL),
  ]);

  return {
    scope,
    teams,
    canSeeSystemScope: subject.isSuperadmin,
    deletedCount,
    surveys: surveyList.map((survey) =>
      toSurveyListItem(survey, responseCounts.get(survey.id), fieldworkCounts.get(survey.id)),
    ),
  };
}

/** 목록 행(범위 목록·휴지통·페이지 공통 투영) — `surveyListColumns` 가 고른 칸. */
type SurveyListRow = Omit<
  SurveyListItem,
  'responseCount' | 'completedResponseCount' | 'fieldworkCompletedCount' | 'status'
> & { status: string };

/**
 * 목록 행 + 응답 수 → 화면 한 행. 전체 목록(`getSurveyListWithCounts`)과 페이지 목록
 * (`listSurveyPage`)이 같은 조립을 쓴다 — 갈리면 한쪽 카드만 칸이 빈다.
 */
function toSurveyListItem(
  survey: SurveyListRow,
  counts: { total: number; completed: number } | undefined,
  fieldworkCompleted: number | undefined,
): SurveyListItem {
  return {
    id: survey.id,
    title: survey.title,
    cardTitle: survey.cardTitle,
    description: survey.description,
    slug: survey.slug,
    privateToken: survey.privateToken,
    responseCount: counts?.total ?? 0,
    completedResponseCount: counts?.completed ?? 0,
    fieldworkCompletedCount: fieldworkCompleted ?? 0,
    createdAt: survey.createdAt,
    updatedAt: survey.updatedAt,
    endDate: survey.endDate,
    isPublic: survey.isPublic,
    // text 컬럼이라 어휘로 접는다 — 캐스트 대신 로더 정규화(JSONB 드리프트 관례와 동일 취지).
    status: normalizeSurveyStatus(survey.status),
    lifecycle: survey.lifecycle,
    teamId: survey.teamId,
    teamName: survey.teamName,
    visibility: survey.visibility,
    assignmentStatus: survey.assignmentStatus,
    // 화면 편의(소유자 표기·소유자 필터·버튼 노출 근사)다 — 판정은 서버 capability 가 한다.
    ownerUserId: survey.ownerUserId,
    ownerName: survey.ownerName,
    surveyGroupId: survey.surveyGroupId,
    // 일반 목록의 행은 언제나 null 이다(조회 조건이 deleted_at IS NULL) — 화면은 이 값으로
    // 「휴지통을 보고 있는가」를 판정한다.
    deletedAt: survey.deletedAt,
    isParticipant: survey.isParticipant,
    isFullParticipant: survey.isFullParticipant,
    isLedParticipant: survey.isLedParticipant,
  };
}

/**
 * 설문 목록 한 페이지 — 서버 페이지네이션 (설문 즐겨찾기·태그 티켓 03).
 *
 * 범위 해석·휴지통 거부는 전체 목록(`getSurveyListWithCounts`)과 같은 판정을 그대로 지난다.
 * **응답 수는 그 페이지의 설문만 센다** — 목록이 가벼워지는 핵심이다. 응답순 정렬·응답 수 범위가
 * 범위 전체의 응답 수를 쓰는 것은 read model 의 정렬·조건 안쪽 일이고, 화면에 싣는 숫자는
 * 여기서 페이지 id 로만 센다.
 */
export async function listSurveyPage(
  user: SurveyAccessUser,
  input: SurveyListPageInput,
): Promise<SurveyListPageResult> {
  const subject = await loadAccountAccessSubject(user);
  const scope = resolveWorkScopeFor(subject, input.scope);
  const filter = buildSurveyScopeFilter(subject, scope);

  // 휴지통 규칙은 전체 목록과 같다 — 슈퍼어드민의 시스템 전체 보기 전용, 그 밖의 요청은 거부.
  const canSeeDeleted = subject.isSuperadmin && scope.kind === 'system';
  if (input.deleted && !canSeeDeleted) throw new SurveyAccessError('forbidden');
  // 휴지통에서는 즐겨찾기·태그 조건을 받지 않는다(화면에도 단추가 없다, 태그는 티켓 09) — 의미 없는
  // 조합을 조용히 0건으로 접지 않고 입력 오류로 거부한다.
  if (input.deleted && (input.favorites || input.tagIds.length > 0)) {
    throw new SurveyListQueryError('trash_with_personal_marks');
  }
  const { scope: _requested, deleted, whose: requestedWhose, ...query } = input;
  // 보는 자리 — 주소에 있으면 그것. 없으면 내 소속 팀의 첫 화면에서만 계정에 저장된 마지막 선택,
  // 그것도 없으면 역할 기본값. 그룹 안·다른 팀은 팀 전체로 연다(`remembersSurveyListWhose`).
  // 휴지통은 언제나 팀 전체다(내 설문이라는 자리가 없다).
  const remembers = remembersSurveyListWhose({
    scopeKind: scope.kind,
    isMemberOfScopeTeam: scope.kind === 'team' && subject.activeTeamIds.includes(scope.teamId),
    groupId: query.groupId,
    narrowedTeamId: query.teamId,
  });
  // 저장된 선택은 주소에 보는 자리가 없고 그것을 기억하는 자리일 때만 읽는다.
  const readsSavedWhose = !deleted && !requestedWhose && remembers;

  // 검색 칩은 요청자 소유 태그만 — 남의 것·없는 것(다른 탭에서 지운 태그)이 섞이면 조용히 빼지 않고
  // 거부한다. 빼면 결과가 넓어져 「거른 결과」처럼 보인다. 남의 태그 id 는 없는 태그와 같은 사유다.
  // 아래 조회들보다 **먼저** 끝낸다 — 함께 보내면 확정된 거부가 다른 조회를 기다리고, 그 조회가 실패하면
  // NOT_FOUND 대신 DB 오류가 나간다(Codex 리뷰). 칩이 걸린 요청에만 드는 왕복이다.
  if (input.tagIds.length > 0) {
    const owned = await selectOwnedTagIds(subject.userId, input.tagIds);
    if (input.tagIds.some((id) => !owned.has(id))) throw new SurveyListQueryError('tag_not_found');
  }

  // 주체만 있으면 되는 조회 셋은 한 번에 보낸다 — 차례로 기다리면 목록 한 번에 DB 왕복이 그만큼 쌓인다
  // (staging 11/30 측정: 목록 시간의 대부분이 순차 왕복의 대기였다).
  const [teams, deletedCount, savedWhose] = await Promise.all([
    listSelectableTeams(subject),
    canSeeDeleted ? countDeletedSurveys() : Promise.resolve(null),
    readsSavedWhose ? loadSavedSurveyListWhose(subject.userId) : Promise.resolve(null),
  ]);
  const base = { scope, teams, canSeeSystemScope: subject.isSuperadmin, deletedCount };

  const whose: SurveyListWhose = deleted
    ? 'team'
    : (requestedWhose ??
      (remembers
        ? (savedWhose ??
          defaultSurveyListWhose({
            isSuperadmin: subject.isSuperadmin,
            isLeaderOfScopeTeam:
              scope.kind === 'team' && subject.leaderTeamIds.includes(scope.teamId),
            scopeKind: scope.kind,
          }))
        : 'team'));
  let source: SurveyListSource;
  if (deleted) {
    source = { kind: 'deleted', viewerId: subject.userId };
  } else if (filter.kind === 'none') {
    // 아무것도 보지 않는 범위(팀 미배치)는 조회 없이 빈 페이지다.
    return {
      ...base,
      items: [],
      total: 0,
      page: 1,
      totalPages: 1,
      lifecycleCounts: { all: 0, draft: 0, running: 0, closed: 0 },
      favoriteCount: 0,
      owners: [],
      activeTeam: null,
      whose: 'team',
      teamWideTotal: null,
      groupSubtree: false,
    };
  } else {
    source = { kind: 'scoped', filter };
  }
  const result = await querySurveyListPage({ ...query, source, whose });

  const pageIds = result.rows.map((row) => row.id);
  // 목록은 실데이터만 센다 — 응답 수(notTestResponse)와 같은 파티션.
  const [responseCounts, fieldworkCounts] = await Promise.all([
    getResponseCountsGroupedBySurvey(pageIds),
    getFieldworkCompletedCounts(pageIds, false, FIELDWORK_SHARE_ALL),
  ]);

  return {
    ...base,
    items: result.rows.map((row) => ({
      ...toSurveyListItem(row, responseCounts.get(row.id), fieldworkCounts.get(row.id)),
      // 휴지통 카드에는 별·태그가 없다 — 행이 남아 있어도(soft delete 는 지우지 않는다) 비워 싣는다.
      isFavorite: source.kind === 'deleted' ? false : row.isFavorite,
      myTagIds: source.kind === 'deleted' ? [] : row.myTagIds,
      // 그룹 화면의 검색이 아래 전체에서 찾았을 때만 채워진다 — 그 밖에는 read model 이 빈 배열을 준다.
      groupPath: row.groupPath,
    })),
    total: result.total,
    page: result.page,
    totalPages: result.totalPages,
    lifecycleCounts: result.lifecycleCounts,
    favoriteCount: result.favoriteCount,
    owners: result.owners,
    activeTeam: result.activeTeam,
    whose,
    teamWideTotal: result.teamWideTotal,
    groupSubtree: result.groupSubtree,
  };
}

/** 계정에 저장된 「팀 전체 | 내 설문」 — 고른 적이 없으면 null(0158). users 는 auth 소관이라 직접 읽는다. */
async function loadSavedSurveyListWhose(userId: string): Promise<SurveyListWhose | null> {
  const [row] = await db
    .select({ whose: users.surveyListWhose })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return row?.whose ?? null;
}

/**
 * 사이드바 참여 트리용 요약 — 목록과 같은 범위 판정, 응답 수 없음(설문 즐겨찾기·태그 티켓 02).
 *
 * 범위 해석은 목록(`getSurveyListWithCounts`)과 같은 코어 두 단계를 그대로 지난다 — 일반
 * 사용자의 system 요청은 여기서도 `WorkScopeError` 로 거부되고, 내 팀이 아닌 teamId 는 접힌다.
 * 응답 수·실사 완료 수는 세지 않는다. 사이드바는 묶음 개수만 쓰고, 목록이 페이지 단위로
 * 바뀐 뒤에도 범위 전체를 세야 해서 목록 응답에 기댈 수 없다.
 */
export async function listSurveySummaries(
  user: SurveyAccessUser,
  requestedScope?: string | null,
): Promise<SurveySummaryItem[]> {
  const subject = await loadAccountAccessSubject(user);
  const scope = resolveWorkScopeFor(subject, requestedScope ?? null);
  return getScopedSurveySummaries(buildSurveyScopeFilter(subject, scope));
}

/**
 * 자동완성 설문 후보 (설문 즐겨찾기·태그 티켓 05) — 작업 범위 + 검색어 → 최대 5건.
 *
 * 범위 해석은 목록 페이지와 같다(일반 사용자의 system 요청은 WorkScopeError). 검색 의미도 같은
 * 조각이다. 빈 검색어·아무것도 보지 않는 범위는 조회 없이 빈 후보다. 캐시는 두지 않는다 —
 * 권한이 사람마다 달라 서버 캐시는 사람별로 갈리고, 같은 검색어는 화면의 TanStack Query 가 기억한다.
 */
export async function suggestSurveys(
  user: SurveyAccessUser,
  input: SurveySuggestInput,
): Promise<SurveySuggestion[]> {
  const subject = await loadAccountAccessSubject(user);
  const scope = resolveWorkScopeFor(subject, input.scope);
  const filter = buildSurveyScopeFilter(subject, scope);
  if (filter.kind === 'none') return [];
  return querySurveySuggestions(filter, input.q);
}

/** 스위처가 고를 수 있는 팀 — 내 활성 소속. 슈퍼어드민은 전 팀을 고를 수 있다. */
async function listSelectableTeams(
  subject: Awaited<ReturnType<typeof loadAccountAccessSubject>>,
): Promise<{ id: string; name: string }[]> {
  if (subject.isSuperadmin) return listActiveTeams();
  return (await getActiveTeamMemberships(subject.userId)).map((m) => ({
    id: m.teamId,
    name: m.teamName,
  }));
}

// ========================
// 공개(pub) 응답자 조회 — requireAuth 없음
// ========================
//
// **이 구역은 관문이 없다 — deletedAt 필터를 각자 걸어야 한다**(티켓 17). 내부 표면은
// capability 코어가 `deleted_at IS NULL` 로 조회해 삭제된 설문을 not_found 로 접지만,
// 응답자 경로에는 그 코어가 서지 않는다. 슬러그·비공개 토큰·미리보기 토큰은 삭제된 설문을
// 여는 마지막 열쇠가 되므로 조회 조건에 함께 건다.
// `tests/integration/soft-delete-invisibility.realdb.test.ts` 가 이 구역 전수를 음성으로 고정한다.

// 슬러그로 설문 조회 (pub — 익명 응답자 진입).
// 익명 노출 경로이므로 full row 를 반환하지 않고 호출자(use-survey-loader)가 실제 쓰는 id 만
// 투영한다. testToken/testModeEnabled/isPaused/pausedMessage/privateToken 유출 차단(I-3).
export async function getSurveyBySlug(input: SurveyBySlugInput): Promise<SurveyIdRow | undefined> {
  const survey = await db.query.surveys.findFirst({
    where: and(eq(surveys.slug, input.slug), isNull(surveys.deletedAt)),
    columns: { id: true },
  });
  return survey;
}

// 비공개 토큰으로 설문 조회 (pub). 토큰으로 조회하되(로직 유지) 반환은 id 만 투영(I-3).
//
// privateToken 컬럼은 uuid 타입이라 비-UUID 값으로 조회하면 PG 가
// 22P02(invalid input syntax for type uuid) 를 던진다. 인증 없는 공개 라우트
// (/preview/[token] 등)에서 호출되므로 형태가 다른 값은 DB 까지 보내지 않고
// throw 없이 undefined 로 흡수한다 — lookupContactByToken(mail/services/unsubscribe.ts)
// 과 동일 패턴. 서비스 레벨에서 막아야 RPC 프로시저 직접 호출 경로까지 함께 보호된다.
export async function getSurveyByPrivateToken(
  input: SurveyByPrivateTokenInput,
): Promise<SurveyIdRow | undefined> {
  if (!isValidUUID(input.token)) return undefined;

  const survey = await db.query.surveys.findFirst({
    where: and(eq(surveys.privateToken, input.token), isNull(surveys.deletedAt)),
    columns: { id: true },
  });
  return survey;
}

// 공개 읽기전용 미리보기 토큰으로 설문 조회 (인증 없음, /preview/[token] 전용).
// privateToken(응답 크레덴셜)과 완전히 분리된 컬럼만 조회한다 — id/slug/privateToken 으로는
// 절대 매칭하지 않는다(previewToken 이 답변 크레덴셜로 오용되는 것을 막는 핵심 불변식).
// 반환은 getSurveyByPrivateToken 과 동일하게 id 만 투영(I-3).
//
// previewToken 컬럼도 uuid 타입이라 비-UUID 값으로 조회하면 PG 가
// 22P02(invalid input syntax for type uuid) 를 던진다. getSurveyByPrivateToken 과 동일한
// 이유로 형태가 다른 값은 DB 까지 보내지 않고 throw 없이 undefined 로 흡수한다.
export async function getSurveyByPreviewToken(
  input: SurveyByPreviewTokenInput,
): Promise<SurveyIdRow | undefined> {
  if (!isValidUUID(input.token)) return undefined;

  const survey = await db.query.surveys.findFirst({
    where: and(eq(surveys.previewToken, input.token), isNull(surveys.deletedAt)),
    columns: { id: true },
  });
  return survey;
}

/**
 * 응답 화면이 쓸 조사표 뷰를 만든다.
 *
 * 파일은 **라이브**(survey_documents 현재 행), 앵커는 인자로 받은 **얼린 좌표**다
 * (ADR 0020). 조사표가 없거나 앵커가 하나도 없으면 null — 그 설문은 분할이 아니다.
 *
 * 교체 가드가 없으므로 파일이 바뀌어 쪽 수가 줄면 없는 쪽을 가리키는 앵커가 생긴다.
 * 그 앵커는 그려지지 않을 뿐 에러가 되지 않는다 — 받아들인 위험이다.
 */
export async function buildDocumentView(
  surveyId: string,
  anchors: readonly SurveyAnchorSnapshot[],
): Promise<SurveyDocumentView | null> {
  if (anchors.length === 0) return null;
  const documents = await db
    .select({
      id: surveyDocuments.id,
      fileKey: surveyDocuments.fileKey,
      pageCount: surveyDocuments.pageCount,
    })
    .from(surveyDocuments)
    .where(eq(surveyDocuments.surveyId, surveyId))
    .orderBy(asc(surveyDocuments.order), asc(surveyDocuments.createdAt));
  if (documents.length === 0) return null;

  // 앵커가 가리키는 조사표를 고른다. 조사표가 하나뿐이면(지금 화면이 만드는 유일한
  // 모양) 결과가 같지만, 둘 이상 붙었을 때 두 번째 조사표의 앵커가 첫 번째 위에
  // 조용히 그려지는 것을 막는다. documentId 가 없는 옛 발행본은 첫 조사표로 떨어진다.
  const targetId = anchors.find((anchor) => anchor.documentId)?.documentId;
  const document =
    (targetId ? documents.find((row) => row.id === targetId) : undefined) ?? documents[0];
  if (!document) return null;
  const drawable = anchors.filter(
    (anchor) => anchor.documentId === undefined || anchor.documentId === document.id,
  );
  return {
    url: `${getR2PublicUrl()}/${document.fileKey}`,
    pageCount: document.pageCount,
    anchors: drawable,
  };
}

/**
 * 응답 화면의 쿼터 게이트 — 응답자가 보는 구조(발행 스냅샷 또는 저장본)로 쿼터 문항의 언어판을 찾아
 * 함께 싣는다. 다국어 설문에서 언어판으로 답한 응답자도 쿼터 확인이 발동하게 하려는 것이다.
 * 서버 판정(`read-models/quota-language`)과 같은 다리 함수를 쓴다.
 */
function buildResponseQuotaGate(
  config: QuotaConfig | null | undefined,
  questions: readonly QuestionType[],
  groups: readonly QuestionGroup[],
) {
  const targetIds = quotaQuestionIds(config);
  const bridge = targetIds.length > 0 ? buildQuotaLanguageBridge(questions, groups, targetIds) : null;
  return buildQuotaGate(config, bridge);
}

// 응답 페이지용 설문 조회 (배포 버전 스냅샷 우선, fallback 기존 방식)
export async function getSurveyForResponse(
  input: SurveyForResponseInput,
  options: {
    requirePublished?: boolean;
    /** 관리자 미리보기 — 테스트 세션이 아니어도 저장본(테스트 버전)을 본다. */
    useTestVersion?: boolean;
  } = {},
): Promise<SurveyForResponseResult> {
  const { surveyId } = input;
  const survey = await getSurveyById(surveyId);
  if (!survey) return null;

  // 응답 페이지 첫 화면 게이트용 라이브 제어값. snapshot 밖 값이므로 항상 현재
  // surveys 행에서 읽는다 — snapshot.settings 에서 가져오면 안 된다.
  let testSession: 'none' | 'valid' | 'invalid' = 'none';
  let testSessionKind: 'anonymous' | 'target' | null = null;
  // 종료된 설문의 첫 화면 재료 — 유효한 실 대상 초대일 때만 채운다.
  let invitedContactTargetId: string | null = null;

  if (input.inviteToken != null && input.testToken != null) {
    testSession = 'invalid';
  } else if (input.inviteToken != null) {
    const invite = await findContactByInviteToken(surveyId, input.inviteToken);
    if (invite.kind === 'invalid_test') {
      testSession = 'invalid';
    } else if (invite.kind === 'valid' && invite.isTest) {
      testSession = 'valid';
      testSessionKind = 'target';
    } else if (invite.kind === 'valid') {
      invitedContactTargetId = invite.contactTargetId;
    }
  } else if (input.testToken != null) {
    const tokenIsValid = isValidTestToken(survey, input.testToken);
    const testTarget = tokenIsValid
      ? await db.query.contactTargets.findFirst({
          where: and(eq(contactTargets.surveyId, surveyId), eq(contactTargets.isTest, true)),
          columns: { id: true },
        })
      : null;
    if (tokenIsValid && !testTarget) {
      testSession = 'valid';
      testSessionKind = 'anonymous';
    } else {
      testSession = 'invalid';
    }
  }
  // 종료(ADR-0030)는 새 응답만 닫는다. 응답 화면이 첫 화면에서 막아도 되는 방문자를 가르도록,
  // 초대 대상에게 이어갈 응답이 있는지를 함께 알린다. **종료된 설문에서만** 조회한다 — 열린
  // 설문의 진입이 압도적으로 많아 그쪽에 왕복을 더하면 안 된다.
  const isClosed = survey.status === 'closed';
  const resumableByInvite =
    isClosed && invitedContactTargetId !== null
      ? await hasOpenResponseForContact(invitedContactTargetId)
      : null;
  const control = {
    isPaused: survey.isPaused,
    pausedMessage: survey.pausedMessage,
    isClosed,
    resumableByInvite,
    testSession,
    testSessionKind,
    // 회차 라벨은 스냅샷에 freeze 하지 않는다 — 운영 중 문구 교정이 publish 없이 반영돼야 한다.
    priorWaveLabel: survey.priorWaveLabel,
    // 변동 확인 스위치도 같은 이유로 라이브다 — 스위치 하나 바꾸려고 재발행하면 응답 중인
    // 사람의 구조가 rebase 된다.
    changeConfirmEnabled: survey.changeConfirmEnabled,
    // 종료 후 이동 주소도 라이브다 — 실사 중 주소 교체가 재발행 없이 반영돼야 한다.
    endRedirects: survey.endRedirects ?? null,
    // 중복 응답 허용도 라이브다 — 서버의 중복 검사가 지금 설문 행을 읽으므로 화면도 같은 값을 본다.
    allowMultipleResponses: survey.allowMultipleResponses,
  };

  // 테스트 세션과 관리자 미리보기는 저장본으로 만든 테스트 버전을 본다(CONTEXT.md 「테스트 버전」).
  // 실응답 · 공개 미리보기 · 무효 테스트 토큰은 배포본이다. 테스트 버전을 못 만들면 막지 않고
  // 배포본으로 떨어진다.
  let version: { id: string; snapshot: unknown } | null = null;
  if (options.useTestVersion || testSession === 'valid') {
    const test = await ensureTestVersion(surveyId).catch((err: unknown) => {
      logger.warn({ err, surveyId }, '[test-version] 테스트 버전을 만들지 못해 배포본으로 보인다');
      return null;
    });
    if (test) version = { id: test.versionId, snapshot: test.snapshot };
  }
  // 배포된 버전이 있으면 스냅샷 기반으로 반환
  if (!version && survey.currentVersionId) {
    version =
      (await db.query.surveyVersions.findFirst({
        where: eq(surveyVersions.id, survey.currentVersionId),
      })) ?? null;
  }
  if (version && version.snapshot) {
    const snapshot = version.snapshot as {
      title: string;
      description?: string;
      questions: QuestionType[];
      groups: QuestionGroup[];
      settings: {
        isPublic: boolean;
        allowMultipleResponses: boolean;
        showProgressBar: boolean;
        shuffleQuestions: boolean;
        requireLogin: boolean;
        endDate?: string;
        maxResponses?: number;
        thankYouMessage: string;
        // 자격미달 종료 문구 — freeze 값. 이 필드 도입 이전 발행본은 undefined = 완료 문구 폴백(현재 행으로 덮지 않는다).
        screenedOutMessage?: string | null;
        localizedMessages?: NonNullable<SurveyType['settings']['localizedMessages']> | null;
        // publish 시점 freeze 값. 이전 publish 본은 undefined → 현재 surveys 행으로 fallback.
        requireInviteToken?: boolean;
        forceWideLayout?: boolean;
        responseHeader?: SurveyType['settings']['responseHeader'];
      };
      // T17 이후 snapshot 에 포함. 이전 publish 본은 undefined → DB 의 현재 lookups 로 fallback.
      lookups?: SurveyType['lookups'];
      // 발행 시점에 얼린 영역 앵커. 이 필드 도입 이전 발행본은 undefined = 앵커 없음.
      anchors?: SurveyAnchorSnapshot[];
    };

    // endDate 는 snapshot 에서 string 으로 보관되므로 spread 전에 분리해 Date 로 재구성한다
    // (base spread 가 string endDate 를 끌고오면 string | Date 로 충돌).
    const { endDate: snapshotEndDate, ...snapshotSettingsRest } = snapshot.settings;
    const normalizedSnapshotQuestions = normalizeQuestions(snapshot.questions);
    const surveyData: SurveyType = {
      id: survey.id,
      title: snapshot.title,
      ...(snapshot.description != null ? { description: snapshot.description } : {}),
      ...(survey.slug != null ? { slug: survey.slug } : {}),
      ...(survey.privateToken != null ? { privateToken: survey.privateToken } : {}),
      groups: snapshot.groups,
      // survey_versions 스냅샷 읽기 경계(공개 응답자 경로): 세대별 키셋이 다른 질문을
      // 정규화(보존 모드)로 수렴 — 무변형 passthrough, 알 수 없는 형태만 관측 로그.
      // 이후 table 셀 코드 복원 불변식은 동일하게 유지한다.
      questions: normalizedSnapshotQuestions.map((q) => {
        if (q.type === 'table' && q.tableRowsData && q.tableColumns) {
          return {
            ...q,
            tableRowsData: generateAllCellCodes(
              q.questionCode,
              q.title,
              q.tableColumns,
              q.tableRowsData,
            ),
          };
        }
        return q;
      }),
      settings: {
        ...snapshotSettingsRest,
        ...(snapshotEndDate ? { endDate: new Date(snapshotEndDate) } : {}),
        // snapshot 기반 원칙: published 응답 페이지는 freeze 된 snapshot 값을 따른다.
        // 빌더 draft 의 invite-token 토글이 live 응답 페이지에 새지 않도록 현재 surveys 행으로
        // 덮어쓰지 않는다. snapshot 에 값이 없는 이전 publish 본만 현재 행으로 fallback.
        requireInviteToken: snapshot.settings.requireInviteToken ?? survey.requireInviteToken,
        // snapshot 기반 원칙 동일: freeze 값 우선, 없는 이전 publish 본만 현재 행으로 fallback.
        forceWideLayout: snapshot.settings.forceWideLayout ?? survey.forceWideLayout,
        // snapshot 기반 원칙 동일: published 응답 페이지는 freeze 된 snapshot 값을 따른다.
        // 값이 없는 이전 publish 본은 현재 surveys 행이 아니라 새 기본형으로 fallback.
        responseHeader: normalizeResponseHeaderConfig(snapshot.settings.responseHeader),
      },
      lookups: snapshot.lookups ?? survey.lookups ?? [],
      ...(survey.contactColumns != null ? { contactColumns: survey.contactColumns } : {}),
      quotaGate: buildResponseQuotaGate(survey.quotaConfig, normalizedSnapshotQuestions, snapshot.groups),
      // 문의 이메일만 스냅샷 원칙 밖이다(티켓 20) — 미설정이면 **현재** 소유자로 해석한다.
      // 스냅샷에 굳히면 소유권 이전이 응답 화면에 영영 반영되지 않고, 설정값이 있으면
      // 그것이 답이라 조회 자체를 하지 않는다(지연 평가).
      contactEmail: survey.contactEmail ?? (await getSurveyOwnerEmail(surveyId)),
      createdAt: survey.createdAt,
      updatedAt: survey.updatedAt,
    };

    // 앵커는 얼린 값만 쓴다 — 라이브 앵커를 옮겨도 진행 중인 응답의 페이지 구성이
    // 변하지 않는 것이 이 한 줄에 걸려 있다.
    const documentView = await buildDocumentView(surveyId, snapshot.anchors ?? []);

    return { survey: surveyData, versionId: version.id, control, documentView };
  }

  if (options.requirePublished) return null;

  // 미배포 설문: 기존 방식 fallback
  const surveyData = await getSurveyWithDetails(surveyId);
  if (!surveyData) return null;

  const quotaGate = buildResponseQuotaGate(
    survey.quotaConfig,
    surveyData.questions,
    surveyData.groups ?? [],
  );

  // 미배포 경로도 같은 규칙이다 — 두 갈래가 갈리면 publish 전후로 문의 안내가 달라진다.
  // 겹치는 것은 **pub 조회**뿐이다: 빌더가 쓰는 getSurveyWithDetails 는 그대로 둔다
  // (거기까지 채우면 설정 패널이 「미설정인데 값이 보이는」 화면이 된다).
  const contactEmail = surveyData.contactEmail ?? (await getSurveyOwnerEmail(surveyId));

  // 미배포 설문에는 얼린 앵커가 없으므로 라이브 앵커를 그대로 쓴다 — 빌더 미리보기가
  // 발행 전에도 분할 화면을 보여줄 수 있어야 한다.
  const liveAnchors = await db
    .select()
    .from(surveyDocumentAnchors)
    .where(eq(surveyDocumentAnchors.surveyId, surveyId))
    .orderBy(asc(surveyDocumentAnchors.order));
  const documentView = await buildDocumentView(surveyId, liveAnchors.map(toAnchorSnapshot));

  return {
    survey: { ...surveyData, quotaGate, contactEmail },
    versionId: null,
    control,
    documentView,
  };
}

// ========================
// Library 태그 / Variable Catalog (authed)
// ========================

// 빌더 변수 메뉴(prefill)용 카탈로그. getVariableCatalog 는 이미 server-only + React.cache.
// 이동하지 않고 제자리 import (불변식 — cache 유지).
export async function getVariableCatalogForSurvey(surveyId: string): Promise<VariableDef[]> {
  return getVariableCatalog(surveyId, { purpose: 'survey' });
}
