import 'server-only';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import { classifySmsStatusCode } from '@/lib/sms/result-classification';

import type { SmsGateway, SmsGatewayMessageState } from '../domain/sms-gateway';
import { requestSmsRecipientFallbacks } from './campaign-fallback';
import { getSmsGatewayFor } from './gateway';
import { applySmsRecipientResult, isSmsRecipientId } from './recipient-transition';

/**
 * 발송 묶음의 결과 재조정 — 그룹의 메시지를 조회해 결과가 나온 수신자를 전이에 넘긴다.
 *
 * 재조정 잡(`smsCampaignReconciler`)이 발송 뒤 5분 · 1시간 · 24시간 · 73시간에 이 함수를 부르고,
 * 가짜 회차는 발송 잡이 발송 직후 한 번 부른다. 마지막 회에도 결과가 없는 수신자를 「결과 미확인」
 * 으로 닫는 것은 잡이 `closeUnconfirmedSmsRecipients` 로 따로 한다.
 *
 * 결과 반영은 전부 `applySmsRecipientResult` 를 **조회 출처**(`source: 'lookup'`)로 거친다 — 여기서
 * 수신자 · 회차를 직접 고치지 않는다. 그래서 같은 묶음을 몇 번 재조정해도 건수는 한 번만 움직이고,
 * 웹훅이 먼저 적어 둔 결과가 조회와 다르면 조회로 덮인다(웹훅은 본문 서명이 없어 조회로 한 번 확인한다).
 *
 * 그룹의 메시지를 전부 훑는다(이미 끝난 수신자 포함 — 덮을 것이 있는지 봐야 한다). 한 번이라도
 * 「그룹의 모든 메시지가 종결이고 우리 쪽에도 기다리는 수신자가 없다」가 되면 그 묶음은 조회로 확인이
 * 끝난 것이라, 잡은 남은 회차를 돌지 않는다(`pending === 0 && remaining === 0`).
 *
 * **다음 순위로 보내기는 여기서 나간다.** 조회가 「없는 번호」라고 한 수신자 — 이번 조회로 정해졌든,
 * 웹훅이 먼저 적어 둔 것을 조회가 같다고 확인했든 — 를 모아 대체 발송을 요청한다
 * (`requestSmsRecipientFallbacks` — 처리 대기 표식이 남은 수신자만 처리한다). 웹훅만으로는 문자가
 * 나가지 않는다. 요청이 실패해도 재조정 결과는 그대로이고, 표식이 남아 스위퍼가 다시 본다.
 */

export interface SmsBatchReconcileResult {
  /** 조회해 본 메시지 수 */
  checked: number;
  /** 실제로 상태가 바뀐 수신자 수(처음 정해진 것 + 조회가 덮은 것) */
  updated: number;
  /** 그중 조회가 저장된 결과를 덮은 수 */
  corrected: number;
  /** 조회가 아직 결과 없음(접수 · 이통사 접수)이라고 한 메시지 수 */
  pending: number;
  /** 조회 뒤에도 이 묶음에서 결과를 기다리는 수신자 수 */
  remaining: number;
}

const EMPTY: SmsBatchReconcileResult = { checked: 0, updated: 0, corrected: 0, pending: 0, remaining: 0 };

/** 재조정 잡이 묶음을 돌기 전에 읽는 것 — 가짜 회차인가, 조회할 그룹이 있는가. */
export interface SmsBatchReconcileTarget {
  campaignId: string;
  simulated: boolean;
}

/** 재조정할 묶음인가. 발송되지 않았거나 없는 묶음이면 null. */
export async function loadSmsBatchReconcileTarget(
  batchId: string,
): Promise<SmsBatchReconcileTarget | null> {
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
  if (!batch || batch.stage !== 'sent' || !batch.solapiGroupId) return null;
  return { campaignId: batch.campaignId, simulated: batch.simulated };
}

function isDeadNumberCode(statusCode: string): boolean {
  const classification = classifySmsStatusCode(statusCode);
  return classification.kind === 'failed' && classification.category === 'dead_number';
}

async function countAwaitingRecipients(batchId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(and(eq(smsRecipients.batchId, batchId), inArray(smsRecipients.status, ['sending', 'sent'])));
  return row?.n ?? 0;
}

