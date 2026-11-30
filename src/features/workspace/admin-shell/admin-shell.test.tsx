/**
 * 팀 전환의 캐시 격리 (역할 모델 v2 티켓 08, 검증은 티켓 15).
 *
 * 목록 쿼리 키에 범위가 들어가는 것만으로는 격리가 끝나지 않는다 — 같은 범위로 되돌아오면
 * **그 범위의 옛 캐시**가 그대로 붙고, 그 사이 다른 범위에서 벌어진 복제·삭제가 반영되지
 * 않은 화면이 뜬다. 그래서 셸이 전환마다 전체를 stale 로 접는다.
 *
 * 두 동작(쿠키·캐시)이 한 자리에 있는 것이 요점이라 함께 고정한다. 하나만 빠져도 증상이
 * "가끔 옛 팀 목록이 보인다" 라 사람 눈에는 안 잡힌다.
 *
 * **전환은 조회를 늘리지 않는다**(staging 11/30) — 접기만 하고 지금 활성인 쿼리(곧 사라질 옛 범위의 것)를
 * 다시 부르지 않으며, 서버 화면 새로 그리기(router.refresh)도 하지 않는다. 둘 다 버릴 조회를 한 벌 더 했다.
 */
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SYSTEM_SCOPE } from '@/shared/contracts/workspace';
import { useWorkScope } from '@/shared/lib/work-scope-context';

import { AdminShell } from './admin-shell';

const refresh = vi.fn();
const writeWorkScopeCookie = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/surveys',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/shared/lib/work-scope-cookie', () => ({
  writeWorkScopeCookie: (...args: unknown[]) => writeWorkScopeCookie(...args),
  readWorkScopeCookie: () => null,
}));

// 사이드바는 그룹 트리·프로필까지 끌고 온다 — 이 테스트의 관심은 범위 전환 하나뿐이라
// 스위처만 남기고 나머지는 걷어낸다.
vi.mock('./sidebar', () => ({
  Sidebar: () => <div data-testid="sidebar" />,
}));

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';

/** 전환 순간 화면에 붙어 있는(활성) 쿼리의 대역 — 다시 불리는지 센다. */
const probeQueryFn = vi.fn(async () => 'v');
const PROBE_KEY = ['probe', 'mounted-during-switch'] as const;

/** 컨텍스트 소비자 대역 — 실제 스위처와 같은 API(setScope)를 부른다. */
function ScopeProbe() {
  const { scope, setScope } = useWorkScope();
  const { data } = useQuery({ queryKey: PROBE_KEY, queryFn: probeQueryFn, staleTime: Infinity });
  return (
    <div>
      <span data-testid="scope">{scope.kind === 'team' ? scope.teamId : scope.kind}</span>
      <span data-testid="probe">{data ?? ''}</span>
      <button onClick={() => setScope(TEAM_B)}>B팀으로</button>
      <button onClick={() => setScope(SYSTEM_SCOPE)}>메가리서치로</button>
    </div>
  );
}

function renderShell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <AdminShell
        user={{ id: 'u-1', name: '박팀장', isSuperadmin: true, image: null }}
        memberships={[{ teamId: TEAM_A, teamName: '연구1본부 - 1팀', role: 'leader' }]}
        teams={[
          { id: TEAM_A, name: '연구1본부 - 1팀', kind: 'standard' },
          { id: TEAM_B, name: '연구2본부 - 2팀', kind: 'standard' },
        ]}
        initialScope={{ kind: 'team', teamId: TEAM_A }}
      >
        <ScopeProbe />
      </AdminShell>
    </QueryClientProvider>,
  );
  return { invalidateQueries, queryClient };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AdminShell 범위 전환', () => {
  it('팀을 바꾸면 쿠키를 쓰고 캐시 전부를 stale 로 접는다 — 지금 붙어 있는 쿼리를 다시 부르지는 않는다', async () => {
    const user = userEvent.setup();
    const { invalidateQueries, queryClient } = renderShell();

    expect(screen.getByTestId('scope')).toHaveTextContent(TEAM_A);
    expect(await screen.findByText('v')).toBeInTheDocument();
    expect(probeQueryFn).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'B팀으로' }));

    expect(screen.getByTestId('scope')).toHaveTextContent(TEAM_B);
    expect(writeWorkScopeCookie).toHaveBeenCalledWith(TEAM_B);
    // 키를 지목하지 않는 무효화 = 전부. 특정 키를 지목하면 feature 간 키 리터럴이 복제된다.
    expect(invalidateQueries).toHaveBeenCalledWith({ refetchType: 'none' });
    // 접혔다 — 같은 범위로 되돌아와 다시 붙으면 옛 캐시를 믿지 않고 새로 읽는다.
    expect(queryClient.getQueryState(PROBE_KEY)?.isInvalidated).toBe(true);
    // 다만 전환 순간에 다시 부르지 않는다 — 활성 쿼리는 곧 키가 바뀔 옛 범위의 것이다.
    expect(probeQueryFn).toHaveBeenCalledTimes(1);
    // 서버 화면도 다시 그리지 않는다 — 목록은 범위가 든 키로 스스로 다시 읽는다.
    expect(refresh).not.toHaveBeenCalled();
  });

  it('시스템 전체 보기로의 전환도 같은 경로를 지난다', async () => {
    const user = userEvent.setup();
    const { invalidateQueries, queryClient } = renderShell();
    expect(await screen.findByText('v')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '메가리서치로' }));

    expect(screen.getByTestId('scope')).toHaveTextContent('system');
    expect(writeWorkScopeCookie).toHaveBeenCalledWith(SYSTEM_SCOPE);
    expect(invalidateQueries).toHaveBeenCalledWith({ refetchType: 'none' });
    expect(queryClient.getQueryState(PROBE_KEY)?.isInvalidated).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });
});
