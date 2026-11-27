import { ORPCError } from '@orpc/server';
import 'server-only';

import { and, asc, count, eq, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';

import { db } from '@/db';
import { billingTeamSurveys, billingTeams, mailCampaigns, surveys } from '@/db/schema';
import { isUniqueViolation } from '@/lib/pg-error';
import { InternalFailure } from '@/server/internal-failure';
import type { TeamManageOverview } from '@/shared/contracts/mail-io';

import type {
  AssignSurveysToTeamInput,
  CreateBillingTeamInput,
  RenameBillingTeamInput,
  ReorderBillingTeamsInput,
  SetBillingTeamArchivedInput,
} from '../domain/billing-teams';

/**
 * 「팀 관리」 창의 팀·설문 지정 (ADR 0045, PRD §5 — CONTEXT.md 「팀 몫」·「팀별 정산」).
 *
 * - 팀은 지우지 않고 보관한다. 이름 겹침은 DB 유일 제약(`billing_teams_name_unique`) + `isUniqueViolation` → CONFLICT.
 *   앱 쪽 존재 확인에 기대지 않는다(동시에 같은 이름을 만들어도 하나만 남는다).
 * - 설문 지정은 결과 상태를 정하는 쓰기다(팀이면 upsert, 미배정이면 delete) — 같은 요청 두 번 = 같은 결과.
 * - 보관된 팀으로 **새로** 붙일 수 없다(BAD_REQUEST). 이미 그 팀에 붙은 설문은 그대로 둔다 — 보관은 연결을 풀지 않는다.
 *   지정과 보관이 엇갈리지 않게 지정은 팀 행을 `FOR SHARE` 로 잡고 본다(보관의 UPDATE 와 줄을 선다).
 * - 정산 화면은 지금의 연결로 다시 계산하므로(결정 13) 여기서 정산을 따로 건드리지 않는다.
 */

const DUPLICATE_NAME_MESSAGE = '같은 이름의 팀이 이미 있습니다. 보관된 팀과도 이름이 겹칠 수 없습니다.';
const TEAM_NOT_FOUND_MESSAGE = '팀을 찾을 수 없습니다.';

function rethrowDuplicateName(err: unknown): never {
  if (isUniqueViolation(err)) throw new ORPCError('CONFLICT', { message: DUPLICATE_NAME_MESSAGE });
  throw err;
}

/** 새 팀 — 맨 뒤(가장 큰 순서 + 1)에 놓는다. */
export async function createBillingTeam(input: CreateBillingTeamInput, createdBy: string): Promise<{ id: string }> {
  try {
    const [row] = await db
      .insert(billingTeams)
      .values({
        name: input.name,
        sortOrder: sql`(select coalesce(max(${billingTeams.sortOrder}), -1) + 1 from ${billingTeams})`,
        createdBy,
      })
      .returning({ id: billingTeams.id });
    if (!row) throw new InternalFailure('billing_teams INSERT 가 행을 돌려주지 않았다');
    return row;
  } catch (err) {
    rethrowDuplicateName(err);
  }
}

export async function renameBillingTeam(input: RenameBillingTeamInput): Promise<void> {
  let updated: Array<{ id: string }>;
  try {
    updated = await db
      .update(billingTeams)
      .set({ name: input.name, updatedAt: sql`now()` })
      .where(eq(billingTeams.id, input.id))
      .returning({ id: billingTeams.id });
  } catch (err) {
    rethrowDuplicateName(err);
  }
  if (updated.length === 0) throw new ORPCError('NOT_FOUND', { message: TEAM_NOT_FOUND_MESSAGE });
}

/** 보관/되살리기 — 이미 그 상태면 그대로(보관 시각은 처음 보관한 때로 남는다). */
export async function setBillingTeamArchived(input: SetBillingTeamArchivedInput): Promise<void> {
  const updated = await db
    .update(billingTeams)
    .set({
      archivedAt: input.archived ? sql`coalesce(${billingTeams.archivedAt}, now())` : null,
      updatedAt: sql`now()`,
    })
    .where(eq(billingTeams.id, input.id))
    .returning({ id: billingTeams.id });
  if (updated.length === 0) throw new ORPCError('NOT_FOUND', { message: TEAM_NOT_FOUND_MESSAGE });
}

/**
 * 순서 — 보관 팀을 포함한 모든 팀 id 를 받아 그 순서로 `sort_order` 를 0부터 다시 매긴다.
 * 팀 행 전부를 id 순으로 잠그고 목록을 대조한다 — 그사이 팀이 생겼으면 일부만 매겨지지 않게 거부한다.
 */
export async function reorderBillingTeams(input: ReorderBillingTeamsInput): Promise<void> {
  await db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: billingTeams.id })
      .from(billingTeams)
      .orderBy(asc(billingTeams.id))
      .for('update');
    const current = new Set(locked.map((t) => t.id));
    if (current.size !== input.ids.length || input.ids.some((id) => !current.has(id))) {
      throw new ORPCError('CONFLICT', { message: '그사이 팀 목록이 바뀌었습니다. 새로고침한 뒤 다시 바꿔 주세요.' });
    }
    for (const [index, id] of input.ids.entries()) {
      await tx
        .update(billingTeams)
        .set({ sortOrder: index, updatedAt: sql`now()` })
        .where(and(eq(billingTeams.id, id), sql`${billingTeams.sortOrder} <> ${index}`));
    }
  });
}

