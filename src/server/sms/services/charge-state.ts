import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import 'server-only';

import { db, type DbOrTx } from '@/db';
import { smsCampaigns, smsSendBatches } from '@/db/schema/sms';

/**
 * 문자 발송 묶음의 과금 상태 — 「잠정 묶음」 · 「과금 미정」을 정하는 **한 곳**이다(ADR-0048, 결정 Q15 · Q19 · Q20).
 *
 *  - **과금 대상 묶음** = 가짜 회차가 아니고 · 「발송함」 단계에 솔라피 그룹이 있고 · 실제로 나간 문자
 *    (`sms_recipients.sent_at`)가 한 통 이상 있는 묶음. 가짜 회차 · 전원이 건너뛰어진 묶음 · 접수 실패한
 *    묶음은 과금이 없어 통수 · 비용에서 빠지고 확정을 막지 않는다.
 *  - **잠정 묶음** = 과금 대상인데 과금 합(`charged_amount`)이 빈 묶음.
 *  - **과금 미정** = 잠정 묶음 가운데 보낸 지 14일(`SMS_CHARGE_UNSETTLED_AGE_MS`)이 넘은 것 — 정기 점검이
 *    비용 확정을 더 시도하지 않는 나이다. 정상 흐름에서는 생기지 않고, 생기면 일회성 스크립트로 채운다(Q19).
 *
 * 점검(`fallback-sweep` 의 `closeOverdueSmsBatches`)은 `smsBatchChargePendingSql` 로 비용만 남은 묶음을
 * 집고, 달 정산은 `smsBatchChargeStateSql` 로 묶음마다 상태를 읽는다. **이 조건을 다른 곳에 다시 적지 말 것** —
 * 점검이 다시 보는 묶음과 정산이 「잠정」으로 세는 묶음이 갈리면, 정산이 영영 확정되지 않거나 과금이 빠진다.
 *
 * 회차 0원 확정(`confirmSmsCampaignZeroCostIfUnsent`)도 여기 있다 — 회차가 끝나는 전이에서 그 회차에
 * 실제로 나간 문자가 없으면(그래서 과금 대상 묶음도 없으면) 실제 비용 0 · 확정 시각을 찍는다.
 * 같은 조건의 옛 회차 채우기가 0185 다.
 *
 * 식들은 `sms_send_batches` 를 별칭 없이 FROM 에 둔 질의 안에서 쓴다(회차는 상관 서브쿼리로 본다 —
 * 조인을 요구하지 않는다).
 */

/** 보낸 지 이보다 오래 과금 합이 빈 잠정 묶음은 「과금 미정」이다. 점검도 이 나이까지만 다시 본다. */
export const SMS_CHARGE_UNSETTLED_AGE_MS = 14 * 24 * 60 * 60_000;

/**
 * 묶음의 과금 상태.
 *  - `excluded` 과금 대상이 아니다(가짜 회차 · 나간 문자 없음 · 발송 전 · 접수 실패)
 *  - `charged` 과금 합이 정해졌다(0원 포함)
 *  - `provisional` 잠정 — 과금 합을 기다린다(보낸 지 14일 이내)
 *  - `overdue` 과금 미정 — 잠정인 채 14일이 넘었다
 *
 * 「잠정 N건」으로 셀 때는 `provisional` 과 `overdue` 를 함께 센다(과금 미정은 잠정의 일부).
 */
export type SmsBatchChargeState = 'excluded' | 'charged' | 'provisional' | 'overdue';

/** 이 묶음에 실제로 나간 문자가 있는가 */
const batchHasSentMessageSql = sql`EXISTS (
  SELECT 1 FROM sms_recipients AS charge_r
   WHERE charge_r.batch_id = ${smsSendBatches.id}
     AND charge_r.sent_at IS NOT NULL
)`;

/** 과금 대상 묶음 — 가짜 회차 아님 · 발송함 · 그룹 있음 · 실제로 나간 문자 있음 */
export const smsBatchBillableSql: SQL<boolean> = sql<boolean>`(
  ${smsSendBatches.stage} = 'sent'
  AND ${smsSendBatches.solapiGroupId} IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM sms_campaigns AS charge_c
     WHERE charge_c.id = ${smsSendBatches.campaignId}
       AND charge_c.simulated = false
  )
  AND ${batchHasSentMessageSql}
)`;

