import type { SmsLatestStatus } from '@/shared/contracts/sms';

import { SMS_LATEST_STATUS_META } from './sms-status';

/**
 * 최근 문자 상태 배지(CONTEXT.md 「최근 문자 상태」) — 문자 위저드의 「최근 문자」 칸과 조사 대상 목록의 「문자」 칸이
 * 함께 쓴다. 보낸 적 없거나 값이 실리지 않은 행은 다른 빈 칸과 같은 「—」다. 색만으로 뜻을 가르지 않는다 — 글자가
 * 늘 있다(`SMS_LATEST_STATUS_META`).
 */
export function SmsLatestStatusBadge({ status }: { status: SmsLatestStatus | undefined }) {
  if (!status || status === 'none') return <span className="text-slate-400">—</span>;
  const meta = SMS_LATEST_STATUS_META[status];
  return (
    // 메일 수신 상태 배지(`RecipientStatusBadge`)와 같은 모양 — 두 열이 나란히 선다.
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${meta.tone}`}>
      {meta.label}
    </span>
  );
}
