/**
 * 같은 경로 안의 얕은 주소 이동 (staging 성능 11/30).
 *
 * `<Link>` 의 `onNavigate` 는 Next 가 클라이언트 이동을 하려는 순간에만 부른다 — 수정키·가운데 클릭·`target`·
 * 외부 주소는 그 전에 브라우저 기본 동작으로 빠진다. 그래서 이 테스트는 next/link 를 「클릭하면 onNavigate 를 부르고,
 * 막히지 않으면 라우터 이동을 기록하는」 대역으로 바꿔 계약 하나만 본다: 같은 경로면 주소만 바꾸고 라우터는 가지 않는다.
 */
import type { ReactNode } from 'react';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ShallowLink,
  isSamePathname,
  pushShallowUrl,
  replaceShallowUrl,
} from './shallow-navigation';

const routerNavigations: string[] = [];

vi.mock('next/link', () => ({
  default: ({
    href,
    onNavigate,
    children,
    replace: _replace,
    scroll: _scroll,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    onNavigate?: (event: { preventDefault: () => void }) => void;
    children?: ReactNode;
    replace?: boolean;
    scroll?: boolean;
    prefetch?: boolean | null;
  }) => (
    <a
      href={href}
      {...rest}
      onClick={(event) => {
        event.preventDefault();
        let prevented = false;
        onNavigate?.({ preventDefault: () => (prevented = true) });
        if (!prevented) routerNavigations.push(href);
      }}
    >
      {children}
    </a>
  ),
}));

let pushState: ReturnType<typeof vi.spyOn>;
let replaceState: ReturnType<typeof vi.spyOn>;
let scrollTo: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState(null, '', '/surveys?group=a');
  routerNavigations.length = 0;
  pushState = vi.spyOn(window.history, 'pushState');
  replaceState = vi.spyOn(window.history, 'replaceState');
  scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pushShallowUrl · replaceShallowUrl', () => {
  it('주소가 바뀌면 기록을 남기고 같은 주소면 아무것도 하지 않는다', () => {
    pushShallowUrl('/surveys?group=b');
    expect(pushState).toHaveBeenCalledWith(null, '', '/surveys?group=b');
    expect(window.location.search).toBe('?group=b');

    pushState.mockClear();
    pushShallowUrl('/surveys?group=b');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('replace 는 기록을 쌓지 않는다', () => {
    const before = window.history.length;
    replaceShallowUrl('/surveys');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/surveys');
    expect(window.location.search).toBe('');
    expect(window.history.length).toBe(before);
  });
});

describe('isSamePathname', () => {
  it('경로가 같으면 조건이 달라도 같은 화면이다', () => {
    expect(isSamePathname('/surveys')).toBe(true);
    expect(isSamePathname('/surveys?team=x&ungrouped=1')).toBe(true);
  });

  it('경로가 다르거나 출처가 다르면 아니다', () => {
    expect(isSamePathname('/teams')).toBe(false);
    expect(isSamePathname('/surveys/abc/edit')).toBe(false);
    expect(isSamePathname('https://example.com/surveys')).toBe(false);
  });
});

describe('ShallowLink', () => {
  it('같은 경로면 라우터로 가지 않고 주소만 바꾼 뒤 맨 위로 올린다', () => {
    render(<ShallowLink href="/surveys?group=b">2026</ShallowLink>);
    fireEvent.click(screen.getByRole('link', { name: '2026' }));

    expect(routerNavigations).toEqual([]);
    expect(pushState).toHaveBeenCalledWith(null, '', '/surveys?group=b');
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('다른 경로면 보통 링크다 — 서버 화면 이동에 맡긴다', () => {
    render(<ShallowLink href="/teams">팀 관리</ShallowLink>);
    fireEvent.click(screen.getByRole('link', { name: '팀 관리' }));

    expect(routerNavigations).toEqual(['/teams']);
    expect(pushState).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('replace 면 기록을 남기지 않고, scroll={false} 면 스크롤을 두고 간다', () => {
    render(
      <ShallowLink href="/surveys" replace scroll={false}>
        전체 목록으로
      </ShallowLink>,
    );
    fireEvent.click(screen.getByRole('link', { name: '전체 목록으로' }));

    expect(replaceState).toHaveBeenCalledWith(null, '', '/surveys');
    expect(pushState).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('href·aria-current 는 그대로 그린다 — 새 탭 열기·주소 복사·현재 위치 읽기가 산다', () => {
    render(
      <ShallowLink href="/surveys?group=a" aria-current="page">
        지금 그룹
      </ShallowLink>,
    );
    const link = screen.getByRole('link', { name: '지금 그룹' });
    expect(link).toHaveAttribute('href', '/surveys?group=a');
    expect(link).toHaveAttribute('aria-current', 'page');
  });

  it('같은 주소를 다시 누르면 기록을 쌓지 않는다', () => {
    render(<ShallowLink href="/surveys?group=a">지금 그룹</ShallowLink>);
    fireEvent.click(screen.getByRole('link', { name: '지금 그룹' }));

    expect(routerNavigations).toEqual([]);
    expect(pushState).not.toHaveBeenCalled();
  });
});