/** 잠정 묶음 — 과금 대상인데 과금 합이 빈 묶음(나이 무관 — 과금 미정 포함) */
export const smsBatchChargePendingSql: SQL<boolean> = sql<boolean>`(
  ${smsBatchBillableSql} AND ${smsSendBatches.chargedAmount} IS NULL
)`;

/** 「과금 미정」의 기준 시각 — 이보다 먼저 보낸 잠정 묶음 */
export function smsChargeUnsettledBefore(now: Date): Date {
  return new Date(now.getTime() - SMS_CHARGE_UNSETTLED_AGE_MS);
}

/** 묶음마다의 과금 상태 식 — `SmsBatchChargeState` 글자를 돌려준다. */
export function smsBatchChargeStateSql(now: Date): SQL<SmsBatchChargeState> {
  const before = smsChargeUnsettledBefore(now).toISOString();
  return sql<SmsBatchChargeState>`CASE
    WHEN NOT ${smsBatchBillableSql} THEN 'excluded'
    WHEN ${smsSendBatches.chargedAmount} IS NOT NULL THEN 'charged'
    WHEN ${smsSendBatches.sentAt} < ${before}::timestamptz THEN 'overdue'
    ELSE 'provisional'
  END`;
}

/** 묶음 id 들의 과금 상태. 없는 id 는 결과에 없다. */
export async function loadSmsBatchChargeStates(
  batchIds: readonly string[],
  opts: { now?: Date; tx?: DbOrTx } = {},
): Promise<Map<string, SmsBatchChargeState>> {
  if (batchIds.length === 0) return new Map();
  const rows = await (opts.tx ?? db)
    .select({
      id: smsSendBatches.id,
      state: smsBatchChargeStateSql(opts.now ?? new Date()),
    })
    .from(smsSendBatches)
    .where(inArray(smsSendBatches.id, [...batchIds]));
  return new Map(rows.map((r) => [r.id, r.state]));
}

/**
 * 끝난 회차에 실제로 나간 문자가 한 통도 없으면 실제 비용 0 · 확정 시각을 찍는다(Q15). 찍었으면 true.
 *
 * 회차가 끝나는 전이(완료 · 접수 실패)가 **그 전이와 같은 트랜잭션에서, 회차 행 잠금을 쥔 채** 부른다.
 * 묶음의 단계를 보지 않고 수신자의 나간 시각을 본다 — 결과가 묶음의 「발송함」 기록보다 먼저 와서
 * 회차가 「메시지 넣음」 묶음을 둔 채 완료되는 경우(발송은 됐다)에 0원으로 찍지 않기 위해서다.
 *
 *  - 가짜 회차는 손대지 않는다(비용이 없다).
 *  - 이미 확정된 회차는 그대로 둔다 — 값을 정하는 UPDATE 라 여러 번 불러도 같다.
 *  - 끝나지 않은 회차(대기 · 발송 중)는 찍지 않는다. 대체 회차가 다시 열리면(대기) 이 확정은 그대로
 *    남고, 새 묶음의 과금이 확정될 때 `confirmSmsBatchCost` 가 묶음 합으로 다시 정한다.
 */
export async function confirmSmsCampaignZeroCostIfUnsent(
  tx: DbOrTx,
  campaignId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const rows = await tx
    .update(smsCampaigns)
    .set({ actualCost: 0, costConfirmedAt: now, updatedAt: now })
    .where(
      and(
        eq(smsCampaigns.id, campaignId),
        eq(smsCampaigns.simulated, false),
        inArray(smsCampaigns.status, ['completed', 'rejected', 'cancelled']),
        sql`${smsCampaigns.costConfirmedAt} IS NULL`,
        sql`NOT EXISTS (
          SELECT 1 FROM sms_recipients AS zero_r
           WHERE zero_r.campaign_id = ${smsCampaigns.id}
             AND zero_r.sent_at IS NOT NULL
        )`,
      ),
    )
    .returning({ id: smsCampaigns.id });
  return rows.length > 0;
}
