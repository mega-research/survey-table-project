import { SMS_SIMULATED_BANNER } from '@/lib/sms/send-availability';

/**
 * 가짜 발송 회차의 배너 — 목록 · 상세가 같이 쓴다. 실제로 나간 것으로 읽히지 않게 글자로 못박는다.
 */
export function SmsSimulatedBanner({ detail }: { detail?: string }) {
  return (
    <div
      role="status"
      className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <p className="font-medium">{SMS_SIMULATED_BANNER}</p>
      {detail ? <p className="mt-1 text-amber-800">{detail}</p> : null}
    </div>
  );
}

/** 목록 한 줄에 붙는 작은 표식 */
export function SmsSimulatedBadge() {
  return (
    <span className="mr-2 inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
      가짜 발송
    </span>
  );
}
