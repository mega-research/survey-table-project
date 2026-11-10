import 'server-only';

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { decryptPii } from '@/lib/crypto/aes';

import {
  SMS_GATEWAY_ADD_CHUNK,
  type SmsGateway,
  type SmsGatewayMessage,
  type SmsGatewaySendOutcome,
} from '../domain/sms-gateway';
import { planBatchMessages } from './dispatch-plan';
import { getSmsGatewayFor } from './gateway';
import { completeSmsCampaignIfSettled } from './recipient-transition';

/**
 * 발송 묶음 하나를 보낸다 — 발송 잡(`smsCampaignDispatcher`)의 단계들.
 *
 *   prepare        발송 직전 재확인 + 회차를 「발송 중」으로
 *   ensureGroup    묶음에 그룹 id 가 없으면 그룹을 만들고 저장
 *   addMessages    그룹을 조회해 아직 없는 수신자만 넣고 메시지 id 저장
 *   send           그룹 발송(「이미 발송됨」은 성공) → 수신자 접수됨
 *
 * 잡은 단계마다 결과를 저장하고 실패한 단계부터 다시 돈다. 그래서 **어느 단계든 다시 불려도 같은
 * 결과**여야 한다 — 그룹은 묶음에 하나, 수신자는 그룹에 한 번, 발송은 그룹에 한 번.
 * 단계 함수는 묶음 id 만 받고 필요한 것은 그때 표에서 읽는다(잡이 넘긴 값을 믿지 않는다).
 *
 * 로그에는 회차 · 묶음 id 와 건수만 남긴다 — 번호 · 본문 · 링크는 싣지 않는다.
 */

/** 테스트가 게이트웨이를 갈아 끼우는 자리. 운영은 회차의 표식(`simulated`)으로 고른다. */
export interface SmsDispatchDeps {
  gateway?: SmsGateway;
}

/** 건너뛴 수신자에 남기는 이유 */
export const SMS_SKIP_REASON_TARGET_DELETED = '조사 대상이 삭제됨';
export const SMS_SKIP_REASON_OPTED_OUT = '수신거부 번호';
export const SMS_SKIP_REASON_RESPONDED = '응답 완료로 대체 발송 생략';
const SMS_FAIL_REASON_NUMBER_UNREADABLE = '번호를 읽지 못함';

interface BatchContext {
  batchId: string;
  campaignId: string;
  surveyId: string;
  simulated: boolean;
  stage: (typeof smsSendBatches.$inferSelect)['stage'];
  solapiGroupId: string | null;
  campaignStatus: (typeof smsCampaigns.$inferSelect)['status'];
}

