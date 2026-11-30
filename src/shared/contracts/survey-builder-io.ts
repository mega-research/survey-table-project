// 설문 빌더·응답 경계 계약 — UI 와 서버가 주고받는 입출력 모양.
// 같은 폴더의 survey.ts — DB 에 저장되는 JSONB 문서 어휘. 이 파일 — 서버와 UI 사이 경계를 건너는 모양.
// client-safe — server-only·Node·DB 의존 없음. 질문 구조 타입은 @/types/survey 소관이라 빌려 쓴다.
import * as z from 'zod';

import type { Question, QuestionGroup, Survey, SurveySettings } from '@/types/survey';

import type { SurveyEndRedirects } from './survey';
import type { SurveyAnchorSnapshot } from './survey-document';
import type { SurveyAssignmentStatus, SurveyVisibility, WorkScope } from './workspace';

// ─────────────────────────────────────────────────────────────────────────────
// surveys.status — 설문 수명 상태 (컬럼 어휘)
// ─────────────────────────────────────────────────────────────────────────────
//
// 'closed' 는 설문 종료다(ADR-0030) — 새 응답을 닫고 외부 링크(외주·클라이언트)를 닫는다.
// 중단(isPaused)과 다른 축이고, 종료 취소·재발행이 published 로 되돌린다.

export const surveyStatusValues = ['draft', 'published', 'closed'] as const;
export type SurveyStatus = (typeof surveyStatusValues)[number];

/** DB text 컬럼 값을 어휘로 접는다 — 모르는 값은 draft 로(로더 정규화 관례, 캐스트 금지). */
export function normalizeSurveyStatus(value: string): SurveyStatus {
  return value === 'published' || value === 'closed' ? value : 'draft';
}

// ─────────────────────────────────────────────────────────────────────────────
// 목록 상태 — 작성중 / 진행중 / 종료 (설문 목록 세그먼트 · 게스트 홈 진행 상태)
// ─────────────────────────────────────────────────────────────────────────────
//
// `surveys.status` 의 어휘가 아니라 **파생값**이다. 종료 스위치를 누르지 않아도 마감일이 지난
// 배포 설문은 「종료」로 센다 — 스위치를 깜빡한 설문이 「진행중」에 남으면 그 칸이 쓸모없어진다.
// 응답 게이트·종료 스위치·배포 동작은 이 값을 보지 않는다(목록 표시와 거르기 전용).
//
// 판정은 **두 벌**이 같은 표로 묶여 있다 — 이 TS 함수와 SQL 식
// (`server/read-models/survey-list-lifecycle` 의 `surveyListLifecycleSql`). 한쪽만 고치면
// `tests/fixtures/survey-list-lifecycle-cases` 를 쓰는 두 스위트 중 하나가 깨진다.

export const surveyListLifecycleValues = ['draft', 'running', 'closed'] as const;
export type SurveyListLifecycle = (typeof surveyListLifecycleValues)[number];

/** DB 에서 읽은 text 를 어휘로 접는다 — 모르는 값은 draft(로더 정규화 관례). */
export function normalizeSurveyListLifecycle(value: string): SurveyListLifecycle {
  return value === 'running' || value === 'closed' ? value : 'draft';
}

/**
 * 목록 상태 판정 — 순서가 곧 뜻이다.
 *
 * 「배포 전」은 배포 버전의 유무로도 묻는다. 설문 종료(ADR-0030) 뒤로 `status` 가 published 가
 * 아니어도 배포된 설문일 수 있어, 「배포됐는가」의 근거는 status 하나가 아니다. 배포는 status 와
 * currentVersionId 를 한 문장으로 세우므로 정상 행에서 둘은 어긋나지 않는다.
 * 일시 중단은 여기서 보지 않는다 — 진행중이다(게스트 홈만 그것을 「일시중지」로 더 가른다).
 */
export function resolveSurveyListLifecycle(
  row: { status: SurveyStatus; currentVersionId: string | null; endDate: Date | null },
  now: number,
): SurveyListLifecycle {
  if (row.status === 'draft' || row.currentVersionId === null) return 'draft';
  if (row.status === 'closed') return 'closed';
  if (row.endDate !== null && row.endDate.getTime() < now) return 'closed';
  return 'running';
}

