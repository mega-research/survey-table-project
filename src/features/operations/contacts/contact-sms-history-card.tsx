import type { ReactNode } from 'react';

import { ChevronDown } from 'lucide-react';

import { LocalDateTime } from '@/components/ui/local-date-time';
import { SmsCampaignRefreshButton } from '@/features/operations/sms-campaign/sms-campaign-refresh-button';
import { SmsSimulatedBadge } from '@/features/operations/sms-campaign/sms-simulated-banner';
import {
  smsRecipientDetailText,
  smsRecipientStatusMeta,
} from '@/features/operations/sms-campaign/sms-status';
import { smsPhoneDisplay } from '@/lib/sms/phone-redaction';
import {
  type SmsCampaignKind,
  type SmsRecipientStatus,
  isSettledSmsRecipientStatus,
} from '@/shared/contracts/sms';
import type { SmsHistoryRow } from '@/shared/contracts/sms-io';

function StatusBadge({ status }: { status: SmsRecipientStatus }) {
  const meta = smsRecipientStatusMeta(status);
  return (
    <span
      className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium ${meta.tone}`}
    >
      {meta.label}
    </span>
  );
}

/** 회차 종류 글자 — 단체는 회차 번호, 단건 · 대체는 이름(번호 대역 1000001~ · 2000001~ 은 보이지 않는다). */
function runLabel(kind: SmsCampaignKind, runNumber: number): string {
  if (kind === 'single') return '단건';
  if (kind === 'fallback') return '대체 발송';
  return `${runNumber}회차`;
}

/**
 * 조사 대상에게 나간 문자 기록 — 기본 접힘. 메일 발송 현황 카드와 같은 뼈대의 **다른 카드**다
 * (메일 기록과 문자 기록은 따로 읽고 따로 보인다, ADR-0037).
 *
 * 한 줄 = 문자 한 통: 언제 · 어느 번호 열 · 가린 번호 · 결과 · 받은 방식. 번호는 가린 표시뿐이고,
 * 보관기한이 지나 파기된 번호는 「파기됨」이다.
 */
export function ContactSmsHistoryCard({
  rows,
  columnLabels,
  action,
}: {
  rows: SmsHistoryRow[];
  /** 휴대폰 열 키 → 컬럼 설정의 열 이름. 없는 열은 키를 그대로 보인다 */
  columnLabels: Record<string, string>;
  action?: ReactNode;
}) {
  const latest = rows[0];
  // 결과를 기다리는 한 통이 있으면 「새로 고침」을 둔다 — 결과는 발송 잡 · 웹훅이 뒤늦게 채운다.
  const awaitingResult = rows.some((r) => !isSettledSmsRecipientStatus(r.status));
  return (
    <details className="group rounded-lg border bg-white">
      <summary className="flex cursor-pointer items-center justify-between px-5 py-3 text-sm">
        <span className="flex items-center gap-1.5 font-medium text-slate-700">
          문자 발송 현황 ({rows.length}건)
          <ChevronDown className="size-4 text-slate-400 transition-transform group-open:rotate-180" />
        </span>
        <span className="flex items-center gap-2">
          {action}
          {latest ? <StatusBadge status={latest.status} /> : null}
        </span>
      </summary>
      <div className="border-t px-5 py-3">
        {rows.length === 0 ? (
          <p className="text-sm text-slate-400">발송 내역이 없습니다.</p>
        ) : (
          <ul className="space-y-2">
            {awaitingResult ? (
              <li className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 text-xs text-slate-500">
                <span>결과를 기다리는 문자가 있습니다.</span>
                <SmsCampaignRefreshButton />
              </li>
            ) : null}
            {rows.map((r) => {
              const phone = smsPhoneDisplay(r.phoneMask);
              const detail = smsRecipientDetailText(r);
              const resultAt = r.deliveredAt ?? r.failedAt;
              return (
                <li
                  key={r.id}
                  className="flex flex-col gap-1 border-b border-slate-100 pb-2 last:border-0 last:pb-0"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere] text-slate-700">
                      {r.simulated ? <SmsSimulatedBadge /> : null}
                      <span>{`${runLabel(r.kind, r.runNumber)} · ${r.title}`}</span>
                    </span>
                    <StatusBadge status={r.status} />
                  </div>
                  <div className="flex flex-wrap gap-x-2 text-xs text-slate-600">
                    <span>{columnLabels[r.phoneColumnKey] ?? r.phoneColumnKey}</span>
                    <span className={phone.redacted ? 'text-slate-400' : 'tabular-nums'}>
                      {phone.text}
                    </span>
                    {detail ? (
                      <span className={r.status === 'failed' ? 'text-rose-600' : undefined}>
                        {detail}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-x-2 text-xs text-slate-500">
                    {r.sentAt ? (
                      <span>
                        발송 <LocalDateTime value={r.sentAt} />
                      </span>
                    ) : null}
                    {resultAt ? (
                      <span>
                        결과 <LocalDateTime value={resultAt} />
                      </span>
                    ) : null}
                    {!r.sentAt && !resultAt ? (
                      r.status === 'queued' ? (
                        <span>발송 대기</span>
                      ) : (
                        <span>
                          만듦 <LocalDateTime value={r.createdAt} />
                        </span>
                      )
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