/**
 * 조회 결과가 우리 기록과 이미 같은 메시지의 id 들 — 전이를 부르지 않고 넘긴다.
 *
 * 재조정은 회차마다 그룹 전체를 다시 읽으므로 대부분의 줄은 이미 반영된 결과다. 그 줄마다 회차
 * 잠금을 쥐는 트랜잭션을 열면 큰 회차에서 한 번의 조회가 몇 분을 쓴다. 여기서 거르는 것은 전이가
 * 어차피 「이미 끝남」으로 돌려줄 줄뿐이고(받음 · 실패로 끝났고 메시지 id · 상태코드 · 받은 방식이
 * 같다), 끝난 결과를 바꿀 수 있는 것은 조회뿐이라 읽은 뒤에 그 결과가 달라질 일이 없다.
 */
async function loadAlreadyAppliedMessageIds(
  messages: readonly SmsGatewayMessageState[],
): Promise<Set<string>> {
  const recipientIds = messages.map((m) => m.recipientId).filter(isSmsRecipientId);
  if (recipientIds.length === 0) return new Set();
  const rows = await db
    .select({
      id: smsRecipients.id,
      status: smsRecipients.status,
      solapiMessageId: smsRecipients.solapiMessageId,
      statusCode: smsRecipients.statusCode,
      deliveryChannel: smsRecipients.deliveryChannel,
    })
    .from(smsRecipients)
    .where(inArray(smsRecipients.id, recipientIds));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const applied = new Set<string>();
  for (const message of messages) {
    const stored = message.recipientId ? byId.get(message.recipientId.toLowerCase()) : undefined;
    if (!stored) continue;
    if (stored.status !== 'delivered' && stored.status !== 'failed') continue;
    if (stored.solapiMessageId !== message.messageId) continue;
    if (stored.statusCode !== message.statusCode) continue;
    // 실패에는 받은 방식이 없다. 받음은 조회가 방식을 모르거나(null) 저장된 것과 같아야 같은 결과다.
    const sameChannel =
      stored.status === 'failed' ||
      message.channel === null ||
      message.channel === stored.deliveryChannel;
    if (sameChannel) applied.add(message.messageId);
  }
  return applied;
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
  if (!batch || batch.stage !== 'sent' || !batch.solapiGroupId) return { ...EMPTY };

  const gateway = deps.gateway ?? getSmsGatewayFor({ simulated: batch.simulated });
  const result: SmsBatchReconcileResult = { ...EMPTY };
  /** 조회가 「없는 번호」라고 확인해 준 수신자 */
  const confirmedDead: string[] = [];
  let startKey: string | undefined;
  for (;;) {
    const page = await gateway.listGroupMessages(
      batch.solapiGroupId,
      startKey ? { startKey } : undefined,
    );
    const settled = page.messages.filter(
      (m) => classifySmsStatusCode(m.statusCode).kind !== 'pending',
    );
    result.checked += page.messages.length;
    result.pending += page.messages.length - settled.length;
    const alreadyApplied = await loadAlreadyAppliedMessageIds(settled);
    for (const message of settled) {
      if (!isSmsRecipientId(message.recipientId)) continue;
      const recipientId = message.recipientId.toLowerCase();
      const dead = isDeadNumberCode(message.statusCode);
      if (alreadyApplied.has(message.messageId)) {
        // 웹훅(또는 앞 조회)이 적어 둔 결과와 조회가 같다 — 없는 번호면 이것으로 확인이 끝난다.
        if (dead) confirmedDead.push(recipientId);
        continue;
      }
      const transition = await applySmsRecipientResult({
        recipientId: message.recipientId,
        messageId: message.messageId,
        statusCode: message.statusCode,
        channel: message.channel,
        source: 'lookup',
      });
      if (transition.changed) {
        result.updated += 1;
        if (transition.overrode) result.corrected += 1;
      }
      // 조회로 정해졌거나(changed) 이미 같은 결과로 끝나 있던(settled) 없는 번호. 짝이 맞지 않는
      // 줄(mismatch)은 확인이 아니다.
      if (dead && (transition.changed || transition.reason === 'settled')) {
        confirmedDead.push(recipientId);
      }
    }
    if (!page.nextKey) break;
    startKey = page.nextKey;
  }
  result.remaining = await countAwaitingRecipients(batchId);

  // 전이가 전부 커밋된 뒤 — 조회로 확인된 없는 번호에 다음 순위 번호로 한 통 더.
  if (confirmedDead.length > 0) {
    try {
      await requestSmsRecipientFallbacks(confirmedDead);
    } catch (err) {
      logger.error({ err, batchId }, '[sms-fallback] 대체 발송 요청 실패 — 표식이 남아 스위퍼가 다시 본다');
    }
  }
  return result;
}
