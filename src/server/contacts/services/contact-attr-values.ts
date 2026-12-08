import 'server-only';

import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';

import { db } from '@/db';
import { contactTargets, surveyResponses, surveys } from '@/db/schema';
import { isShownInMail } from '@/lib/contacts/mail-display-columns';
import { normalizeContactColumnScheme } from '@/lib/operations/contacts-format';
import {
  targetScopeCondition,
  type OperationsDataScope,
} from '@/server/data-scope';
import { FILTER_SOURCE, shapeColumnValues } from '@/lib/operations/filter-shared';
import {
  type FieldworkShare,
  shareHiddenAttrsKey,
  shareTargetCondition,
} from '@/server/fieldwork-share-scope';
import { hydrateProfileColumns } from '@/lib/operations/profile-columns-format';
import { getProfileColumnScheme } from '@/server/read-models/profile-column-scheme';
import {
  buildNegativeCodeExists,
  getResultCodeStatuses,
} from '@/server/read-models/result-code-statuses';

/**
 * 헤더 필터 드롭다운의 체크박스 표시 상한.
 * distinct 가 이 수를 넘으면 truncated=true 로 응답하고 클라이언트는
 * 부분검색 입력 모드로 폴백한다.
 */
export const ATTR_VALUES_CHECKBOX_LIMIT = 20;

export class ForbiddenAttrColumnError extends Error {
  constructor(attrsKey: string) {
    super(`컬럼 스킴에 없는 attrs 컬럼: ${attrsKey}`);
    this.name = 'ForbiddenAttrColumnError';
  }
}

export interface ListContactAttrValuesInput {
  surveyId: string;
  attrsKey: string;
  scope: OperationsDataScope;
  /**
   * 담당 범위(`server/fieldwork-share-scope`) — 값 목록·숫자 아님 수가 범위 밖 대상의 값으로 새지 않게.
   * 필수다: 빠뜨린 호출이 설문 전체의 attrs 값을 외주에게 보내는 일이 타입상 생기지 않게.
   */
  share: FieldworkShare;
  /**
   * 살아 있는 응답이 이어진 대상의 값만 (ADR-0047 — 클라이언트 링크 응답 내역의 깔때기). 응답 내역은 응답 행
   * 위의 표라, 미응답 대상의 값까지 내주면 응답 내역 칩만 연 링크로 명단 전체(조사 대상 탭이 닫혀 있어도)를
   * 훑을 수 있다. 같은 파티션의 삭제되지 않은 응답만 센다.
   */
  respondedOnly?: boolean;
}

export interface ListContactAttrValuesResult {
  values: string[];
  truncated: boolean;
  /** 이 컬럼이 비어 있는(미기재) 행이 하나라도 있는지 — "(값 없음)" 선택지 노출 판단용. */
  hasEmpty: boolean;
}

/**
 * 컬럼 스킴 화이트리스트 검증: 어느 표에든 보이는 attrs 컬럼만 허용 — 조사 대상 목록(hidden 아님) ·
 * 단체 메일 미리보기(메일 표시) · 응답 내역 표시 스킴.
 * attrs JSONB 는 임의 key 를 담으므로 URL 직접 조작으로 스킴 밖 key 를 열거하는 것을 막는다.
 */
