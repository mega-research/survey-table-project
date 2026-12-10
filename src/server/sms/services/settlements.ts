import { ORPCError } from '@orpc/server';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import 'server-only';

import { type DbOrTx, db } from '@/db';
import { smsBillingSettlementSurveys, smsBillingSettlementTeams, smsBillingSettlements } from '@/db/schema';
import { logger } from '@/lib/logger';
import { isUniqueViolation } from '@/lib/pg-error';
import { InternalFailure } from '@/server/internal-failure';
import type {
  CancelSmsSettlementInput,
  ConfirmSmsSettlementInput,
  SmsMonthConfirmBlock,
} from '@/shared/contracts/sms-io';

import { smsMonthRange } from '../domain/sms-month-settlement';
import { computeLiveSmsMonth } from './month-summary';

/**
 * 문자 달 정산 확정 · 취소 (ADR-0048, CONTEXT.md 「문자 달 정산」, PRD §5 · §9 · §10). procedure 는 `superadmin`.
 *
 * 확정은 한 트랜잭션이다 — 문자 정산 잠금(트랜잭션 advisory) → 같은 달 살아 있는 확정 확인 → 달이 끝났는지 → 그 달을
 * **트랜잭션 안에서 다시 센다**(`computeLiveSmsMonth` — 화면이 본 숫자를 믿지 않는다) → 잠정 · 과금 미정 0 확인 →
 * 확정 · 팀별 · 설문별 줄 INSERT. 늦게 도착한 과금(재조정 잡이 `charged_amount` 를 채움)과 겹쳐도 「잠정이 있는데
 * 확정」은 생기지 않는다 — 다시 센 숫자로 판정한다. 확정 뒤 같은 묶음의 금액이 다시 써져도 확정 숫자는 스냅샷이다.
 *
 * 잠금 순서: 확정 = 정산 잠금 → INSERT. 취소 = 정산 잠금 → 살아 있는 확정 줄을 `month_start` 순으로 `FOR UPDATE`.
 * 둘 다 같은 잠금을 먼저 잡아 엇갈리는 순서가 없고, 확정과 취소가 겹쳐도 「가장 최근」 판정이 새 확정을 놓치지 않는다.
 * 같은 달 동시 확정은 잠금이 줄 세우고, 부분 유일 인덱스(살아 있는 확정은 달마다 하나)가 마지막으로 막는다.
 *
 * 거부 사유는 `ORPCError` 의 `data.reason`(`SmsMonthConfirmBlock`)에 싣는다 — 화면의 꺼진 버튼 이유와 같은 말이다.
 */

export interface SmsSettlementActor {
  id: string;
  email: string | null;
}

/** 미배정 줄 · 설문 없는 팀 이름 — 확정 표의 team_name 은 NOT NULL 이다. */
const UNASSIGNED_TEAM_NAME = '미배정';

/** 문자 정산 확정 · 취소를 한 줄로 세우는 잠금 키 — 트랜잭션 잠금이라 커밋과 함께 풀린다(메일 정산 잠금과 다른 키). */
const SMS_SETTLEMENT_LOCK = sql`hashtext('sms-billing-settlement')`;

async function lockSmsSettlements(executor: DbOrTx): Promise<void> {
  await executor.execute(sql`SELECT pg_advisory_xact_lock(${SMS_SETTLEMENT_LOCK})`);
}

const ALREADY_CONFIRMED_MESSAGE = '이미 확정된 달입니다. 새로고침 후 확인해 주세요.';

function refusal(
  code: 'BAD_REQUEST' | 'CONFLICT',
  reason: SmsMonthConfirmBlock,
  message: string,
  extra: Record<string, number> = {},
): ORPCError<typeof code, { reason: SmsMonthConfirmBlock } & Record<string, unknown>> {
  return new ORPCError(code, { message, data: { reason, ...extra } });
}

