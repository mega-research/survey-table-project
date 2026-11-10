import 'server-only';

import { eq } from 'drizzle-orm';

import { db } from '@/db';
import { smsCampaigns, smsSendBatches } from '@/db/schema/sms';

import type { SmsGateway } from '../domain/sms-gateway';
import { getSmsGatewayFor } from './gateway';
import { applySmsRecipientResult } from './recipient-transition';

/**
 * 발송 묶음의 결과 재조정 — 그룹의 메시지를 조회해 결과가 나온 수신자를 전이에 넘긴다.
 *
 * 지금은 최소판이다 — 묶음 하나를 한 번 훑는다. 가짜 회차는 발송 직후 발송 잡이 이것을 한 번
 * 불러 결과를 바로 반영한다. 실제 발송의 재조정 일정(5분 · 1시간 · 24시간 · 73시간, 마지막에
 * 「결과 미확인」으로 닫기)과 과금 합계 확정은 이 함수를 부르는 잡이 맡는다.
 *
 * 결과 반영은 전부 `applySmsRecipientResult` 를 거친다 — 여기서 수신자 · 회차를 직접 고치지 않는다.
 * 그래서 같은 묶음을 몇 번 재조정해도 건수는 한 번만 움직인다.
 */

export interface SmsBatchReconcileResult {
  /** 조회해 본 메시지 수 */
  checked: number;
  /** 실제로 상태가 바뀐 수신자 수 */
  updated: number;
}

export async function reconcileSmsBatch(
  batchId: string,
  deps: { gateway?: SmsGateway } = {},
): Promise<SmsBatchReconcileResult> {
  const [batch] = await db
    .select({
      solapiGroupId: smsSendBatches.solapiGroupId,
      stage: smsSendBatches.stage,
      simulated: smsCampaigns.simulated,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(eq(smsSendBatches.id, batchId))
    .limit(1);
  // 발송되지 않은 묶음에는 조회할 결과가 없다.
  if (!batch || batch.stage !== 'sent' || !batch.solapiGroupId) return { checked: 0, updated: 0 };

  const gateway = deps.gateway ?? getSmsGatewayFor({ simulated: batch.simulated });
  const result: SmsBatchReconcileResult = { checked: 0, updated: 0 };
  let startKey: string | undefined;
  for (;;) {
    const page = await gateway.listGroupMessages(
      batch.solapiGroupId,
      startKey ? { startKey } : undefined,
    );
    for (const message of page.messages) {
      result.checked += 1;
      if (message.recipientId === null) continue;
      const transition = await applySmsRecipientResult({
        recipientId: message.recipientId,
        messageId: message.messageId,
        statusCode: message.statusCode,
        channel: message.channel,
      });
      if (transition.changed) result.updated += 1;
    }
    if (!page.nextKey) return result;
    startKey = page.nextKey;
  }
}