// ─────────────────────────────────────────────────────────────────────────────
// 설문 목록 (surveyBuilder.read.list) — 티켓 07 도입, 티켓 08 확장
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 설문 목록 요약 한 행. 목록 화면이 쓰는 survey projection 과 응답 집계만 포함한다.
 *
 * owner 두 필드는 화면 편의다 — 카드의 「소유자」 표기와 상세 검색 소유자 필터,
 * 그리고 수정·삭제 버튼의 노출 근사(canEditSurveyCard)에 쓴다. 실제 판정은 언제나
 * 서버 capability 엔진이 한다(티켓 07).
 */
export interface SurveyListItem {
  id: string;
  /** 설문지 제목 — 응답자에게 보이는 이름. */
  title: string;
  /**
   * 카드 제목 (0140) — 목록 카드·운영 콘솔 머리의 관리용 이름. null 이면 설문지 제목을 쓴다.
   * 화면은 직접 고르지 말고 `surveyCardTitle` 로 읽는다(검색·정렬·표시가 같은 이름을 보게).
   */
  cardTitle: string | null;
  description: string | null;
  slug: string | null;
  privateToken: string | null;
  responseCount: number;
  completedResponseCount: number;
  /** 온라인 완료 없이 완료 결과코드로 마감된 실데이터 조사 대상 수 (`getFieldworkCompletedCounts`) */
  fieldworkCompletedCount: number;
  createdAt: Date;
  updatedAt: Date;
  /** 마감일 — 상세 검색 기간 필터의 「마감일」 기준. */
  endDate: Date | null;
  isPublic: boolean;
  status: SurveyStatus;
  /**
   * 목록 상태(작성중·진행중·종료) — 서버가 SQL 식(`surveyListLifecycleSql`)으로 판정해 싣는다.
   * 세그먼트 숫자·거르기가 이 값을 본다. 카드 배지는 여전히 `status`·`isPublic` 을 본다.
   */
  lifecycle: SurveyListLifecycle;
  /** 소속 팀. 배치 대기 설문은 null 이다(티켓 07). */
  teamId: string | null;
  teamName: string | null;
  visibility: SurveyVisibility;
  assignmentStatus: SurveyAssignmentStatus;
  /** 소유자. 0116 2단계 배포 중이라 옛 설문은 null 일 수 있다. */
  ownerUserId: string | null;
  ownerName: string | null;
  /**
   * 소속 그룹 (null = 미분류, 티켓 12).
   *
   * 그룹은 접근이 아니라 정리용 묶음이라 목록 조회 조건이 아니다 — 화면이 이 값으로
   * 그룹 화면(`?group=<id>`)을 좁히고 카드 케밥의 현재 그룹을 표시한다. 소속 팀이 다른
   * 그룹 id 는 서버가 null 로 접어 보낸다.
   */
  surveyGroupId: string | null;
  /**
   * 삭제 시각 — **삭제됨 목록에서만** 채워진다(티켓 17).
   *
   * 일반 목록의 행은 언제나 null 이다(조회 조건이 `deleted_at IS NULL`). 그래서 화면은
   * 이 값 하나로 「지금 휴지통을 보고 있는가」를 알 수 있고, 카드가 복구 액션으로 갈린다.
   */
  deletedAt: Date | null;
  /**
   * 내가 이 설문의 참여자인가 (티켓 18).
   *
   * 카드의 버튼 노출 근사가 본다 — 참여자는 `responses.view` 를 갖지만 팀원은 못 가지므로,
   * 이 값이 없으면 초대받은 사람에게 「분석」이 잠긴 채로 보인다. 판정은 언제나 서버가 한다.
   */
  isParticipant: boolean;
  /** 그 참여가 full 등급인가 (0123) — 제한 참여자는 분석(responses.view)이 없다. */
  isFullParticipant: boolean;
  /**
   * 내 팀원이 이 설문에 초대돼 있는가 — 초대의 **팀장 전파**.
   *
   * 전파는 내 이름으로 된 참여 행을 만들지 않으므로 `isParticipant` 로는 알 수 없다. 이 값이
   * 없으면 서버가 `survey.edit` 을 준 전파 팀장에게 카드의 「수정」이 잠긴 채로 보인다.
   */
  isLedParticipant: boolean;
}

