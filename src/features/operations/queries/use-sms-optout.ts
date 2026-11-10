'use client';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { client, orpc } from '@/shared/lib/rpc';

// 관리자 「문자 수신거부」 화면의 서버 상태. 찾는 번호는 쿼리 키(메모리)에만 있다 — 주소 · 저장소에
// 싣지 않는다.

export const smsOptoutKeys = {
  all: ['sms-optout'] as const,
  list: (page: number, search: string) => [...smsOptoutKeys.all, 'list', page, search] as const,
};

/** 수신거부 번호 목록 한 쪽. `search` 가 비면 전체 목록이다. */
export function useSmsOptoutList(page: number, search: string) {
  return useQuery({
    queryKey: smsOptoutKeys.list(page, search),
    queryFn: () => orpc.sms.optout.list.call(search ? { page, search } : { page }),
    // 쪽 · 찾는 값을 바꾸는 동안 앞 결과를 그대로 둔다(표가 깜빡이지 않게). 늦게 온 앞 요청의
    // 응답은 키가 달라 화면에 닿지 않는다.
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  });
}

/** 수신거부 엑셀 들여오기 — 끝나면 목록을 다시 읽는다. */
export function useImportSmsOptout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => client.sms.optout.import({ file }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: smsOptoutKeys.all }),
  });
}

/** 목록에서 지우기(해제) — 끝나면 목록을 다시 읽는다. */
export function useRemoveSmsOptout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => client.sms.optout.remove({ id }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: smsOptoutKeys.all }),
  });
}
