'use client';

import { Button } from '@/components/ui/button';
import { SMS_SEND_BLOCK_HINT } from '@/lib/sms/send-availability';
import {
  SMS_EXCLUSION_LABEL,
  SMS_EXCLUSION_REASONS,
  totalSmsExclusions,
} from '@/lib/sms/send-exclusion';
import type { PreflightSmsCampaignResult } from '@/shared/contracts/sms-io';

import { SMS_NO_SENDER_HINT, SMS_NO_SENDER_REASON, SmsSenderLine } from '../sms-sender-line';

/** 발송 확인 창의 사전 점검 상태 — 창을 열 때마다 새로 받는다. */
export type SmsPreflightState =
  | { status: 'loading' }
  | { status: 'done'; result: PreflightSmsCampaignResult }
  | { status: 'error'; message: string };

const fmt = (n: number) => n.toLocaleString('ko-KR');

/**
 * 사전 점검이 끝났고, 한 명이라도 보낼 수 있고, 발송 가능 판정(야간 · 한도 · 잔액)이 막지 않았는가 —
 * 발송 버튼이 이것으로 켜진다.
 */
export function canSendAfterPreflight(state: SmsPreflightState | null): boolean {
  return (
    state?.status === 'done' &&
    state.result.sendCount > 0 &&
    state.result.send.kind !== 'blocked' &&
    state.result.sender.kind === 'ok'
  );
}

/**
 * 발송 확인 창의 사전 점검 요약 — 실제로 나갈 인원과, 빠지는 인원을 이유별로. 실제로 나갈 발송이면
 * 예상 비용 · 솔라피 잔액 · 오늘 남은 한도를 같이 보이고, 발송 가능 판정이 막았으면(야간 · 한도 ·
 * 잔액 · 조회 실패) 그 문구를 보인다. 숫자와 문구는 서버가 회차 만들기와 같은 판정으로 낸 것이다.
 * 색만으로 알리지 않고 글자로 적는다.
 */
export function SmsPreflightSummary({
  state,
  onRetry,
}: {
  state: SmsPreflightState;
  onRetry: () => void;
}) {
  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-500">
        보낼 수 있는 대상을 확인하는 중…
      </p>
    );
  }

  if (state.status === 'error') {
    return (
      <div
        role="alert"
        className="flex items-center justify-between gap-3 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800"
      >
        <span>{state.message}</span>
        <Button variant="outline" size="sm" onClick={onRetry}>
          다시 확인
        </Button>
      </div>
    );
  }

  const { result } = state;
  const { send } = result;
  const blockHint = send.blockReason ? SMS_SEND_BLOCK_HINT[send.blockReason] : undefined;
  const excludedTotal = totalSmsExclusions(result.excluded);
  const reasons = SMS_EXCLUSION_REASONS.filter((reason) => result.excluded[reason] > 0);

  return (
    <div className="space-y-2 text-sm text-slate-700">
      {/* 어느 번호로 나가는가 — 회차를 만들 때와 같은 판정(설문의 지금 팀의 번호 → 대표 발신번호). */}
      <SmsSenderLine sender={result.sender} />
      {result.sender.kind === 'blocked' ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-rose-800"
        >
          <div>
            <p className="font-medium">{SMS_NO_SENDER_REASON}</p>
            <p className="mt-0.5 text-xs">{SMS_NO_SENDER_HINT}</p>
          </div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            다시 확인
          </Button>
        </div>
      ) : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-slate-500">실제 발송</dt>
        <dd className="font-semibold text-emerald-700">{fmt(result.sendCount)}명</dd>
        <dt className="text-slate-500">제외</dt>
        <dd className={excludedTotal > 0 ? 'font-semibold text-amber-700' : 'text-slate-500'}>
          {excludedTotal > 0 ? `${fmt(excludedTotal)}명` : '없음'}
        </dd>
      </dl>

      {reasons.length > 0 ? (
        <ul aria-label="제외 이유" className="space-y-0.5 rounded-md bg-slate-50 px-3 py-2 text-xs">
          {reasons.map((reason) => (
            <li key={reason} className="flex justify-between gap-4 text-slate-600">
              <span>{SMS_EXCLUSION_LABEL[reason]}</span>
              <span className="tabular-nums">{fmt(result.excluded[reason])}명</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.excluded.too_long > 0 ? (
        <p className="text-xs text-slate-500">
          길이 초과: 명단 값을 넣은 뒤 제목 40byte 또는 본문 2,000byte 를 넘는 대상입니다. 잘라
          보내지 않습니다.
        </p>
      ) : null}

      {result.sendCount === 0 ? (
        <p role="alert" className="text-sm font-medium text-rose-700">
          보낼 수 있는 대상이 없습니다.
        </p>
      ) : null}

      {send.quote ? (
        <dl
          role="group"
          aria-label="비용과 한도"
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-slate-200 px-3 py-2"
        >
          <dt className="text-slate-500">예상 비용</dt>
          <dd className="font-semibold text-slate-900 tabular-nums">
            {fmt(send.quote.estimatedCost)}원{' '}
            <span className="text-xs font-normal text-slate-500">
              ({fmt(send.quote.recipientCount)}명 × {fmt(send.quote.unitPrice)}원)
            </span>
          </dd>
          <dt className="text-slate-500">솔라피 잔액</dt>
          <dd className="tabular-nums">{fmt(send.quote.balance)}원</dd>
          <dt className="text-slate-500">오늘 남은 한도</dt>
          <dd className="tabular-nums">
            {fmt(send.quote.quotaRemaining)}건{' '}
            <span className="text-xs text-slate-500">/ 하루 {fmt(send.quote.quotaLimit)}건</span>
          </dd>
        </dl>
      ) : null}

      {send.kind === 'blocked' ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 text-rose-800"
        >
          <div>
            <p className="font-medium">{send.blockMessage}</p>
            {blockHint ? <p className="mt-0.5 text-xs">{blockHint}</p> : null}
          </div>
          <Button variant="outline" size="sm" onClick={onRetry}>
            다시 확인
          </Button>
        </div>
      ) : null}
    </div>
  );
}