export async function assertAttrColumnAllowed(
  surveyId: string,
  attrsKey: string,
  scope: OperationsDataScope,
): Promise<void> {
  const [schemeRow] = await db
    .select({
      scheme: scope === 'test' ? surveys.testContactColumns : surveys.contactColumns,
    })
    .from(surveys)
    .where(eq(surveys.id, surveyId))
    .limit(1);

  // getContactColumnScheme 를 거치지 않고 직접 읽는 경로라 같은 JSONB 보정이 필요하다.
  const scheme = normalizeContactColumnScheme(schemeRow?.scheme ?? null);
  const source = `${FILTER_SOURCE.ATTRS_PREFIX}${attrsKey}`;
  // 메일 표시는 조사 대상 목록의 hidden 과 독립이다 — 목록에서 숨기고 단체 메일 미리보기에만 올린 열도
  // 그 표의 깔때기가 값을 읽는다(`isShownInMail`).
  let allowed =
    scheme?.columns.some((c) => c.source === source && (!c.hidden || isShownInMail(c))) ?? false;
  if (!allowed) {
    // 응답 내역 표시 스킴은 조사 대상 스킴과 독립적으로 attrs 컬럼을 표시할 수 있다 —
    // 조사 대상에선 숨기고 응답 내역에서만 표시한 컬럼의 깔때기 distinct 조회를
    // 거부하지 않도록 응답 내역 표시 여부도 허용 축으로 인정한다.
    const profileScheme = await getProfileColumnScheme(surveyId);
    allowed = hydrateProfileColumns(scheme, profileScheme).some(
      (c) => c.key === source && !c.hidden,
    );
  }
  if (!allowed) throw new ForbiddenAttrColumnError(attrsKey);
}

/**
 * 헤더 필터 드롭다운용 attrs 컬럼 distinct 값 조회.
 *
 * - 컬럼 스킴 화이트리스트 검증: 보이는(hidden 아님) attrs 컬럼만 허용.
 *   attrs JSONB 는 임의 key 를 담으므로 URL 직접 조작으로 스킴 밖 key 를
 *   열거하는 것을 막는다 (ForbiddenAttrColumnError).
 * - LIMIT+1 조회로 고카디널리티 감지 — 초과 시 truncated=true.
 * - 빈 문자열/미기재 값은 목록에서 제외하고 hasEmpty 플래그로만 알린다. 값 목록에
 *   섞으면 빈 문자열이 체크박스 라벨로 렌더돼 클릭할 수 없는 항목이 되고, 고카디널리티
 *   판정(LIMIT)의 한 자리도 잡아먹는다.
 */
export async function listContactAttrValues(
  input: ListContactAttrValuesInput,
): Promise<ListContactAttrValuesResult> {
  const { surveyId, attrsKey, scope, share } = input;
  // 범위를 가르는 열은 범위 게스트에게 없는 열이다 — 스킴 밖 열과 같은 거부로 접는다.
  if (shareHiddenAttrsKey(share) === attrsKey) throw new ForbiddenAttrColumnError(attrsKey);
  await assertAttrColumnAllowed(surveyId, attrsKey, scope);

  const valueExpr = sql<string>`${contactTargets.attrs} ->> ${attrsKey}`;
  const responded =
    input.respondedOnly === true ? await respondedTargetCondition(surveyId) : undefined;

  // 값 목록과 "빈 값 존재 여부" 를 한 번에 왕복한다.
  // 빈 값을 DISTINCT 목록에 섞지 않는 이유는 위 주석 참조 — 대신 LIMIT 1 존재 확인만
  // 따로 던진다 (첫 매칭에서 끊기므로 전량 스캔이 아니다).
  const [rows, emptyRows] = await Promise.all([
    db
      .selectDistinct({ v: valueExpr })
      .from(contactTargets)
      .where(
        and(
          eq(contactTargets.surveyId, surveyId),
          targetScopeCondition(scope),
          shareTargetCondition(share),
          responded,
          sql`${valueExpr} IS NOT NULL AND ${valueExpr} <> ''`,
        ),
      )
      // ORDER BY 1 (위치 지정) 필수 — ${valueExpr} 를 그대로 쓰면 attrsKey 가 별도
      // placeholder 로 바인딩되어 select list 의 식과 "다른 식"이 되고, PG 가
      // "for SELECT DISTINCT, ORDER BY expressions must appear in select list" 로 거부한다.
      .orderBy(sql`1`)
      .limit(ATTR_VALUES_CHECKBOX_LIMIT + 1),
    db
      .select({ id: contactTargets.id })
      .from(contactTargets)
      .where(
        and(
          eq(contactTargets.surveyId, surveyId),
          targetScopeCondition(scope),
          shareTargetCondition(share),
          responded,
          sql`(${valueExpr} IS NULL OR ${valueExpr} = '')`,
        ),
      )
      .limit(1),
  ]);

  // SQL ORDER BY 1 은 텍스트 사전순 — 체크박스 목록은 자연 정렬(숫자 인식)로 재정렬하고, 센티널과 같은 실제 값은
  // 선택지에서 뺀다(파서가 빈 값으로 승격시키므로 노출하면 고른 값과 다른 행이 걸린다). 상한을 넘으면 글자 칸 폴백.
  // 체크박스 케이스(≤상한)는 전체가 조회되므로 후정렬로 충분하다 — 값 목록 후처리 한 벌(shapeColumnValues).
  const shaped = shapeColumnValues(
    rows.map((r) => ({ value: r.v })),
    { limit: ATTR_VALUES_CHECKBOX_LIMIT, overflow: 'flag' },
  );
  return {
    values: shaped.values.map((r) => r.value),
    truncated: shaped.overflowed,
    hasEmpty: emptyRows.length > 0,
  };
}

