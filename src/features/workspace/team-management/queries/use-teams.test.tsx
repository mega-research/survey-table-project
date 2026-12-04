/**
 * 팀 생성·이름 변경 뒤 셸의 팀 목록 갱신 (staging 성능 11/30 · Codex 리뷰).
 *
 * 스위처의 팀 목록은 레이아웃이 RSC props 로 내려준다 — 쿼리 무효화만으로는 바뀌지 않는다. 범위 전환의 refresh 를
 * 걷은 뒤로는 이 두 mutation 이 스스로 서버 화면을 다시 받아야 새 팀을 고를 수 있고 새 이름이 보인다.
 */
import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { refresh, createTeam, renameTeam } = vi.hoisted(() => ({
  refresh: vi.fn(),
  createTeam: vi.fn(),
  renameTeam: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/shared/lib/rpc', () => ({
  client: { workspace: { teams: { create: createTeam, rename: renameTeam } } },
  orpc: {},
}));

import { useCreateTeam, useRenameTeam } from './use-teams';

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('팀 생성·이름 변경', () => {
  it('팀을 만들면 서버 화면을 다시 받는다 — 스위처에서 바로 고를 수 있게', async () => {
    createTeam.mockResolvedValue({ id: 'team-new' });
    const { result } = renderHook(() => useCreateTeam(), { wrapper });

    await act(() => result.current.mutateAsync({ name: '연구4본부 1팀' } as never));

    expect(createTeam).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('이름을 바꾸면 서버 화면을 다시 받는다 — 스위처가 옛 이름으로 남지 않게', async () => {
    renameTeam.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useRenameTeam(), { wrapper });

    await act(() => result.current.mutateAsync({ teamId: 'team-1', name: '새 이름' } as never));

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('실패하면 새로 받지 않는다', async () => {
    createTeam.mockRejectedValue(new Error('이미 있는 이름'));
    const { result } = renderHook(() => useCreateTeam(), { wrapper });

    await act(async () => {
      await expect(result.current.mutateAsync({ name: '중복' } as never)).rejects.toThrow();
    });

    expect(refresh).not.toHaveBeenCalled();
  });
});
