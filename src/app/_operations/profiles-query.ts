import 'server-only';

import type { FilterClause } from '@/lib/operations/filter-shared';
import { FILTER_SOURCE } from '@/lib/operations/filter-shared';
import {
  entryKeyOf,
  hydrateProfileColumns,
  visibleProfileColumns,
} from '@/lib/operations/profile-columns-format';
import {
  type ProfilesView,
  type SortDir,
  type SortKey,
  type StatusFilter,
  normalizeListArgs,
} from '@/lib/operations/profiles-format';
import type { OperationsDataScope } from '@/server/data-scope';
import { type FieldworkShare, withoutShareColumn } from '@/server/fieldwork-share-scope';
import { getSurveyContactStats } from '@/server/operations/services/contact-stats';
import {
  parseProfilesClausesFromUrl,
  parseProfilesHeaderFiltersFromUrl,
  PROFILES_EXTRA_CANDIDATES,
} from '@/server/operations/services/profiles-filters';
import { buildColumnCandidates, getContactColumnScheme } from '@/server/read-models/contacts';
import {
  getProfileAnswerChoices,
  getProfileAnswerSources,
  getProfileColumnScheme,
  getProfileEntryParamNames,
} from '@/server/read-models/profile-column-scheme';
import type { ProfileColumnDef } from '@/shared/contracts/operations';

/**
 * 응답 내역 주소의 쿼리 — 화면(`profiles-screen`)과 클라이언트 링크 엑셀(`/client/<token>/responses/export`)이
 * 같은 이름을 읽는다.
 */
export interface ProfilesSearchParams {
  page?: string;
  q?: string | string[];
  col?: string | string[];
  op?: string | string[];
  hcol?: string | string[];
  hm?: string | string[];
  hv?: string | string[];
  status?: string;
  sort?: string;
  dir?: string;
}

/** 조건을 싣는 쿼리 이름 — 쪽 번호(`page`)는 빠진다. 엑셀 주소가 지금 화면의 조건을 그대로 옮길 때 쓴다. */
export const PROFILES_CONDITION_PARAMS = [
  'q',
  'col',
  'op',
  'hcol',
  'hm',
  'hv',
  'status',
  'sort',
  'dir',
] as const;

/** `URLSearchParams` → 화면이 받는 모양(같은 이름이 여럿이면 배열). Route Handler 가 쓴다. */
export function profilesSearchParamsFrom(params: URLSearchParams): ProfilesSearchParams {
  const out: Record<string, string | string[]> = {};
  for (const name of ['page', ...PROFILES_CONDITION_PARAMS]) {
    const values = params.getAll(name);
    if (values.length === 0) continue;
    out[name] = values.length === 1 ? values[0]! : values;
  }
  return out as ProfilesSearchParams;
}

/** 화면 주소의 조건 쿼리 문자열(앞의 `?` 없음) — 쪽 번호는 싣지 않는다. 조건이 없으면 빈 글자. */
export function profilesConditionQuery(sp: ProfilesSearchParams): string {
  const query = new URLSearchParams();
  for (const name of PROFILES_CONDITION_PARAMS) {
    const value = sp[name];
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) query.append(name, v);
  }
  return query.toString();
}

function firstValue(value: unknown): string | undefined {
  const one = Array.isArray(value) ? value[0] : value;
  return typeof one === 'string' ? one : undefined;
}

export interface ProfilesQuery {
  page: number;
  status: StatusFilter;
  sort: SortKey;
  dir: SortDir;
  view: ProfilesView;
  /** 표에 그리는 열 — 컬럼 설정의 보이는 열(브라우저 ID·기기 사양 포함, ADR-0047). */
  displayColumns: ProfileColumnDef[];
  /** 필터 바의 열 후보 — 「전체」·추가 후보·보이는 이어 넘길 값·보이는 평문 응답값·명단 열. */
  columnCandidates: Array<{ source: string; label: string }>;
  /** 필터 바 조건(`col/q/op`) — 바가 초기 줄로 다시 그린다. */
  builderClauses: FilterClause[];
  /** 목록 조회에 거는 조건 — 바 조건 + 헤더 깔때기(`hcol/hm/hv`). */
  clauses: FilterClause[];
  /** 헤더 깔때기를 다는 응답값 열 — 암호화 저장 칸은 빠진다(암호문은 검색할 수 없다). */
  filterableAnswerKeys: ReadonlySet<string>;
  answerChoices: Awaited<ReturnType<typeof getProfileAnswerChoices>>;
  hasContacts: boolean;
}

/**
 * 응답 내역 주소 → 열·후보·조건·정렬·상태 (ADR-0047).
 *
 * 화면과 클라이언트 링크 엑셀이 **이 함수 하나**로 같은 해석을 한다 — 엑셀이 화면에 걸린 조건 그대로의
 * 목록이 되는 근거다. 휴지통(`status=deleted`)은 복원을 위한 보기라 `allowDeletedView`(= `responses.manage`)
 * 가 없으면 전체로 접는다.
 */
