'use client';

import type { ComponentProps } from 'react';

import Link from 'next/link';

/**
 * 같은 화면 안에서 주소의 조건(검색 매개변수)만 바꾸는 이동 — 서버 왕복 없이.
 *
 * `router.push` 는 경로가 같아도 페이지 세그먼트를 서버에서 다시 그린다(동적 화면은 미리 받기도 없어 그동안
 * 아무 표시도 없다). 주소만 보고 스스로 조회하는 화면(설문 목록 — 조건이 곧 TanStack Query 키)에는 그 왕복이
 * 할 일 없는 대기다. Next 는 `history.pushState`·`replaceState` 를 라우터에 잇는다 — `usePathname`·
 * `useSearchParams` 가 새 주소를 보고, 뒤로 가기는 같은 트리로 복원돼 서버를 부르지 않는다
 * (16.4.6 `app-router.js` 의 `applyUrlFromHistoryPushReplace`·`restore-reducer.js`).
 *
 * **이 길로 가도 되는 화면은 주소를 클라이언트가 읽어 스스로 조회하는 화면뿐이다.** 서버 컴포넌트가
 * searchParams 로 그리는 화면에 쓰면 주소만 바뀌고 내용은 그대로 남는다.
 *
 * 같은 주소로는 기록을 쌓지 않는다 — Next 의 이동과 같은 규칙이다(같은 칸을 다시 눌러도 뒤로 가기가 한 번에 간다).
 */
export function pushShallowUrl(href: string): void {
  const url = new URL(href, window.location.href);
  if (url.href === window.location.href) return;
  window.history.pushState(null, '', toPathWithSearch(url));
}

/** `pushShallowUrl` 의 기록을 남기지 않는 판 — 치는 칸·주소 정리처럼 뒤로 가기가 들르면 안 되는 이동. */
export function replaceShallowUrl(href: string): void {
  const url = new URL(href, window.location.href);
  if (url.href === window.location.href) return;
  window.history.replaceState(null, '', toPathWithSearch(url));
}

function toPathWithSearch(url: URL): string {
  return `${url.pathname}${url.search}${url.hash}`;
}

/** 지금 보고 있는 화면과 같은 경로인가 — 다른 출처·다른 경로는 Next 의 화면 이동에 맡긴다. */
export function isSamePathname(href: string): boolean {
  const url = new URL(href, window.location.href);
  return url.origin === window.location.origin && url.pathname === window.location.pathname;
}

type ShallowLinkProps = Omit<ComponentProps<typeof Link>, 'href' | 'onNavigate'> & {
  href: string;
};

/**
 * 같은 경로로 가면 주소만 바꾸는 `<Link>` — 다른 경로면 보통 링크다.
 *
 * 판정은 Next 의 `onNavigate` 에 건다. 그 콜백은 Next 가 **클라이언트 이동을 하려는 순간에만** 부르므로
 * (수정키·가운데 클릭·`target`·`download`·외부 주소는 이미 걸러져 브라우저 기본 동작으로 간다) 새 탭 열기와
 * 주소 복사가 그대로 산다. `<a href>` 도 그대로라 접근성·`aria-current` 가 바뀌지 않는다.
 *
 * 스크롤은 `<Link>` 와 같은 뜻이다 — 기본은 맨 위로, `scroll={false}` 면 그대로. 같은 주소를 다시 누르면 아무것도
 * 하지 않는다(서버로 다시 그리지 않는다 — 목록은 창 포커스·변경 뒤 무효화가 다시 읽는다).
 */
export function ShallowLink(props: ShallowLinkProps) {
  const { href, replace, scroll } = props;
  return (
    <Link
      {...props}
      onNavigate={(event) => {
        if (!isSamePathname(href)) return;
        event.preventDefault();
        if (replace) replaceShallowUrl(href);
        else pushShallowUrl(href);
        if (scroll !== false) window.scrollTo(0, 0);
      }}
    />
  );
}
