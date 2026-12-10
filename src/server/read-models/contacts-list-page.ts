import 'server-only';

import { resolveContactListSort } from '@/lib/contacts/default-sort';
import { CONTACTS_PAGE_SIZE, visiblePiiColumnKeys } from '@/lib/operations/contacts-format';
import { clauseSnapshotValue } from '@/lib/operations/filter-shared';
import type { ContactsListPageData } from '@/shared/contracts/contacts-io';

import type { OperationsDataScope } from '../data-scope';
import type { FieldworkShare } from '../fieldwork-share-scope';
import {
  contactFilterInputFromUrl,
  loadContactFilterContext,
  resolveContactFilter,
} from './contact-filter-resolution';
import { listContactsForSurvey } from './contacts';

/**
 * 조사 대상 목록 화면의 조립 (ADR-0026, 티켓 06).
 *
 * 내부 콘솔 트리(`app/(internal)`)와 외주 실사 링크 트리(`/fw`)가 **같은 화면**을 그리므로 그 재료를 만드는
 * 자리도 하나여야 한다. 예전에는 이 60줄이 admin 페이지 본문에 인라인으로 있었고, 링크
 * 트리가 그것을 복제하면 필터 파싱 규칙이 두 벌이 되어 한쪽만 고쳐진다 — 「스킴에서 숨긴
 * 컬럼으로 정렬하면 resid 로 접는다」 같은 규칙이 정확히 그런 종류다.
 *
 * 여러 도메인 테이블을 **읽기만** 하므로 read-model 이 집이다. 파티션(`scope`)은 인자로
 * 받는다 — 주체마다 다르고(링크는 언제나 real) 그 판정은 `data-scope` 의 일이다.
 */
export interface ContactsListPageArgs {
  surveyId: string;
  scope: OperationsDataScope;
  /**
   * 메일 축을 볼 수 있는가 — `mail.view` (ADR-0026, 티켓 06).
   *
   * 「수신 상황」 열은 초대 메일의 전달·열람·반송 상태라 **연구원의 채널**이다. 「문자」 열(최근 문자 상태)도
   * 같은 권한으로 열린다(PRD Q11) — 거짓이면 그 값도 행에 싣지 않는다. 외주 실사
   * 링크에는 메일 capability 가 하나도 없고, 그 사실이 목록에도 그대로 서야 한다.
   *
   * 화면이 아니라 여기서 걸러 내는 것이 요점이다 — 열을 숨기는 것만으로는 URL 의
   * `hcol=system.email_count` 헤더 필터와 `sort=mailStatus` 정렬이 그대로 살아, 보이지 않는
   * 축으로 목록을 줄 세우거나 좁힐 수 있다. 세 자리(열·후보·정렬)를 한 곳에서 닫는다.
   *
   * **닫지 않는 것도 적어 둔다.** 행 모양(`ContactsRow`)은 그대로라 `latestMailStatus` 와
   * `inviteToken` 이 RSC payload 에는 실린다. 스펙이 「새 투영을 만들지 않는다」로 못 박은
   * 자리이고(게스트는 반대로 값을 지운 투영을 쓴다), 링크는 대리 응답 자격을 갖는 주체라
   * 초대 토큰이 곧 권한 상승이 아니다 — 그 노출 판정은 단건 상세(티켓 08)가 진다.
   */
  canViewMail: boolean;
  /**
   * 「컨택원」 열·필터·정렬을 싣는가 — 내부 콘솔과 **나누지 않은** 외주 실사 링크가 참
   * (`fieldworkListShowsContactOwner`, 2026-12-02). 거짓이면 열·값·후보·선택지 모두 보내지 않는다.
   */
  includeContactOwner: boolean;
  /**
   * 담당 범위(`server/fieldwork-share-scope`) — 목록·총수·검색(ID 목록 포함)이 이 범위 안에서만 돈다. 해석
   * 컨텍스트에 강제 절로 실려 주소의 조건으로는 지울 수 없다. **필수다** — 내부 콘솔은
   * `FIELDWORK_SHARE_ALL`, `/fw` 는 `resolveFieldworkShare(actor, surveyId)` 를 넘긴다.
   */
  share: FieldworkShare;
  /** 라우트가 읽은 URL 쿼리 그대로. 키 이름은 주소 계약이라 두 트리가 같다. */
  searchParams: {
    col?: string | string[];
    q?: string | string[];
    op?: string | string[];
    hcol?: string | string[];
    hm?: string | string[];
    hv?: string | string[];
    page?: string;
    sort?: string;
    dir?: string;
  };
}

