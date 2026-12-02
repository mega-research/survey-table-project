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
import type { TeamShareOverview, TeamSharePeriodRow } from '@/shared/contracts/mail-io';

import { TeamSharesForm } from './team-shares-form';

/**
 * 메일 비용 화면의 「팀 몫」 창 (PRD §6 — CONTEXT.md 「팀 몫」·「팀별 정산」).
 *
 * 요금제 기간마다 팀 몫만 정한다. 팀은 역할 v2 팀이고 설문의 팀은 재배치 센터가 정한다(ADR 0045 덧붙임) —
 * 그래서 이 창에 팀·설문 탭이 없다. 창은 페이지에 하나만 두고, 요금제 버튼 옆 「팀 몫」과 주기 카드의 몫 미정
 * 경고 띠가 같은 창을 연다 — 그래서 열림 상태를 Provider 가 갖는다.
 * 데이터는 RSC 가 싣고(`getTeamShareOverview`), 저장 뒤 `router.refresh()` 로 다시 받는다.
 */

interface OpenOptions {
  /** 이 주기가 든 요금제 기간으로 연다. 없으면 지금 기간 */
  cycleStartedAt?: Date;
}

/**
 * 주기 시작 시각이 든 요금제 기간 — 시작일이 그 날(UTC 날짜) 이전인 가장 늦은 기간.
 * 주기 경계가 UTC 자정이라 날짜 비교로 정산 화면의 기간 판정(`findPeriodFor`)과 같아진다. 처음 고를 기간만 정한다.
 */
function periodIdFor(periods: readonly TeamSharePeriodRow[], at: Date | undefined): string | undefined {
  if (!at) return undefined;
  const day = at.toISOString().slice(0, 10);
  return [...periods].sort((a, b) => b.startDate.localeCompare(a.startDate)).find((p) => p.startDate <= day)
    ?.periodId;
}

interface TeamSharesContextValue {
  openTeamShares: (opts?: OpenOptions) => void;
}

const TeamSharesContext = createContext<TeamSharesContextValue | null>(null);

interface ProviderProps {
  /** 창 데이터. 쓰기 권한이 없으면 null — 그때는 창도 버튼도 없다 */
  overview: TeamShareOverview | null;
  /** 몫을 쓸 수 있는가 — 슈퍼어드민. 아니면 창을 만들지 않아 「팀 몫」·「몫 정하기」 버튼이 그려지지 않는다 */
  enabled?: boolean;
  children: ReactNode;
}

export function TeamSharesProvider({ overview, enabled = true, children }: ProviderProps) {
  if (!enabled || !overview) return <>{children}</>;
  return <TeamSharesDialogHost overview={overview}>{children}</TeamSharesDialogHost>;
}

function TeamSharesDialogHost({ overview, children }: { overview: TeamShareOverview; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [cycleStartedAt, setCycleStartedAt] = useState<Date | undefined>(undefined);
  // 열 때마다 입력을 새로 시작한다(지난번 오류 문구·고친 값이 남지 않게).
  const [session, setSession] = useState(0);

  const openTeamShares = (opts: OpenOptions = {}) => {
    setCycleStartedAt(opts.cycleStartedAt);
    setSession((n) => n + 1);
    setOpen(true);
  };

  return (
    <TeamSharesContext.Provider value={{ openTeamShares }}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>팀 몫</DialogTitle>
            <DialogDescription>
              요금제 기간마다 팀 몫을 정합니다. 합은 포함 통수와 같아야 합니다. 팀은 팀 관리에서, 설문의 팀은
              재배치 센터에서 정합니다. 바꾼 몫은 확정하지 않은 주기의 정산에 바로 반영됩니다.
            </DialogDescription>
          </DialogHeader>
          <TeamSharesForm
            key={session}
            teams={overview.teams}
            periods={overview.periods}
            defaultPeriodId={periodIdFor(overview.periods, cycleStartedAt)}
          />
        </DialogContent>
      </Dialog>
    </TeamSharesContext.Provider>
  );
}

/** 요금제 버튼 옆 「팀 몫」. */
export function TeamSharesButton() {
  const ctx = useContext(TeamSharesContext);
  if (!ctx) return null;
  return (
    <Button variant="outline" size="sm" onClick={() => ctx.openTeamShares()}>
      <Users className="mr-1.5 h-4 w-4" />팀 몫
    </Button>
  );
}

/** 경고 띠 안에서 창을 여는 작은 버튼 — 창이 없는 자리(시험·다른 화면)에서는 그리지 않는다. */
export function OpenTeamSharesButton({ label, ...opts }: OpenOptions & { label: string }) {
  const ctx = useContext(TeamSharesContext);
  if (!ctx) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-7 border-amber-300 bg-white px-2.5 text-xs text-amber-900 hover:bg-amber-100"
      onClick={() => ctx.openTeamShares(opts)}
    >
      {label}
    </Button>
  );
}