/**
 * 설문 여럿을 한 팀(또는 미배정)으로. 한 트랜잭션 — 일부만 붙는 일은 없다.
 * 삭제된 설문·없는 설문이 섞이면 NOT_FOUND(창은 삭제되지 않은 설문만 보인다).
 */
export async function assignSurveysToTeam(input: AssignSurveysToTeamInput, assignedBy: string): Promise<void> {
  const { surveyIds, teamId } = input;
  await db.transaction(async (tx) => {
    const live = await tx
      .select({ id: surveys.id })
      .from(surveys)
      .where(and(inArray(surveys.id, surveyIds), isNull(surveys.deletedAt)));
    if (live.length !== surveyIds.length) {
      throw new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다. 새로고침한 뒤 다시 골라 주세요.' });
    }

    if (teamId === null) {
      await tx.delete(billingTeamSurveys).where(inArray(billingTeamSurveys.surveyId, surveyIds));
      return;
    }

    const [team] = await tx
      .select({ id: billingTeams.id, archivedAt: billingTeams.archivedAt })
      .from(billingTeams)
      .where(eq(billingTeams.id, teamId))
      .for('share');
    if (!team) throw new ORPCError('NOT_FOUND', { message: TEAM_NOT_FOUND_MESSAGE });

    if (team.archivedAt !== null) {
      // 보관 팀 — 이미 붙은 설문만 그대로 두고, 새로 붙이는 설문이 하나라도 있으면 통째로 거부한다.
      const [{ attached } = { attached: 0 }] = await tx
        .select({ attached: count() })
        .from(billingTeamSurveys)
        .where(and(eq(billingTeamSurveys.teamId, teamId), inArray(billingTeamSurveys.surveyId, surveyIds)));
      if (attached !== surveyIds.length) {
        throw new ORPCError('BAD_REQUEST', {
          message: '보관된 팀에는 설문을 새로 지정할 수 없습니다. 팀을 되살린 뒤 지정해 주세요.',
        });
      }
      return;
    }

    await tx
      .insert(billingTeamSurveys)
      .values(surveyIds.map((surveyId) => ({ surveyId, teamId, assignedBy })))
      .onConflictDoUpdate({
        target: billingTeamSurveys.surveyId,
        set: { teamId, assignedBy, assignedAt: sql`now()` },
        // 같은 팀으로 다시 보내면 지정 시각·지정자를 바꾸지 않는다.
        setWhere: sql`${billingTeamSurveys.teamId} <> excluded.team_id`,
      });
  });
}

/**
 * 「팀 관리」 창 데이터 — 팀(보관 포함, 순서대로) · 삭제되지 않은 설문(최근 발송 순).
 * 최근 발송 시각은 회차 시작 시각의 최댓값이다(테스트·단건·대체 회차 포함 — 모두 실제로 나간 메일이다).
 */
export async function getTeamManageOverview(): Promise<TeamManageOverview> {
  const lastSent = db
    .select({ surveyId: mailCampaigns.surveyId, lastSentAt: max(mailCampaigns.startedAt).as('last_sent_at') })
    .from(mailCampaigns)
    .where(isNotNull(mailCampaigns.startedAt))
    .groupBy(mailCampaigns.surveyId)
    .as('last_sent');

  // 팀마다 붙은 설문 수는 따로 묶어 센다 — 한 테이블 select 안의 상관 부분질의는 drizzle 이 열 이름의
  // 테이블을 떼어 버려(`"id" = "id"`) 엉뚱한 열에 묶인다.
  const [teamRows, countRows, surveyRows] = await Promise.all([
    db
      .select({
        id: billingTeams.id,
        name: billingTeams.name,
        sortOrder: billingTeams.sortOrder,
        archivedAt: billingTeams.archivedAt,
      })
      .from(billingTeams)
      .orderBy(asc(billingTeams.sortOrder), asc(billingTeams.name)),
    db
      .select({ teamId: billingTeamSurveys.teamId, surveyCount: count() })
      .from(billingTeamSurveys)
      .innerJoin(surveys, eq(surveys.id, billingTeamSurveys.surveyId))
      .where(isNull(surveys.deletedAt))
      .groupBy(billingTeamSurveys.teamId),
    db
      .select({
        surveyId: surveys.id,
        title: surveys.title,
        createdAt: surveys.createdAt,
        teamId: billingTeamSurveys.teamId,
        lastSentAt: lastSent.lastSentAt,
      })
      .from(surveys)
      .leftJoin(billingTeamSurveys, eq(billingTeamSurveys.surveyId, surveys.id))
      .leftJoin(lastSent, eq(lastSent.surveyId, surveys.id))
      .where(isNull(surveys.deletedAt))
      .orderBy(sql`${lastSent.lastSentAt} desc nulls last`, sql`${surveys.createdAt} desc`, asc(surveys.id)),
  ]);

  const countByTeam = new Map(countRows.map((r) => [r.teamId, r.surveyCount]));
  return {
    teams: teamRows.map((t) => ({ ...t, surveyCount: countByTeam.get(t.id) ?? 0 })),
    surveys: surveyRows.map((s) => ({ ...s, teamId: s.teamId ?? null, lastSentAt: s.lastSentAt ?? null })),
  };
}
