import { ORPCError } from '@orpc/server';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import 'server-only';

import { type DbOrTx, db } from '@/db';
import {
  mailBillingPeriods,
  mailBillingSettlementSurveys,
  mailBillingSettlementTeams,
  mailBillingSettlements,
} from '@/db/schema';
import { logger } from '@/lib/logger';
import { isUniqueViolation } from '@/lib/pg-error';
import { InternalFailure } from '@/server/internal-failure';
import type { CancelSettlementInput, ConfirmSettlementInput } from '@/shared/contracts/mail-io';

import {
  FORWARDED_LEDGER_TITLE,
  RECEIVED_LEDGER_TITLE,
  UNASSIGNED_TEAM_NAME,
  computeLiveCycle,
  hasSettlementWeight,
  listBillingPeriods,
} from './billing-cycle-summary';
import {
  cycleStartFor,
  findPeriodFor,
  nextCycleStart,
  type PeriodInputRow,
  toPeriodSpecs,
} from './billing-cycles';

/**
 * 정산 확정과 취소 (PRD §5, 결정 8·14 · A~E, CONTEXT.md 「팀별 정산」).
 *
 * 확정은 끝난 주기의 팀별·설문별 숫자와 그때 요금제 값을 한 트랜잭션에 굳힌다. 굳힌 주기는 주기 집계가
 * 다시 계산하지 않고 스냅샷을 읽는다(billing-cycle-summary).
 *
 * 잠금 순서: 요금제 행(확정은 FOR SHARE · 몫 저장과 요금제 삭제는 FOR UPDATE) → 확정 줄. 취소는 확정 줄만
 * `cycle_start` 순으로 잠근다. 동시 확정은 부분 유일 인덱스(살아 있는 확정은 주기당 하나)가 막는다.
 */

export interface SettlementActor {
  id: string;
  email: string | null;
}

const CONFLICT_ALREADY_CONFIRMED = '이미 확정된 주기입니다. 새로고침 후 확인해 주세요.';

