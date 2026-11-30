/**
 * 사이드바 메뉴의 링크 종류와 누른 자리 표시 (staging 성능 11/30 · 화면 사이 이동 로딩 티켓 01).
 *
 * 얕은 이동(주소만 바꾸기)은 주소를 읽어 스스로 조회하는 설문 목록에만 쓴다. 사용자 관리·팀 관리·프로필은
 * 보통 링크여야 지금 메뉴를 다시 눌렀을 때 서버가 화면을 다시 그리며 관문을 다시 지난다. 메뉴 줄마다 누른 자리
 * 표시(A안)가 붙어, 다음 화면이 늦으면 그 줄 끝에 선다.
 */
import type { ReactNode } from 'react';

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { WorkScopeContext } from '@/shared/lib/work-scope-context';

import { Sidebar } from './sidebar';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/users',
  useSearchParams: () => new URLSearchParams(),
}));

// 링크 종류만 본다 — 얕은 링크는 표식을 단 앵커로 그린다.
vi.mock('@/shared/lib/shallow-navigation', () => ({
  ShallowLink: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
    <a href={href} data-shallow="" {...rest}>
      {children}
    </a>
  ),
}));

// 누른 자리 표시는 자리만 본다 — 동작은 link-pending-indicator.test 가 본다.
vi.mock('@/components/loading/link-pending-indicator', () => ({
  LinkPendingIndicator: () => <i data-testid="pending-slot" />,
}));

// 메뉴 줄 밖의 조각은 이 테스트의 관심이 아니다.
vi.mock('./sidebar-group-tree', () => ({ SidebarGroupTree: () => null }));
vi.mock('./sidebar-participation-tree', () => ({ SidebarParticipationTree: () => null }));
vi.mock('./sidebar-profile', () => ({ SidebarProfile: () => null }));
vi.mock('./team-switcher', () => ({ TeamSwitcher: () => null }));

const TEAM = '11111111-1111-4111-8111-111111111111';

function renderMenu() {
  render(
    <WorkScopeContext.Provider
      value={{
        scope: { kind: 'team', teamId: TEAM },
        teams: [{ id: TEAM, name: '연구1본부 - 1팀', kind: 'standard' }],
        canSeeSystemScope: true,
        isSuperadmin: true,
        currentUserId: 'u-1',
        leaderTeamIds: [],
        setScope: vi.fn(),
      }}
    >
      <Sidebar
        user={{ name: '관리자', isSuperadmin: true, image: null }}
        memberships={[{ teamId: TEAM, role: 'leader' }]}
        collapsed={false}
        onToggle={vi.fn()}
      />
    </WorkScopeContext.Provider>,
  );
}

/** 슈퍼어드민의 팀 범위 메뉴 줄 — 프로필은 이 범위에서 메뉴 줄이 아니라 하단 프로필 영역이다(sidebar-menu). */
const MENUS = ['설문 목록', '사용자 관리', '팀 관리'];

describe('사이드바 메뉴 링크', () => {
  it('설문 목록만 얕은 이동이고 사용자 관리·팀 관리·프로필은 보통 링크다', () => {
    renderMenu();
    expect(screen.getByRole('link', { name: '설문 목록' })).toHaveAttribute('data-shallow');
    for (const name of MENUS.slice(1)) {
      expect(screen.getByRole('link', { name })).not.toHaveAttribute('data-shallow');
    }
  });

  it('메뉴 줄마다 누른 자리 표시가 붙는다 — 다음 화면이 늦으면 그 줄 끝에 선다', () => {
    renderMenu();
    for (const name of MENUS) {
      const link = screen.getByRole('link', { name });
      expect(link.querySelector('[data-testid="pending-slot"]')).not.toBeNull();
    }
  });
});
