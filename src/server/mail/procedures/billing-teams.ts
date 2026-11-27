import * as z from 'zod';

import { authed } from '@/server/orpc';
import type { TeamManageOverview } from '@/shared/contracts/mail-io';

import {
  AssignSurveysToTeamInput,
  CreateBillingTeamInput,
  RenameBillingTeamInput,
  ReorderBillingTeamsInput,
  SaveTeamSharesInput,
  SetBillingTeamArchivedInput,
} from '../domain/billing-teams';
import * as svc from '../services/billing-teams';

/**
 * 메일 비용 화면 「팀 관리」 창 — 정산 팀과 설문 → 팀 지정 (`mail.billing.teams.*`).
 * 정산은 관리자만 다룬다(PRD 결정 10) — 전부 `authed`. 지정자·만든 사람은 세션 사용자 id.
 */

const ok = z.object({ ok: z.literal(true) });

const create = authed
  .input(CreateBillingTeamInput)
  .output(z.object({ id: z.string() }))
  .handler(async ({ input, context }) => svc.createBillingTeam(input, context.user.id));

const rename = authed
  .input(RenameBillingTeamInput)
  .output(ok)
  .handler(async ({ input }) => {
    await svc.renameBillingTeam(input);
    return { ok: true as const };
  });

const setArchived = authed
  .input(SetBillingTeamArchivedInput)
  .output(ok)
  .handler(async ({ input }) => {
    await svc.setBillingTeamArchived(input);
    return { ok: true as const };
  });

const reorder = authed
  .input(ReorderBillingTeamsInput)
  .output(ok)
  .handler(async ({ input }) => {
    await svc.reorderBillingTeams(input);
    return { ok: true as const };
  });

const assignSurveys = authed
  .input(AssignSurveysToTeamInput)
  .output(ok)
  .handler(async ({ input, context }) => {
    await svc.assignSurveysToTeam(input, context.user.id);
    return { ok: true as const };
  });

/** 창 데이터 — 화면은 RSC 가 처음 그리고 쓰기 뒤 router.refresh() 로 다시 받는다. 이 procedure 는 같은 값을 RPC 로 연다. */
const overview = authed.handler(async (): Promise<TeamManageOverview> => svc.getTeamManageOverview());

export const billingTeams = {
  create,
  rename,
  setArchived,
  reorder,
  assignSurveys,
  overview,
};

/**
 * 요금제 기간마다 팀 몫 (`mail.billing.shares.*`) — 합 = 포함 통수 판정은 서비스가 기간 행을 잠근 채 한다.
 * 고친 사람은 세션 사용자 id.
 */
const save = authed
  .input(SaveTeamSharesInput)
  .output(ok)
  .handler(async ({ input, context }) => {
    await svc.saveTeamShares(input, context.user.id);
    return { ok: true as const };
  });

export const billingShares = { save };
