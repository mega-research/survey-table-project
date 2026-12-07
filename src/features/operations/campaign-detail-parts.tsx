import type { ReactNode } from 'react';

import Link from 'next/link';

/**
 * 회차 상세 화면의 조각 — 메일 · 문자 회차 상세가 같이 쓴다(화면 모양을 한 벌로 두려고 2026-12-07 메일 화면에서 옮겼다).
 * 서버 컴포넌트에서도 그린다 — 상태를 갖지 않는다.
 */

/** 머리 카드 아래 메타 한 칸(`<dl>` 안에 둔다). */
export function CampaignMeta({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate text-sm text-slate-900">{value}</dd>
    </div>
  );
}

/** 「발송 현황」 숫자 칸 — href 가 있으면 그 조건으로 수신자 목록을 거르는 링크다. */
export function CampaignCounter({
  label,
  value,
  tone,
  hint,
  href,
}: {
  label: string;
  value: number;
  tone?: 'emerald' | 'rose' | 'blue';
  hint?: string;
  href?: string;
}) {
  const toneClass =
    tone === 'emerald'
      ? 'text-emerald-700'
      : tone === 'rose'
        ? 'text-rose-600'
        : tone === 'blue'
          ? 'text-blue-600'
          : 'text-slate-900';
  // 브라우저 기본 title 은 표시까지 ~1초 지연이 있어 group-hover 즉시 표시 CSS tooltip 사용
  // (Radix tooltip 은 RSC 페이지에서 hydration mismatch 로 카드가 사라지는 문제가 있어 미사용)
  const inner = (
    <>
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${toneClass}`}>
        {value.toLocaleString('ko-KR')}
      </div>
      {hint ? (
        <span className="bg-popover text-popover-foreground pointer-events-none invisible absolute top-full left-1/2 z-10 mt-1.5 w-max max-w-56 -translate-x-1/2 rounded-md border px-3 py-1.5 text-xs font-normal opacity-0 shadow-md transition-opacity duration-100 group-hover:visible group-hover:opacity-100">
          {hint}
        </span>
      ) : null}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className="group relative block rounded-lg border border-slate-200 bg-white p-3 transition-colors hover:border-slate-300 hover:bg-slate-50"
      >
        {inner}
      </Link>
    );
  }
  return (
    <div className="group relative rounded-lg border border-slate-200 bg-white p-3">{inner}</div>
  );
}
