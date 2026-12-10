import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';

/** 정산 숫자를 읽기 전에 알아야 할 것 한 칸 — 메일 · 문자 탭이 같은 모양을 쓴다. */
export function BillingNotice({ children }: { children: ReactNode }) {
  return (
    <div
      role="note"
      className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}