export async function confirmSmsSettlement(
  input: ConfirmSmsSettlementInput,
  actor: SmsSettlementActor,
  opts: { now?: Date } = {},
): Promise<{ settlementId: string }> {
  const now = opts.now ?? new Date();
  const { start, end } = smsMonthRange(input.month);
  let result: { settlementId: string; totalSent: number; totalCostKrw: number };
  try {
    result = await db.transaction(async (tx) => {
      await lockSmsSettlements(tx);

      const existing = await tx
        .select({ id: smsBillingSettlements.id })
        .from(smsBillingSettlements)
        .where(and(eq(smsBillingSettlements.monthStart, start), isNull(smsBillingSettlements.cancelledAt)))
        .limit(1);
      if (existing.length > 0) throw refusal('CONFLICT', 'already_confirmed', ALREADY_CONFIRMED_MESSAGE);

      if (now.getTime() < end.getTime()) {
        throw refusal('BAD_REQUEST', 'month_not_ended', '진행 중인 달은 확정할 수 없습니다 — 달이 끝난 뒤 확정합니다.');
      }

      const summary = await computeLiveSmsMonth(tx, input.month, now);
      // 나간 문자가 없는 달은 확정하지 않는다 — 달 목록에 없는 달의 확정 줄이 보이지 않은 채 「가장 최근 확정」이 되어
      // 보이는 달의 취소를 막는다.
      if (summary.campaigns.length === 0) {
        throw new ORPCError('NOT_FOUND', { message: '이 달에는 정산할 문자 발송이 없습니다.' });
      }
      if (summary.pendingBatches > 0) {
        throw refusal(
          'BAD_REQUEST',
          'pending_batches',
          summary.overdueBatches > 0
            ? `과금이 정해지지 않은 묶음 ${summary.pendingBatches}건(그중 과금 미정 ${summary.overdueBatches}건)이 남아 확정할 수 없습니다.`
            : `과금이 정해지지 않은 묶음 ${summary.pendingBatches}건이 남아 확정할 수 없습니다.`,
          { pendingBatches: summary.pendingBatches, overdueBatches: summary.overdueBatches },
        );
      }

      const { total } = summary;
      const [row] = await tx
        .insert(smsBillingSettlements)
        .values({
          monthStart: start,
          monthEnd: end,
          totalSent: total.sent,
          totalCostKrw: total.costKrw,
          confirmedBy: actor.id,
          confirmedByEmail: actor.email,
          confirmedAt: now,
        })
        .returning({ id: smsBillingSettlements.id });
      if (!row) throw new InternalFailure('sms_billing_settlements INSERT 가 행을 돌려주지 않음');

      await tx.insert(smsBillingSettlementTeams).values([
        // 쓴 것이 없는 팀은 굳히지 않는다 — 팀(`teams`)이 전역이라 줄마다 그 팀을 RESTRICT 로 붙잡는다(메일과 같다).
        ...summary.teams
          .filter((t) => t.sent > 0 || t.costKrw > 0)
          .map((t) => ({
            settlementId: row.id,
            teamId: t.teamId,
            teamName: t.name,
            sent: t.sent,
            deliveredRcs: t.deliveredRcs,
            deliveredLms: t.deliveredLms,
            failed: t.failed,
            testSent: t.testSent,
            costKrw: t.costKrw,
          })),
        {
          settlementId: row.id,
          teamId: null,
          teamName: UNASSIGNED_TEAM_NAME,
          sent: summary.unassigned.sent,
          deliveredRcs: summary.unassigned.deliveredRcs,
          deliveredLms: summary.unassigned.deliveredLms,
          failed: summary.unassigned.failed,
          testSent: summary.unassigned.testSent,
          costKrw: summary.unassigned.costKrw,
        },
      ]);

      if (summary.surveys.length > 0) {
        await tx.insert(smsBillingSettlementSurveys).values(
          summary.surveys.map((s) => ({
            settlementId: row.id,
            surveyId: s.surveyId,
            surveyTitle: s.surveyTitle,
            teamId: s.teamId,
            teamName: s.teamId === null ? null : s.teamName,
            bulkCount: s.bulkSent,
            singleCount: s.singleSent,
            fallbackCount: s.fallbackSent,
            testCount: s.testSent,
            failedCount: s.failed,
            chargedFailedCount: s.chargedFailed,
            costKrw: s.costKrw,
          })),
        );
      }

      return { settlementId: row.id, totalSent: total.sent, totalCostKrw: total.costKrw };
    });
  } catch (err) {
    // 잠금을 지나도 마지막 방어선 — 같은 달의 살아 있는 확정은 부분 유일 인덱스가 하나로 막는다.
    if (!(err instanceof ORPCError) && isUniqueViolation(err)) {
      logger.info({ month: input.month, reason: 'already_confirmed', userId: actor.id }, '[sms-billing] 정산 확정 거부');
      throw refusal('CONFLICT', 'already_confirmed', ALREADY_CONFIRMED_MESSAGE);
    }
    if (err instanceof ORPCError) {
      logger.info(
        { month: input.month, code: err.code, data: err.data, userId: actor.id },
        '[sms-billing] 정산 확정 거부',
      );
    }
    throw err;
  }

  logger.info(
    {
      settlementId: result.settlementId,
      month: input.month,
      totalSent: result.totalSent,
      totalCostKrw: result.totalCostKrw,
      userId: actor.id,
    },
    '[sms-billing] 정산 확정',
  );
  return { settlementId: result.settlementId };
}

