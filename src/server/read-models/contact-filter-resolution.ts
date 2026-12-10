import { ORPCError } from '@orpc/server';
import { type SQL, and } from 'drizzle-orm';
import 'server-only';

import { type DbOrTx } from '@/db';
import { type SmsMobileOrder, resolveSmsMobileOrder } from '@/lib/contacts/sms-mobile-order';
import { buildContactsFilterSql } from '@/lib/operations/contacts-filter-sql.server';
import {
  withoutContactOwnerColumn,
  type NormalizedContactColumnScheme,
} from '@/lib/operations/contacts-format';
import {
  CAMPAIGN_HEADER_FILTER_COLUMNS,
  isMailAxisColumn,
  parseIdListToken,
  type ColumnCandidateWithPii,
  type FilterClause,
} from '@/lib/operations/filter-shared';
import type { OperationsDataScope } from '@/server/data-scope';
import {
  FIELDWORK_SHARE_ALL,
  type FieldworkShare,
  shareTargetCondition,
  withoutShareColumn,
} from '@/server/fieldwork-share-scope';
import type { ContactResultCode } from '@/shared/contracts/contacts';
import type { ContactAssignmentOption } from '@/shared/contracts/contacts-io';

import { listAssignmentOptions } from './contact-assignment-options';
import { loadIdListsForValues } from './contact-id-lists';
import {
  parseClausesFromUrl,
  parseHeaderFiltersFromUrl,
  type ParseExtraHooks,
} from './contacts-filter-parse';
import {
  buildColumnCandidates,
  getContactColumnScheme,
  getContactResultCodes,
} from './contacts';

