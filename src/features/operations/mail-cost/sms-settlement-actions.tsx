'use client';

import { useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { AlertTriangle } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useAutoFadeMessage } from '@/features/operations/hooks/use-auto-fade-message';
import { getErrorMessage } from '@/lib/get-error-message';
import type { SmsMonthSummary } from '@/shared/contracts/sms-io';
import { client } from '@/shared/lib/rpc';

import { formatInt, formatKrw } from './_format';
import { CancelSettlementDialog } from './settlement-actions';

interface Props {
  summary: SmsMonthSummary;
  /** 화면 제목과 같은 달 이름(「2026년 10월」) */
  monthTitle: string;
}

/**
 * 문자 달 카드 머리의 정산 확정 · 확정 취소 (PRD §5 · §10, 시안 장면 ⑦). 메일 `SettlementActions` 와 같은 결이다.
 *
 * 가능 여부는 서버가 정한다(`canConfirm` · `settlement.isLatestConfirmed`) — 화면은 그리기만 한다. 확정은 화면이 본
 * 숫자를 보내지 않는다: 서버가 트랜잭션 안에서 다시 세고, 그사이 잠정 묶음이 생기면 거부 문구가 창에 뜬다.
 * 확정 · 취소 뒤 버튼이 바뀌어도 이 자리는 남아 성공 문구가 보인다.
 */
export function SmsSettlementActions({ summary, monthTitle }: Props) {
  const [message, setMessage] = useAutoFadeMessage(3000);
  const cancellableId = summary.settlement?.isLatestConfirmed === true ? summary.settlement.id : null;

  if (!summary.canConfirm && cancellableId === null && !message) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {summary.canConfirm && <ConfirmDialog summary={summary} monthTitle={monthTitle} onDone={setMessage} />}
      {cancellableId !== null && (
        <CancelSettlementDialog
          title={`정산 확정 취소 — ${monthTitle}`}
          description="취소하면 이 달은 지금 설정(설문의 팀 · 발송 기록 · 과금)으로 다시 계산됩니다. 확정 기록은 지워지지 않고 취소 기록과 함께 남습니다."
          cancel={() => client.sms.billing.cancel({ settlementId: cancellableId })}
          onDone={setMessage}
        />
      )}
      {message && (
        <span role="status" className="text-xs text-emerald-700">
          {message}
        </span>
      )}
    </div>
  );
}

function ConfirmDialog({ summary, monthTitle, onDone }: Props & { onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { total, unassigned } = summary;
  const teams = summary.teams.filter((t) => t.sent > 0 || t.costKrw > 0);

  const handleConfirm = () => {
    setError(null);
    startTransition(async () => {
      try {
        await client.sms.billing.confirm({ month: summary.monthKey });
      } catch (e) {
        setError(getErrorMessage(e, '정산 확정에 실패했습니다.'));
        return;
      }
      setOpen(false);
      onDone('정산을 확정했습니다.');
      router.refresh();
    });
  };

  const handleOpenChange = (next: boolean) => {
    if (pending) return;
    setOpen(next);
    if (!next) setError(null);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button size="sm" />}>정산 확정</DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>정산 확정 — {monthTitle}</DialogTitle>
          <DialogDescription>
            확정하면 이 달의 팀별 · 설문별 숫자가 고정됩니다. 이후 설문의 팀을 바꾸거나 설문을 지우거나 늦은 발송
            결과가 들어와도 바뀌지 않습니다. 가장 최근에 확정한 달은 취소할 수 있습니다.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 rounded-lg border border-gray-100 bg-gray-50/60 px-4 py-3 tabular-nums">
            <dt className="text-gray-500">기간</dt>
            <dd className="text-right text-gray-900">
              {summary.startLabel} ~ {summary.endLabel}
            </dd>
            <dt className="text-gray-500">보낸 통수</dt>
            <dd className="text-right text-gray-900">{formatInt(total.sent)}통</dd>
            <dt className="font-medium text-gray-900">실제 비용</dt>
            <dd className="text-right font-semibold text-blue-700">{formatKrw(total.costKrw)}</dd>
          </dl>

          {teams.length > 0 && (
            <table className="w-full text-sm">
              <caption className="pb-1.5 text-left text-xs font-medium text-gray-500">팀별 비용</caption>
              <tbody>
                {teams.map((t) => (
                  <tr key={t.teamId} className="border-b border-gray-50 last:border-b-0">
                    <th scope="row" className="py-1.5 text-left font-normal text-gray-700">
                      {t.name}
                    </th>
                    <td className="py-1.5 text-right text-gray-500 tabular-nums">{formatInt(t.sent)}통</td>
                    <td className="py-1.5 pl-4 text-right text-gray-900 tabular-nums">{formatKrw(t.costKrw)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {unassigned.surveys.length > 0 && (
            <p className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                팀이 정해지지 않은 설문 {formatInt(unassigned.surveys.length)}개의 발송 {formatInt(unassigned.sent)}통(
                {formatKrw(unassigned.costKrw)})은 어느 팀에도 들지 않은 채 미배정으로 고정됩니다.
              </span>
            </p>
          )}

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => handleOpenChange(false)} disabled={pending}>
            닫기
          </Button>
          <Button type="button" size="sm" onClick={handleConfirm} disabled={pending}>
            {pending ? '확정 중…' : '확정'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
