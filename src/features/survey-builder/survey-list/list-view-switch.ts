import type { Query } from '@tanstack/react-query';

import type { SurveyListPageQuery } from '@/shared/contracts/survey-builder-io';

/**
 * 이전 결과를 보이는 동안(placeholder) **보는 자리가 바뀌었는가** — 화면 사이 이동 로딩 티켓 05.
 *
 * 보는 자리 = 작업 범위(팀·시스템) + 그룹 + 실사팀의 팀 좁힘·미분류. 이것이 바뀌면 이전 카드는 다른 곳의
 * 설문이라 흐리게 남겨 두면 잘못 읽힌다 — 카드 자리를 뼈대로 바꾼다. 같은 자리 안의 거르기·정렬·페이지·검색·
 * 「팀 전체 | 내 설문」·휴지통은 이전 카드를 흐리게 남긴다(빈 화면 깜빡임 없음).
 *
 * 목록 결과는 그룹을 싣지 않으므로 placeholder 가 **어느 쿼리 키에서 왔는지**를 placeholder 를 만드는 순간
 * (`keepPreviousListPage`) 그 객체에 붙여 둔다. 캐시를 뒤져 같은 객체를 찾으면 안 된다 — 별·태그 낙관적 갱신이나
 * 그 롤백이 출처 캐시를 새 객체로 바꾸고 gc 가 치우면 못 찾는데, TanStack 은 기다리는 동안 옛 객체를 그대로 다시 쓴다
 * (Codex 리뷰 — 못 찾으면 「같은 자리」로 보아 이전 그룹 카드가 새 그룹 아래 다시 섰다). 출처를 모르면 다른 자리로 본다.
 */
type ListViewQuery = Pick<SurveyListPageQuery, 'groupId' | 'teamId' | 'ungrouped'>;
type ListView = { scope: string | null; query: ListViewQuery };

/** placeholder 객체 → 그것을 만든 목록 쿼리의 키. 화면 상태가 아니라 객체 곁 표식이라 객체가 사라지면 함께 사라진다. */
const placeholderOrigins = new WeakMap<object, readonly unknown[]>();

/**
 * `keepPreviousData` 와 같은 일을 하며 출처 키를 붙인다 — 목록 쿼리의 `placeholderData` 로 쓴다.
 * 모듈 수준의 같은 함수여야 TanStack 이 기다리는 동안 placeholder 를 다시 계산하지 않고 이어 쓴다.
 */
export function keepPreviousListPage<T>(
  previousData: T | undefined,
  previousQuery: Pick<Query, 'queryKey'> | undefined,
): T | undefined {
  if (previousData !== null && typeof previousData === 'object' && previousQuery) {
    placeholderOrigins.set(previousData, previousQuery.queryKey);
  }
  return previousData;
}

export function isSameListView(a: ListView, b: ListView): boolean {
  return (
    a.scope === b.scope &&
    a.query.groupId === b.query.groupId &&
    a.query.teamId === b.query.teamId &&
    a.query.ungrouped === b.query.ungrouped
  );
}

/**
 * 보이는 placeholder 데이터가 지금 조건과 다른 자리의 것인가. **같은 자리임을 알 때만** 거짓이다 —
 * 출처 표식이 없으면(구조 공유가 새 객체를 만든 경우 등) 이전 카드를 내보이지 않고 뼈대를 그린다.
 */
export function placeholderIsOtherView(placeholder: unknown, current: ListView): boolean {
  if (placeholder === null || typeof placeholder !== 'object') return true;
  const origin = placeholderOrigins.get(placeholder);
  if (!origin) return true;
  const [, , , scope, query] = origin as readonly [unknown, unknown, unknown, string | null, ListViewQuery];
  return !isSameListView({ scope, query }, current);
}