/**
 * 조사 대상 필터 해석 (CONTEXT.md 「조사 대상 필터 해석」).
 *
 * 조사 대상 목록 주소 · 단체 메일 스냅샷 · 교체 적용 조건 줄을 이 설문 · 이 파티션 · 이 열람자
 * 기준으로 SQL 이 받을 수 있는 절로 바꾼다. 저장된 ID 목록 읽기 · 컨택원 검증 · 외부 주체(외부 계정·외주 실사 링크) 가리기 ·
 * 검색바와 열 머리 필터 합치기를 이 모듈이 품고, 소비자(목록·후보 조회·교체 적용)는 이 모듈이
 * 만든 결과만 받는다 — 하위 파서로 직접 만든 절은 시그니처가 받지 않는다.
 *
 * 두 단계다. `loadContactFilterContext` 가 재료(스킴·결과코드·컨택원·후보)를 읽고 — 페이지는 같은
 * 컨텍스트를 UI props 에도 쓴다 — `resolveContactFilter` 가 입력에 따라 ID 목록만 더 읽어 해석한다.
 *
 * ── 배선과 규칙 ──
 * - **조사 대상 필터 해석** (2026-10-19): 조사 대상 목록 · 단체 메일 위저드 · `fetchCandidateIds` · 교체
 *   적용(미리보기·오른쪽 목록 포함) · 컨택원 수정 화면이 `server/read-models/contact-filter-resolution.ts` 한
 *   곳으로 조건을 읽는다.
 * - `loadContactFilterContext(surveyId, scope, { isGuest, surface: 'contacts' | 'mail' | 'assignments', share, executor? })` 가
 *   스킴(게스트면 컨택원 열 제거)·결과코드·컨택원 선택지(게스트면 빈 배열)·검색바 후보·열 머리 후보(`mail` 이면
 *   미리보기 고정 열 `CAMPAIGN_HEADER_FILTER_COLUMNS` 를 덧붙임)를 읽고 — 페이지는 같은 컨텍스트를 UI props
 *   에도 쓴다 — `resolveContactFilter(ctx, input, { mode })` 가 ID 목록을 읽어 해석한다.
 * - 입력은 캠페인 스냅샷 모양(`{ clauses: {source,value,op}[]; headerClauses?: {source,mode,hv}[] }`)이고
 *   주소는 `contactFilterInputFromUrl(sp)` 로 바꾼다.
 * - 결과 `ResolvedContactFilter<'read'|'write'>` 는 이 모듈만 만드는 브랜드 타입이고 `{ clauses,
 *   builderClauses, headerClauses, unresolved }` 다.
 * - `listContactsForSurvey`·`previewCampaignCandidates`·`countCampaignCandidates` 는 이 결과(`filter`)만 받고,
 *   교체 적용 같은 **쓰기 서비스는 `ResolvedContactFilter<'write'>` 만 받는다** — write 해석은 해석 안 되는
 *   조건이 하나라도 있으면 `ORPCError BAD_REQUEST`(문구는 모듈 소유: 「조건 N을(를) 지금 적용할 수 없습니다…」
 *   · 「저장된 ID 목록을 찾을 수 없습니다…」).
 * - 하위 파서는 `read-models/contacts-filter-parse.ts` 로 이름을 바꿨고 ESLint 가 해석 모듈 · 응답
 *   내역(`profiles-filters`, 응답 행 위 다른 열을 보는 표면이라 하위 파서 + 훅을 직접 쓴다) · 서버 트리 테스트
 *   밖의 import 를 막는다(`eslint.config.mjs` 의 `CONTACT_FILTER_PARSE_PATTERN`).
 * - `listAssignmentOptions` 는 `read-models/contact-assignment-options.ts` 로 내렸다.
 * - `buildContactsFilterSql` 은 lib 공용이라 `FilterClause[]` 를 그대로 받는다.
 * - 테스트에서 해석이 관심사가 아니면 `tests/helpers/resolved-contact-filter.ts` 의 `resolvedFilterForTest` 를
 *   쓴다.
 *
 * ── 배선과 규칙 ──
 * - **필터 확장** (컨택원 배정과 함께): ① 「현재 컨택원」 `FILTER_SOURCE.CONTACT_OWNER`(`system.contact_owner`)
 *   — 값은 컨택원 id, 배정 없음은 `FILTER_NONE_VALUE`.
 * - 해석 모듈이 이 설문·세션 파티션 컨택원 id 로 검증하고(하위 파서의 `ParseExtraHooks.assignmentIds`, 게스트
 *   컨텍스트는 넘기지 않아 절이 만들어지지 않는다) 다른 설문·파티션 id 는 0건이 아니라 조건 미적용.
 * - 열 후보는 `buildColumnCandidates(scheme, { includeContactOwner: true })` 로 켠 표면만 받는다 — 조사 대상
 *   목록·컨택원 수정·**단체 메일 위저드**(2026-10-19, 「이메일 갱신」처럼 컨택원으로 묶은 명단에 보내기) 셋이고
 *   셋 다 게스트에게는 끈다(위저드의 「필터 결과 전체 선택」 `fetchCandidateIds` 도 procedure 가 넘긴 `isGuest`
 *   로 같다).
 * - **주소·스냅샷의 절이 지금 해석되지 않으면**(지워진 컨택원·빠진 열·읽지 못한 `list:` 토큰) 읽기 해석은 버려
 *   명단이 넓어지므로 결과의 `unresolved` 로 알린다 — 위저드는 경고를 띄우고 「미응답자 재발송」 자동 전체
 *   선택을 하지 않으며, `fetchCandidateIds` 는 write 해석이라 `BAD_REQUEST` 로 거부한다.
 * - 컨택원 열에도 「메일 표시」 스위치가 있다(2026-10-19) — 켜면 위저드 미리보기·캠페인 상세 수신자 표·수신거부
 *   명단에 지금 컨택원 이름이 나오고, 게스트 화면은 켜 두어도 싣지 않는다(`resolveMailDisplayColumns(scheme, {
 *   includeContactOwner: !isGuest })` → 로더 `includeAssignment`).
 * - 열 정렬 키 `owner`(컨택원 순서 → 이름, 배정 없음 끝).
 * - ② `짝수`/`홀수` — 시스템ID·attrs ID 목록 입력이 **그 한 단어일 때만** 키워드(`parseParityKeyword`,
 *   `FilterCondition.parity`).
 * - attrs 는 값 전체가 숫자인 행만(앞자리 0 허용) 나머지 연산, 숫자 아닌 값·빈 값은 어느 쪽에도 안 걸린다 —
 *   상태줄의 「숫자가 아닌 값 N명 제외」는 `contacts.attrValues.nonNumericCount`.
 * - 진척 보고 필터(`progress-filters` 의 `mode:'parity'`)도 같다.
 * - ③ 조건 줄 값 하나에 여러 값 — `encodeMultiClauseValue`(양끝까지 `\u001f` 구분자, trim 이 값 앞뒤 공백을 못
 *   지우게)로 담으면 파서가 헤더 체크박스와 같은 in 절로 읽는다(컨택원 수정 화면 오른쪽 값 목록이 만든다).
 */

