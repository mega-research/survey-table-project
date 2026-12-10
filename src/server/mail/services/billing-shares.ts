import { ORPCError } from '@orpc/server';
import 'server-only';

import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';

import { db } from '@/db';
import { billingTeamShares, mailBillingPeriods, mailBillingSettlements, teams } from '@/db/schema';
import type { TeamShareEntry, TeamShareOverview, TeamSharePeriodRow } from '@/shared/contracts/mail-io';

import type { SaveTeamSharesInput } from '../domain/billing-shares';
import { equalShares } from '../domain/team-settlement';
import { findPeriodFor, toPeriodSpecs } from './billing-cycles';
import { loadBillingTeams } from '@/server/read-models/billing-team-source';

/**
 * 메일 비용 화면 「팀 몫」 창 (ADR 0045, PRD §5 — CONTEXT.md 「팀 몫」·「팀별 정산」).
 *
 * 팀은 역할 v2 팀(`teams`)이고 설문의 팀은 `surveys.team_id` 다(`read-models/billing-team-source`) — 이 화면은 몫만 쓴다.
 * 몫은 요금제 기간마다 팀별로 정하고 합은 그 기간의 포함 통수와 같다. DB 는 여러 행의 합을 막지 못하므로
 * 쓰기 경로를 몫 저장 하나로 두고, 그 안에서 기간 행을 `FOR UPDATE` 로 잠근 채 검사한다. 요금제 행의
 * 포함 통수는 고칠 수 없어(UPDATE 는 메모만) 저장 뒤 합이 깨지는 길은 없다.
 */

const TEAM_NOT_FOUND_MESSAGE = '팀을 찾을 수 없습니다.';
const PERIOD_NOT_FOUND_MESSAGE = '요금제 기간을 찾을 수 없습니다. 새로고침한 뒤 다시 저장해 주세요.';

const formatCount = (n: number): string => n.toLocaleString('ko-KR');

/** 「팀 몫」 창 데이터 — 팀(해산 포함, 정산 표 순서) · 요금제 기간마다 몫. */
export async function getTeamShareOverview(opts: { now?: Date } = {}): Promise<TeamShareOverview> {
  const now = opts.now ?? new Date();
  const [teamRows, periodRows, shareRows, confirmedRows] = await Promise.all([
    loadBillingTeams(db),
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

  return {
    teams: teamRows,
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
      const known = await tx.select({ id: teams.id }).from(teams).where(inArray(teams.id, inputTeamIds));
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