/**
 * 확정 취소 — 달 순서로 가장 늦은 살아 있는 확정만. 이미 취소한 확정 · 최근이 아닌 확정은 거부(CONFLICT).
 * 지우지 않고 cancelled_* 를 채운다 — 그 달은 지금 계산으로 돌아가고, 다시 확정하면 새 줄이다.
 */
export async function cancelSmsSettlement(
  input: CancelSmsSettlementInput,
  actor: SmsSettlementActor,
  opts: { now?: Date } = {},
): Promise<void> {
  const now = opts.now ?? new Date();
  const cancelled = await db.transaction(async (tx) => {
    await lockSmsSettlements(tx);
    const alive = await tx
      .select({ id: smsBillingSettlements.id })
      .from(smsBillingSettlements)
      .where(isNull(smsBillingSettlements.cancelledAt))
      .orderBy(asc(smsBillingSettlements.monthStart))
      .for('update');

    const [target] = await tx
      .select({ id: smsBillingSettlements.id, cancelledAt: smsBillingSettlements.cancelledAt })
      .from(smsBillingSettlements)
      .where(eq(smsBillingSettlements.id, input.settlementId))
      .limit(1);
    if (!target) throw new ORPCError('NOT_FOUND', { message: '정산 확정 기록을 찾을 수 없습니다.' });
    if (target.cancelledAt !== null) {
      throw new ORPCError('CONFLICT', { message: '이미 취소한 확정입니다. 새로고침 후 확인해 주세요.' });
    }
    if (alive[alive.length - 1]?.id !== target.id) {
      throw new ORPCError('CONFLICT', { message: '가장 최근에 확정한 달부터 취소할 수 있습니다.' });
    }

    const updated = await tx
      .update(smsBillingSettlements)
      .set({ cancelledAt: now, cancelledBy: actor.id, cancelledByEmail: actor.email })
      .where(and(eq(smsBillingSettlements.id, target.id), isNull(smsBillingSettlements.cancelledAt)))
      .returning({
        monthStart: smsBillingSettlements.monthStart,
        totalSent: smsBillingSettlements.totalSent,
        totalCostKrw: smsBillingSettlements.totalCostKrw,
      });
    const row = updated[0];
    if (!row) throw new InternalFailure('잠근 문자 확정 줄의 취소 UPDATE 가 0행');
    return row;
  });

  logger.info(
    {
      settlementId: input.settlementId,
      monthStart: cancelled.monthStart.toISOString(),
      totalSent: cancelled.totalSent,
      totalCostKrw: cancelled.totalCostKrw,
      userId: actor.id,
    },
    '[sms-billing] 정산 확정 취소',
  );
}
