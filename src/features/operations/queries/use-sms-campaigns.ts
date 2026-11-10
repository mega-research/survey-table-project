'use client';

import { useMutation } from '@tanstack/react-query';

import { client } from '@/shared/lib/rpc';

// 단체 문자 마법사의 명령형 호출 — 호출측이 mutateAsync 로 await 하고 실패 문구 · 이동은 직접 다룬다.

/** 필터 조건에 해당하는 조사 대상 id 전체 조회 (전체 선택용) */
export function useFetchSmsCandidateIds() {
  return useMutation({
    mutationFn: (input: Parameters<typeof client.sms.campaigns.fetchCandidateIds>[0]) =>
      client.sms.campaigns.fetchCandidateIds(input),
  });
}

/** 단체 문자 회차 만들기 (발송 시작) */
export function useCreateSmsCampaign() {
  return useMutation({
    mutationFn: (input: Parameters<typeof client.sms.campaigns.create>[0]) =>
      client.sms.campaigns.create(input),
  });
}

/** 접수 실패한 회차를 같은 대상으로 다시 보내기 (새 회차) */
export function useResendSmsCampaign() {
  return useMutation({
    mutationFn: (input: Parameters<typeof client.sms.campaigns.resend>[0]) =>
      client.sms.campaigns.resend(input),
  });
}

/** 발송 확인 창의 사전 점검 — 보낼 인원과 이유별 제외 건수 (읽기) */
export function usePreflightSmsCampaign() {
  return useMutation({
    mutationFn: (input: Parameters<typeof client.sms.campaigns.preflight>[0]) =>
      client.sms.campaigns.preflight(input),
  });
}
