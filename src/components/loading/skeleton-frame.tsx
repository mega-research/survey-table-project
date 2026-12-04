import type { CSSProperties, ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

/**
 * 뼈대 덩어리 하나 — 공식 `Skeleton` 에 놓이는 면의 색만 맞춘다(시안 `mockup.html` 의 두 색).
 *
 * 공식 기본색(`bg-muted` #F5F5F7)은 관리 화면 바탕(#F9FAFB) 위에서 거의 보이지 않는다. 흰 카드 안은 `card`,
 * 화면 바탕 위(제목 줄·툴바)는 `page` 로 그린다. 깜빡임(pulse)은 공식 그대로다.
 */
export function SkeletonBlock({
  className,
  style,
  surface = 'card',
}: {
  className?: string;
  /** 탭 이름처럼 덩어리마다 폭이 다를 때만. */
  style?: CSSProperties;
  surface?: 'card' | 'page';
}) {
  return (
    <Skeleton
      className={cn(surface === 'page' ? 'bg-[#E6E8EC]' : 'bg-[#ECEDF1]', className)}
      {...(style ? { style } : {})}
    />
  );
}

/**
 * 뼈대가 언제 나타나는가.
 * - `delayed`(기본) — 0.15초 안에 끝나는 이동에서는 보이지 않고 그 뒤에 서서히 나타난다.
 * - `immediate` — 바로 보인다. 이동 중 뼈대(로딩 경계)를 **이어받는** 화면 안 첫 데이터 로딩이 쓴다. 지연을 다시 걸면
 *   이미 보이던 뼈대가 새 요소로 바뀌는 순간 0.15초 투명해져 「뼈대 → 빈 화면 → 뼈대」로 깜빡인다.
 */
export type SkeletonAppear = 'delayed' | 'immediate';

/**
 * 로딩 뼈대의 공용 틀 — 화면별 뼈대(회색 덩어리)를 이 안에 놓는다.
 *
 * 틀이 맡는 것 셋(그릴링 Q3·Q13·Q14, `.scratch/navigation-loading`):
 * - 나타나는 때(`appear`) — 타이머 상태 없이 CSS 지연(`loading-appear`).
 * - 화면 낭독기에는 「불러오는 중」 한 번만 — 덩어리는 낭독에서 뺀다. 상태 알림은 `aria-busy` 상자 **밖**에 둔다
 *   (바쁜 영역 안의 알림은 낭독기가 끝날 때까지 미룰 수 있고, 끝나면 뼈대와 함께 사라져 한 번도 안 읽힌다).
 * - 움직임 줄이기면 덩어리 깜빡임을 멈춘다(globals.css).
 *
 * 덩어리는 공식 `Skeleton` 으로 그리고, 실제 화면 배치를 흉내 낸 큰 덩어리(제목 줄·툴바·카드/표 줄)까지만 둔다.
 */
export function SkeletonFrame({
  children,
  label = '불러오는 중',
  className,
  appear = 'delayed',
}: {
  children: ReactNode;
  /** 낭독기가 읽을 한 줄 — 화면 이름을 붙이고 싶으면 「팀 목록을 불러오는 중」처럼 준다. */
  label?: string;
  className?: string;
  appear?: SkeletonAppear;
}) {
  return (
    <div data-loading-frame="" className={cn(appear === 'delayed' && 'loading-appear', className)}>
      <span role="status" className="sr-only">
        {label}
      </span>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}