/**
 * 필터를 거는 표면. `assignments`(컨택원 수정 화면과 교체 적용)는 조사 대상 목록과 같되 「링크 클릭」 조건을
 * 받지 않는다 — 범위 밖으로 정한 자리다(`.scratch/mail-link-click/PRD.md`). 후보에서 빠지므로 화면에 나오지 않고,
 * 직접 들어온 조건은 write 해석이 해석 불가로 거부한다.
 */
export type ContactFilterSurface = 'contacts' | 'mail' | 'assignments';
export type ContactFilterMode = 'read' | 'write';

declare const contextBrand: unique symbol;
declare const resolvedBrand: unique symbol;

/** 해석 재료 — `loadContactFilterContext` 만 만든다. 외부 주체면 컨택원 열·후보·선택지가 빠져 있다. */
export type ContactFilterContext = Readonly<{
  surveyId: string;
  /** 외부 주체면 컨택원 열을, 메일 축을 못 보면 메일 열을 뺀 스킴 */
  scheme: NormalizedContactColumnScheme | null;
  /** 검색바(조건 줄) 후보 */
  columnCandidates: ColumnCandidateWithPii[];
  /** 열 머리 필터 후보 — 단체 메일은 미리보기 표의 고정 열을 덧붙인다 */
  headerCandidates: ColumnCandidateWithPii[];
  resultCodes: ContactResultCode[];
  /** 이 파티션의 컨택원 — 외부 주체면 빈 배열 */
  assignmentOptions: ContactAssignmentOption[];
  isExternal: boolean;
  /**
   * 이 파티션 스킴의 문자 발송 순서 — 「문자」 열(최근 문자 상태)의 후보 번호 칸. 메일 축을 못 보는 주체면
   * undefined 라 파서가 「문자」 절을 만들지 않는다(열 · 후보에서도 빠져 있다). 목록 표시 · 정렬도 이 값을 쓴다.
   */
  smsMobileOrder: SmsMobileOrder | undefined;
  /**
   * 담당 범위(`server/fieldwork-share-scope`) — 해석 결과에 **강제 절**로 실린다. 사용자가 고른 조건과 AND 로
   * 묶이고 입력으로는 지울 수 없다(입력 모양에 이 칸이 없다). 계정 주체·안 나눈 링크는 `all`.
   */
  share: FieldworkShare;
}> & { readonly [contextBrand]: true };

/** 입력 — 캠페인 스냅샷과 같은 모양. 주소는 `contactFilterInputFromUrl` 로 바꾼다. */
export interface ContactFilterInput {
  clauses?: ReadonlyArray<{ source: string; value: string; op?: string | null | undefined }> | undefined;
  headerClauses?: ReadonlyArray<{ source: string; mode: string; hv: string }> | undefined;
}

export interface UnresolvedClause {
  part: 'clause' | 'header';
  /** 입력 배열 안 위치(0부터) */
  index: number;
  /** id_list_missing = 읽지 못한 `list:` 토큰(0건 조건으로 남는다), unparseable = 버려진 조건 */
  reason: 'id_list_missing' | 'unparseable';
}

/** 해석 결과 — `resolveContactFilter` 만 만든다. write 결과는 해석 안 되는 조건이 없다. */
export type ResolvedContactFilter<M extends ContactFilterMode = ContactFilterMode> = Readonly<{
  /** 검색바 + 열 머리 필터를 합친 절 — SQL 소비자가 쓴다 */
  clauses: FilterClause[];
  /** 검색바 절만 — 스냅샷·초기 조건 줄 복원용 */
  builderClauses: FilterClause[];
  /** 열 머리 필터 절만 */
  headerClauses: FilterClause[];
  unresolved: UnresolvedClause[];
  /**
   * 강제 절 — 컨텍스트의 담당 범위. `clauses` 와 따로 두는 이유는 그것이 열 조건이 아니라 주체의
   * 경계라서다: 「조건 줄 복원」·「필터가 걸렸는가」에 섞이면 외주 화면에 지울 수 없는 조건이 보인다.
   * SQL 소비자는 `resolvedContactFilterSql` 로 둘을 함께 건다 — `clauses` 만 따로 쓰지 말 것.
   */
  share: FieldworkShare;
}> & { readonly [resolvedBrand]: M };