/**
 * 목록 응답 — 설문뿐 아니라 **어느 범위로 해석됐는지**와 고를 수 있는 범위를 함께 준다.
 *
 * 화면이 요청한 범위와 서버가 해석한 범위는 다를 수 있다(해산된 팀 쿠키 등). 해석 결과를
 * 돌려주지 않으면 스위처가 실제로 보고 있는 것과 다른 팀을 가리킨 채로 남는다.
 */
export interface SurveyListResult {
  scope: WorkScope;
  /** 고를 수 있는 팀 — 내 활성 소속. 슈퍼어드민은 전 팀. */
  teams: { id: string; name: string }[];
  /** 「메가리서치」(시스템 전체 보기)를 고를 수 있는가. */
  canSeeSystemScope: boolean;
  surveys: SurveyListItem[];
  /**
   * 삭제된 설문 건수 — **null 이면 이 화면에 휴지통이 없다**(티켓 17).
   *
   * 숫자가 아니라 null 로 부재를 말하는 것은, 화면이 「0건짜리 휴지통 칩」과 「휴지통을 볼 수
   * 없는 사람」을 갈라야 하기 때문이다. 채워지는 것은 슈퍼어드민의 시스템 전체 보기뿐이다 —
   * 삭제된 설문은 팀 경계로 좁힐 수 없어(해산된 팀의 것일 수도 있다) 팀 화면에 둘 자리가 없다.
   */
  deletedCount: number | null;
}

/**
 * 사이드바 요약 한 행 (surveyBuilder.read.listSummaries) — 참여 트리가 팀·그룹 묶음을 세는 재료.
 *
 * 목록 화면의 `SurveyListItem` 과 범위 조건은 같고 **응답 수가 없다**. 목록이 페이지 단위로
 * 바뀌어도(서버 페이지네이션) 사이드바는 범위 전체를 세야 하므로 조회를 따로 둔다. 제목은
 * 카드 제목 표기 규칙(`surveyCardTitle`)을 그대로 쓰도록 두 칸을 함께 싣는다.
 */
export type SurveySummaryItem = Pick<
  SurveyListItem,
  'id' | 'title' | 'cardTitle' | 'teamId' | 'teamName' | 'surveyGroupId'
>;

// ─────────────────────────────────────────────────────────────────────────────
// 설문 목록 페이지 (surveyBuilder.read.listPage) — 서버 페이지네이션 (설문 즐겨찾기·태그 티켓 03)
// ─────────────────────────────────────────────────────────────────────────────
//
// 거르기·정렬·페이지 나누기·숫자 세기를 서버가 한다. 입력은 화면 주소의 쿼리와 1:1 이다 —
// 변환은 화면 쪽 순수 함수(`survey-list-url`)가 하고, 이 스키마가 그 둘의 공통 어휘다.

/** 한 페이지의 카드 수 — 고정. */
export const SURVEY_LIST_PAGE_SIZE = 24;
/** 검색어 상한(글자, 공백 포함). */
export const SURVEY_LIST_SEARCH_MAX_LENGTH = 100;
/** 검색어 단어 수 상한 — 단어마다 OR 묶음이 하나씩 붙으므로 SQL 크기를 묶어 둔다. */
export const SURVEY_LIST_SEARCH_MAX_WORDS = 8;
/** 한 번에 걸 수 있는 검색 칩(태그 조건) 수 — 서버 입력 스키마와 주소 변환이 같이 지킨다(티켓 09). */
export const SURVEY_LIST_TAG_FILTER_MAX = 10;

/** 검색어를 단어로 나눈다 — 공백(연속·앞뒤 포함)으로 자르고 빈 조각은 버린다. 서버 SQL 과 화면이 같이 쓴다. */
export function splitSurveyListSearchWords(q: string): string[] {
  return q.split(/\s+/).filter((word) => word !== '');
}