export async function loadContactsListPage({
  surveyId,
  scope,
  canViewMail,
  includeContactOwner,
  share,
  searchParams: sp,
}: ContactsListPageArgs): Promise<ContactsListPageData> {
  const pageRaw = Number(sp.page);
  const parsedPage = Number.isFinite(pageRaw) && pageRaw > 0 ? Math.floor(pageRaw) : 1;
  const dir = sp.dir === 'desc' ? ('desc' as const) : ('asc' as const);

  // 스킴·결과코드·컨택원·필터 후보 — 메일 축·컨택원을 못 보는 주체면 그 열·후보·선택지가 빠져 있다.
  // 후보는 걸러진 스킴에서 나온다 — 헤더 필터·조건 파싱이 전부 이 목록을 화이트리스트로 쓴다.
  const filterCtx = await loadContactFilterContext(surveyId, scope, {
    isExternal: !includeContactOwner,
    surface: 'contacts',
    canViewMail,
    share,
  });
  const { scheme, resultCodes, assignmentOptions, columnCandidates, smsMobileOrder } = filterCtx;

  // sort key — 주소에 정렬이 없으면 컬럼 설정의 기본 정렬 열(없으면 시스템ID),
  // 있으면 그 값(hidden 컬럼이면 'resid' 폴백 — URL 직접 조작 가드).
  const requestedSort = resolveContactListSort(sp.sort, scheme);
  const sort =
    (!canViewMail && (requestedSort === 'mailStatus' || requestedSort === 'smsStatus')) ||
    (!includeContactOwner && requestedSort === 'owner')
      ? 'resid'
      : requestedSort;

  // 붙여넣기 대용량 목록(`list:<uuid>` 토큰)은 해석 모듈이 읽는다.
  const filter = await resolveContactFilter(filterCtx, contactFilterInputFromUrl(sp), {
    mode: 'read',
  });
  const { builderClauses, clauses } = filter;

  const { rows, total, page } = await listContactsForSurvey({
    surveyId,
    scope,
    pageSize: CONTACTS_PAGE_SIZE,
    filter,
    page: parsedPage,
    sort,
    dir,
    includeAssignment: includeContactOwner,
    // 표시 중인 개인정보 열은 가리지 않고 보인다 — 이 목록을 여는 주체(내부 콘솔 · 외주 실사 링크)는
    // 행을 눌러 상세에서 이미 평문을 본다(2026-11-11 결정). 게스트·클라이언트 링크는 이 조립을 쓰지
    // 않는다(게스트는 마스킹 투영 `guest-contacts`).
    plainPiiKeys: visiblePiiColumnKeys(scheme),
    // 「문자」 열 — 메일을 볼 수 있을 때만 싣고 그 열로 정렬한다(컨텍스트가 못 보는 주체에게는 순서를 주지 않는다).
    ...(canViewMail && smsMobileOrder !== undefined ? { smsStatus: { order: smsMobileOrder } } : {}),
  });

  return {
    scheme,
    resultCodes,
    columnCandidates,
    assignmentOptions,
    initialClauses: builderClauses.map((c) => ({
      op: c.op,
      source: c.condition.source,
      value: clauseSnapshotValue(c.condition),
    })),
    rows,
    total,
    page,
    pageSize: CONTACTS_PAGE_SIZE,
    sort,
    dir,
    hasFilter: clauses.length > 0,
    isTestScope: scope === 'test',
  };
}