/**
 * 해석 결과의 SQL — 사용자 조건(`clauses`) AND 강제 절(담당 범위). 조사 대상 행(`contact_targets`)에
 * 거는 술어다. 필터를 SQL 로 바꾸는 자리는 전부 이것을 쓴다.
 */
export function resolvedContactFilterSql(filter: ResolvedContactFilter): SQL {
  const forced = shareTargetCondition(filter.share);
  const user = buildContactsFilterSql(filter.clauses);
  return forced ? and(user, forced)! : user;
}

export async function loadContactFilterContext(
  surveyId: string,
  scope: OperationsDataScope,
  opts: {
    isExternal: boolean;
    surface: ContactFilterSurface;
    /**
     * 메일 축(「수신 상황」 열)을 볼 수 있는가 — `mail.view`. 기본 true. 거짓이면 스킴에서 메일 열을
     * 빼 후보·헤더 필터·정렬이 보이지 않는 축을 받지 않는다(외주 실사 링크 목록, ADR-0026).
     */
    canViewMail?: boolean;
    /**
     * 담당 범위 — **필수다**(빠뜨리면 열리는 쪽이라 tsc 가 잡게 한다). 외주 링크가 지나는 표면은
     * `resolveFieldworkShare(actor, surveyId)`, 계정만 지나는 표면은 `FIELDWORK_SHARE_ALL` 을 명시한다.
     */
    share: FieldworkShare;
    executor?: DbOrTx;
  },
): Promise<ContactFilterContext> {
  const { isExternal, surface, canViewMail = true, share, executor } = opts;
  const [loadedScheme, resultCodes, assignmentOptions] = await Promise.all([
    // 셋 다 같은 executor — 트랜잭션 안에서 부르면 공용 풀에 연결을 하나 더 청하지 않는다.
    getContactColumnScheme(surveyId, scope, executor),
    getContactResultCodes(surveyId, executor),
    // 컨택원은 내부 실사 운영 정보 — 외부 주체에게는 열·후보·선택지·절 모두 싣지 않는다.
    isExternal ? Promise.resolve([]) : listAssignmentOptions(surveyId, scope, executor),
  ]);
  const ownerScheme = isExternal ? withoutContactOwnerColumn(loadedScheme) : loadedScheme;
  // 범위를 가르는 열도 범위에 묶인 주체에게는 없는 열이다 — 목록 열·검색 후보·열 머리 필터에서 함께 빠진다.
  const visibleScheme = withoutShareColumn(ownerScheme, share);
  const scheme = canViewMail ? visibleScheme : withoutMailColumns(visibleScheme);
  const columnCandidates = buildColumnCandidates(scheme, {
    includeContactOwner: !isExternal,
    // 링크 클릭 · 문자는 메일 축이다 — 메일 축을 못 보는 주체와 컨택원 수정 화면(`assignments`)에는 후보로 올리지 않는다.
    includeLinkClick: surface !== 'assignments' && canViewMail,
  });
  // 단체 메일 미리보기 표는 고정 열이라 깔때기 후보도 스킴과 무관하게 고정 목록을 얹는다.
  const headerCandidates =
    surface === 'mail'
      ? [
          ...columnCandidates,
          ...CAMPAIGN_HEADER_FILTER_COLUMNS.filter(
            (c) => !columnCandidates.some((cc) => cc.source === c.source),
          ),
        ]
      : columnCandidates;
  return {
    surveyId,
    scheme,
    columnCandidates,
    headerCandidates,
    resultCodes,
    assignmentOptions,
    isExternal,
    // 순서는 걸러 내기 전 스킴에서 읽는다 — 발송의 번호 판정(`loadSmsMobileOrder`)이 보는 것과 같은 열들이다.
    smsMobileOrder: canViewMail ? resolveSmsMobileOrder(loadedScheme) : undefined,
    share,
  } as ContactFilterContext;
}

