'use client';

import { useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { formatLocalDate } from '@/lib/date-formatters';
import { getErrorMessage } from '@/lib/get-error-message';
import { formatSenderNumber, senderExpiryDaysLeft } from '@/lib/sms/sender-number';
import type { SmsSenderNumberView } from '@/shared/contracts/sms-io';

import { PRIMARY_BUTTON } from '../field-styles';
import { useSetDefaultSmsSender, useSmsSendersOverview } from './queries/use-sms-senders';
import { SenderNumberField } from './sender-number-field';

/**
 * 솔라피에서의 상태를 글자로 — 색만으로 말하지 않는다. 쓸 수 없으면 빨강, 30일 안에 만료되면 노랑,
 * 쓸 수 있으면 초록 「솔라피 등록」. 상태를 모르면(연결 전 · 조회 실패) 아무것도 붙이지 않는다.
 * 팀 카드의 「발신」 줄도 이 표시를 쓴다.
 */
export function SenderStatusBadge({ sender, now }: { sender: SmsSenderNumberView; now: Date }) {
  if (sender.status === 'inactive') {
    return <span className="shrink-0 text-[12px] font-semibold text-[#B91C1C]">솔라피에서 만료</span>;
  }
  if (sender.status !== 'active') return null;
  const daysLeft = senderExpiryDaysLeft(sender.expiresAt ? new Date(sender.expiresAt) : null, now);
  if (daysLeft !== null) {
    return <span className="shrink-0 text-[12px] font-semibold text-[#B45309]">만료 {daysLeft}일 전</span>;
  }
  return (
    <span className="shrink-0 rounded-full bg-[#DCFCE7] px-2 py-px text-[11.5px] font-semibold text-[#166534]">
      솔라피 등록
    </span>
  );
}

/**
 * 팀 관리 「메가리서치」 카드 안의 대표 발신번호 줄 (시안 `pencil/팀별발신번호_와이어플로우.pen` ①).
 * 팀 번호가 없거나 쓸 수 없을 때 나가는 번호라 회사 단위 카드에 둔다. 「수정」이 입력칸 하나짜리 창을 연다.
 */
export function DefaultSenderRow({ now: nowProp }: { now?: Date } = {}) {
  const { data, isLoading, isError, refetch } = useSmsSendersOverview();
  const [editing, setEditing] = useState(false);
  const now = nowProp ?? new Date();
  const sender = data?.defaultSender ?? null;

  // 현황을 못 받은 것은 「등록되지 않음」이 아니다 — 그렇게 보이면 빈 칸으로 등록해 지금 번호를 덮게 된다.
  // 다시 읽기만 실패해 캐시에 옛 값이 남은 경우도 같다 — 옛 번호를 지금 번호처럼 보이고 고치게 하지 않는다.
  if (isError || (!data && !isLoading)) {
    return (
      <div
        role="alert"
        className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#FECACA] bg-white px-3 py-[9px]"
      >
        <span className="text-[12.5px] font-semibold text-[#374151]">대표 발신번호</span>
        <span className="text-[12.5px] text-[#B91C1C]">발신번호 현황을 불러오지 못했습니다</span>
        <button
          type="button"
          onClick={() => void refetch()}
          className="ml-auto rounded-lg border border-[#E5E5EA] bg-white px-3 py-[5px] text-[12.5px] font-semibold text-[#1C1C1E] hover:bg-[#F5F5F7]"
        >
          다시 불러오기
        </button>
      </div>
    );
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-[#C7D2FE] bg-white px-3 py-[9px]">
      <span className="text-[12.5px] font-semibold text-[#374151]">대표 발신번호</span>
      {isLoading ? (
        <span className="text-[12.5px] text-[#9CA3AF]">불러오는 중…</span>
      ) : sender ? (
        <>
          <span className="text-[14px] font-bold tabular-nums text-[#1C1C1E]">
            {formatSenderNumber(sender.number)}
          </span>
          <SenderStatusBadge sender={sender} now={now} />
          {sender.expiresAt && (
            <span className="text-[12px] text-[#6E6E73]">{formatLocalDate(sender.expiresAt)} 만료</span>
          )}
        </>
      ) : (
        <span className="text-[12.5px] font-semibold text-[#B91C1C]">
          등록되지 않았습니다 — 팀 번호가 없는 설문은 문자를 보낼 수 없습니다
        </span>
      )}
      <span className="ml-auto hidden text-[11.5px] text-[#9CA3AF] md:inline">
        팀 번호가 없거나 쓸 수 없을 때 이 번호로 나갑니다
      </span>
      <button
        type="button"
        onClick={() => setEditing(true)}
        disabled={isLoading}
        className="rounded-lg border border-[#E5E5EA] bg-white px-3 py-[5px] text-[12.5px] font-semibold text-[#1C1C1E] hover:bg-[#F5F5F7] disabled:opacity-50"
      >
        {sender ? '수정' : '등록'}
      </button>
      {editing && (
        <DefaultSenderDialog
          currentNumber={sender ? formatSenderNumber(sender.number) : ''}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}

function DefaultSenderDialog({ currentNumber, onClose }: { currentNumber: string; onClose: () => void }) {
  const [number, setNumber] = useState(currentNumber);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const save = useSetDefaultSmsSender();

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await save.mutateAsync({ number });
      onClose();
    } catch (err) {
      // 솔라피 대조 결과(미등록 · 만료 · 조회 실패 · 모양)는 서버 문구 그대로 — 칸으로 초점을 돌려 함께 읽힌다.
      setError(getErrorMessage(err, '대표 발신번호를 저장하지 못했습니다.'));
      inputRef.current?.focus();
    }
  }

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-[440px] gap-0 rounded-2xl p-7">
        <DialogTitle className="text-[16.5px] font-semibold text-[#1C1C1E]">대표 발신번호</DialogTitle>
        <DialogDescription className="mt-1.5 text-[12.5px] leading-relaxed text-[#6E6E73]">
          팀에 발신번호가 없거나 팀 번호를 쓸 수 없을 때 이 번호로 나갑니다.
        </DialogDescription>
        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-[18px]">
          <SenderNumberField
            label="번호"
            value={number}
            onChange={setNumber}
            placeholder="02-0000-0000"
            hint="솔라피에 등록된 번호만 저장됩니다. 비울 수 없습니다."
            error={error}
            inputRef={inputRef}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              className="h-[38px] rounded-[9px] px-4 text-[13px] text-[#6E6E73]"
            >
              취소
            </Button>
            <Button type="submit" disabled={save.isPending} className={PRIMARY_BUTTON}>
              저장
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
