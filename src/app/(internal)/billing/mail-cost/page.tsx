import { Receipt } from 'lucide-react';

import { BackButton } from '@/features/operations/mail-cost/back-button';
import { BillingPeriodsDialog } from '@/features/operations/mail-cost/billing-periods-dialog';
import {
  CostDisclaimer,
  EmptyPeriodsNotice,
} from '@/features/operations/mail-cost/cost-disclaimer';
import { CycleSelector } from '@/features/operations/mail-cost/cycle-selector';
import { CycleSummaryTable } from '@/features/operations/mail-cost/cycle-summary-table';
import { TeamSharesButton, TeamSharesProvider } from '@/features/operations/mail-cost/team-shares-dialog';
import { Card } from '@/components/ui/card';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import { getTeamShareOverview } from '@/server/mail/services/billing-shares';
import { requireAdminPage } from '@/lib/auth/require-admin-page';

interface Props {
  searchParams: Promise<{ cycle?: string }>;
}

export default async function GlobalMailCostPage({ searchParams }: Props) {
  // 게스트 차단 화면 — admin 레이아웃의 경로 가드는 소프트 내비게이션에서 재실행되지 않으므로
  // 페이지가 스스로 막는다(페이지는 내비게이션마다 반드시 다시 렌더된다).
  const viewer = await requireAdminPage();
  // 정산 쓰기(요금제·팀 몫·확정/취소)는 슈퍼어드민만 — 나머지 내부 계정은 숫자와 엑셀만 본다(procedure 도 superadmin).
  const canManage = viewer.isSuperadmin;
  const { cycle: cycleKey } = await searchParams;
  const [{ periods, usingFallbackPeriod, cycles }, teamOverview] = await Promise.all([
    computeCycleBreakdown(),
    canManage ? getTeamShareOverview() : null,
  ]);

  const selected = cycles.find((c) => c.cycleKey === cycleKey) ?? cycles[0];
  // disclaimer 에 표시할 plan: 선택된 사이클의 plan → 없으면 가장 최근 등록된 period.
  const planForDisclaimer = selected ?? periods[periods.length - 1];

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="border-b border-gray-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-7xl items-center justify-between">
          <div className="flex items-center gap-4">
            <BackButton />
            <div className="h-6 w-px bg-gray-300" />
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 text-blue-500" />
              <h1 className="text-lg font-medium text-gray-900">메일 발송 비용 정산</h1>
            </div>
          </div>
        </div>
      </nav>

      {/* 「팀 몫」 창은 하나 — 버튼 줄과 주기 카드의 몫 미정 경고 띠가 같은 창을 연다. 쓰기 권한이 없으면 창도 없다. */}
      <TeamSharesProvider overview={teamOverview} enabled={canManage}>
      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        {usingFallbackPeriod ? (
          <EmptyPeriodsNotice />
        ) : (
          <CostDisclaimer
            {...(planForDisclaimer?.planLabel !== undefined ? { planLabel: planForDisclaimer.planLabel } : {})}
            {...(planForDisclaimer?.monthlyFeeKrw !== undefined ? { monthlyFeeKrw: planForDisclaimer.monthlyFeeKrw } : {})}
            {...(planForDisclaimer?.includedEmails !== undefined ? { includedEmails: planForDisclaimer.includedEmails } : {})}
            {...(planForDisclaimer?.overagePer1kKrw !== undefined ? { overagePer1kKrw: planForDisclaimer.overagePer1kKrw } : {})}
          />
        )}

        <div className="flex items-center justify-between gap-3">
          {cycles.length > 0 ? (
            <CycleSelector
              value={selected?.cycleKey ?? ''}
              options={cycles.map((c) => ({
                cycleKey: c.cycleKey,
                startLabel: c.startLabel,
                endLabel: c.endLabel,
                isCurrent: c.isCurrent,
                totalCostKrw: c.totalCostKrw,
              }))}
            />
          ) : (
            <div />
          )}
          <div className="flex items-center gap-2">
            <TeamSharesButton />
            {canManage && <BillingPeriodsDialog periods={periods} />}
          </div>
        </div>

        {cycles.length === 0 ? (
          <Card className="border-dashed">
            <div className="px-6 py-16 text-center">
              <p className="text-sm text-gray-500">
                아직 발송된 메일이 없습니다. 첫 메일을 발송하면 이 페이지에 정산이 표시됩니다.
              </p>
            </div>
          </Card>
        ) : (
          selected && <CycleSummaryTable cycle={selected} canManage={canManage} />
        )}
      </main>
      </TeamSharesProvider>
    </div>
  );
}