export async function resolveContactFilter<M extends ContactFilterMode>(
  ctx: ContactFilterContext,
  input: ContactFilterInput,
  /**
   * `executor` 는 컨텍스트에 싣지 않고 여기서 따로 받는다 — 컨텍스트는 페이지가 후보를 그리는 재료로
   * 클라이언트까지 건너가는 값이라 트랜잭션 핸들을 담으면 안 된다.
   */
  opts: { mode: M; executor?: DbOrTx },
): Promise<ResolvedContactFilter<M>> {
  const idLists = await loadIdListsForValues(
    ctx.surveyId,
    (input.clauses ?? []).map((c) => c.value),
    opts.executor,
  );
  return resolveContactFilterWith(ctx, input, idLists, opts.mode);
}

/**
 * 서버 코드가 직접 조립한 절을 해석 결과로 감싼다 — 주소·스냅샷·조건 줄처럼 **사용자가 고른 열 이름을
 * 읽는 입력에는 쓰지 않는다**(그건 `resolveContactFilter`). 실사 계정·클라이언트 링크 화면처럼
 * 검색 축이 화면에 고정된 표면이 쓴다 — 열 후보 검증·컨택원 검증·ID 목록 읽기가 필요 없는 절만 온다.
 */
export function contactFilterFromServerClauses(
  clauses: FilterClause[],
): ResolvedContactFilter<'read'> {
  return {
    clauses,
    builderClauses: clauses,
    headerClauses: [],
    unresolved: [],
    // 서버 고정 절 표면(실사 계정·클라이언트 링크)은 외주 링크가 지나지 않는다 — 담당 범위 축이 없다.
    share: FIELDWORK_SHARE_ALL,
  } as unknown as ResolvedContactFilter<'read'>;
}

/**
 * 해석 본체 — 재료를 다 받은 동기 함수. read 는 해석 안 되는 조건을 버리고(읽지 못한 ID 목록은
 * 0건 조건으로 남긴다) `unresolved` 에 적는다. write 는 하나라도 있으면 거부한다 — 조건을 버리면
 * 범위가 넓어져(빈 조건이면 전체) 남의 배정을 끌어오거나 화면보다 넓은 명단을 고른다.
 */
export function resolveContactFilterWith<M extends ContactFilterMode>(
  ctx: ContactFilterContext,
  input: ContactFilterInput,
  idLists: ReadonlyMap<string, number[]>,
  mode: M,
): ResolvedContactFilter<M> {
  const hooks: ParseExtraHooks = {
    idLists,
    // 넘기지 않으면 파서가 「현재 컨택원」 절을 만들지 않는다 — 외부 주체 표면의 기본값.
    ...(ctx.isExternal ? {} : { assignmentIds: new Set(ctx.assignmentOptions.map((o) => o.id)) }),
    // 넘기지 않으면 파서가 「문자」 절을 만들지 않는다 — 메일 축을 못 보는 주체의 기본값.
    ...(ctx.smsMobileOrder !== undefined ? { smsMobileOrder: ctx.smsMobileOrder } : {}),
  };
  const unresolved: UnresolvedClause[] = [];

  const builderClauses: FilterClause[] = [];
  (input.clauses ?? []).forEach((c, index) => {
    // 값이 빈 조건 줄은 원래 쓰지 않는 자리라 버려도 넓어지지 않는다.
    if (c.value.trim().length === 0) return;
    const [parsed] = parseClausesFromUrl(
      [c.source],
      [c.value],
      [c.op ?? ''],
      ctx.columnCandidates,
      ctx.resultCodes,
      hooks,
    );
    if (!parsed) {
      unresolved.push({ part: 'clause', index, reason: 'unparseable' });
      return;
    }
    const token = parseIdListToken(c.value);
    if (token && !idLists.has(token.id)) {
      unresolved.push({ part: 'clause', index, reason: 'id_list_missing' });
    }
    // 한 줄씩 넘기면 하위 파서가 늘 첫 절로 보고 op 를 null 로 덮는다 — op 는 입력에서 읽는다.
    // 출력 첫 절은 항상 op=null — 앞 절이 버려져도 결합 규칙이 깨지지 않게.
    builderClauses.push({
      condition: parsed.condition,
      op: builderClauses.length === 0 ? null : c.op === 'OR' ? 'OR' : 'AND',
    });
  });

  const header = input.headerClauses ?? [];
  header.forEach((h, index) => {
    const parsed = parseHeaderFiltersFromUrl(
      [h.source],
      [h.mode],
      [h.hv],
      ctx.headerCandidates,
      ctx.resultCodes,
      hooks,
    );
    if (parsed.length === 0) unresolved.push({ part: 'header', index, reason: 'unparseable' });
  });
  // 같은 열이 겹치면 마지막이 이기는 규칙은 하위 파서가 소유한다 — 배열째 넘긴다.
  const headerClauses = parseHeaderFiltersFromUrl(
    header.map((h) => h.source),
    header.map((h) => h.mode),
    header.map((h) => h.hv),
    ctx.headerCandidates,
    ctx.resultCodes,
    hooks,
  );

  if (mode === 'write' && unresolved.length > 0) {
    throw new ORPCError('BAD_REQUEST', { message: unresolvedMessage(unresolved[0]!) });
  }

  // UI 가 둘을 상호배타로 다루므로 정상 흐름에선 한쪽만 있다. 주소 조작으로 둘 다 오면 AND 로 무해하게.
  const clauses: FilterClause[] = [
    ...builderClauses,
    ...headerClauses.map((c, i) => ({
      condition: c.condition,
      op: builderClauses.length === 0 && i === 0 ? null : ('AND' as const),
    })),
  ];
  return {
    clauses,
    builderClauses,
    headerClauses,
    unresolved,
    share: ctx.share,
  } as unknown as ResolvedContactFilter<M>;
}

