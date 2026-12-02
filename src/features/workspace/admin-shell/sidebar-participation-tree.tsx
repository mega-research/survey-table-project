'use client';

import { useId, useMemo, useState } from 'react';

import { usePathname, useSearchParams } from 'next/navigation';

import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Folder, FolderOpen, Inbox, Users } from 'lucide-react';

import { LinkPendingIndicator } from '@/components/loading/link-pending-indicator';
import { cn } from '@/lib/utils';
import { ShallowLink } from '@/shared/lib/shallow-navigation';
import { surveyGroupListQueryOptions } from '@/shared/lib/survey-group-queries';
import { surveySummaryListQueryOptions } from '@/shared/lib/survey-list-queries';

import {
  type ParticipationFolder,
  buildParticipationTree,
  findParticipationPath,
} from './participation-tree';

/** 팀 배지 색 — 팀 id 로 고정 팔레트에서 뽑아 같은 팀은 어디서든 같은 색이다. */
const TEAM_COLORS = ['#F59E0B', '#22C55E', '#A78BFA', '#38BDF8', '#F472B6', '#FB923C'];

function teamColor(teamId: string): string {
  let hash = 0;
  for (const ch of teamId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return TEAM_COLORS[hash % TEAM_COLORS.length]!;
}

/** 배지 글자 — 팀 이름의 마지막 낱말(「연구3본부 5팀」→「5팀」). 길면 앞 두 글자. */
function teamShortLabel(teamName: string): string {
  const last = teamName.trim().split(/\s+/).pop() ?? teamName;
  return last.length > 3 ? last.slice(0, 2) : last;
}

/**
 * 실사팀 범위의 사이드바 본체 (0139, .pen 사이드바_협업그룹_시안 「방식 A'」).
 *
 * 실사팀은 일감 대부분이 다른 팀 설문이라 「설문 목록」 + 협업 폴더 나열이 남의 폴더로만
 * 채워진다. 그래서 「참여 중」을 최상위로 두고 소유 팀 → 폴더로 접는다. 수치는 응답 수 없는
 * 요약 조회(read.listSummaries)에서 센다 — 서버가 본문 목록과 **같은 범위 조건**을 쓰므로 카드
 * 수와 갈리지 않고, 목록이 페이지 단위가 되어도 범위 전체를 센다(설문 즐겨찾기·태그 티켓 02).
 *
 * 펼침은 화면 상태다. 지금 보고 있는 팀(`?team=` 또는 열린 그룹의 소유 팀)은 펼친 채로 서고,
 * 사용자가 누른 화살표가 그 위를 덮는다. 팀 안 폴더는 하위 그룹까지 트리다(「2026 › 김은철」) —
 * 지금 들어가 있는 폴더의 위쪽만 펼쳐져 서고 나머지 가지는 접힌 채다(일반 팀 그룹 트리와 같다).
 * 타 팀의 위쪽 구조는 서버가 실사팀 범위에만 싣는다(`SurveyGroupListItem.foreignAncestors`).
 */
export function SidebarParticipationTree({ teamId }: { teamId: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: summaries } = useQuery(surveySummaryListQueryOptions(teamId));
  const { data: groups } = useQuery(surveyGroupListQueryOptions(teamId));
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [folderToggled, setFolderToggled] = useState<Record<string, boolean>>({});
  const [seenPathKey, setSeenPathKey] = useState('');
  const listIdBase = useId();

  const surveys = useMemo(() => summaries ?? [], [summaries]);
  const tree = useMemo(() => buildParticipationTree(surveys, groups ?? []), [surveys, groups]);

  const onListPage = pathname === '/surveys';
  const activeGroupId = onListPage ? searchParams.get('group') : null;
  const activeTeamParam = onListPage ? searchParams.get('team') : null;
  const ungroupedActive = activeTeamParam !== null && searchParams.get('ungrouped') === '1';
  const activeTeamId =
    activeTeamParam ??
    (activeGroupId
      ? (surveys.find((s) => s.surveyGroupId === activeGroupId)?.teamId ?? null)
      : null);
  const allActive = onListPage && !activeGroupId && !activeTeamParam;

  // 뿌리부터 지금 폴더까지 — 자동으로 펼친다. 손으로 누른 화살표가 그 위를 덮되, 다른 폴더로
  // 옮겨 가면 그 가지 위의 「접어 둠」은 걷는다(일반 팀 그룹 트리와 같은 규칙 — 본문 폴더 카드로
  // 접어 둔 가지 안에 들어갔는데 사이드바가 위치를 말해 주지 않으면 트리를 둔 이유가 없다).
  const activePath = activeGroupId
    ? tree.flatMap((team) => findParticipationPath(team.folders, activeGroupId))
    : [];
  const pathKey = activePath.join('/');
  if (pathKey !== seenPathKey) {
    setSeenPathKey(pathKey);
    if (activePath.some((id) => id in folderToggled)) {
      setFolderToggled((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id]) => !activePath.includes(id))),
      );
    }
  }
  const isFolderOpen = (groupId: string) =>
    folderToggled[groupId] ?? activePath.includes(groupId);
  const toggleFolder = (groupId: string) =>
    setFolderToggled((prev) => ({ ...prev, [groupId]: !isFolderOpen(groupId) }));

  return (
    <div className="flex flex-col gap-[3px]">
      <ShallowLink
        href="/surveys"
        className={cn(
          'flex items-center gap-2 rounded-lg px-2.5 py-[8px] text-[13.5px] font-semibold text-white transition-colors',
          allActive ? 'bg-white/16' : 'hover:bg-white/10',
        )}
      >
        <Users className="h-4 w-4 shrink-0" />
        <span className="flex-1 truncate">참여 중</span>
        <span className="rounded-full bg-white/15 px-2 py-px text-[11px] font-semibold">
          {surveys.length}
        </span>
      </ShallowLink>

      {tree.map((team) => {
        const color = teamColor(team.teamId);
        const open = toggled[team.teamId] ?? team.teamId === activeTeamId;
        const teamActive = activeTeamParam === team.teamId && !ungroupedActive;
        return (
          <div key={team.teamId} className="flex flex-col">
            <div
              className={cn(
                'flex items-center rounded-lg transition-colors',
                teamActive ? 'bg-white/16' : open ? 'bg-white/[0.06]' : 'hover:bg-white/10',
              )}
            >
              <ShallowLink
                href={`/surveys?team=${team.teamId}`}
                title={team.teamName}
                className="flex min-w-0 flex-1 items-center gap-2 py-[7px] pr-1 pl-2.5"
              >
                <span
                  className="flex h-[19px] min-w-[26px] shrink-0 items-center justify-center rounded-[5px] px-1 text-[10px] font-bold"
                  style={{ backgroundColor: `${color}33`, color }}
                >
                  {teamShortLabel(team.teamName)}
                </span>
                <span className="flex-1 truncate text-[13px] font-semibold text-white">
                  {team.teamName}
                </span>
                <LinkPendingIndicator
                  idle={<span className="text-[11px] text-white/60">{team.surveyCount}</span>}
                  className="text-white/80"
                />
              </ShallowLink>
              <button
                type="button"
                aria-label={`${team.teamName} ${open ? '접기' : '펼치기'}`}
                aria-expanded={open}
                onClick={() => setToggled((prev) => ({ ...prev, [team.teamId]: !open }))}
                className="flex h-7 w-7 shrink-0 items-center justify-center text-white/55 hover:text-white"
              >
                {open ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            {open && (
              <div
                className="mt-0.5 mb-1 ml-[22px] flex flex-col gap-[1px] border-l-2 pl-1"
                style={{ borderColor: `${color}59` }}
              >
                <FolderBranch
                  folders={team.folders}
                  depth={1}
                  activeGroupId={activeGroupId}
                  isOpen={isFolderOpen}
                  onToggle={toggleFolder}
                  listIdOf={(groupId) => `${listIdBase}-${groupId}`}
                />
                {team.ungroupedCount > 0 && (
                  <FolderRow active={ungroupedActive && activeTeamParam === team.teamId} depth={1}>
                    <ArrowSlot />
                    <ShallowLink
                      href={`/surveys?team=${team.teamId}&ungrouped=1`}
                      title="미분류"
                      aria-current={
                        ungroupedActive && activeTeamParam === team.teamId ? 'page' : undefined
                      }
                      className={FOLDER_BODY}
                    >
                      <Inbox className="h-[13px] w-[13px] shrink-0 opacity-80" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">미분류</span>
                      <LinkPendingIndicator
                        idle={
                          <span className="text-[11px] text-white/45">{team.ungroupedCount}</span>
                        }
                        className="text-white/80"
                      />
                    </ShallowLink>
                  </FolderRow>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** 한 단계 들여쓰는 폭 — 일반 팀 그룹 트리(`sidebar-group-tree`)와 같은 14px. */
const DEPTH_INDENT = 14;

/** 줄의 화살표 뒤 본문(폴더 아이콘 · 이름 · 수) — 링크든 펼침 단추든 같은 모양이다. */
const FOLDER_BODY =
  'flex min-w-0 flex-1 items-center gap-[7px] rounded-[7px] py-[6px] pr-2.5 text-left';

/**
 * 한 단계의 형제 폴더. 펼친 폴더 밑에 자기를 다시 그려 3단계까지 내려간다.
 *
 * 그룹 화면으로 열 수 있는 폴더는 화살표 + 링크, 열 수 없는 타 팀 위쪽 그룹(「2026」)은 줄 전체가
 * 펼침 단추다 — 눌러서 갈 곳이 없는 줄을 링크처럼 그리지 않는다.
 */
function FolderBranch({
  folders,
  depth,
  activeGroupId,
  isOpen,
  onToggle,
  listIdOf,
  id,
}: {
  folders: readonly ParticipationFolder[];
  depth: number;
  activeGroupId: string | null;
  isOpen: (groupId: string) => boolean;
  onToggle: (groupId: string) => void;
  listIdOf: (groupId: string) => string;
  id?: string;
}) {
  return (
    <ul id={id} className="flex flex-col gap-[1px]">
      {folders.map((folder) => {
        const hasChildren = folder.children.length > 0;
        const open = hasChildren && isOpen(folder.groupId);
        const active = folder.groupId === activeGroupId;
        const listId = listIdOf(folder.groupId);
        const FolderIcon = open || active ? FolderOpen : Folder;
        const icon = (
          <FolderIcon
            className={cn('h-[13px] w-[13px] shrink-0', !active && 'opacity-80')}
            aria-hidden
          />
        );
        const count = <span className="text-[11px] text-white/45">{folder.surveyCount}</span>;
        return (
          <li key={folder.groupId} className="flex flex-col gap-[1px]">
            <FolderRow active={active} depth={depth}>
              {folder.linkable ? (
                <>
                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={`${folder.pathLabel} ${open ? '접기' : '펼치기'}`}
                      aria-expanded={open}
                      aria-controls={open ? listId : undefined}
                      onClick={() => onToggle(folder.groupId)}
                      className="flex w-5 shrink-0 items-center justify-center self-stretch rounded-[5px] text-white/55 hover:text-white"
                    >
                      {open ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                    </button>
                  ) : (
                    <ArrowSlot />
                  )}
                  <ShallowLink
                    href={`/surveys?group=${folder.groupId}`}
                    title={folder.pathLabel}
                    aria-current={active ? 'page' : undefined}
                    className={FOLDER_BODY}
                  >
                    {icon}
                    <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                    <LinkPendingIndicator idle={count} className="text-white/80" />
                  </ShallowLink>
                </>
              ) : (
                <button
                  type="button"
                  title={folder.pathLabel}
                  aria-expanded={open}
                  aria-controls={open ? listId : undefined}
                  onClick={() => onToggle(folder.groupId)}
                  className={cn(FOLDER_BODY, 'pl-0')}
                >
                  <span
                    aria-hidden
                    className="flex w-5 shrink-0 items-center justify-center text-white/55"
                  >
                    {open ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                  </span>
                  {icon}
                  <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                  {count}
                </button>
              )}
            </FolderRow>
            {open && (
              <FolderBranch
                id={listId}
                folders={folder.children}
                depth={depth + 1}
                activeGroupId={activeGroupId}
                isOpen={isOpen}
                onToggle={onToggle}
                listIdOf={listIdOf}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 폴더 한 줄의 틀 — 켜짐·hover 배경과 단계별 들여쓰기. */
function FolderRow({
  active,
  depth,
  children,
}: {
  active: boolean;
  depth: number;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-center rounded-[7px] text-[12.5px] transition-colors',
        active
          ? 'bg-white/16 font-semibold text-white'
          : 'font-normal text-white/75 hover:bg-white/10 hover:text-white',
      )}
      style={{ paddingLeft: (depth - 1) * DEPTH_INDENT }}
    >
      {children}
    </div>
  );
}

/** 화살표가 없는 줄도 같은 자리를 비워 폴더가 형제와 한 줄로 선다. */
function ArrowSlot() {
  return <span aria-hidden className="w-5 shrink-0" />;
}