/**
 * 응답 내역에 행이 서는 대상인가 — `respondedOnly` 의 술어. 응답 내역(`listResponsesForProfiles`)과 같은 모집단이다:
 * 같은 설문·파티션의 삭제되지 않은 응답이 이어져 있고, 수신거부·부정 결과코드로 모집단에서 빠지지 않은 대상.
 * 응답 내역이 가린 대상의 값이 깔때기에 서면 고객이 그 대상의 존재를 읽는다.
 */
async function respondedTargetCondition(surveyId: string): Promise<SQL> {
  const { negative } = await getResultCodeStatuses(surveyId);
  return sql`(EXISTS (${db
    .select({ one: sql`1` })
    .from(surveyResponses)
    .where(
      and(
        eq(surveyResponses.contactTargetId, contactTargets.id),
        eq(surveyResponses.surveyId, contactTargets.surveyId),
        eq(surveyResponses.isTest, contactTargets.isTest),
        isNull(surveyResponses.deletedAt),
      ),
    )}) AND ${contactTargets.unsubscribedAt} IS NULL AND NOT ${buildNegativeCodeExists(
    negative,
    sql`${contactTargets.id}`,
  )})`;
}

/**
 * 값이 있는데 숫자가 아닌 행 수 — 홀짝 조건(`짝수`/`홀수`)이 이 행들을 어느 쪽에도 걸지
 * 않으므로 입력 상태줄이 「숫자가 아닌 값 N명 제외」로 알린다. 숫자 판정은 필터 SQL 과
 * 같은 `^[0-9]+$` (앞자리 0 허용). 빈 값은 세지 않는다 — 빈 값은 원래 비교 대상이 아니다.
 */
export async function countNonNumericAttrValues(
  input: ListContactAttrValuesInput,
): Promise<number> {
  const { surveyId, attrsKey, scope, share } = input;
  // 범위를 가르는 열은 범위 게스트에게 없는 열이다 — 스킴 밖 열과 같은 거부로 접는다.
  if (shareHiddenAttrsKey(share) === attrsKey) throw new ForbiddenAttrColumnError(attrsKey);
  await assertAttrColumnAllowed(surveyId, attrsKey, scope);
  const valueExpr = sql<string>`${contactTargets.attrs} ->> ${attrsKey}`;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.surveyId, surveyId),
        targetScopeCondition(scope),
        shareTargetCondition(share),
        sql`${valueExpr} IS NOT NULL AND ${valueExpr} <> '' AND ${valueExpr} !~ '^[0-9]+$'`,
      ),
    );
  return Number(row?.n ?? 0);
}
