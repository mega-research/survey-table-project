/**
 * 단체 메일 발송 확인 창의 정산 예측 — 순수 규칙 (PRD §7, ADR 0045).
 *
 * 재료는 메일 비용 화면과 같은 지금 주기 집계이고, 금액 판정은 `settleCycle` 하나다(판정 단일화).
 * 이번 발송 통수를 이 설문의 팀(없으면 미배정)에 더해 한 번 더 정산하면 그것이 예상이다.
 * 몫은 한도가 아니라 막지 않는다 — 보여 주기만 한다.
 *
 * server-only·DB 의존 없음.
 */
import type { BillingForecast, ShareStatus } from '@/shared/contracts/mail-io';

import { settleCycle, type SettlementPlan, type SettlementTeamInput } from './team-settlement';

/** 이번 발송 전 지금 주기의 정산 재료. */
export interface SendForecastBasis {
  plan: SettlementPlan;
  /** 지금 주기 정산에 든 팀(메일 비용 화면의 팀 줄과 같다). */
  teams: readonly SettlementTeamInput[];
  /** 미배정 통수 — 팀 없는 설문 발송 + 받은 메일 + 회신 전달. */
  unassignedSent: number;
  /** 이 설문이 붙은 팀. 미배정이면 null. */
  surveyTeam: { teamId: string; name: string } | null;
  shareStatus: ShareStatus;
}

const nonNegativeInt = (n: number): number => Math.max(0, Math.trunc(n));

export function forecastSend(basis: SendForecastBasis, sendCount: number): BillingForecast {
  const { plan, surveyTeam } = basis;
  const extra = nonNegativeInt(sendCount);

  // 정산 줄에 없는 팀(보낸 것도 몫도 없는 보관 팀)은 몫 0 · 보낸 0 으로 넣는다.
  const teams: SettlementTeamInput[] = [...basis.teams];
  if (surveyTeam && !teams.some((t) => t.teamId === surveyTeam.teamId)) {
    teams.push({
      teamId: surveyTeam.teamId,
      name: surveyTeam.name,
      sortOrder: Number.MAX_SAFE_INTEGER,
      share: 0,
      sent: 0,
    });
  }

  const current = settleCycle({ plan, teams, unassignedSent: basis.unassignedSent });
  const projected = settleCycle({
    plan,
    teams: surveyTeam
      ? teams.map((t) => (t.teamId === surveyTeam.teamId ? { ...t, sent: t.sent + extra } : t))
      : teams,
    unassignedSent: basis.unassignedSent + (surveyTeam ? 0 : extra),
  });

  const ownTeam = surveyTeam ? current.teams.find((t) => t.teamId === surveyTeam.teamId) : undefined;

  return {
    remainingIncluded: Math.max(0, plan.includedEmails - current.totalBillable),
    team: surveyTeam
      ? { name: surveyTeam.name, remainingShare: (ownTeam?.share ?? 0) - (ownTeam?.sent ?? 0) }
      : null,
    projectedOverage: projected.overageCount,
    projectedOverageBundles: projected.overageBundles,
    projectedOverageCostKrw: projected.overageCostKrw,
    shareStatus: basis.shareStatus,
  };
}
