'use client';

import { useRef, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useResendSmsCampaign } from '@/features/operations/queries/use-sms-campaigns';
import { getErrorMessage } from '@/lib/get-error-message';
import { internalOperationsPaths } from '@/utils/operations-paths';

interface Props {
  surveyId: string;
  campaignId: string;
  /** 접수 실패한 회차의 대상 수 — 확인 창에 보인다 */
  recipientCount: number;
}

/**
 * 접수 실패한 회차의 「같은 대상으로 다시 보내기」 — 같은 대상 · 같은 글자로 새 문자 회차를 만든다.
 *
 * 새 회차는 마법사의 만들기와 같은 판정을 다시 탄다(야간 · 한도 · 잔액 — 막히면 그 문구가 그대로
 * 보인다). 확인 창을 열 때 요청 식별자를 정해, 창이 열려 있는 동안 몇 번을 눌러도 · 응답이 끊겨
 * 다시 눌러도 새 회차는 하나만 생긴다.
 */
export function SmsCampaignResendButton({ surveyId, campaignId, recipientCount }: Props) {
  const router = useRouter();
  const resend = useResendSmsCampaign();
  const [isPending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const requestIdRef = useRef<string | null>(null);

  function openConfirm() {
    requestIdRef.current = crypto.randomUUID();
    setOpen(true);
  }

  function submit() {
    const requestId = requestIdRef.current;
    if (!requestId) return;
    startTransition(async () => {
      try {
        const result = await resend.mutateAsync({ surveyId, campaignId, requestId });
        if (result.excludedCount > 0) {
          toast.message(
            `보낼 수 없는 ${result.excludedCount.toLocaleString('ko-KR')}명은 빠졌습니다. ${result.recipientCount.toLocaleString('ko-KR')}명에게 보냅니다.`,
          );
        }
        router.push(internalOperationsPaths(surveyId).smsCampaign(result.campaignId));
      } catch (err) {
        // 창과 요청 식별자를 그대로 둔다 — 다시 누르면 같은 요청으로 이어진다.
        toast.error(getErrorMessage(err, '다시 보내지 못했습니다.'));
      }
    });
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={openConfirm} disabled={isPending}>
        같은 대상으로 다시 보내기
      </Button>
      <Dialog open={open} onOpenChange={(next) => (isPending ? undefined : setOpen(next))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>같은 대상으로 다시 보내기</DialogTitle>
            <DialogDescription>
              접수 실패한 이 회차의 대상 {recipientCount.toLocaleString('ko-KR')}명에게 같은 문구로
              새 문자 회차를 만들어 보냅니다. 이 회차는 접수 실패로 남습니다.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-slate-600">
            그사이 수신거부 번호가 됐거나 지워진 대상은 빠집니다. 야간이거나 한도 · 잔액이 모자라면
            보내지 않고 이유를 알립니다.
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={isPending}>
              취소
            </Button>
            <Button onClick={submit} disabled={isPending}>
              {isPending ? '보내는 중…' : '다시 보내기'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