/**
 * 메일 축 열(「수신 상황」·「링크 클릭」·「문자」)을 뺀 스킴 — 없으면 그대로 없다.
 *
 * 스킴은 JSONB 문서라 얕은 사본으로 충분하다(컬럼 배열만 갈아 끼운다). 원본을 건드리면
 * `getContactColumnScheme` 의 React cache 가 같은 요청 안의 다른 소비자에게 깎인 스킴을
 * 돌려준다 — 컬럼 설정 화면과 목록이 같은 캐시를 본다.
 */
function withoutMailColumns(
  scheme: NormalizedContactColumnScheme | null,
): NormalizedContactColumnScheme | null {
  if (!scheme) return scheme;
  // 메일 축 열(수신 상황 · 링크 클릭)은 열 정의 표가 답한다.
  const columns = scheme.columns.filter((column) => !isMailAxisColumn(column.source));
  return columns.length === scheme.columns.length ? scheme : { ...scheme, columns };
}

function unresolvedMessage(u: UnresolvedClause): string {
  if (u.reason === 'id_list_missing') {
    return '저장된 ID 목록을 찾을 수 없습니다. 목록을 다시 붙여넣어 주세요.';
  }
  const what = u.part === 'header' ? `열 머리 필터 ${u.index + 1}` : `조건 ${u.index + 1}`;
  return `${what}을(를) 지금 적용할 수 없습니다(지워진 컨택원·없어진 열 등). 조건을 다시 걸어 주세요.`;
}

/** 조사 대상 목록 주소의 필터 파라미터 — 검색바(col/q/op) + 열 머리 필터(hcol/hm/hv). */
export interface ContactListFilterParams {
  col?: string[] | string | undefined;
  q?: string[] | string | undefined;
  op?: string[] | string | undefined;
  hcol?: string[] | string | undefined;
  hm?: string[] | string | undefined;
  hv?: string[] | string | undefined;
}

function toArray(v: string[] | string | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/** 주소의 평행 배열 → 입력. 길이가 어긋나면 짧은 쪽에서 자른다(주소 조작 가드 — 종전 파서와 같다). */
export function contactFilterInputFromUrl(params: ContactListFilterParams): ContactFilterInput {
  const col = toArray(params.col);
  const q = toArray(params.q);
  const op = toArray(params.op);
  const hcol = toArray(params.hcol);
  const hm = toArray(params.hm);
  const hv = toArray(params.hv);
  const clauseCount = Math.min(col.length, q.length);
  const headerCount = Math.min(hcol.length, hm.length, hv.length);
  return {
    clauses: Array.from({ length: clauseCount }, (_, i) => ({
      source: col[i]!,
      value: q[i]!,
      op: op[i] ?? '',
    })),
    headerClauses: Array.from({ length: headerCount }, (_, i) => ({
      source: hcol[i]!,
      mode: hm[i]!,
      hv: hv[i]!,
    })),
  };
}