async function loadBatchContext(batchId: string): Promise<BatchContext | null> {
  const [row] = await db
    .select({
      batchId: smsSendBatches.id,
      campaignId: smsCampaigns.id,
      surveyId: smsCampaigns.surveyId,
      simulated: smsCampaigns.simulated,
      stage: smsSendBatches.stage,
      solapiGroupId: smsSendBatches.solapiGroupId,
      campaignStatus: smsCampaigns.status,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(eq(smsSendBatches.id, batchId))
    .limit(1);
  return row ?? null;
}

async function requireBatchContext(batchId: string): Promise<BatchContext> {
  const ctx = await loadBatchContext(batchId);
  if (!ctx) throw new Error('발송 묶음을 찾을 수 없습니다.');
  return ctx;
}

function gatewayOf(ctx: BatchContext, deps: SmsDispatchDeps): SmsGateway {
  return deps.gateway ?? getSmsGatewayFor({ simulated: ctx.simulated });
}

function isBatchClosed(ctx: BatchContext): boolean {
  return ctx.stage === 'sent' || ctx.stage === 'rejected';
}

// ─────────────────────────────────────────────────────────────────────────────
// 1) prepare
// ─────────────────────────────────────────────────────────────────────────────

export interface SmsBatchPrepareResult {
  campaignId: string;
  surveyId: string;
  simulated: boolean;
  /** 아직 보낼 수신자 수(대기 + 묶음에 넣음) */
  pending: number;
  /** 이번 재확인에서 건너뛴 수신자 수 */
  skipped: number;
}

/**
 * 발송 직전 재확인 + 회차를 「발송 중」으로. 보낼 것이 없는 묶음(이미 발송됨 · 접수 실패 · 취소된
 * 회차 · 없는 묶음)이면 null — 잡은 그대로 끝낸다.
 *
 * 재확인은 회차를 만든 뒤 바뀐 사정을 본다 — **조사 대상이 지워진 수신자**와 **그사이 문자
 * 수신거부 번호가 된 수신자**(엑셀 들여오기 · 080 목록 · 다른 회차의 발송 결과)를 건너뛴다.
 * 수신거부 대조는 수신자의 blind index 와 목록의 blind index 다(평문 없음). 다음 순위 번호로
 * 바꿔 보내지는 않는다 — 번호를 고르는 일은 회차를 만들 때의 번호 판정이 이미 했다.
 * **대체 회차**는 하나를 더 본다 — 대체 수신자를 넣은 뒤 응답을 끝낸 대상(`skipped_unsubscribed` +
 * 이유 + 건수). 단체 · 단건은 응답자에게 일부러 보내는 경우가 있어 응답 완료를 거르지 않는다.
 */
export async function prepareSmsBatchDispatch(
  batchId: string,
): Promise<SmsBatchPrepareResult | null> {
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select({ campaignId: smsSendBatches.campaignId, stage: smsSendBatches.stage })
      .from(smsSendBatches)
      .where(eq(smsSendBatches.id, batchId))
      .limit(1);
    if (!batch) return null;

    const [campaign] = await tx
      .select({
        id: smsCampaigns.id,
        surveyId: smsCampaigns.surveyId,
        simulated: smsCampaigns.simulated,
        status: smsCampaigns.status,
        kind: smsCampaigns.kind,
      })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, batch.campaignId))
      .for('update');
    if (!campaign) return null;
    if (campaign.status === 'cancelled' || campaign.status === 'rejected') return null;
    if (batch.stage === 'sent' || batch.stage === 'rejected') return null;

    const now = new Date();
    const skippedRows = await tx
      .update(smsRecipients)
      .set({
        status: 'skipped_unsubscribed',
        errorReason: SMS_SKIP_REASON_TARGET_DELETED,
        updatedAt: now,
      })
      .where(
        and(
          eq(smsRecipients.batchId, batchId),
          eq(smsRecipients.status, 'queued'),
          isNull(smsRecipients.contactTargetId),
        ),
      )
      .returning({ id: smsRecipients.id });

    const optedOutRows = await tx
      .update(smsRecipients)
      .set({
        status: 'skipped_unsubscribed',
        errorReason: SMS_SKIP_REASON_OPTED_OUT,
        updatedAt: now,
      })
      .where(
        and(
          eq(smsRecipients.batchId, batchId),
          eq(smsRecipients.status, 'queued'),
          sql`EXISTS (
            SELECT 1 FROM sms_optout_numbers AS o
             WHERE o.phone_blind_index = ${smsRecipients.phoneBlindIndex}
          )`,
        ),
      )
      .returning({ id: smsRecipients.id });

    // 대체 발송은 응답을 받으려는 재시도다 — 대체 수신자를 넣은 뒤 발송 전에 응답을 마친 대상에게는
    // 보내지 않는다. 단체 · 단건은 응답자에게 일부러 보내는 경우가 있어 거르지 않는다.
    const respondedRows =
      campaign.kind === 'fallback'
        ? await tx
            .update(smsRecipients)
            .set({
              status: 'skipped_unsubscribed',
              errorReason: SMS_SKIP_REASON_RESPONDED,
              updatedAt: now,
            })
            .where(
              and(
                eq(smsRecipients.batchId, batchId),
                eq(smsRecipients.status, 'queued'),
                sql`EXISTS (
                  SELECT 1 FROM contact_targets AS t
                   WHERE t.id = ${smsRecipients.contactTargetId}
                     AND t.responded_at IS NOT NULL
                )`,
              ),
            )
            .returning({ id: smsRecipients.id })
        : [];
    const skipped = skippedRows.length + optedOutRows.length + respondedRows.length;

    await tx
      .update(smsCampaigns)
      .set({
        status: 'sending',
        startedAt: sql`COALESCE(${smsCampaigns.startedAt}, now())`,
        skippedUnsubscribedCount: sql`${smsCampaigns.skippedUnsubscribedCount} + ${skipped}`,
        updatedAt: now,
      })
      .where(eq(smsCampaigns.id, campaign.id));

    const [pendingRow] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(smsRecipients)
      .where(
        and(
          eq(smsRecipients.batchId, batchId),
          inArray(smsRecipients.status, ['queued', 'sending']),
        ),
      );
    const pending = pendingRow?.n ?? 0;

    // 보낼 수신자가 남지 않았으면(전원 건너뜀) 묶음을 닫고 회차 완료를 본다.
    if (pending === 0) {
      await tx
        .update(smsSendBatches)
        .set({ stage: 'sent', sentAt: now, updatedAt: now })
        .where(eq(smsSendBatches.id, batchId));
      await completeSmsCampaignIfSettled(tx, campaign.id);
    }

    return {
      campaignId: campaign.id,
      surveyId: campaign.surveyId,
      simulated: campaign.simulated,
      pending,
      skipped,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2) ensureGroup
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 묶음에 그룹 id 가 없으면 그룹을 만들고 저장한다. 이미 있으면 그것을 돌려준다.
 * 그룹을 만든 뒤 저장 전에 죽으면 발송되지 않은 빈 그룹이 서비스에 하나 남는다(24시간 뒤 스스로
 * 지워진다) — 다시 돌 때 새 그룹을 만들어 쓴다. 문자가 두 번 나가지는 않는다.
 */
export async function ensureSmsBatchGroup(
  batchId: string,
  deps: SmsDispatchDeps = {},
): Promise<{ groupId: string; created: boolean }> {
  const ctx = await requireBatchContext(batchId);
  if (ctx.solapiGroupId) return { groupId: ctx.solapiGroupId, created: false };

  const { groupId } = await gatewayOf(ctx, deps).createGroup({
    campaignId: ctx.campaignId,
    batchId,
  });
  const saved = await db
    .update(smsSendBatches)
    .set({ solapiGroupId: groupId, updatedAt: new Date() })
    .where(and(eq(smsSendBatches.id, batchId), isNull(smsSendBatches.solapiGroupId)))
    .returning({ id: smsSendBatches.id });
  if (saved.length > 0) return { groupId, created: true };

  // 그사이 다른 실행이 먼저 저장했다 — 그 그룹을 쓴다.
  const again = await requireBatchContext(batchId);
  if (!again.solapiGroupId) throw new Error('발송 묶음의 그룹을 저장하지 못했습니다.');
  return { groupId: again.solapiGroupId, created: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3) addMessages
// ─────────────────────────────────────────────────────────────────────────────

export interface SmsBatchAddResult {
  /** 이번에 그룹에 넣은 수신자 */
  added: number;
  /** 그룹에 이미 들어 있어 메시지 id 만 받아 적은 수신자 */
  adopted: number;
  /** 넣다가 실패로 닫은 수신자(서비스가 거부 · 번호를 읽지 못함) */
  failed: number;
}

async function listAllGroupMessages(gateway: SmsGateway, groupId: string) {
  const all: { messageId: string; recipientId: string | null }[] = [];
  let startKey: string | undefined;
  for (;;) {
    const page = await gateway.listGroupMessages(groupId, startKey ? { startKey } : undefined);
    for (const m of page.messages) all.push({ messageId: m.messageId, recipientId: m.recipientId });
    if (!page.nextKey) return all;
    startKey = page.nextKey;
  }
}

/** 수신자에 메시지 id 를 적고 「묶음에 넣음」으로. 아직 끝나지 않은 수신자만 건드린다. */
async function saveMessageIds(pairs: readonly { recipientId: string; messageId: string }[]) {
  if (pairs.length === 0) return;
  const values = sql.join(
    pairs.map((p) => sql`(${p.recipientId}::uuid, ${p.messageId})`),
    sql`, `,
  );
  await db.execute(sql`
    UPDATE sms_recipients AS r
       SET solapi_message_id = v.message_id,
           status = 'sending',
           updated_at = now()
      FROM (VALUES ${values}) AS v(recipient_id, message_id)
     WHERE r.id = v.recipient_id
       AND r.status IN ('queued', 'sending')
  `);
}

/** 넣지 못한 수신자를 「우리 쪽 문제」 실패로 닫고 회차 건수를 맞춘다. */
async function failRecipientsOnAdd(
  campaignId: string,
  failures: readonly { recipientId: string; statusCode: string | null; reason: string | null }[],
): Promise<number> {
  if (failures.length === 0) return 0;
  return db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, campaignId))
      .for('update');
    const now = new Date();
    let closed = 0;
    for (const failure of failures) {
      const rows = await tx
        .update(smsRecipients)
        .set({
          status: 'failed',
          statusCode: failure.statusCode,
          failureCategory: 'platform',
          errorReason: failure.reason,
          failedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(smsRecipients.id, failure.recipientId),
            inArray(smsRecipients.status, ['queued', 'sending']),
          ),
        )
        .returning({ id: smsRecipients.id });
      closed += rows.length;
    }
    if (closed > 0) {
      await tx
        .update(smsCampaigns)
        .set({ failedCount: sql`${smsCampaigns.failedCount} + ${closed}`, updatedAt: now })
        .where(eq(smsCampaigns.id, campaignId));
    }
    return closed;
  });
}

