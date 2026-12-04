'use client';

import type { ReactNode } from 'react';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { Building2, FileText, Menu, UserRound, Users } from 'lucide-react';

import { LinkPendingIndicator } from '@/components/loading/link-pending-indicator';
import { cn } from '@/lib/utils';
import type { TeamRole } from '@/shared/contracts/workspace';
import { ShallowLink } from '@/shared/lib/shallow-navigation';
import { useWorkScope } from '@/shared/lib/work-scope-context';

import { SidebarGroupTree } from './sidebar-group-tree';
import { getSidebarMenuItemIds } from './sidebar-menu';
import { SidebarParticipationTree } from './sidebar-participation-tree';
import { SidebarProfile } from './sidebar-profile';
import { TeamSwitcher } from './team-switcher';

const EXPANDED_WIDTH = 232;
const COLLAPSED_WIDTH = 64;

interface SidebarUser {
  name: string;
  isSuperadmin: boolean;
  image: string | null;
}

interface SidebarProps {
  user: SidebarUser;
  memberships: { teamId: string; role: TeamRole }[];
  collapsed: boolean;
  onToggle: () => void;
}

/** admin 좌측 사이드바 (.pen FLOW 6-1) — 로고 행 · 팀 스위처 · 메뉴 · 하단 프로필. */
export function Sidebar({ user, memberships, collapsed, onToggle }: SidebarProps) {
  const pathname = usePathname();
  const { scope, teams } = useWorkScope();

  const menuItemIds = getSidebarMenuItemIds(scope.kind, user.isSuperadmin);
  // 실사팀 범위만 「참여 중」을 주인공으로 그린다(0139) — 권한은 바뀌지 않고 표시만 갈린다.
  const fieldworkTeamId =
    scope.kind === 'team' && teams.find((t) => t.id === scope.teamId)?.kind === 'fieldwork'
      ? scope.teamId
      : null;

  return (
    <aside
      className="flex h-full flex-col gap-2 bg-[#0D1B4C] p-4 pt-[18px]"
      style={{ width: collapsed ? COLLAPSED_WIDTH : EXPANDED_WIDTH }}
    >
      <div className={cn('flex items-center', collapsed ? 'flex-col gap-2' : 'justify-between')}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-white">
            <FileText className="h-[17px] w-[17px] text-[#0D1B4C]" />
          </span>
          {!collapsed && (
            <span className="truncate text-base font-semibold text-white">설문 관리</span>
          )}
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          className="flex h-6 w-6 shrink-0 items-center justify-center text-white/55 hover:text-white"
        >
          <Menu className="h-[18px] w-[18px]" />
        </button>
      </div>

      <TeamSwitcher memberships={memberships} collapsed={collapsed} />

      {/* 그룹·참여 트리가 길어지면 메뉴만 스크롤한다 — 프로필은 하단에 남는다. */}
      <nav className="flex min-h-0 flex-1 flex-col gap-[3px] overflow-y-auto">

        {menuItemIds.includes('surveys') &&
          fieldworkTeamId !== null &&
          // 접힌 사이드바는 이름 없는 줄만 남으므로 「참여 중」 아이콘 하나로 줄인다.
          (collapsed ? (
            <SidebarMenuLink
              href="/surveys"
              label="참여 중"
              icon={<Users className="h-4 w-4 shrink-0" />}
              active={pathname?.startsWith('/surveys') ?? false}
              collapsed
            />
          ) : (
            <SidebarParticipationTree teamId={fieldworkTeamId} />
          ))}
        {menuItemIds.includes('surveys') && fieldworkTeamId === null && (
          <>
            <SidebarMenuLink
              href="/surveys"
              label="설문 목록"
              icon={<FileText className="h-4 w-4 shrink-0" />}
              active={pathname?.startsWith('/surveys') ?? false}
              collapsed={collapsed}
            />
            {/* 그룹 트리는 접힌 사이드바에 넣지 않는다 — 이름 없는 폴더 아이콘 줄만 남는다. */}
            {!collapsed && (
              <SidebarGroupTree teamId={scope.kind === 'team' ? scope.teamId : null} />
            )}
          </>
        )}
        {menuItemIds.includes('users') && (
          <SidebarMenuLink
            href="/users"
            label="사용자 관리"
            icon={<Users className="h-4 w-4 shrink-0" />}
            active={pathname?.startsWith('/users') ?? false}
            collapsed={collapsed}
          />
        )}
        {menuItemIds.includes('teams') && (
          <SidebarMenuLink
            href="/teams"
            label="팀 관리"
            icon={<Building2 className="h-4 w-4 shrink-0" />}
            active={pathname?.startsWith('/teams') ?? false}
            collapsed={collapsed}
          />
        )}
        {menuItemIds.includes('profile') && (
          <SidebarMenuLink
            href="/profile"
            label="프로필"
            icon={<UserRound className="h-4 w-4 shrink-0" />}
            active={pathname?.startsWith('/profile') ?? false}
            collapsed={collapsed}
          />
        )}
      </nav>

      <SidebarProfile user={user} memberships={memberships} collapsed={collapsed} />
    </aside>
  );
}

/**
 * 메뉴 한 줄. **얕은 이동은 설문 목록에만 쓴다** — 그 화면은 주소를 읽어 스스로 조회하므로 그룹·조건이 붙은
 * 주소에서 「설문 목록」을 눌러도 서버 왕복이 필요 없다. 사용자 관리·팀 관리·프로필은 보통 링크다: 지금 메뉴를
 * 다시 누르면 서버가 화면을 다시 그리며 관문(`requireSuperadminPage` 등)을 다시 지난다(Codex 리뷰).
 */
function SidebarMenuLink({
  href,
  label,
  icon,
  active,
  collapsed,
}: {
  href: string;
  label: string;
  icon: ReactNode;
  active: boolean;
  collapsed: boolean;
}) {
  const MenuLink = href === '/surveys' ? ShallowLink : Link;
  return (
    <MenuLink
      href={href}
      title={label}
      className={cn(
        'relative flex items-center gap-2 rounded-lg px-2.5 py-[7px] text-[13.5px] transition-colors',
        collapsed && 'justify-center px-0',
        active
          ? 'bg-white/16 font-semibold text-white'
          : 'font-normal text-white/65 hover:bg-white/10 hover:text-white/90',
      )}
    >
      {icon}
      {!collapsed && <span className="flex-1 truncate">{label}</span>}
      {/* 누른 자리 표시(A안) — 다음 화면이 0.15초 넘게 걸리면 줄 끝에. 접힌 사이드바는 아이콘 오른쪽 위에 겹친다. */}
      <LinkPendingIndicator
        className={collapsed ? 'absolute top-1 right-1 text-white/80' : 'text-white/80'}
      />
    </MenuLink>
  );
}
