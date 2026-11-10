'use client';

import { useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { RefreshCw } from 'lucide-react';

import { Button } from '@/components/ui/button';

/** 결과를 기다리는 회차의 「새로 고침」 — 서버 데이터를 다시 읽는다. */
export function SmsCampaignRefreshButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={isPending}
      onClick={() => startTransition(() => router.refresh())}
    >
      <RefreshCw className={`mr-1.5 h-4 w-4 ${isPending ? 'animate-spin' : ''}`} aria-hidden />
      {isPending ? '읽는 중…' : '새로 고침'}
    </Button>
  );
}