/** 검색어가 상한(글자 수·단어 수) 안인가 — 입력 스키마가 거부하는 기준과 화면이 입력을 막는 기준이 같다. */
export function isSurveyListSearchWithinLimits(q: string): boolean {
  return (
    q.length <= SURVEY_LIST_SEARCH_MAX_LENGTH &&
    splitSurveyListSearchWords(q).length <= SURVEY_LIST_SEARCH_MAX_WORDS
  );
}

/** 세그먼트가 고르는 값 — 「전체」 + 목록 상태. */
export const surveyListLifecycleFilterValues = ['all', ...surveyListLifecycleValues] as const;
export type SurveyListLifecycleFilter = (typeof surveyListLifecycleFilterValues)[number];

/**
 * 누구의 설문을 보나 — 「팀 전체」(범위가 보는 설문 전부) · 「내 설문」(내가 소유하거나 참여자로 초대된
 * 설문). 거르기가 아니라 보는 자리라 세그먼트 숫자·소유자 목록도 따라 바뀐다(좁힘 단계, 0158).
 */
export const surveyListWhoseValues = ['team', 'mine'] as const;
export type SurveyListWhose = (typeof surveyListWhoseValues)[number];

/**
 * 고른 적이 없을 때의 기본 — 팀장·슈퍼어드민은 팀 전체, 팀원은 내 설문. 시스템 전체 보기·미배치는 팀 전체.
 * 한 번 고르면 계정에 저장되고(`users.survey_list_whose`) 그 값이 이것보다 앞선다.
 */
export function defaultSurveyListWhose(viewer: {
  isSuperadmin: boolean;
  isLeaderOfScopeTeam: boolean;
  scopeKind: 'team' | 'system' | 'none';
}): SurveyListWhose {
  if (viewer.scopeKind !== 'team') return 'team';
  return viewer.isSuperadmin || viewer.isLeaderOfScopeTeam ? 'team' : 'mine';
}

/**
 * 주소에 보는 자리가 없을 때 저장된 선택·역할 기본값을 쓰는 자리인가 — **내 소속 팀의 첫 화면**뿐이다.
 *
 * 그룹을 열거나(`group`), 다른 팀으로 옮기면(슈퍼어드민이 고른 남의 팀, 실사팀의 팀 좁힘 `team`)
 * 「내 설문」이 풀리고 팀 전체로 연다(2026-11-30 사용자 — 그룹·팀을 옮겨도 내 설문이 따라와 남의
 * 그룹·팀이 빈 화면으로 보였다). 그 자리에서 다시 고르면 주소(`mine=1`)가 그 화면 안에서만 잇는다 —
 * 그룹 링크·팀 전환은 주소 없이 새로 열기 때문이다.
 */
export function remembersSurveyListWhose(view: {
  scopeKind: 'team' | 'system' | 'none';
  isMemberOfScopeTeam: boolean;
  groupId: string | null;
  narrowedTeamId: string | null;
}): boolean {
  return (
    view.scopeKind === 'team' &&
    view.isMemberOfScopeTeam &&
    view.groupId === null &&
    view.narrowedTeamId === null
  );
}

/** 정렬 — 방향은 값마다 고정(최신 수정·생성은 최신 먼저, 제목은 가나다, 응답은 많은 순). */
export const surveyListSortValues = ['updatedAt', 'createdAt', 'title', 'responses'] as const;
export type SurveyListSortBy = (typeof surveyListSortValues)[number];

/** 상세 검색 「기간」의 기준 칸. */
export const surveyListDateFieldValues = ['updatedAt', 'createdAt', 'endDate'] as const;
export type SurveyListDateField = (typeof surveyListDateFieldValues)[number];

export const surveyListVisibilityFilterValues = ['team', 'invite_only'] as const;
export type SurveyListVisibilityFilter = (typeof surveyListVisibilityFilterValues)[number] | null;

