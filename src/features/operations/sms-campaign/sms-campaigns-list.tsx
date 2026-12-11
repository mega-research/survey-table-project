import Link from 'next/link';

import { MessageSquareText } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { formatSenderNumber } from '@/lib/sms/sender-number';
import type { SmsCampaignListRow } from '@/shared/contracts/sms-io';

import { SmsSimulatedBadge } from './sms-simulated-banner';
import { SMS_CAMPAIGN_STATUS_META, smsCampaignCostText } from './sms-status';
import { internalOperationsPaths } from '@/utils/operations-paths';

interface Props {
  surveyId: string;
  rows: SmsCampaignListRow[];
}

function num(n: number) {
  if (n === 0) return <span className="text-slate-300">0</span>;
  return n.toLocaleString('ko-KR');
}

/** 문자 회차 목록 — 단체 회차만. 건수는 수신자 기록에서 센 값이다. */
export function SmsCampaignsList({ surveyId, rows }: Props) {
  const base = internalOperationsPaths(surveyId).smsCampaigns;

  if (rows.length === 0) {
    return (
      <Card className="border-dashed">
        <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-gray-100">
            <MessageSquareText className="h-6 w-6 text-gray-400" />
          </div>
          <p className="text-sm text-gray-500">아직 보낸 문자 회차가 없습니다.</p>
          <Link
            href={`${base}/new`}
            className="mt-3 text-sm font-medium text-blue-500 hover:text-blue-600"
          >
            첫 단체 문자 보내기 →
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[980px]">
        <thead>
          <tr className="border-b border-gray-100 bg-gray-50/50 text-left text-xs font-medium tracking-wide text-gray-500 uppercase">
            <th className="px-3 py-3">회차</th>
            <th className="px-3 py-3">제목</th>
            <th className="px-3 py-3 text-right">대상</th>
            <th className="px-3 py-3 text-right">받음</th>
            <th className="px-3 py-3 text-right">실패</th>
            <th className="px-3 py-3 text-right" title="접수됐으나 아직 결과가 오지 않은 수신자">
              발송 중
            </th>
            <th className="px-3 py-3 text-right" title="발송 직전 재확인에서 건너뛴 수신자">
              건너뜀
            </th>
            <th
              className="px-3 py-3 text-right"
              title="확정 전에는 예상 비용(잠정), 결과가 다 정해지면 솔라피가 과금한 금액"
            >
              비용
            </th>
            <th className="px-3 py-3">상태</th>
            <th className="px-3 py-3" title="회차에 적힌 발신번호 — 가짜 발송 회차는 번호가 없다">
              보낸 번호
            </th>
            <th className="px-3 py-3">보낸 일시</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const status = SMS_CAMPAIGN_STATUS_META[r.status];
            const href = `${base}/${r.id}`;
            const cost = smsCampaignCostText(r);
            const inFlight = Math.max(
              0,
              r.recipientCount - r.deliveredCount - r.failedCount - r.skippedUnsubscribedCount,
            );
            return (
              <tr
                key={r.id}
                className="border-b border-gray-100 text-sm last:border-b-0 hover:bg-gray-50/50"
              >
                <td className="font-mono text-xs text-slate-600">
                  <Link href={href} className="block px-3 py-3">
                    #{r.runNumber}
                  </Link>
                </td>
                <td className="font-medium text-gray-900">
                  <Link href={href} className="block px-3 py-3">
                    {r.isTest ? (
                      <span className="mr-2 inline-flex items-center rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">
                        테스트
                      </span>
                    ) : null}
                    {r.simulated ? <SmsSimulatedBadge /> : null}
                    {r.title || '(제목 없음)'}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right tabular-nums">
                    {num(r.recipientCount)}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right text-emerald-700 tabular-nums">
                    {num(r.deliveredCount)}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right text-rose-600 tabular-nums">
                    {num(r.failedCount)}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right text-blue-600 tabular-nums">
                    {num(inFlight)}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right tabular-nums">
                    {num(r.skippedUnsubscribedCount)}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3 text-right tabular-nums whitespace-nowrap">
                    {cost.text}
                    {cost.provisional ? (
                      <span className="ml-1 inline-flex items-center rounded-full bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">
                        잠정
                      </span>
                    ) : null}
                  </Link>
                </td>
                <td>
                  <Link href={href} className="block px-3 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${status.tone}`}
                    >
                      {status.label}
                    </span>
                  </Link>
                </td>
                <td className="text-sm text-slate-700">
                  <Link href={href} className="block px-3 py-3 whitespace-nowrap tabular-nums">
                    {r.senderNumber ? formatSenderNumber(r.senderNumber) : '—'}
                  </Link>
                </td>
                <td className="text-xs text-slate-500">
                  <Link href={href} className="block px-3 py-3">
                    <LocalDateTime value={r.createdAt} />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}
