import { ORPCError } from '@orpc/server';
import 'server-only';

import { and, asc, count, eq, inArray, isNotNull, isNull, max, notInArray, sql } from 'drizzle-orm';

import { db } from '@/db';
import {
  billingTeamShares,
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailBillingSettlements,
  mailCampaigns,
  surveys,
} from '@/db/schema';
import { isUniqueViolation, retryOnTxConflict } from '@/lib/pg-error';
import { InternalFailure } from '@/server/internal-failure';
import type { TeamManageOverview, TeamShareEntry, TeamSharePeriodRow } from '@/shared/contracts/mail-io';

import type {
  AssignSurveysToTeamInput,
  CreateBillingTeamInput,
  RenameBillingTeamInput,
  ReorderBillingTeamsInput,
  SaveTeamSharesInput,
  SetBillingTeamArchivedInput,
} from '../domain/billing-teams';
import { equalShares } from '../domain/team-settlement';
import { findPeriodFor, toPeriodSpecs } from './billing-cycles';

/**
 * 「팀 관리」 창의 팀·설문 지정 (ADR 0045, PRD §5 — CONTEXT.md 「팀 몫」·「팀별 정산」).
 *
 * - 팀은 지우지 않고 보관한다. 이름 겹침은 DB 유일 제약(`billing_teams_name_unique`) + `isUniqueViolation` → CONFLICT.
 *   앱 쪽 존재 확인에 기대지 않는다(동시에 같은 이름을 만들어도 하나만 남는다).
 * - 설문 지정은 결과 상태를 정하는 쓰기다(팀이면 upsert, 미배정이면 delete) — 같은 요청 두 번 = 같은 결과.
 * - 보관된 팀으로 **새로** 붙일 수 없다(BAD_REQUEST). 이미 그 팀에 붙은 설문은 그대로 둔다 — 보관은 연결을 풀지 않는다.
 *   지정과 보관이 엇갈리지 않게 지정은 팀 행을 `FOR SHARE` 로 잡고 본다(보관의 UPDATE 와 줄을 선다).
 * - 정산 화면은 지금의 연결로 다시 계산하므로(결정 13) 여기서 정산을 따로 건드리지 않는다.
 * - 몫은 요금제 기간마다 팀별로 정하고 합은 그 기간의 포함 통수와 같다. DB 는 여러 행의 합을 막지 못하므로
 *   쓰기 경로를 몫 저장 하나로 두고, 그 안에서 기간 행을 `FOR UPDATE` 로 잠근 채 검사한다. 요금제 행의
 *   포함 통수는 고칠 수 없어(UPDATE 는 메모만) 저장 뒤 합이 깨지는 길은 없다.
 */

const DUPLICATE_NAME_MESSAGE = '같은 이름의 팀이 이미 있습니다. 보관된 팀과도 이름이 겹칠 수 없습니다.';
const TEAM_NOT_FOUND_MESSAGE = '팀을 찾을 수 없습니다.';
const PERIOD_NOT_FOUND_MESSAGE = '요금제 기간을 찾을 수 없습니다. 새로고침한 뒤 다시 저장해 주세요.';

const formatCount = (n: number): string => n.toLocaleString('ko-KR');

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
  const { teamId } = input;
  // 같은 설문 묶음을 다른 순서로 고른 두 요청이 서로의 행을 기다리지 않게 id 순으로 쓴다(Codex 리뷰 2026-11-27).
  const surveyIds = [...new Set(input.surveyIds)].sort();
  await retryOnTxConflict(() => db.transaction(async (tx) => {
    // 이미 붙은 연결 행을 id 순으로 먼저 잠근다 — 지정·되돌리기 모두 같은 순서로 줄을 선다.
    await tx
      .select({ surveyId: billingTeamSurveys.surveyId })
      .from(billingTeamSurveys)
      .where(inArray(billingTeamSurveys.surveyId, surveyIds))
      .orderBy(asc(billingTeamSurveys.surveyId))
      .for('update');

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
  }));
}

/**
 * 「팀 관리」 창 데이터 — 팀(보관 포함, 순서대로) · 삭제되지 않은 설문(최근 발송 순).
 * 최근 발송 시각은 회차 시작 시각의 최댓값이다(테스트·단건·대체 회차 포함 — 모두 실제로 나간 메일이다).
 */