/** 느슨한 UUID 꼴(8-4-4-4-12) — 주소에서 온 id 를 DB 까지 보내기 전에 거른다(uuid 컬럼 22P02 방지). */
export const LOOSE_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SURVEY_LIST_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * 상세 검색 날짜인가 — YYYY-MM-DD 꼴이고 달력에 실제로 있는 날(윤년 포함)이어야 한다. 한국 시간 하루로 읽는다.
 *
 * 꼴만 보면 `2026-99-99` 가 SQL `::date` 변환에서 깨져 500 이 된다. 입력 스키마(거부)와 주소 읽기(그 조건만
 * 버림)가 이 함수 하나를 같이 쓴다.
 */
export function isSurveyListDate(raw: string): boolean {
  const m = SURVEY_LIST_DATE_PATTERN.exec(raw);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  // 다음 달 0일 = 이번 달 마지막 날. UTC 로 계산해 실행 환경의 시간대와 무관하다.
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const uuidLike = z.string().regex(LOOSE_UUID_PATTERN);
const listDate = z
  .string()
  .refine(isSurveyListDate, { message: '날짜는 YYYY-MM-DD 꼴의 실제 날짜여야 합니다' });
const responseBound = z.number().int().min(0).max(1_000_000_000);

export const SurveyListAdvancedFiltersSchema = z.object({
  dateField: z.enum(surveyListDateFieldValues),
  /** null 이면 미적용. */
  dateFrom: listDate.nullable(),
  /** 그날의 끝까지 포함한다. */
  dateTo: listDate.nullable(),
  ownerUserId: uuidLike.nullable(),
  visibility: z.enum(surveyListVisibilityFilterValues).nullable(),
  responsesMin: responseBound.nullable(),
  responsesMax: responseBound.nullable(),
});
export type SurveyListAdvancedFilters = z.infer<typeof SurveyListAdvancedFiltersSchema>;

export const INITIAL_ADVANCED_FILTERS: SurveyListAdvancedFilters = {
  dateField: 'updatedAt',
  dateFrom: null,
  dateTo: null,
  ownerUserId: null,
  visibility: null,
  responsesMin: null,
  responsesMax: null,
};

/**
 * 목록 페이지 조건 — 범위(scope)를 뺀 나머지. 화면 주소가 이것을 그대로 담는다.
 *
 * - `groupId` · `teamId` · `ungrouped` — 그룹 화면·실사팀 팀 좁힘(기존 주소 규칙 `?group=`·`?team=`·`&ungrouped=1`).
 *   `ungrouped` 는 팀 좁힘이 걸렸을 때만 뜻이 있다.
 * - `favorites` — 내가 별을 켠 설문만(티켓 06). 휴지통과 함께 오면 거부한다.
 * - `tagIds` — 검색 칩(티켓 09). 모두 붙은 설문만(AND), 최대 10개, 중복 없음. 요청자 소유가 아닌 id 가
 *   섞이면 서비스가 거부한다(조용히 빼면 결과가 넓어진다). 휴지통과 함께 오면 거부한다.
 * - `deleted` — 휴지통(슈퍼어드민 시스템 범위 전용, 아니면 거부).
 */
export const SurveyListPageQuerySchema = z.object({
  groupId: uuidLike.nullable(),
  teamId: uuidLike.nullable(),
  ungrouped: z.boolean(),
  q: z
    .string()
    .max(SURVEY_LIST_SEARCH_MAX_LENGTH)
    .refine((q) => splitSurveyListSearchWords(q).length <= SURVEY_LIST_SEARCH_MAX_WORDS, {
      message: `검색 단어는 ${SURVEY_LIST_SEARCH_MAX_WORDS}개까지입니다`,
    }),
  lifecycle: z.enum(surveyListLifecycleFilterValues),
  advanced: SurveyListAdvancedFiltersSchema,
  favorites: z.boolean(),
  tagIds: z
    .array(uuidLike)
    .max(SURVEY_LIST_TAG_FILTER_MAX)
    .refine((ids) => new Set(ids).size === ids.length, { message: '같은 태그가 두 번 걸렸습니다' }),
  sort: z.enum(surveyListSortValues),
  page: z.number().int().min(1).max(1_000_000),
  deleted: z.boolean(),
  /** null — 주소에 없다. 서버가 저장된 선택, 없으면 역할 기본값(`defaultSurveyListWhose`)으로 정한다. */
  whose: z.enum(surveyListWhoseValues).nullable(),
});
export type SurveyListPageQuery = z.infer<typeof SurveyListPageQuerySchema>;

export const INITIAL_SURVEY_LIST_PAGE_QUERY: SurveyListPageQuery = {
  groupId: null,
  teamId: null,
  ungrouped: false,
  q: '',
  lifecycle: 'all',
  advanced: INITIAL_ADVANCED_FILTERS,
  favorites: false,
  tagIds: [],
  sort: 'updatedAt',
  page: 1,
  deleted: false,
  whose: null,
};

/** listPage RPC 입력 — 조건 + 화면이 기억하는 작업 범위(서버가 멤버십으로 다시 판정). */
export const SurveyListPageInputSchema = SurveyListPageQuerySchema.extend({
  scope: z.string().nullable(),
}).strict();
export type SurveyListPageInput = z.infer<typeof SurveyListPageInputSchema>;

/** 범위 안 설문의 소유자 — 상세 검색 드롭다운(·자동완성 소유자 후보)의 재료. 이름순. */
export interface SurveyListOwner {
  id: string;
  name: string;
}

/**
 * 목록 페이지의 카드 한 장 — 목록 행 + 요청자 본인의 개인 표시(티켓 06·07).
 *
 * 개인 표시는 사람마다 다른 값이라 공용 목록 행(`SurveyListItem`, 분석 페이지도 쓴다)에 넣지 않고
 * 페이지 응답에서만 더한다.
 */
export interface SurveyListPageItem extends SurveyListItem {
  /** 내가 별을 켰는가 — 동료의 별은 보이지 않는다. 휴지통 행은 늘 false. */
  isFavorite: boolean;
  /**
   * 내가 이 설문에 붙인 태그 id — 붙인 순서. 이름·색은 내 태그 목록(`workspace.personalMarks.mine`)
   * 에서 찾는다(이름을 고쳐도 목록 한 곳만 바뀌면 된다). 휴지통 행은 늘 빈 배열.
   */
  myTagIds: string[];
  /**
   * 그룹 화면의 검색이 아래 전체에서 찾았을 때(`groupSubtree`), 그 그룹에서부터 이 설문이 담긴 하위
   * 그룹까지의 이름 — 「2026 › 상반기」. 그 그룹에 직접 담긴 설문과 그 밖의 모든 목록에서는 빈 배열이다.
   */
  groupPath: string[];
}

/**
 * 목록 페이지 응답.
 *
 * 숫자 기준이 둘이다 — `lifecycleCounts`·`favoriteCount`·`owners` 는 범위·그룹·팀 좁힘까지만 적용해 센다(검색·
 * 상세 검색·목록 상태 무관). `total` 은 모든 조건을 적용한 결과 수다.
 *
 * **그룹 좁힘의 범위만은 검색어를 따른다**(설문 그룹 3단계 중첩) — 검색어가 없으면 그 그룹에 직접 담긴
 * 설문, 있으면 그 그룹과 그 아래 전체다. 숫자 셋도 그 범위에서 센다(카드는 아래 전체에서 나오는데 숫자는
 * 직접 담긴 것만 세는 어긋남이 없게). 어느 쪽이 걸렸는지는 `groupSubtree` 가 말한다.
 */
export interface SurveyListPageResult extends Pick<
  SurveyListResult,
  'scope' | 'teams' | 'canSeeSystemScope' | 'deletedCount'
> {
  items: SurveyListPageItem[];
  total: number;
  /** 요청한 page 가 범위를 넘으면 마지막 페이지로 접힌 값. */
  page: number;
  /** 결과가 0개여도 1. */
  totalPages: number;
  lifecycleCounts: Record<SurveyListLifecycleFilter, number>;
  /** 내 별 개수 — `lifecycleCounts` 와 같은 기준(범위·그룹·팀 좁힘까지). 휴지통에서는 0. */
  favoriteCount: number;
  /** 실제로 적용한 보는 자리 — 주소에 없으면 서버가 정한 값. 휴지통·미배치는 늘 팀 전체. */
  whose: SurveyListWhose;
  /**
   * 「내 설문」일 때 같은 조건으로 팀 전체에서 찾으면 몇 개인가 — 결과가 비었을 때 「팀 전체에서 n개」
   * 안내의 재료. 팀 전체 보기에서는 null.
   */
  teamWideTotal: number | null;
  owners: SurveyListOwner[];
  /**
   * 실제로 걸린 팀 좁힘 — 화면 제목(「팀 이름 · 미분류」)용. 지목한 팀의 설문이 범위에 하나도
   * 없으면 좁히지 않고 null 이다(참여가 끝난 팀 주소에 갇히지 않게).
   */
  activeTeam: { id: string; name: string | null } | null;
  /**
   * 그룹 좁힘이 그 그룹 **아래 전체**로 넓어졌는가 — 팀 범위에서 내 팀 그룹을 검색어와 함께 좁혔을 때만
   * true. 그때 항목의 `groupPath` 가 채워지고 숫자 셋도 아래 전체를 센다. 타 팀 그룹(협업 그룹)·시스템
   * 전체 보기·검색어 없는 조회는 언제나 false(직접 담긴 설문만)다.
   */
  groupSubtree: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 설문 자동완성 후보 (surveyBuilder.read.suggest) — 설문 즐겨찾기·태그 티켓 05
// ─────────────────────────────────────────────────────────────────────────────

/** 자동완성 「설문」 칸의 최대 후보 수. */
export const SURVEY_SUGGEST_LIMIT = 5;

/**
 * suggest RPC 입력 — 작업 범위 + 검색어뿐. 검색어 상한은 목록 조건과 같은 칸을 그대로 쓴다
 * (화면이 같은 기준으로 입력을 막는다). 그룹·팀 좁힘은 받지 않는다 — 후보는 범위 전체에서 찾는다.
 */
export const SurveySuggestInputSchema = z
  .object({
    scope: z.string().nullable(),
    q: SurveyListPageQuerySchema.shape.q,
  })
  .strict();
export type SurveySuggestInput = z.infer<typeof SurveySuggestInputSchema>;

/**
 * 자동완성 설문 후보 한 행 — 넷뿐이다(응답 수 집계 없음).
 *
 * `displayTitle` 은 **카드에 보이는 이름**이다(카드 제목이 없으면 설문지 제목, `surveyCardTitle` 과 같은
 * 규칙) — null 이 올 수 있는 `SurveyListItem.cardTitle`(카드 제목 칸 그대로)과 다른 값이라 이름을 갈랐다.
 */
export interface SurveySuggestion {
  id: string;
  displayTitle: string;
  ownerName: string | null;
  lifecycle: SurveyListLifecycle;
}

/**
 * Diff 기반 설문 저장(saveSurveyDiff) 페이로드.
 *
 * groups/questionChanges.upserted 는 24+ 필드 다형 JSONB(tableColumns·displayCondition·
 * rankingConfig 등)라 서버 zod 는 z.custom 으로 타입만 보장한다. 세밀 zod 화 시 explicit field
 * set·직렬화가 깨지므로 원본은 타입만 신뢰하고 service 가 explicit field set 으로 DB 에 매핑한다.
 */
export interface SurveyDiffPayload {
  surveyId: string;
  metadata?: {
    title: string;
    description?: string;
    slug?: string;
    privateToken?: string;
    contactEmail?: string | null;
    settings: SurveySettings;
    thankYouMessage?: string;
  };
  groups?: QuestionGroup[];
  questionChanges?: {
    upserted: Question[]; // 추가 + 수정된 질문 (전체 객체)
    deleted: string[]; // 삭제된 질문 ID
    reorderedIds?: string[]; // 전체 질문 ID 순서 (순서 변경 시에만)
  };
}

/**
 * 응답 페이지 첫 화면 게이트용 라이브 제어값. snapshot 밖 값이므로 항상 현재
 * surveys 행에서 읽는다 — publish 이전에도 즉시 반영돼야 하는 운영 스위치.
 */
export type SurveyControl = {
  isPaused: boolean;
  pausedMessage: string | null;
  /**
   * 설문 종료 여부 (ADR-0030, `surveys.status === 'closed'`). 종료는 **새 응답만** 닫는다 —
   * 응답하던 사람은 끝까지 제출한다. 그래서 중단과 달리 이 값만으로 화면을 막으면 안 된다.
   */
  isClosed: boolean;
  /**
   * 종료된 설문에서, 초대 토큰의 조사 대상에게 이어갈 응답이 있는가.
   * 종료되지 않았거나 유효한 초대가 아니면 null — 서버가 모른다는 뜻이고, 응답 화면은 그때
   * 이 브라우저에 남은 세션으로 가른다. 다른 기기에서 이어가는 사람의 세션은 브라우저에 없어
   * 서버만 답할 수 있다.
   */
  resumableByInvite: boolean | null;
  testSession: 'none' | 'valid' | 'invalid';
  testSessionKind: 'anonymous' | 'target' | null;
  /** 추적조사의 이전 회차 라벨(surveys.prior_wave_label). 없으면 null */
  priorWaveLabel: string | null;
  /**
   * 문항별 변동 확인 사용 여부. 스냅샷 밖 라이브 값이라 control 로 흘린다.
   * false 면 응답 화면이 이월 값을 표시되는 문항의 답으로 미리 깔고, 잠금·확인 컨트롤을
   * 띄우지 않는다. true 면 지금까지의 동작 그대로다.
   */
  changeConfirmEnabled: boolean;
  /**
   * 종료 후 이동 주소 (패널 연동). 실사 중에 패널이 주소를 바꿔도 재발행 없이 반영되도록 라이브다.
   * null 이면 종전대로 종료 화면.
   */
  endRedirects: SurveyEndRedirects | null;
  /**
   * 중복 응답 허용 (조사원 대리 응답). 켜면 완료 화면에 「새 응답 시작」이 나오고 서버가
   * 초대 토큰 없는 응답의 기기 중복 검사를 건너뛴다. 저장 즉시 반영되도록 라이브다.
   */
  allowMultipleResponses: boolean;
};

/**
 * 응답 화면이 조사표 분할로 뜰 때 필요한 것 전부 — PDF 주소·쪽 수·발행 시점에 얼린 앵커.
 * 조사표가 없거나 앵커가 하나도 없으면 null — 그 설문은 분할이 아니다.
 */
export type SurveyDocumentView = {
  url: string;
  pageCount: number;
  anchors: SurveyAnchorSnapshot[];
};

/**
 * 라우트가 서버에서 미리 조회해 응답 페이지에 넘기는 진입 자료.
 *
 * 짧은 초대 링크(/i/<code>)는 이미 서버 컴포넌트다. 거기서 설문과 컨택 attrs 까지 조회해
 * 넘기면 응답자가 첫 화면을 보기까지의 순차 왕복이 사라진다.
 *
 * **판정은 여기 담지 않는다.** 서버는 조회만 하고, 설문 없음·비공개·초대 필수·무효 토큰
 * 같은 분기는 종전대로 클라이언트 로더가 한 곳에서 내린다 — 분기를 서버에도 복제하면
 * 두 진입 경로가 조용히 갈라진다.
 */
export interface ResponseEntrySeed {
  /** forResponse 조회 결과. null 이면 설문 없음(로더가 기존 에러 화면을 낸다). */
  forResponse: {
    survey: Survey;
    versionId: string | null;
    control: SurveyControl;
    documentView: SurveyDocumentView | null;
  } | null;
  /** attrs 조회 결과. 무효 토큰이면 null — 로더가 기존과 같이 익명 폴백한다. */
  contactAttrs: Record<string, string> | null;
  /** attrs 조회가 테스트 링크 만료로 거부됐다(RPC 의 INVALID_TEST_LINK 와 같은 뜻). */
  attrsInvalidTest?: boolean;
}

/** 카드에 보이는 이름 — 카드 제목이 없으면 설문지 제목(0140). 검색·정렬·표시가 함께 쓴다. */
export function surveyCardTitle(survey: { title: string; cardTitle: string | null }): string {
  return survey.cardTitle ?? survey.title;
}
