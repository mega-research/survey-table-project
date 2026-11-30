/**
 * 목록 안에서 보는 자리를 옮길 때의 로딩 (화면 사이 이동 로딩 티켓 05).
 *
 * 다른 팀·그룹으로 옮기는 동안은 카드 자리가 뼈대고, 같은 자리 안 조건 변경은 이전 카드를 흐리게 남긴다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  SurveyListPageItem,
  SurveyListPageResult,
} from '@/shared/contracts/survey-builder-io';
import type { WorkScope } from '@/shared/contracts/workspace';
import { WorkScopeContext } from '@/shared/lib/work-scope-context';

import { SurveyListView } from './survey-list-view';

const TEAM = '22222222-2222-4222-8222-222222222222';
const TEAM_B = '55555555-5555-4555-8555-555555555555';
const SURVEY = '33333333-3333-4333-8333-333333333333';

let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/surveys',
  useSearchParams: () => searchParams,
}));

const listPageCall = vi.fn();
vi.mock('@/shared/lib/rpc', () => ({
  client: {},
  orpc: {
    surveyBuilder: { read: { listPage: { call: (...a: unknown[]) => listPageCall(...a) } } },
    workspace: {
      surveyGroups: { list: { call: async () => [] } },
      personalMarks: { mine: { call: async () => ({ tags: [] }) } },
    },
  },
}));

function card(over: Partial<SurveyListPageItem> = {}): SurveyListPageItem {
  return {
    id: SURVEY,
    title: '브랜드 인지도 조사',
    cardTitle: null,
    description: null,
    slug: null,
    privateToken: null,
    responseCount: 0,
    completedResponseCount: 0,
    fieldworkCompletedCount: 0,
    createdAt: new Date('2026-06-01T00:00:00.000Z'),
    updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    endDate: null,
    isPublic: true,
    status: 'draft',
    lifecycle: 'draft',
    teamId: TEAM,
    teamName: '연구3본부 5팀',
    visibility: 'team',
    assignmentStatus: 'assigned',
    ownerUserId: 'u-1',
    ownerName: '홍길동',
    surveyGroupId: null,
    deletedAt: null,
    isParticipant: false,
    isFullParticipant: false,
    isLedParticipant: false,
    isFavorite: false,
    myTagIds: [],
    groupPath: [],
    ...over,
  };
}

function page(items: SurveyListPageItem[]): SurveyListPageResult {
  return {
    scope: { kind: 'team', teamId: TEAM },
    teams: [],
    canSeeSystemScope: false,
    deletedCount: null,
    items,
    total: items.length,
    page: 1,
    totalPages: 1,
    lifecycleCounts: { all: items.length, draft: items.length, running: 0, closed: 0 },
    favoriteCount: 0,
    whose: 'team',
    teamWideTotal: null,
    owners: [],
    activeTeam: null,
    groupSubtree: false,
  };
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function tree(scope: WorkScope) {
  return (
    <QueryClientProvider client={queryClient}>
      <WorkScopeContext.Provider
        value={{
          scope,
          teams: [
            { id: TEAM, name: '연구3본부 5팀', kind: 'standard' },
            { id: TEAM_B, name: '연구1본부 1팀', kind: 'standard' },
          ],
          canSeeSystemScope: false,
          isSuperadmin: false,
          currentUserId: 'u-1',
          leaderTeamIds: [],
          setScope: vi.fn(),
        }}
      >
        <SurveyListView />
      </WorkScopeContext.Provider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  queryClient.clear();
  listPageCall.mockReset();
  searchParams = new URLSearchParams();
});

async function renderLoaded() {
  // 첫 조회만 답하고 그다음은 오지 않는다 — 이전 결과를 보이는 동안의 화면을 본다.
  listPageCall.mockResolvedValueOnce(page([card()]));
  listPageCall.mockReturnValue(new Promise(() => {}));
  const view = render(tree({ kind: 'team', teamId: TEAM }));
  expect(await screen.findByText('브랜드 인지도 조사')).toBeInTheDocument();
  return view;
}

describe('설문 목록 — 보는 자리 전환 로딩', () => {
  it('다른 팀으로 옮기는 동안은 이전 카드 대신 카드 자리 뼈대, 「불러오는 중」 한 번', async () => {
    const { rerender } = await renderLoaded();

    rerender(tree({ kind: 'team', teamId: TEAM_B }));

    expect(await screen.findByRole('status')).toHaveTextContent('설문을 불러오는 중');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryByText('브랜드 인지도 조사')).toBeNull();
  });

  it('같은 자리에서 검색어만 바꾸면 이전 카드를 흐리게 남긴다 — 뼈대 없음', async () => {
    const { rerender } = await renderLoaded();

    searchParams = new URLSearchParams({ q: '인지도' });
    rerender(tree({ kind: 'team', teamId: TEAM }));

    const card = await screen.findByText('브랜드 인지도 조사');
    expect(card.closest('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