/**
 * 그룹을 조회해 **아직 없는 수신자만** 넣고 메시지 id 를 저장한다.
 * 넣은 뒤 응답이 끊겨 다시 불려도, 그룹에 이미 든 수신자는 다시 넣지 않고 그 id 를 받아 적는다.
 */
export async function addSmsBatchMessages(
  batchId: string,
  deps: SmsDispatchDeps = {},
): Promise<SmsBatchAddResult> {
  const ctx = await requireBatchContext(batchId);
  if (isBatchClosed(ctx)) return { added: 0, adopted: 0, failed: 0 };
  if (!ctx.solapiGroupId) throw new Error('발송 묶음에 그룹이 없습니다.');
  const groupId = ctx.solapiGroupId;
  const gateway = gatewayOf(ctx, deps);

  const [recipients, groupMessages, senderRow] = await Promise.all([
    db
      .select({
        id: smsRecipients.id,
        solapiMessageId: smsRecipients.solapiMessageId,
        phoneCipher: smsRecipients.phoneCipher,
        sentTitle: smsRecipients.sentTitle,
        sentBody: smsRecipients.sentBody,
      })
      .from(smsRecipients)
      .where(
        and(
          eq(smsRecipients.batchId, batchId),
          inArray(smsRecipients.status, ['queued', 'sending']),
        ),
      )
      .orderBy(asc(smsRecipients.id)),
    listAllGroupMessages(gateway, groupId),
    db
      .select({ sender: smsCampaigns.senderNumberSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .limit(1),
  ]);
  const sender = senderRow[0]?.sender ?? '';

  const plan = planBatchMessages(recipients, groupMessages);
  await saveMessageIds(plan.toAdopt);

  const byId = new Map(recipients.map((r) => [r.id, r]));
  const failures: { recipientId: string; statusCode: string | null; reason: string | null }[] = [];
  const messages: SmsGatewayMessage[] = [];
  for (const recipientId of plan.toAdd) {
    const recipient = byId.get(recipientId);
    if (!recipient) continue;
    let to: string;
    try {
      to = decryptPii(recipient.phoneCipher);
    } catch {
      failures.push({ recipientId, statusCode: null, reason: SMS_FAIL_REASON_NUMBER_UNREADABLE });
      continue;
    }
    messages.push({
      recipientId,
      to,
      from: sender,
      subject: recipient.sentTitle,
      text: recipient.sentBody,
    });
  }

  let added = 0;
  for (let i = 0; i < messages.length; i += SMS_GATEWAY_ADD_CHUNK) {
    const result = await gateway.addMessages(groupId, messages.slice(i, i + SMS_GATEWAY_ADD_CHUNK));
    await saveMessageIds(result.accepted);
    added += result.accepted.length;
    for (const rejected of result.rejected) {
      failures.push({ recipientId: rejected.recipientId, statusCode: rejected.statusCode, reason: null });
    }
  }

  const failed = await failRecipientsOnAdd(ctx.campaignId, failures);

  await db
    .update(smsSendBatches)
    .set({ stage: 'messages_added', updatedAt: new Date() })
    .where(and(eq(smsSendBatches.id, batchId), eq(smsSendBatches.stage, 'created')));

  return { added, adopted: plan.toAdopt.length, failed };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4) send
// ─────────────────────────────────────────────────────────────────────────────

export interface SmsBatchSendResult {
  /** skipped = 이미 닫힌 묶음이거나 보낼 수신자가 없어 서비스를 부르지 않았다 */
  outcome: SmsGatewaySendOutcome | 'skipped';
  /** 이번에 「접수됨」으로 바뀐 수신자 */
  sent: number;
}

/**
 * 그룹을 발송하고 수신자를 「접수됨」으로 바꾼다. 「이미 발송됨」은 성공이다 — 발송은 됐는데 우리
 * 표에 적기 전에 죽은 경우라, 다시 불렸을 때 적기만 마저 한다.
 *
 * 서비스가 그룹을 접수 실패(잔액 · 하루 한도)로 돌려주면 `SmsGatewayError` 가 그대로 올라간다 —
 * 묶음 · 회차를 「접수 실패」로 닫고 수신자 전원을 「우리 쪽 문제」로 적는 처리는 이 호출을 감싸
 * `isSmsGatewayRejection` 으로 가른다.
 */
export async function sendSmsBatch(
  batchId: string,
  deps: SmsDispatchDeps = {},
): Promise<SmsBatchSendResult> {
  const ctx = await requireBatchContext(batchId);
  if (isBatchClosed(ctx)) return { outcome: 'skipped', sent: 0 };
  if (!ctx.solapiGroupId) throw new Error('발송 묶음에 그룹이 없습니다.');

  const [sendingRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(and(eq(smsRecipients.batchId, batchId), eq(smsRecipients.status, 'sending')));
  const hasMessages = (sendingRow?.n ?? 0) > 0;

  // 넣은 메시지가 하나도 없는 그룹(전원 실패)은 보내지 않는다 — 묶음만 닫는다.
  const outcome: SmsBatchSendResult['outcome'] = hasMessages
    ? (await gatewayOf(ctx, deps).sendGroup(ctx.solapiGroupId)).outcome
    : 'skipped';

  const sent = await db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const now = new Date();
    await tx
      .update(smsSendBatches)
      .set({ stage: 'sent', sentAt: now, updatedAt: now })
      .where(and(eq(smsSendBatches.id, batchId), inArray(smsSendBatches.stage, ['created', 'messages_added'])));
    const rows = await tx
      .update(smsRecipients)
      .set({ status: 'sent', sentAt: now, updatedAt: now })
      .where(and(eq(smsRecipients.batchId, batchId), eq(smsRecipients.status, 'sending')))
      .returning({ id: smsRecipients.id });
    await tx
      .update(smsCampaigns)
      .set({ sentCount: sql`${smsCampaigns.sentCount} + ${rows.length}`, updatedAt: now })
      .where(eq(smsCampaigns.id, ctx.campaignId));
    await completeSmsCampaignIfSettled(tx, ctx.campaignId);
    return rows.length;
  });

  return { outcome, sent };
}
