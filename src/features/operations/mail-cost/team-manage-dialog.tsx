'use client';

import { createContext, useContext, useState, type ReactNode } from 'react';

import { Users } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { TeamManageOverview, TeamSharePeriodRow } from '@/shared/contracts/mail-io';

import { TeamManageSharesTab } from './team-manage-shares-tab';
import { TeamManageSurveysTab } from './team-manage-surveys-tab';
import { TeamManageTeamsTab } from './team-manage-teams-tab';

/**
 * 메일 비용 화면의 「팀 관리」 창 (PRD §6 — CONTEXT.md 「팀 몫」·「팀별 정산」).
 *
 * 탭 셋: 팀(만들기·이름·순서·보관) · 몫(요금제 기간마다 팀 몫) · 설문(설문 → 팀 지정).
 * 팀 지정은 이 창에서만 한다(결정 15). 창은 페이지에 하나만 두고, 요금제 버튼 옆 「팀 관리」와 주기 카드의
 * 미배정 경고 띠가 같은 창을 연다 — 그래서 열림 상태를 Provider 가 갖는다.
 * 데이터는 RSC 가 싣고(`getTeamManageOverview`), 쓰기 뒤 `router.refresh()` 로 다시 받는다.
 */

export type TeamManageTab = 'teams' | 'shares' | 'surveys';

interface OpenOptions {
  tab?: TeamManageTab;
  /** 설문 탭을 「미배정만」 거른 채로 연다 */
  unassignedOnly?: boolean;
  /** 몫 탭을 이 주기가 든 요금제 기간으로 연다. 없으면 지금 기간 */
  cycleStartedAt?: Date;
}

/**
 * 주기 시작 시각이 든 요금제 기간 — 시작일이 그 날(UTC 날짜) 이전인 가장 늦은 기간.
 * 주기 경계가 UTC 자정이라 날짜 비교로 정산 화면의 기간 판정(`findPeriodFor`)과 같아진다. 고를 탭만 정한다.
 */
function periodIdFor(periods: readonly TeamSharePeriodRow[], at: Date | undefined): string | undefined {
  if (!at) return undefined;
  const day = at.toISOString().slice(0, 10);
  return [...periods].sort((a, b) => b.startDate.localeCompare(a.startDate)).find((p) => p.startDate <= day)
    ?.periodId;
}

interface TeamManageContextValue {
  openTeamManage: (opts?: OpenOptions) => void;
}

const TeamManageContext = createContext<TeamManageContextValue | null>(null);

interface ProviderProps {
  overview: TeamManageOverview;
  children: ReactNode;
}

export function TeamManageProvider({ overview, children }: ProviderProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<TeamManageTab>('teams');
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [sharesCycleStartedAt, setSharesCycleStartedAt] = useState<Date | undefined>(undefined);
  // 열 때마다 탭 안의 입력·선택을 새로 시작한다(지난번 오류 문구·선택이 남지 않게).
  const [session, setSession] = useState(0);

  const openTeamManage = (opts: OpenOptions = {}) => {
    setTab(opts.tab ?? 'teams');
    setUnassignedOnly(opts.unassignedOnly ?? false);
    setSharesCycleStartedAt(opts.cycleStartedAt);
    setSession((n) => n + 1);
    setOpen(true);
  };

  return (
    <TeamManageContext.Provider value={{ openTeamManage }}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>팀 관리</DialogTitle>
            <DialogDescription>
              정산 팀을 만들고 설문을 팀에 붙입니다. 팀은 지우지 않고 보관합니다 — 보관한 팀에 붙은 설문은 그대로
              남고, 새로 붙일 수는 없습니다. 바꾼 내용은 확정하지 않은 주기의 정산에 바로 반영됩니다.
            </DialogDescription>
          </DialogHeader>

          <Tabs value={tab} onValueChange={(v) => setTab(v as TeamManageTab)} key={session}>
            <TabsList aria-label="팀 관리 항목" className="w-full justify-start">
              <TabsTrigger value="teams" className={TAB_TRIGGER}>
                팀
              </TabsTrigger>
              <TabsTrigger value="shares" className={TAB_TRIGGER}>
                몫
              </TabsTrigger>
              <TabsTrigger value="surveys" className={TAB_TRIGGER}>
                설문
              </TabsTrigger>
            </TabsList>
            <TabsContent value="teams">
              <TeamManageTeamsTab teams={overview.teams} />
            </TabsContent>
            <TabsContent value="shares">
              <TeamManageSharesTab
                teams={overview.teams}
                periods={overview.periods}
                defaultPeriodId={periodIdFor(overview.periods, sharesCycleStartedAt)}
              />
            </TabsContent>
            <TabsContent value="surveys">
              <TeamManageSurveysTab
                teams={overview.teams}
                surveys={overview.surveys}
                defaultUnassignedOnly={unassignedOnly}
              />
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>
    </TeamManageContext.Provider>
  );
}

/**
 * 고른 탭을 색만으로 알리지 않는다 — 밑줄을 함께 그린다(강제 색 모드에서 배경·그림자가 사라져도 남게 테두리로).
 * 탭의 크기를 바꾸는 꾸밈(굵기·여백)은 넣지 않는다.
 */
const TAB_TRIGGER =
  "relative after:pointer-events-none after:absolute after:inset-x-2 after:bottom-0 after:border-b-2 after:border-transparent after:content-[''] data-[state=active]:after:border-blue-500";

/** 요금제 버튼 옆 「팀 관리」. */
export function TeamManageButton() {
  const ctx = useContext(TeamManageContext);
  if (!ctx) return null;
  return (
    <Button variant="outline" size="sm" onClick={() => ctx.openTeamManage()}>
      <Users className="mr-1.5 h-4 w-4" />팀 관리
    </Button>
  );
}

/** 경고 띠 안에서 창을 여는 작은 버튼 — 창이 없는 자리(시험·다른 화면)에서는 그리지 않는다. */
export function OpenTeamManageButton({ label, ...opts }: OpenOptions & { label: string }) {
  const ctx = useContext(TeamManageContext);
  if (!ctx) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 border-amber-300 bg-white px-2.5 text-xs text-amber-900 hover:bg-amber-100"
      onClick={() => ctx.openTeamManage(opts)}
    >
      {label}
    </Button>
  );
}
