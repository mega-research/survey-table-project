import { StatusPill } from '@/features/operations/profiles/status-pill';
import { mapStatusPill, type StatusPillResult } from '@/lib/operations/profiles-format';

/**
 * 문자 표의 「응답」 칸 — 새 회차 대상 표와 회차 상세 수신자 표가 같이 쓴다.
 * 조사 대상 목록과 같은 상태 어휘이고, 완료 전이면 진행 % 를 붙인다. 응답이 없으면 「미응답」.
 */
export function SmsResponseCell({
  status,
  progressPct,
}: {
  status: string | null;
  progressPct: number | null;
}) {
  if (status == null) return <span className="text-slate-400">미응답</span>;
  const base = mapStatusPill({ status });
  const pill: StatusPillResult = {
    label: base.label,
    tone: base.tone,
    ...(status !== 'completed' && progressPct != null ? { sub: `${progressPct}%` } : {}),
  };
  return <StatusPill pill={pill} />;
}
