'use client';

import { type ReactNode, useState, useTransition } from 'react';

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
import type { CycleSummary } from '@/shared/contracts/mail-io';
import { client } from '@/shared/lib/rpc';

import { formatInt, formatKrw } from './_format';

interface Props {
  cycle: CycleSummary;
  /** 끝난 지 24시간이 안 됐다 — 확정을 막지 않고 하루 뒤를 권한다 */
  confirmEarly: boolean;
}

export const CONFIRM_EARLY_HINT = '발송 결과가 늦게 들어올 수 있어 하루 뒤 확정을 권합니다';

/**
 * 주기 머리의 정산 확정 · 확정 취소 (PRD §6 확정, 결정 8·14 · C·D).
 *
 * 금액·가능 여부는 서버가 정한다(`canConfirm` · `settlement.isLatestConfirmed`) — 화면은 그것을 그리기만 한다.
 * 확정·취소 뒤 이 자리는 버튼이 바뀌어도 그대로 남아 성공 문구가 보인다.
 */
export function SettlementActions({ cycle, confirmEarly }: Props) {
  const [message, setMessage] = useAutoFadeMessage(3000);
  const cancellableId = cycle.settlement?.isLatestConfirmed === true ? cycle.settlement.id : null;
  const canCancel = cancellableId !== null;

  if (!cycle.canConfirm && !canCancel && !message) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {cycle.canConfirm && (
        <>
          {confirmEarly && <span className="text-xs text-amber-700">{CONFIRM_EARLY_HINT}</span>}
          <ConfirmDialog cycle={cycle} confirmEarly={confirmEarly} onDone={setMessage} />
        </>
      )}
      {cancellableId !== null && (
        <CancelSettlementDialog
          title={`정산 확정 취소 — ${cycle.startLabel} ~ ${cycle.endLabel}`}
          description="취소하면 이 주기는 지금 설정(설문의 팀 · 몫 · 발송 기록)으로 다시 계산됩니다. 확정 기록은 지워지지 않고 취소 기록과 함께 남습니다."
          cancel={() => client.mail.billing.settlements.cancel({ settlementId: cancellableId })}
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

function ConfirmDialog({
  cycle,
  confirmEarly,
  onDone,
}: Props & { onDone: (message: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { unassigned } = cycle;
  const unassignedSurveySent = unassigned.surveys.reduce((sum, s) => sum + s.count, 0);

  const handleConfirm = () => {
    setError(null);
    startTransition(async () => {
      try {
        // 결정 C — 화면이 보던 정산 지문(팀별 부담액까지)을 함께 보낸다. 그사이 바뀌었으면 서버가 거부한다.
        await client.mail.billing.settlements.confirm({
          cycleKey: cycle.cycleKey,
          expectedFingerprint: cycle.settlementFingerprint,
        });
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
          <DialogTitle>
            정산 확정 — {cycle.startLabel} ~ {cycle.endLabel}
          </DialogTitle>
          <DialogDescription>
            확정하면 이 주기의 팀별·설문별 숫자와 요금제 값이 고정됩니다. 이후 설문의 팀을 바꾸거나 설문을 지우거나
            늦은 발송 결과가 들어와도 바뀌지 않습니다. 가장 최근에 확정한 주기는 취소할 수 있습니다.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 rounded-lg border border-gray-100 bg-gray-50/60 px-4 py-3 tabular-nums">
            <dt className="text-gray-500">총 통수</dt>
            <dd className="text-right text-gray-900">
              {formatInt(cycle.totalBillable)}통{' '}
              <span className="text-gray-500">/ 포함 {formatInt(cycle.includedEmails)}</span>
            </dd>
            <dt className="text-gray-500">초과</dt>
            <dd className="text-right text-gray-900">
              {cycle.overageCount > 0
                ? `${formatInt(cycle.overageCount)}통(${formatInt(cycle.overageBundles)}묶음)`
                : '없음'}
            </dd>
            <dt className="text-gray-500">초과 비용</dt>
            <dd className="text-right text-gray-900">{formatKrw(cycle.overageCostKrw)}</dd>
            <dt className="text-gray-500">기본료</dt>
            <dd className="text-right text-gray-900">{formatKrw(cycle.monthlyFeeKrw)}</dd>
            <dt className="font-medium text-gray-900">기간 합계</dt>
            <dd className="text-right font-semibold text-blue-700">{formatKrw(cycle.totalCostKrw)}</dd>
          </dl>

          {cycle.teams.length > 0 && (
            <table className="w-full text-sm">
              <caption className="pb-1.5 text-left text-xs font-medium text-gray-500">팀별 부담 금액</caption>
              <tbody>
                {cycle.teams.map((t) => (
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

          {(unassigned.surveys.length > 0 || cycle.commonOverageCostKrw > 0 || confirmEarly) && (
            <ul className="space-y-1.5">
              {unassigned.surveys.length > 0 && (
                <ConfirmWarning>
                  팀이 지정되지 않은 설문 {formatInt(unassigned.surveys.length)}개의 발송{' '}
                  {formatInt(unassignedSurveySent)}통은 어느 팀에도 청구되지 않은 채 고정됩니다.
                </ConfirmWarning>
              )}
              {cycle.commonOverageCostKrw > 0 && (
                <ConfirmWarning>
                  미배정 발송이 초과를 만들었습니다 — 초과 비용 {formatKrw(cycle.commonOverageCostKrw)}이 공통비로
                  고정됩니다. 설문의 팀을 지정하면 다시 계산됩니다.
                </ConfirmWarning>
              )}
              {confirmEarly && <ConfirmWarning>{CONFIRM_EARLY_HINT}.</ConfirmWarning>}
            </ul>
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

function ConfirmWarning({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-amber-900">
      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <span>{children}</span>
    </li>
  );
}

/**
 * 정산 확정 취소 확인 창 — 메일 주기 · 문자 달이 같이 쓴다(부르는 RPC 와 문구만 다르다). 성공하면 닫고 화면을 새로 그린다.
 */
export function CancelSettlementDialog({
  title,
  description,
  cancel,
  onDone,
}: {
  title: string;
  description: string;
  cancel: () => Promise<unknown>;
  onDone: (message: string) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const handleCancel = () => {
    setError(null);
    startTransition(async () => {
      try {
        await cancel();
      } catch (e) {
        setError(getErrorMessage(e, '확정 취소에 실패했습니다.'));
        return;
      }
      setOpen(false);
      onDone('정산 확정을 취소했습니다.');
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
      <DialogTrigger render={<Button size="sm" variant="outline" />}>확정 취소</DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <DialogFooter>
          {/* 되돌리는 동작의 확인 창 — 안전한 쪽(닫기)에 처음 포커스를 둔다 */}
          <Button type="button" variant="outline" size="sm" autoFocus onClick={() => handleOpenChange(false)} disabled={pending}>
            닫기
          </Button>
          <Button type="button" variant="destructive" size="sm" onClick={handleCancel} disabled={pending}>
            {pending ? '취소 중…' : '확정 취소'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
