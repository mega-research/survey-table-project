'use client';

import type { ReactNode } from 'react';

import { useLinkStatus } from 'next/link';

import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';

/**
 * 누른 자리 표시(시안 A안) — 링크를 누른 뒤 다음 화면이 아직이면 그 링크 끝에 작은 회전 표시를 세운다.
 *
 * `<Link>` 안에 그려야 한다 — Next 의 `useLinkStatus` 는 자기를 감싼 링크의 이동 상태만 안다. 얕은 이동 링크
 * (`ShallowLink`)는 서버로 가지 않아 진행 상태가 서지 않는다(그것이 맞다 — 기다릴 것이 없다).
 *
 * 0.15초 안에 끝나는 이동에서는 보이지 않는다(`loading-appear`). 낭독기에는 읽히지 않는다 — 무엇을 눌렀는지는
 * 링크 이름이 말하고, 다음 화면의 뼈대가 「불러오는 중」을 한 번 알린다(SkeletonFrame).
 *
 * `idle` 을 주면 평소에는 그것을 보이고 진행 중에는 그 자리를 표시가 대신한다 — 사이드바 그룹 줄의 건수 자리.
 * 건수는 표시가 나타나는 순간(0.15초 뒤)에 같이 사라진다 — 빠른 이동에서 건수가 깜빡이지 않게.
 */
export function LinkPendingIndicator({
  idle,
  className,
}: {
  idle?: ReactNode;
  className?: string;
}) {
  const { pending } = useLinkStatus();
  if (idle === undefined) {
    if (!pending) return null;
    return (
      <span aria-hidden="true" className={cn('loading-appear inline-flex shrink-0', className)}>
        <Spinner className="size-3.5" />
      </span>
    );
  }
  return (
    <span className={cn('inline-grid shrink-0 place-items-center', className)}>
      <span className={cn('col-start-1 row-start-1', pending && 'loading-disappear')}>{idle}</span>
      {pending && (
        <span aria-hidden="true" className="loading-appear col-start-1 row-start-1 inline-flex">
          <Spinner className="size-3.5" />
        </span>
      )}
    </span>
  );
}
