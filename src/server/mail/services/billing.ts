import { ORPCError } from '@orpc/server';
import 'server-only';

import { eq, gt } from 'drizzle-orm';

import { db } from '@/db';
import { mailBillingPeriods } from '@/db/schema/mail-billing';
import { InternalFailure } from '@/server/internal-failure';

import { listBillingPeriods } from './billing-cycle-summary';
import {
  assertNoActiveSettlementSince,
  assertSettledCyclesUnchanged,
  lockBillingTimeline,
} from './billing-settlements';

import type {
  CreateBillingPeriodInput,
  MailBillingPeriod,
} from '../domain/mail-billing';

/**
 * 요금제·결제일 행 등록.
 *
 * - 인증은 authed 미들웨어가 담당. createdBy 는 procedure 에서 context.user.id 주입.
 * - start_date.day === billing_day_of_month 강제. 결제일은 startDate.day 에서 추출.
 * - day 1~28 범위 위반은 service throw (월말 보정 회피). 원본 ActionResult error 의미 보존.
 * - unique(start_date) 위반은 Postgres 런타임 에러라 service catch 에서 한국어 메시지로 변환.
 *   Postgres 가 자동 부여한 unique 제약 이름은 `<table>_<column>_key` 형식이므로
 *   메시지 매칭은 컬럼명 기준으로 느슨하게 처리해 향후 제약 이름 변경에도 견디게 함.
 */
export async function createBillingPeriod(
  input: CreateBillingPeriodInput,
  createdBy: string,
): Promise<MailBillingPeriod> {
  const day = parseInt(input.startDate.slice(8, 10), 10);
  if (!Number.isFinite(day) || day < 1 || day > 28) {
    throw new ORPCError('BAD_REQUEST', { message: '시작일은 매달 1~28일 사이여야 합니다 (월말 보정 회피).' });
  }

  try {
    return await db.transaction(async (tx) => {
      // 확정과 줄을 서고, 새 요금제가 확정 주기의 경계를 바꾸지 않는지 본다(소급 등록이 확정 주기를 쪼개지 않게).
      await lockBillingTimeline(tx);
      const current = await listBillingPeriods(tx);
      await assertSettledCyclesUnchanged(
        tx,
        [...current, { ...input, billingDayOfMonth: day, startDate: input.startDate }],
        '등록',
      );
      const [row] = await tx
        .insert(mailBillingPeriods)
        .values({
          startDate: input.startDate,
          billingDayOfMonth: day,
          planLabel: input.planLabel,
          monthlyFeeKrw: input.monthlyFeeKrw,
          includedEmails: input.includedEmails,
          overagePer1kKrw: input.overagePer1kKrw,
          note: input.note ?? null,
          createdBy,
        })
        .returning();
      if (!row) throw new InternalFailure('mail_billing_periods INSERT 실패');
      return row;
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('start_date') && (msg.includes('unique') || msg.includes('duplicate key'))) {
      throw new ORPCError('CONFLICT', { message: '동일한 시작일의 요금제가 이미 등록되어 있습니다.' });
    }
    throw err;
  }
}

/**
 * 가장 최근 행만 삭제 허용. 중간 행 삭제는 과거 사이클 정합성을 깨므로 거부.
 * 지우면 정산 확정한 주기의 시작·끝이 바뀌는 경우도 거부한다(PRD 결정 E) — 확정 뒤 기간 경계가 바뀌면 화면의 주기
 * 목록과 확정 주기가 어긋난다. 시계열 잠금 → 기간 행 FOR UPDATE 순으로 잡아 확정·몫 저장과 줄을 세운다.
 */
export async function deleteLatestBillingPeriod(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockBillingTimeline(tx);
    const target = await tx
      .select({ id: mailBillingPeriods.id, startDate: mailBillingPeriods.startDate })
      .from(mailBillingPeriods)
      .where(eq(mailBillingPeriods.id, id))
      .limit(1)
      .for('update');
    if (target.length === 0) {
      throw new ORPCError('NOT_FOUND', { message: '대상 요금제를 찾을 수 없습니다.' });
    }

    const newer = await tx
      .select({ id: mailBillingPeriods.id })
      .from(mailBillingPeriods)
      .where(gt(mailBillingPeriods.startDate, target[0]!.startDate))
      .limit(1);
    if (newer.length > 0) {
      throw new ORPCError('CONFLICT', {
        message: '더 최근의 요금제가 존재합니다. 가장 최근 행부터 차례로 삭제해주세요.',
      });
    }

    await assertNoActiveSettlementSince(tx, target[0]!.startDate);
    // 지운 뒤의 시계열로 다시 계산해도 확정 주기의 시작·끝이 그대로여야 한다 — 그 기간 안의 확정은 물론,
    // 바로 앞 주기(끝 = 이 기간 시작)의 확정도 이 기간이 사라지면 늘어난다.
    const current = await listBillingPeriods(tx);
    await assertSettledCyclesUnchanged(
      tx,
      current.filter((p) => p.id !== id),
      '삭제',
    );

    await tx.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, id));
  });
}