export async function getTeamManageOverview(opts: { now?: Date } = {}): Promise<TeamManageOverview> {
  const now = opts.now ?? new Date();
  const lastSent = db
    .select({ surveyId: mailCampaigns.surveyId, lastSentAt: max(mailCampaigns.startedAt).as('last_sent_at') })
    .from(mailCampaigns)
    .where(isNotNull(mailCampaigns.startedAt))
    .groupBy(mailCampaigns.surveyId)
    .as('last_sent');

  // 팀마다 붙은 설문 수는 따로 묶어 센다 — 한 테이블 select 안의 상관 부분질의는 drizzle 이 열 이름의
  // 테이블을 떼어 버려(`"id" = "id"`) 엉뚱한 열에 묶인다.
  const [teamRows, countRows, surveyRows, periodRows, shareRows, confirmedRows] = await Promise.all([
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
    db
      .select({
        id: mailBillingPeriods.id,
        startDate: mailBillingPeriods.startDate,
        billingDayOfMonth: mailBillingPeriods.billingDayOfMonth,
        planLabel: mailBillingPeriods.planLabel,
        monthlyFeeKrw: mailBillingPeriods.monthlyFeeKrw,
        includedEmails: mailBillingPeriods.includedEmails,
        overagePer1kKrw: mailBillingPeriods.overagePer1kKrw,
      })
      .from(mailBillingPeriods)
      .orderBy(asc(mailBillingPeriods.startDate)),
    db
      .select({
        periodId: billingTeamShares.periodId,
        teamId: billingTeamShares.teamId,
        shareEmails: billingTeamShares.shareEmails,
      })
      .from(billingTeamShares),
    // 확정 여부만 읽는다 — 확정·취소는 정산 확정 쪽이 쓴다.
    db
      .select({ cycleStart: mailBillingSettlements.cycleStart })
      .from(mailBillingSettlements)
      .where(isNull(mailBillingSettlements.cancelledAt)),
  ]);

  const countByTeam = new Map(countRows.map((r) => [r.teamId, r.surveyCount]));
  return {
    teams: teamRows.map((t) => ({ ...t, surveyCount: countByTeam.get(t.id) ?? 0 })),
    surveys: surveyRows.map((s) => ({ ...s, teamId: s.teamId ?? null, lastSentAt: s.lastSentAt ?? null })),
    periods: buildSharePeriods({
      now,
      teams: teamRows,
      periods: periodRows,
      shares: shareRows,
      confirmedCycleStarts: confirmedRows.map((r) => r.cycleStart),
    }),
  };
}

/**
 * 몫 탭의 요금제 기간 목록 — 최근 시작 순. 기간의 범위는 정산 화면과 같은 `findPeriodFor` 로 정한다
 * (그 시각에 적용되는 요금제 = 시작일이 그 시각 이전인 가장 늦은 행).
 */
function buildSharePeriods(args: {
  now: Date;
  teams: ReadonlyArray<{ id: string; sortOrder: number; archivedAt: Date | null }>;
  periods: ReadonlyArray<{
    id: string;
    startDate: string;
    billingDayOfMonth: number;
    planLabel: string;
    monthlyFeeKrw: number;
    includedEmails: number;
    overagePer1kKrw: number;
  }>;
  shares: ReadonlyArray<{ periodId: string; teamId: string; shareEmails: number }>;
  confirmedCycleStarts: readonly Date[];
}): TeamSharePeriodRow[] {
  if (args.periods.length === 0) return [];
  const specs = toPeriodSpecs(args.periods);
  const idByStart = new Map(args.periods.map((p) => [p.startDate, p.id]));

  /** 그 시각에 적용되는 요금제 기간 id — 첫 기간보다 이르면 없음. */
  const periodIdAt = (at: Date): string | undefined => {
    const spec = findPeriodFor(at, specs);
    return at.getTime() >= spec.startUtcMs ? idByStart.get(spec.startDateLabel) : undefined;
  };
  const currentId = periodIdAt(args.now);
  const confirmed = new Set(args.confirmedCycleStarts.map(periodIdAt).filter((id) => id !== undefined));

  // 팀 순서(정산 표와 같은 순서)로 몫을 늘어놓는다.
  const teamPosition = new Map(args.teams.map((t, i) => [t.id, i]));
  const byTeamOrder = (a: TeamShareEntry, b: TeamShareEntry) =>
    (teamPosition.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) - (teamPosition.get(b.teamId) ?? Number.MAX_SAFE_INTEGER);
  const savedByPeriod = new Map<string, TeamShareEntry[]>();
  for (const s of args.shares) {
    const list = savedByPeriod.get(s.periodId) ?? [];
    list.push({ teamId: s.teamId, shareEmails: s.shareEmails });
    savedByPeriod.set(s.periodId, list);
  }
  const activeTeams = args.teams
    .filter((t) => t.archivedAt === null)
    .map((t) => ({ teamId: t.id, sortOrder: t.sortOrder }));

  return [...args.periods]
    .sort((a, b) => b.startDate.localeCompare(a.startDate))
    .map((p) => {
      const equal = equalShares(p.includedEmails, activeTeams);
      return {
        periodId: p.id,
        startDate: p.startDate,
        planLabel: p.planLabel,
        includedEmails: p.includedEmails,
        isCurrent: p.id === currentId,
        savedShares: savedByPeriod.get(p.id)?.sort(byTeamOrder) ?? null,
        equalShares: activeTeams.map((t) => ({ teamId: t.teamId, shareEmails: equal.get(t.teamId) ?? 0 })),
        hasConfirmedCycle: confirmed.has(p.id),
      };
    });
}