export async function confirmSettlement(
  input: ConfirmSettlementInput,
  actor: SettlementActor,
  opts: { now?: Date } = {},
): Promise<{ settlementId: string }> {
  const now = opts.now ?? new Date();
  let result: { settlementId: string; totalBillable: number; overageCostKrw: number };
  try {
    result = await db.transaction(async (tx) => {
      // 요금제 등록·삭제와 줄을 세우고(시계열 잠금), 몫 저장과 줄을 세운다(그 주기의 요금제 행) — 굳히는 동안
      // 주기 경계·몫이 바뀌지 않게. 잠금 순서는 시계열 → 요금제 행이다. 주기 계산(무거운 집계) 전에 잡는다.
      await lockBillingTimeline(tx);
      const cycleStart = new Date(input.cycleKey);
      if (Number.isNaN(cycleStart.getTime())) {
        throw new ORPCError('NOT_FOUND', { message: '정산할 주기를 찾을 수 없습니다.' });
      }
      const periodRows = await listBillingPeriods(tx);
      const period = findPeriodFor(cycleStart, toPeriodSpecs(periodRows));
      const periodId = periodRows.find((p) => p.startDate === period.startDateLabel)?.id;
      if (periodId) {
        await tx
          .select({ id: mailBillingPeriods.id })
          .from(mailBillingPeriods)
          .where(eq(mailBillingPeriods.id, periodId))
          .for('share');
      }

      const live = await computeLiveCycle(tx, input.cycleKey, now);
      if (!live) throw new ORPCError('NOT_FOUND', { message: '정산할 주기를 찾을 수 없습니다.' });
      const fixed = live.summary;

      if (now.getTime() < fixed.endsAt.getTime()) {
        throw new ORPCError('BAD_REQUEST', { message: '끝난 주기만 정산 확정할 수 있습니다.' });
      }
      // 결정 B — 저장하지 않은 몫(균등 임시 계산)에 기댄 숫자는 굳히지 않는다.
      if (fixed.shareStatus !== 'saved' || !live.periodId || live.periodId !== periodId) {
        throw new ORPCError('BAD_REQUEST', {
          message: '이 요금제 기간의 팀 몫을 저장해야 정산 확정할 수 있습니다.',
        });
      }

      const existing = await tx
        .select({ id: mailBillingSettlements.id })
        .from(mailBillingSettlements)
        .where(and(eq(mailBillingSettlements.cycleStart, fixed.startedAt), isNull(mailBillingSettlements.cancelledAt)))
        .limit(1);
      if (existing.length > 0) throw new ORPCError('CONFLICT', { message: CONFLICT_ALREADY_CONFIRMED });

      // 결정 C — 화면이 보던 숫자와 다르면 굳히지 않는다(다른 탭의 변화 · 늦게 들어온 발송 결과).
      if (fixed.settlementFingerprint !== input.expectedFingerprint) {
        throw new ORPCError('CONFLICT', { message: '그사이 숫자가 바뀌었습니다 — 새로고침 후 다시 확정해 주세요.' });
      }

      const [row] = await tx
        .insert(mailBillingSettlements)
        .values({
          cycleStart: fixed.startedAt,
          cycleEnd: fixed.endsAt,
          planLabel: fixed.planLabel,
          monthlyFeeKrw: fixed.monthlyFeeKrw,
          includedEmails: fixed.includedEmails,
          overagePer1kKrw: fixed.overagePer1kKrw,
          totalBillable: fixed.totalBillable,
          overageCount: fixed.overageCount,
          overageBundles: fixed.overageBundles,
          overageCostKrw: fixed.overageCostKrw,
          commonOverageCostKrw: fixed.commonOverageCostKrw,
          confirmedBy: actor.id,
          confirmedByEmail: actor.email,
          confirmedAt: now,
        })
        .returning({ id: mailBillingSettlements.id });
      if (!row) throw new InternalFailure('mail_billing_settlements INSERT 가 행을 돌려주지 않음');

      await tx.insert(mailBillingSettlementTeams).values([
        // 몫·발송·부담이 모두 0 인 팀은 굳히지 않는다 — 금액에 아무 몫이 없고, 팀(`teams`)이 전역이라 줄마다
        // 그 팀을 RESTRICT 로 붙잡는다. 지문(`withSettlementFingerprint`)도 같은 기준으로 그 팀을 뺀다.
        ...fixed.teams.filter(hasSettlementWeight).map((t) => ({
          settlementId: row.id,
          teamId: t.teamId,
          teamName: t.name,
          shareEmails: t.share,
          sentCount: t.sent,
          overShareCount: t.overShare,
          costKrw: t.costKrw,
        })),
        {
          settlementId: row.id,
          teamId: null,
          teamName: UNASSIGNED_TEAM_NAME,
          shareEmails: 0,
          sentCount: fixed.unassigned.sent,
          overShareCount: 0,
          costKrw: 0,
        },
      ]);

      // 설문 줄의 team_name 은 언제나 채운다(미배정이면 「미배정」) — team_name NULL 은 장부 줄만의 표식이다.
      const surveyValues: Array<typeof mailBillingSettlementSurveys.$inferInsert> = live.surveyCounts.map((s) => ({
        settlementId: row.id,
        surveyId: s.surveyId,
        surveyTitle: s.title,
        teamId: s.teamId,
        teamName: s.teamName ?? UNASSIGNED_TEAM_NAME,
        bulkCount: s.bulkCount,
        singleCount: s.singleCount,
        fallbackCount: s.fallbackCount,
      }));
      const ledger = (title: string, count: number) => ({
        settlementId: row.id,
        surveyId: null,
        surveyTitle: title,
        teamId: null,
        teamName: null,
        bulkCount: 0,
        singleCount: count,
        fallbackCount: 0,
      });
      if (fixed.unassigned.receivedCount > 0) surveyValues.push(ledger(RECEIVED_LEDGER_TITLE, fixed.unassigned.receivedCount));
      if (fixed.unassigned.forwardedCount > 0) surveyValues.push(ledger(FORWARDED_LEDGER_TITLE, fixed.unassigned.forwardedCount));
      if (surveyValues.length > 0) await tx.insert(mailBillingSettlementSurveys).values(surveyValues);

      return { settlementId: row.id, totalBillable: fixed.totalBillable, overageCostKrw: fixed.overageCostKrw };
    });
  } catch (err) {
    // 동시 확정 — 먼저 끝난 쪽이 부분 유일 인덱스를 차지하고 뒤쪽 INSERT 가 23505 로 깨진다.
    if (!(err instanceof ORPCError) && isUniqueViolation(err)) {
      throw new ORPCError('CONFLICT', { message: CONFLICT_ALREADY_CONFIRMED });
    }
    throw err;
  }

  logger.info(
    {
      settlementId: result.settlementId,
      cycleKey: input.cycleKey,
      totalBillable: result.totalBillable,
      overageCostKrw: result.overageCostKrw,
      userId: actor.id,
    },
    '[mail-billing] 정산 확정',
  );
  return { settlementId: result.settlementId };
}

/**
 * 정산 확정 취소 — 주기 순서로 가장 늦은 살아 있는 확정만(결정 D). 이미 취소된 줄은 같은 결과(멱등).
 * 지우지 않고 cancelled_* 를 채운다 — 다시 확정하면 새 줄이고 옛 줄은 취소 기록과 함께 남는다.
 */
