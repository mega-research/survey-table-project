import { type SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import 'server-only';

import { contactTargets, fieldworkLinkShares, surveyAccessLinks } from '@/db/schema';

import { type Actor, isLinkActor } from './survey-access';

/**
 * 담당 범위 해석 (CONTEXT.md 「담당 범위」, ADR-0035, fieldwork-multi-company 티켓 03).
 *
 * 요청 주체가 이 설문에서 **어느 조사 대상을 볼 수 있는가**를 셋 중 하나로 접는다.
 *
 * - `all` — 설문 전체. 계정 주체, 클라이언트 링크(담당 범위가 없는 종류), 그리고 **한 번도 나누지 않은**
 *   외주 링크(업체 하나인 설문은 아무것도 하지 않아도 지금과 같다).
 * - `targets` — 그 링크의 담당 범위 표에 든 대상만. 나눈 적 있는 링크는 표가 비어도(다른 링크가 다
 *   가져가도, 명단 교체 업로드로 풀려도) 0명이다 — 빼앗긴 쪽이 전체로 넓어지면 안 된다.
 * - `none` — 0명으로 닫는다. 링크 주체가 **자기 설문이 아닌 설문**을 물을 때다(관문이 먼저 막지만
 *   해석이 혼자 불려도 넓어지지 않게 fail closed).
 *
 * 「운영 데이터 스코프」(실데이터/테스트 파티션) 옆에 서는 **두 번째 축**이다. 파티션을 대체하지 않는다 —
 * 외부 주체는 늘 실데이터이고, 담당 범위 표도 실데이터 대상만 담는다. 관문(capability)도 대체하지 않는다:
 * 소비자는 관문을 지난 뒤 이 술어를 **추가로** 건다.
 *
 * 매 요청 DB 에서 읽는다 — 「나눈 적 있음」은 세션 판정이 링크 행에서 읽어 주체에 싣고(`shareDivided`),
 * 대상은 소비자의 쿼리가 서브쿼리로 건다. 쿠키에 싣지 않으므로 범위를 바꾸면 다음 요청에 반영된다.
 *
 * **소비자는 외주 링크가 지나는 모든 표면이다.** 어느 표면이 거르고 어느 것이 해당 없는지(사유)는
 * `tests/helpers/fieldwork-share-surfaces.ts` 등재표가 쥐고, 외주 링크 음성 스위트가 라우터·`/fw` 트리와
 * 합을 맞춘다 — 새 표면이 링크에 열리면 등재하기 전까지 빨개진다. 술어를 표면마다 새로 쓰지 말고
 * 여기 헬퍼를 쓸 것(사본이 생기면 한쪽만 고쳐진다).
 */
export type FieldworkShare =
  { kind: 'all' } | { kind: 'targets'; linkId: string } | { kind: 'none' };

export const FIELDWORK_SHARE_ALL: FieldworkShare = { kind: 'all' };

/**
 * 주체·설문 → 담당 범위. DB 를 치지 않는다 — 「나눈 적 있음」은 주체에 이미 실려 있다.
 *
 * 주체를 받지 않는 호출(백그라운드 잡·계정만 지나는 내부 RSC)은 `FIELDWORK_SHARE_ALL` 을 직접 쓴다.
 */
export function resolveFieldworkShare(actor: Actor, surveyId: string): FieldworkShare {
  if (!isLinkActor(actor)) return FIELDWORK_SHARE_ALL;
  if (actor.surveyId !== surveyId) return { kind: 'none' };
  // 클라이언트 링크에는 담당 범위 축이 없다 — 조사 대상(마스킹본) 탭은 설문 전체를 본다(ADR-0029).
  if (actor.linkKind === 'client') return FIELDWORK_SHARE_ALL;
  return actor.shareDivided ? { kind: 'targets', linkId: actor.linkId } : FIELDWORK_SHARE_ALL;
}

/** 이 해석이 무언가를 거르는가 — `all` 이면 술어를 붙일 필요가 없다. */
export function isShareRestricted(share: FieldworkShare): boolean {
  return share.kind !== 'all';
}

/**
 * 외주 링크의 조사 대상 목록에 「컨택원」 열(값·열 머리 필터·정렬)을 싣는가 — **나누지 않은 링크만**.
 *
 * 컨택원은 내부 실사 운영 정보라 외부 주체에게 감춰 왔으나(2026-10-16), 2026-12-02 사용자 지시로 외주 실사
 * 링크 목록에는 연다 — 유가공업처럼 외주가 컨택원별로 전화를 나눠 돌리는 설문이 있다. 나눈 링크는 계속 닫는다:
 * 열 머리 필터의 선택지가 설문의 컨택원 전부라, 다른 업체 이름(「프라임」 같은)이 보이면 「어느 업체에
 * 맡겼는가는 관리자만 안다」(CONTEXT.md 「담당 범위」)가 깨진다. 배정을 바꾸는 표면은 여전히 내부 계정
 * 전용(`authed`)이고, 상세 드롭다운·진척 보고 칩·클라이언트 링크·게스트에는 열지 않는다.
 */
export function fieldworkListShowsContactOwner(share: FieldworkShare): boolean {
  return share.kind === 'all';
}

// ─────────────────────────────────────────────────────────────────────────────
// 범위 열 — 운영판(게스트 계정 + 명단 열 값)과 소비자 줄을 맞추는 자리
// ─────────────────────────────────────────────────────────────────────────────
//
// 운영판의 담당 범위는 명단 열 값으로 가르므로 그 열 자체를 범위 게스트에게 감추고(스킴·명단 값), 게스트가 만드는
// 대상에 그 열 값을 찍는다. 외주 링크의 담당 범위는 명단 열이 아니라 따로 둔 표(`fieldwork_link_shares`)라
// 감출 열도 찍을 값도 없다 — 아래 넷은 그래서 아무것도 하지 않는다. 소비자(목록·상세·응답 내역·값 목록)의
// 호출 줄을 두 판이 같게 두려고 이름과 모양만 맞춘다. 범위를 명단 열로 가르는 주체가 생기면 여기서 채운다.

/** 범위를 가진 주체가 만드는 대상에 찍을 명단 값 — 링크 범위에는 없다(대상×링크 표가 범위다). */
export function shareAttrStamp(_share: FieldworkShare): { attrsKey: string; value: string } | null {
  return null;
}

/** 범위를 가진 주체에게 감출 명단 열 이름 — 링크 범위에는 없다. */
export function shareHiddenAttrsKey(_share: FieldworkShare): string | null {
  return null;
}

/** 범위 열을 뺀 컬럼 스킴 — 링크 범위에는 감출 열이 없어 그대로 돌려준다. */
export function withoutShareColumn<T extends { columns: ReadonlyArray<{ source: string }> }>(
  scheme: T | null,
  _share: FieldworkShare,
): T | null {
  return scheme;
}

/** 범위 열 값을 뺀 명단 값 — 링크 범위에는 감출 열이 없어 그대로 돌려준다. */
export function withoutShareAttr<T extends Record<string, string> | null | undefined>(
  attrs: T,
  _share: FieldworkShare,
): T {
  return attrs;
}

/**
 * 조사 대상 id 칸에 거는 술어 — `all` 이면 `undefined`(drizzle `and()` 가 건너뛴다).
 *
 * `column` 은 조사 대상 id 를 담은 칸이다: 대상 표면 `contact_targets.id`(기본), 응답 표면은
 * `survey_responses.contact_target_id` 처럼. 응답 칸이 NULL(조사 대상에 묶이지 않은 공개 링크 응답)이면
 * `IN` 이 참이 아니므로 **나눈 링크에서 자연히 빠진다** — `all` 일 때만 보인다(CONTEXT 「담당 범위」).
 * 결과는 NULL 이 섞이지 않는 불리언이다(`NOT` 으로 뒤집어도 3값 논리로 새지 않게).
 */
export function shareTargetCondition(
  share: FieldworkShare,
  column: PgColumn | SQL = contactTargets.id,
): SQL | undefined {
  if (share.kind === 'all') return undefined;
  if (share.kind === 'none') return sql`FALSE`;
  return targetInLinkShare(share.linkId, column);
}

/**
 * 위 술어를 **언제나 SQL 로** — `all` 이면 `TRUE`. 날 SQL 문장 안(`AND ${…}`)이나 `sql<boolean>` 칸처럼
 * `undefined` 를 받을 수 없는 자리에 쓴다(호출부마다 `TRUE` 폴백을 적지 않게).
 */
export function shareTargetSql(
  share: FieldworkShare,
  column: PgColumn | SQL = contactTargets.id,
): SQL {
  return shareTargetCondition(share, column) ?? sql`TRUE`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 링크 하나의 범위 — 나누기 서비스·링크 목록이 함께 쓰는 조각
// ─────────────────────────────────────────────────────────────────────────────
//
// 서브쿼리의 표는 별칭을 박아 쓴다 — drizzle 관계 쿼리(`db.query.<표>.findFirst`)는 where 의 sql 조각에
// 든 **다른 표의 칸까지** 바깥 표 별칭으로 고쳐 써서(`"surveyResponses"."link_id"`) 칸 객체를 넣으면
// 깨진다(티켓 06 에서 응답 단건 조회가 밟았다). 표·칸 이름은 schema 객체에서 읽어 개명이 따라오게 한다.

// 상수가 아니라 함수인 것은 **모듈 평가 시점에 스키마 객체를 읽지 않기** 위해서다 — 이 파일은 현황·내보내기
// 경로의 import 사슬에 들어가고, `@/db/schema` 를 통째로 목으로 세운 테스트에서 최상위 상수가 없는 표의 칸을
// 읽으면 import 만으로 깨진다(`server/access-link` 의 `linkRowColumns` 와 같은 이유).
const fls = () => ({
  link: sql.identifier(fieldworkLinkShares.linkId.name),
  target: sql.identifier(fieldworkLinkShares.contactTargetId.name),
});
const sal = () => ({
  id: sql.identifier(surveyAccessLinks.id.name),
  surveyId: sql.identifier(surveyAccessLinks.surveyId.name),
  closedAt: sql.identifier(surveyAccessLinks.closedAt.name),
});

/** 이 대상(`column`)이 이 링크의 범위에 있는가 — NULL 없는 불리언. */
export function targetInLinkShare(linkId: string, column: PgColumn | SQL = contactTargets.id): SQL {
  return sql`COALESCE(${column} IN (
    SELECT fls.${fls().target} FROM ${fieldworkLinkShares} fls WHERE fls.${fls().link} = ${linkId}
  ), FALSE)`;
}

/**
 * 이 설문의 **다른 열린** 외주 링크 id 들(서브쿼리) — 종료된 링크는 몫이 없다. 겹침·가져오기·링크별 겹침 인원이
 * 모두 이 정의 하나를 쓴다. 범위 표에는 외주 링크만 서므로 종류는 묻지 않는다.
 */
export function otherOpenLinkIds(surveyId: string, linkId: string): SQL {
  return sql`(
    SELECT sal.${sal().id} FROM ${surveyAccessLinks} sal
    WHERE sal.${sal().surveyId} = ${surveyId} AND sal.${sal().closedAt} IS NULL AND sal.${sal().id} <> ${linkId}
  )`;
}

/** 이 대상이 이 설문의 다른 열린 외주 링크 범위에 있는가 — 겹침의 재료. */
export function targetInOtherOpenLinkShare(
  surveyId: string,
  linkId: string,
  column: PgColumn | SQL = contactTargets.id,
): SQL {
  return sql`EXISTS (
    SELECT 1 FROM ${fieldworkLinkShares} fls
    WHERE fls.${fls().target} = ${column} AND fls.${fls().link} IN ${otherOpenLinkIds(surveyId, linkId)}
  )`;
}

/** 링크(`linkIdColumn` — 보통 `survey_access_links.id`)의 범위 인원 — 링크 목록·수정 화면의 「나눔 · N명」. */
export function linkShareCount(linkIdColumn: PgColumn | SQL = surveyAccessLinks.id): SQL<number> {
  return sql<number>`(
    SELECT count(*)::int FROM ${fieldworkLinkShares} fls WHERE fls.${fls().link} = ${linkIdColumn}
  )`;
}
