/**
 * 설문 목록이 스스로 회복하는 자리 (staging 성능 11/30 · Codex 리뷰).
 *
 * 목록 안 이동이 서버 화면 이동에서 얕은 주소 변경으로 바뀌면서, 서버 화면이 덤으로 해 주던 일 셋을 목록이 직접 진다.
 *  ① 세션을 잃었으면 지금 주소를 실어 로그인으로 보낸다(종전에는 페이지 관문이 했다).
 *  ② 일시 장애 뒤에는 「다시 시도」로 같은 조건을 다시 읽는다(같은 링크를 다시 눌러도 키가 같아 읽지 않는다).
 *  ③ 카드가 내 태그 목록에 없는 태그를 받으면 그 목록을 다시 읽는다(팀 전환의 전체 재조회가 우연히 덮던 일).
 */
import { ORPCError } from '@orpc/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  SurveyListPageItem,
  SurveyListPageResult,
} from '@/shared/contracts/survey-builder-io';
import { personalTagColorValues } from '@/shared/contracts/workspace';
import { WorkScopeContext } from '@/shared/lib/work-scope-context';

import { SurveyListView } from './survey-list-view';

const TEAM = '22222222-2222-4222-8222-222222222222';
const SURVEY = '33333333-3333-4333-8333-333333333333';
const NEW_TAG = '44444444-4444-4444-8444-444444444444';

let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/surveys',
  useSearchParams: () => searchParams,
}));

const listPageCall = vi.fn();
const mineCall = vi.fn();
vi.mock('@/shared/lib/rpc', () => ({
  client: {},
  orpc: {
    surveyBuilder: { read: { listPage: { call: (...a: unknown[]) => listPageCall(...a) } } },
    workspace: {
      surveyGroups: { list: { call: async () => [] } },
      personalMarks: { mine: { call: (...a: unknown[]) => mineCall(...a) } },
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

function renderList(params: Record<string, string> = {}) {
  searchParams = new URLSearchParams(params);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <WorkScopeContext.Provider
        value={{
          scope: { kind: 'team', teamId: TEAM },
          teams: [{ id: TEAM, name: '연구3본부 5팀', kind: 'standard' }],
          canSeeSystemScope: false,
          isSuperadmin: false,
          currentUserId: 'u-1',
          leaderTeamIds: [],
          setScope: vi.fn(),
        }}
      >
        <SurveyListView />
      </WorkScopeContext.Provider>
    </QueryClientProvider>,
  );
}

const originalLocation = window.location;
const assign = vi.fn();

beforeEach(() => {
  listPageCall.mockReset();
  mineCall.mockReset();
  mineCall.mockResolvedValue({ tags: [] });
  assign.mockReset();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, pathname: '/surveys', search: '?sort=title', assign },
  });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
});

describe('설문 목록의 회복', () => {
  it('세션을 잃었으면 지금 목록 주소를 실어 로그인으로 보낸다', async () => {
    listPageCall.mockRejectedValue(new ORPCError('UNAUTHORIZED', { message: '인증이 필요합니다.' }));
    renderList({ sort: 'title' });

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent('/surveys?sort=title')}`),
    );
    // 갇힌 화면 문구를 그리지 않는다 — 곧 로그인으로 간다.
    expect(screen.queryByText(/설문 목록을 불러올 수 없습니다/)).toBeNull();
  });

  it('일시 장애 뒤에는 「다시 시도」로 같은 조건을 다시 읽는다', async () => {
    const user = userEvent.setup();
    listPageCall.mockRejectedValueOnce(new Error('connection lost'));
    listPageCall.mockResolvedValue(page([card()]));
    renderList();

    await user.click(await screen.findByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('브랜드 인지도 조사')).toBeInTheDocument();
    expect(listPageCall).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it('카드가 내 태그 목록에 없는 태그를 받으면 그 목록을 다시 읽어 이름을 찾는다', async () => {
    listPageCall.mockResolvedValue(page([card({ myTagIds: [NEW_TAG] })]));
    // 이 탭의 목록에는 아직 없다 — 다른 탭에서 방금 만들어 붙인 태그다.
    mineCall.mockResolvedValueOnce({ tags: [] });
    mineCall.mockResolvedValue({
      tags: [{ id: NEW_TAG, name: '2026', color: personalTagColorValues[0], linkCount: 1 }],
    });
    renderList();

    expect(await screen.findByRole('button', { name: '2026 태그로 거르기' })).toBeInTheDocument();
    expect(mineCall).toHaveBeenCalledTimes(2);
  });

  it('다시 읽어도 없는 태그(그 사이 지움)로는 되풀이하지 않는다', async () => {
    listPageCall.mockResolvedValue(page([card({ myTagIds: [NEW_TAG] })]));
    renderList();

    expect(await screen.findByText('브랜드 인지도 조사')).toBeInTheDocument();
    await waitFor(() => expect(mineCall).toHaveBeenCalledTimes(2));
    // 한 번 더 그려져도 같은 모르는 묶음이면 더 부르지 않는다.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mineCall).toHaveBeenCalledTimes(2);
  });
});
