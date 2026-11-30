/**
 * 사이드바 메뉴의 링크 종류 (staging 성능 11/30 · Codex 리뷰).
 *
 * 얕은 이동(주소만 바꾸기)은 주소를 읽어 스스로 조회하는 설문 목록에만 쓴다. 사용자 관리·팀 관리·프로필은
 * 보통 링크여야 지금 메뉴를 다시 눌렀을 때 서버가 화면을 다시 그리며 관문을 다시 지난다.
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

// 메뉴 줄 밖의 조각은 이 테스트의 관심이 아니다.
vi.mock('./sidebar-group-tree', () => ({ SidebarGroupTree: () => null }));
vi.mock('./sidebar-participation-tree', () => ({ SidebarParticipationTree: () => null }));
vi.mock('./sidebar-profile', () => ({ SidebarProfile: () => null }));
vi.mock('./team-switcher', () => ({ TeamSwitcher: () => null }));

const TEAM = '11111111-1111-4111-8111-111111111111';

describe('사이드바 메뉴 링크', () => {
  it('설문 목록만 얕은 이동이고 사용자 관리·팀 관리·프로필은 보통 링크다', () => {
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

    expect(screen.getByRole('link', { name: '설문 목록' })).toHaveAttribute('data-shallow');
    for (const name of ['사용자 관리', '팀 관리', '프로필']) {
      const link = screen.queryByRole('link', { name });
      if (link) expect(link).not.toHaveAttribute('data-shallow');
    }
    // 슈퍼어드민 메뉴가 실제로 그려졌는지 — 위 반복이 빈 확인으로 끝나지 않게.
    expect(screen.getByRole('link', { name: '사용자 관리' })).toBeInTheDocument();
  });
});