/**
 * 요금제 기간 하나의 몫을 통째로 바꾼다 (PRD §5 `billing.shares.save`). 한 트랜잭션:
 * 기간 행 `FOR UPDATE` → 팀 확인 → 합 = 포함 통수 검사 → 그 기간 줄 교체.
 *
 * - 입력에서 빠진 팀은 몫 0 이다 — 줄을 지운다(저장한 몫이 있는 기간에서 줄 없는 팀 = 0). 창은 보이는 팀을
 *   전부(0 포함) 보내므로 화면에서 저장하면 활성 팀마다 줄이 생긴다.
 * - 결과 상태를 정하는 쓰기다 — 같은 요청 두 번이면 아무 줄도 바뀌지 않는다(고친 시각도 그대로).
 * - 동시에 두 저장이 오면 기간 행 잠금이 줄을 세운다 — 뒤의 것이 앞의 것을 통째로 덮어 섞이지 않는다.
 * - 확정된 주기는 스냅샷을 읽으므로 여기서 바꾼 몫은 확정 전 주기에만 반영된다.
 */
export async function saveTeamShares(input: SaveTeamSharesInput, updatedBy: string): Promise<void> {
  const { periodId } = input;
  await db.transaction(async (tx) => {
    const [period] = await tx
      .select({ id: mailBillingPeriods.id, includedEmails: mailBillingPeriods.includedEmails })
      .from(mailBillingPeriods)
      .where(eq(mailBillingPeriods.id, periodId))
      .for('update');
    if (!period) throw new ORPCError('NOT_FOUND', { message: PERIOD_NOT_FOUND_MESSAGE });

    const inputTeamIds = input.shares.map((s) => s.teamId);
    if (inputTeamIds.length > 0) {
      const known = await tx
        .select({ id: billingTeams.id })
        .from(billingTeams)
        .where(inArray(billingTeams.id, inputTeamIds));
      if (known.length !== inputTeamIds.length) {
        throw new ORPCError('NOT_FOUND', { message: `${TEAM_NOT_FOUND_MESSAGE} 새로고침한 뒤 다시 저장해 주세요.` });
      }
    }

    const sum = input.shares.reduce((acc, s) => acc + s.shareEmails, 0);
    if (sum !== period.includedEmails) {
      throw new ORPCError('BAD_REQUEST', {
        message: `합이 포함 통수 ${formatCount(period.includedEmails)}과 같아야 합니다(지금 ${formatCount(sum)}).`,
      });
    }

    // 입력에 없는 팀의 줄은 지운다 — 저장한 몫이 있는 기간에서 줄이 없는 팀은 몫 0 이다(정산·발송 예측의
    // `resolveCycleShares` 가 그렇게 읽는다). 0 줄을 따로 만들지 않는 이유는 보고서 03 「결정 필요」.
    const next = new Map(input.shares.map((s) => [s.teamId, s.shareEmails]));
    const keep = [...next.keys()];
    await tx
      .delete(billingTeamShares)
      .where(
        keep.length > 0
          ? and(eq(billingTeamShares.periodId, periodId), notInArray(billingTeamShares.teamId, keep))
          : eq(billingTeamShares.periodId, periodId),
      );
    if (keep.length === 0) return;
    await tx
      .insert(billingTeamShares)
      .values([...next].map(([teamId, shareEmails]) => ({ periodId, teamId, shareEmails, updatedBy })))
      .onConflictDoUpdate({
        target: [billingTeamShares.periodId, billingTeamShares.teamId],
        set: { shareEmails: sql`excluded.share_emails`, updatedBy, updatedAt: sql`now()` },
        // 같은 값이면 고친 사람·시각을 바꾸지 않는다.
        setWhere: sql`${billingTeamShares.shareEmails} <> excluded.share_emails`,
      });
  });
}
