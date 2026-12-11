'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { SetDefaultSmsSenderInput, SetTeamSmsSenderInput } from '@/shared/contracts/sms-io';
import { client, orpc } from '@/shared/lib/rpc';

export const smsSenderKeys = {
  all: ['sms-senders'] as const,
  overview: () => [...smsSenderKeys.all, 'overview'] as const,
};

/**
 * 문자 발신번호 현황 — 대표 발신번호 · 팀 발신번호 · 솔라피 상태(슈퍼어드민 전용 표면).
 * 팀 관리 화면과 팀 설정 창이 같은 캐시를 본다. 솔라피를 한 번 묻는 조회라 창을 다시 열 때마다 묻지 않는다.
 */
export function useSmsSendersOverview(enabled = true) {
  return useQuery({
    queryKey: smsSenderKeys.overview(),
    queryFn: () => orpc.sms.senders.overview.call(),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
}

export function useSetDefaultSmsSender() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetDefaultSmsSenderInput) => client.sms.senders.setDefault(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: smsSenderKeys.all }),
  });
}

export function useSetTeamSmsSender() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetTeamSmsSenderInput) => client.sms.senders.setTeam(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: smsSenderKeys.all }),
  });
}
