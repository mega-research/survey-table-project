/**
 * 목록 안 보는 자리 전환 판정 (화면 사이 이동 로딩 티켓 05).
 */
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { INITIAL_SURVEY_LIST_PAGE_QUERY as BASE } from '@/shared/contracts/survey-builder-io';
import { surveyKeys } from '@/shared/lib/survey-list-queries';

import { isSameListView, placeholderIsOtherView } from './list-view-switch';

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';
const GROUP = '33333333-3333-4333-8333-333333333333';

describe('isSameListView', () => {
  const here = { scope: TEAM_A, query: BASE };

  it.each([
    ['검색어', { ...BASE, q: '브랜드' }],
    ['정렬', { ...BASE, sort: 'title' as const }],
    ['페이지', { ...BASE, page: 3 }],
    ['목록 상태', { ...BASE, lifecycle: 'running' as const }],
    ['내 설문', { ...BASE, whose: 'mine' as const }],
    ['즐겨찾기', { ...BASE, favorites: true }],
  ])('같은 자리 안의 %s 변경은 같은 자리다', (_name, query) => {
    expect(isSameListView(here, { scope: TEAM_A, query })).toBe(true);
  });

  it.each([
    ['팀 전환', { scope: TEAM_B, query: BASE }],
    ['그룹 열기', { scope: TEAM_A, query: { ...BASE, groupId: GROUP } }],
    ['실사팀 팀 좁힘', { scope: TEAM_A, query: { ...BASE, teamId: TEAM_B } }],
    ['미분류', { scope: TEAM_A, query: { ...BASE, teamId: TEAM_B, ungrouped: true } }],
  ])('%s 는 다른 자리다', (_name, there) => {
    expect(isSameListView(here, there)).toBe(false);
  });
});

describe('placeholderIsOtherView', () => {
  function cacheWith(scope: string, query: typeof BASE, data: object) {
    const client = new QueryClient();
    client.setQueryData(surveyKeys.page(scope, query), data);
    return client;
  }

  it('보이는 이전 결과가 다른 그룹의 것이면 참', () => {
    const prev = { items: [] };
    const client = cacheWith(TEAM_A, BASE, prev);
    expect(placeholderIsOtherView(client, prev, { scope: TEAM_A, query: { ...BASE, groupId: GROUP } })).toBe(true);
  });

  it('같은 자리에서 검색만 바꿨으면 거짓', () => {
    const prev = { items: [] };
    const client = cacheWith(TEAM_A, BASE, prev);
    const searched = { ...BASE, q: '브랜드' };
    expect(placeholderIsOtherView(client, prev, { scope: TEAM_A, query: searched })).toBe(false);
  });

  it('출처를 캐시에서 못 찾으면 같은 자리로 본다(흐림이 기본)', () => {
    const client = cacheWith(TEAM_A, BASE, { items: [] });
    expect(placeholderIsOtherView(client, { items: [] }, { scope: TEAM_B, query: BASE })).toBe(false);
    expect(placeholderIsOtherView(client, undefined, { scope: TEAM_B, query: BASE })).toBe(false);
  });
});
