import Link from 'next/link';

import { cn } from '@/lib/utils';
import type { CycleSummary } from '@/shared/contracts/mail-io';
import { internalOperationsPaths } from '@/utils/operations-paths';

import { formatInt } from './_format';

const TH = 'px-3 py-2.5';
const NUM = 'px-3 py-2.5 text-right tabular-nums';

/**
 * 확정 주기의 설문별 통수 — 회차 표 대신 그린다. 확정 때 굳힌 설문 단위 스냅샷이라 회차·발송 시각은 없고,
 * 확정 뒤 지운 설문도 그때 제목으로 남는다. 받은 메일·회신 전달은 끝에 따로 한 줄씩.
 */
export function SettledSurveyTable({ cycle, captionId }: { cycle: CycleSummary; captionId: string }) {
  const rows = cycle.settlement?.surveys ?? [];
  const ledger = [
    { label: '받은 메일', count: cycle.unassigned.receivedCount },
    { label: '회신 전달', count: cycle.unassigned.forwardedCount },
  ].filter((l) => l.count > 0);

  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500"
    >
      <table className="w-full min-w-[720px] text-sm">
        <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
          설문별 통수
          <span className="ml-2 text-xs font-normal text-gray-500">확정 때 고정된 숫자</span>
        </caption>
        <thead>
          <tr className="border-b border-gray-100 bg-white text-left text-xs font-medium text-gray-500">
            <th scope="col" className={cn(TH, 'pl-5')}>설문</th>
            <th scope="col" className={TH}>팀</th>
            <th scope="col" className={cn(TH, 'text-right')}>단체</th>
            <th scope="col" className={cn(TH, 'text-right')}>단건</th>
            <th scope="col" className={cn(TH, 'text-right')}>대체</th>
            <th scope="col" className={cn(TH, 'pr-5 text-right')}>합</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && ledger.length === 0 && (
            <tr>
              <td colSpan={6} className="px-5 py-6 text-center text-sm text-gray-500">
                이 주기에 센 발송이 없습니다.
              </td>
            </tr>
          )}
          {rows.map((s, i) => (
            <tr key={s.surveyId ?? `deleted-${i}`} className="border-b border-gray-50 hover:bg-gray-50/40">
              <th scope="row" className={cn(TH, 'max-w-[280px] truncate pl-5 text-left font-normal text-gray-700')}>
                {s.surveyId ? (
                  <Link href={internalOperationsPaths(s.surveyId).mailCampaigns} className="hover:text-blue-600 hover:underline">
                    {s.title}
                  </Link>
                ) : (
                  <>
                    {s.title}
                    <span className="ml-2 text-xs text-gray-400">삭제된 설문</span>
                  </>
                )}
              </th>
              <td className={cn(TH, 'whitespace-nowrap', s.teamName ? 'text-gray-700' : 'text-gray-400')}>
                {s.teamName ?? '미배정'}
              </td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.bulkCount)}</td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.singleCount)}</td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.fallbackCount)}</td>
              <td className={cn(NUM, 'pr-5 font-medium text-gray-900')}>
                {formatInt(s.bulkCount + s.singleCount + s.fallbackCount)}
              </td>
            </tr>
          ))}
          {ledger.map((l) => (
            <tr key={l.label} className="border-b border-gray-50 bg-gray-50/40 last:border-b-0">
              <th scope="row" className={cn(TH, 'pl-5 text-left font-normal text-gray-600')}>
                {l.label}
              </th>
              <td className={cn(TH, 'text-gray-400')}>미배정</td>
              <td className={cn(NUM, 'text-gray-400')}>—</td>
              <td className={cn(NUM, 'text-gray-400')}>—</td>
              <td className={cn(NUM, 'text-gray-400')}>—</td>
              <td className={cn(NUM, 'pr-5 font-medium text-gray-900')}>{formatInt(l.count)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
