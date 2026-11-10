import { eq, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { smsCampaigns, smsSendBatches } from '@/db/schema/sms';
import { logger } from '@/lib/logger';

import type { SmsGateway } from '../domain/sms-gateway';
import { getSmsGatewayFor } from './gateway';

/**
 * 문자 회차의 실제 비용 확정 — 발송 묶음의 과금 합계를 서비스에서 읽어 회차에 적는다.
 *
 * 재조정 잡(`smsCampaignReconciler`)이 묶음의 결과가 다 정해진 뒤(조회로 전부 종결을 확인했거나,
 * 73시간 뒤 남은 수신자를 「결과 미확인」으로 닫은 뒤) 한 번 부른다. 그 전에는 회차에 예상 비용만
 * 있고 화면은 「잠정」으로 보인다.
 *
 *  - 묶음에 과금 합계(`charged_amount`)를 적고, 회차의 실제 비용은 **그 회차 묶음들의 과금 합계의
 *    합**으로 다시 정한다(값을 더하지 않고 정한다 — 몇 번을 불러도 같다).
 *  - 회차의 발송된 묶음이 전부 과금 합계를 가졌을 때만 확정 시각을 찍는다. 단체 · 단건은 묶음이
 *    하나라 한 번에 확정되고, 대체 회차는 묶음이 더해질 때마다 다시 잠정이 됐다가 그 묶음의
 *    재조정이 끝나면 다시 확정된다.
 *  - **가짜 회차는 비용이 없다** — 서비스를 부르지 않고 아무것도 적지 않는다.
 *  - 서비스가 과금 합계를 아직 주지 않으면 확정하지 않는다(잠정으로 남고 경고 로그).
 *
 * 잠금은 회차 행 하나다(전이 · 발송 단계와 같은 첫 잠금). 서비스 호출은 트랜잭션 밖이다.
 */

export interface SmsBatchCostResult {
  /** 이 묶음의 과금 합계를 적었는가 */
  confirmed: boolean;
  /** 확정하지 않은 이유 — simulated 가짜 회차 · not_sent 발송되지 않은 묶음 · unknown_amount 합계 미정 */
  reason: 'simulated' | 'not_sent' | 'unknown_amount' | null;
  /** 이 묶음의 과금 합계(원) */
  chargedAmount: number | null;
  campaignId: string | null;
  /** 이 호출로 회차의 실제 비용이 확정됐는가(발송된 묶음 전부에 합계가 있다) */
  campaignConfirmed: boolean;
}

export async function confirmSmsBatchCost(
  batchId: string,
  deps: { gateway?: SmsGateway } = {},
): Promise<SmsBatchCostResult> {
  const [batch] = await db
    .select({
      campaignId: smsSendBatches.campaignId,
      solapiGroupId: smsSendBatches.solapiGroupId,
      stage: smsSendBatches.stage,
      simulated: smsCampaigns.simulated,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(eq(smsSendBatches.id, batchId))
    .limit(1);
  const base = {
    chargedAmount: null,
    campaignId: batch?.campaignId ?? null,
    campaignConfirmed: false,
  };
  if (!batch || batch.stage !== 'sent' || !batch.solapiGroupId) {
    return { confirmed: false, reason: 'not_sent', ...base };
  }
  if (batch.simulated) return { confirmed: false, reason: 'simulated', ...base };

  const gateway = deps.gateway ?? getSmsGatewayFor({ simulated: false });
  const group = await gateway.getGroup(batch.solapiGroupId);
  if (group.chargedAmount === null) {
    logger.warn(
      { campaignId: batch.campaignId, batchId },
      '[sms-cost] 과금 합계를 받지 못해 실제 비용을 확정하지 않음 — 잠정으로 둔다',
    );
    return { confirmed: false, reason: 'unknown_amount', ...base };
  }
  const chargedAmount = Math.round(group.chargedAmount);

  const campaignConfirmed = await db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, batch.campaignId))
      .for('update');
    const now = new Date();
    await tx
      .update(smsSendBatches)
      .set({ chargedAmount, updatedAt: now })
      .where(eq(smsSendBatches.id, batchId));

    const [sum] = await tx
      .select({
        total: sql<number>`COALESCE(SUM(${smsSendBatches.chargedAmount}), 0)::int`,
        unconfirmed: sql<number>`count(*) FILTER (WHERE ${smsSendBatches.stage} = 'sent' AND ${smsSendBatches.solapiGroupId} IS NOT NULL AND ${smsSendBatches.chargedAmount} IS NULL)::int`,
      })
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, batch.campaignId));
    const allConfirmed = (sum?.unconfirmed ?? 0) === 0;
    await tx
      .update(smsCampaigns)
      .set({
        actualCost: sum?.total ?? chargedAmount,
        costConfirmedAt: allConfirmed ? now : null,
        updatedAt: now,
      })
      .where(eq(smsCampaigns.id, batch.campaignId));
    return allConfirmed;
  });

  return {
    confirmed: true,
    reason: null,
    chargedAmount,
    campaignId: batch.campaignId,
    campaignConfirmed,
  };
}
