import type { QueryClient } from '@tanstack/react-query';

import type { SurveyListPageQuery } from '@/shared/contracts/survey-builder-io';
import { surveyKeys } from '@/shared/lib/survey-list-queries';

/**
 * 이전 결과를 보이는 동안(placeholder) **보는 자리가 바뀌었는가** — 화면 사이 이동 로딩 티켓 05.
 *
 * 보는 자리 = 작업 범위(팀·시스템) + 그룹 + 실사팀의 팀 좁힘·미분류. 이것이 바뀌면 이전 카드는 다른 곳의
 * 설문이라 흐리게 남겨 두면 잘못 읽힌다 — 카드 자리를 뼈대로 바꾼다. 같은 자리 안의 거르기·정렬·페이지·검색·
 * 「팀 전체 | 내 설문」·휴지통은 이전 카드를 흐리게 남긴다(빈 화면 깜빡임 없음).
 *
 * 목록 결과는 그룹을 싣지 않으므로, 보이는 placeholder 가 **어느 쿼리 키에서 왔는지**를 쿼리 캐시에서 찾아
 * 그 키의 조건과 지금 조건을 비교한다 — 화면이 「직전 자리」를 따로 들지 않는다.
 */
type ListViewQuery = Pick<SurveyListPageQuery, 'groupId' | 'teamId' | 'ungrouped'>;

export function isSameListView(
  a: { scope: string | null; query: ListViewQuery },
  b: { scope: string | null; query: ListViewQuery },
): boolean {
  return (
    a.scope === b.scope &&
    a.query.groupId === b.query.groupId &&
    a.query.teamId === b.query.teamId &&
    a.query.ungrouped === b.query.ungrouped
  );
}

/**
 * 보이는 placeholder 데이터가 지금 조건과 다른 자리의 것인가.
 *
 * 그 데이터를 든 목록 쿼리를 캐시에서 찾지 못하면(이미 치워졌다) 같은 자리로 본다 — 흐림이 기본이고,
 * 뼈대는 다른 자리임을 **알 때만** 그린다.
 */
export function placeholderIsOtherView(
  queryClient: QueryClient,
  placeholder: unknown,
  current: { scope: string | null; query: ListViewQuery },
): boolean {
  if (placeholder === undefined) return false;
  const source = queryClient
    .getQueriesData({ queryKey: surveyKeys.pages() })
    .find(([, data]) => data === placeholder)?.[0];
  if (!source) return false;
  const [, , , scope, query] = source as readonly [unknown, unknown, unknown, string | null, ListViewQuery];
  return !isSameListView({ scope, query }, current);
}