export async function cancelSettlement(
  input: CancelSettlementInput,
  actor: SettlementActor,
  opts: { now?: Date } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const cancelled = await db.transaction(async (tx) => {
    // 살아 있는 확정 전부를 주기 순서로 잠근다 — 「가장 늦은 확정」 판정과 동시 확정·취소가 줄을 선다.
    const alive = await tx
      .select({ id: mailBillingSettlements.id, cycleStart: mailBillingSettlements.cycleStart })
      .from(mailBillingSettlements)
      .where(isNull(mailBillingSettlements.cancelledAt))
      .orderBy(asc(mailBillingSettlements.cycleStart))
      .for('update');

    const [target] = await tx
      .select({ id: mailBillingSettlements.id, cancelledAt: mailBillingSettlements.cancelledAt })
      .from(mailBillingSettlements)
      .where(eq(mailBillingSettlements.id, input.settlementId))
      .limit(1);
    if (!target) throw new ORPCError('NOT_FOUND', { message: '정산 확정 기록을 찾을 수 없습니다.' });
    if (target.cancelledAt !== null) return null;

    const latest = alive[alive.length - 1];
    if (!latest || latest.id !== target.id) {
      throw new ORPCError('CONFLICT', {
        message: '가장 최근에 확정한 주기부터 취소할 수 있습니다.',
      });
    }

    const updated = await tx
      .update(mailBillingSettlements)
      .set({ cancelledAt: now, cancelledBy: actor.id, cancelledByEmail: actor.email })
      .where(and(eq(mailBillingSettlements.id, target.id), isNull(mailBillingSettlements.cancelledAt)))
      .returning({ cycleStart: mailBillingSettlements.cycleStart, totalBillable: mailBillingSettlements.totalBillable, overageCostKrw: mailBillingSettlements.overageCostKrw });
    if (updated.length === 0) throw new InternalFailure('잠근 확정 줄의 취소 UPDATE 가 0행');
    return updated[0]!;
  });

  if (cancelled) {
    logger.info(
      {
        settlementId: input.settlementId,
        cycleKey: cancelled.cycleStart.toISOString(),
        totalBillable: cancelled.totalBillable,
        overageCostKrw: cancelled.overageCostKrw,
        userId: actor.id,
      },
      '[mail-billing] 정산 확정 취소',
    );
  }
}

/** 요금제 시계열을 바꾸는 쓰기(등록·삭제)와 정산 확정을 한 줄로 세우는 잠금 키 — 트랜잭션 잠금이라 커밋과 함께 풀린다. */
const BILLING_TIMELINE_LOCK = sql`hashtext('mail-billing-timeline')`;

/**
 * 요금제 등록·삭제·정산 확정을 줄 세운다. 셋 다 「지금의 요금제 시계열로 주기 경계를 계산한다」에 기대므로,
 * 확정이 경계를 계산하는 동안 다른 요금제 쓰기가 끼면 굳힌 주기와 화면의 주기가 어긋난다(Codex 리뷰 2026-11-27).
 */
export async function lockBillingTimeline(executor: DbOrTx): Promise<void> {
  await executor.execute(sql`SELECT pg_advisory_xact_lock(${BILLING_TIMELINE_LOCK})`);
}

/**
 * 그 요금제 기간(시작일 이후)에 살아 있는 확정이 있으면 CONFLICT (결정 E) — 확정 스냅샷이 그 요금제 값을 굳혀 두었다.
 * 경계가 그대로인 삭제(결제일이 같은 요금제)도 여기서 막힌다. 요금제 삭제가 시계열 잠금 안에서 부른다.
 */
export async function assertNoActiveSettlementSince(executor: DbOrTx, periodStartDate: string): Promise<void> {
  const rows = await executor
    .select({ id: mailBillingSettlements.id })
    .from(mailBillingSettlements)
    .where(
      and(
        isNull(mailBillingSettlements.cancelledAt),
        sql`${mailBillingSettlements.cycleStart} >= (${periodStartDate}::date)::timestamp at time zone 'UTC'`,
      ),
    )
    .limit(1);
  if (rows.length > 0) {
    throw new ORPCError('CONFLICT', {
      message: '이 요금제 기간에 정산 확정된 주기가 있어 삭제할 수 없습니다. 확정을 먼저 취소해 주세요.',
    });
  }
}

/**
 * 바꿀 요금제 시계열(`nextPeriods`)로 다시 계산해도 살아 있는 확정 주기의 시작·끝이 그대로인지 본다 — 하나라도
 * 바뀌면 CONFLICT (결정 E). 확정 뒤 경계가 바뀌면 같은 키의 주기가 늘거나 쪼개져, 스냅샷이 뒤 발송을 가리거나
 * 같은 발송이 두 번 정산된다. 결제일에 맞춰 시작하는 요금제 변경처럼 경계를 건드리지 않는 쓰기는 막지 않는다.
 * `lockBillingTimeline` 을 잡은 트랜잭션 안에서 부른다.
 */
export async function assertSettledCyclesUnchanged(
  executor: DbOrTx,
  nextPeriods: readonly PeriodInputRow[],
  action: '등록' | '삭제',
): Promise<void> {
  const active = await executor
    .select({ cycleStart: mailBillingSettlements.cycleStart, cycleEnd: mailBillingSettlements.cycleEnd })
    .from(mailBillingSettlements)
    .where(isNull(mailBillingSettlements.cancelledAt));
  if (active.length === 0) return;
  const specs = toPeriodSpecs(nextPeriods);
  for (const s of active) {
    const start = cycleStartFor(s.cycleStart, specs);
    const end = nextCycleStart(start, specs);
    if (start.getTime() !== s.cycleStart.getTime() || end.getTime() !== s.cycleEnd.getTime()) {
      throw new ORPCError('CONFLICT', {
        message: `이 요금제를 ${action}하면 정산 확정한 주기의 기간이 바뀝니다. 그 주기의 확정을 먼저 취소해 주세요.`,
      });
    }
  }
}