export async function resolveProfilesQuery(
  surveyId: string,
  scope: OperationsDataScope,
  share: FieldworkShare,
  sp: ProfilesSearchParams,
  options: { allowDeletedView: boolean },
): Promise<ProfilesQuery> {
  // col/q 는 다중 조건 필터로 전환돼 배열일 수 있다 — normalize 는 스칼라 파라미터만 받는다. 같은 이름이 두 번 온
  // 주소(손으로 고친 주소)는 page·status·sort·dir 도 배열로 오므로 첫 값으로 접는다(배열 그대로면 문자열 함수가 던진다).
  const page = firstValue(sp.page);
  const status = firstValue(sp.status);
  const sortParam = firstValue(sp.sort);
  const dirParam = firstValue(sp.dir);
  const requestedStatus = status === 'deleted' && !options.allowDeletedView ? undefined : status;
  const args = normalizeListArgs({
    ...(page !== undefined ? { page } : {}),
    ...(requestedStatus !== undefined ? { status: requestedStatus } : {}),
    ...(sortParam !== undefined ? { sort: sortParam } : {}),
    ...(dirParam !== undefined ? { dir: dirParam } : {}),
  });
  const [loadedContactScheme, profileScheme, entryParamNames, answerSources, answerChoices] =
    await Promise.all([
      getContactColumnScheme(surveyId, scope),
      getProfileColumnScheme(surveyId),
      getProfileEntryParamNames(surveyId),
      getProfileAnswerSources(surveyId),
      getProfileAnswerChoices(surveyId),
    ]);
  // 범위를 가르는 명단 열은 범위에 묶인 주체에게 없는 열이다 — 표시 열·검색 후보·정렬에서 함께 빠진다
  // (외주 링크의 범위는 명단 열이 아니라 따로 둔 표라 지금은 빠지는 열이 없다).
  const contactScheme = withoutShareColumn(loadedContactScheme, share);
  // 표시 컬럼 스킴 — NULL(미설정)이면 hydrate 가 기본 스킴(기존 9컬럼)을 만든다. 브라우저 ID·기기 사양도
  // 연구원이 켠 대로 모든 주체에게 선다(ADR-0047 — 예전에는 내부 계정 전용이었다).
  const displayColumns = visibleProfileColumns(
    hydrateProfileColumns(
      contactScheme,
      profileScheme,
      entryParamNames,
      new Set(answerSources.map((s) => s.key)),
    ),
  );
  const filterableAnswerKeys = new Set(
    answerSources.filter((s) => !s.encrypted).map((s) => s.key),
  );
  // 전체(system.all) 는 컨택 유무와 무관하게 상시 노출 — 컨택 없는 설문에서도
  // 브라우저 부분일치 전개(파서 훅)로 유효하다.
  const columnCandidates = [
    { source: FILTER_SOURCE.ALL, label: '전체' },
    ...PROFILES_EXTRA_CANDIDATES,
    // 이어 넘길 값(euid 등)은 표에 보이는 열만 — 숨긴 열의 매칭은 결과를 설명할 수 없다.
    ...displayColumns
      .filter((c) => entryKeyOf(c.key) !== null)
      .map((c) => ({ source: c.key, label: c.label })),
    // 응답값 열도 표에 보이는 것만 — 암호화 저장 칸은 암호문이라 검색할 수 없어 뺀다.
    ...displayColumns
      .filter((c) => filterableAnswerKeys.has(c.key))
      .map((c) => ({ source: c.key, label: c.label })),
    ...buildColumnCandidates(contactScheme).filter(
      (c) =>
        c.source === 'system.resid' ||
        c.source.startsWith('attrs.') ||
        c.source.startsWith('pii.'),
    ),
  ];
  const builderClauses = parseProfilesClausesFromUrl(sp.col, sp.q, sp.op, columnCandidates);
  const headerClauses = parseProfilesHeaderFiltersFromUrl(sp.hcol, sp.hm, sp.hv, columnCandidates);
  // UI 가 상호배타를 강제하므로 정상 흐름에선 한쪽만 존재.
  // URL 직접 조작으로 둘 다 있으면 AND 결합으로 무해하게 처리 (조사 대상과 동일).
  const clauses: FilterClause[] = [
    ...builderClauses,
    ...headerClauses.map((c, i) => ({
      condition: c.condition,
      op: builderClauses.length === 0 && i === 0 ? null : ('AND' as const),
    })),
  ];

  // 번호(ID) 열 노출 판정 — 엑셀 내보내기와 조건부 규칙 공유(설문 설정 기준, 매칭 무관).
  // 목록 쿼리보다 먼저 조회해 고아 sort(컨택 없는데 ?sort=resid 잔존 URL)를 순번 정렬로 폴백한다.
  // attrs.<key> 정렬은 표시 스킴에 있는 컬럼만 허용 (URL 직접 조작 가드) — 없으면 순번 폴백.
  const { hasContacts } = await getSurveyContactStats(surveyId, scope);
  const visibleAttrsSortKeys = new Set(
    displayColumns.map((c) => c.key).filter((k) => k.startsWith('attrs.')),
  );
  const sort =
    (!hasContacts && args.sort === 'resid') ||
    (args.sort.startsWith('attrs.') && !visibleAttrsSortKeys.has(args.sort))
      ? 'idx'
      : args.sort;

  return {
    page: args.page,
    status: args.status,
    sort,
    dir: args.dir,
    view: args.view,
    displayColumns,
    columnCandidates,
    builderClauses,
    clauses,
    filterableAnswerKeys,
    answerChoices,
    hasContacts,
  };
}
