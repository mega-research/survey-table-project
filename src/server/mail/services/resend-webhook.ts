import { and, eq, isNull } from 'drizzle-orm';
import 'server-only';

import { type DbTransaction as Tx, db } from '@/db';
import { mailCampaigns, mailRecipients, webhookEvents } from '@/db/schema/mail';
import { requestRecipientFallbacks } from './campaign-fallback';
import {
  applyRecipientTransition,
  mapResendWebhookType,
  triggersFallback,
} from './recipient-status-transition';
import type { MailRecipientStatus } from '@/shared/contracts/mail';

async function applyResendEvent(
  tx: Tx,
  resendMessageId: string,
  eventType: string,
  createdAtRaw: string,
  tags?: Record<string, string>,
): Promise<string | null> {
  const newStatus = mapResendWebhookType(eventType);
  if (!newStatus) return null;

  const eventAt = new Date(createdAtRaw);
  if (Number.isNaN(eventAt.getTime())) eventAt.setTime(Date.now());

  const rows = await tx
    .select({
      id: mailRecipients.id,
      campaignId: mailRecipients.campaignId,
      resendMessageId: mailRecipients.resendMessageId,
    })
    .from(mailRecipients)
    .where(eq(mailRecipients.resendMessageId, resendMessageId));
  let candidate = rows[0];
  if (!candidate && tags?.['recipient_id'] && tags['campaign_id']) {
    const taggedRows = await tx
      .select({
        id: mailRecipients.id,
        campaignId: mailRecipients.campaignId,
        resendMessageId: mailRecipients.resendMessageId,
      })
      .from(mailRecipients)
      .where(
        and(
          eq(mailRecipients.id, tags['recipient_id']),
          eq(mailRecipients.campaignId, tags['campaign_id']),
        ),
      );
    candidate = taggedRows[0];
  }
  if (!candidate) return null;

  const [campaign] = await tx
    .select({ id: mailCampaigns.id, fallbackEnabled: mailCampaigns.fallbackEnabled })
    .from(mailCampaigns)
    .where(eq(mailCampaigns.id, candidate.campaignId))
    .for('update');
  if (!campaign) return null;

  const [row] = await tx
    .select({
      id: mailRecipients.id,
      campaignId: mailRecipients.campaignId,
      status: mailRecipients.status,
      archivedAt: mailRecipients.archivedAt,
      resendMessageId: mailRecipients.resendMessageId,
    })
    .from(mailRecipients)
    .where(eq(mailRecipients.id, candidate.id))
    .for('update');
  if (!row || row.campaignId !== candidate.campaignId) return null;

  if (row.resendMessageId !== resendMessageId) {
    if (row.resendMessageId !== null || row.status !== 'sending') return null;
    await tx
      .update(mailRecipients)
      .set({ resendMessageId, updatedAt: new Date() })
      .where(and(eq(mailRecipients.id, row.id), isNull(mailRecipients.resendMessageId)));
  }

  const applied = await applyRecipientTransition(tx, {
    recipientId: row.id,
    campaignId: row.campaignId,
    prevStatus: row.status as MailRecipientStatus,
    newStatus,
    eventAt,
    recipientArchivedAt: row.archivedAt,
    campaignFallbackEnabled: campaign.fallbackEnabled,
  });
  // 반송·실패로 바뀐 수신자 — 커밋 뒤 다음 순위 주소로 대체 발송을 건다.
  return applied && triggersFallback(newStatus) ? row.id : null;
}

/** 검증된 Resend 이벤트를 recipient 상태와 campaign 집계에 반영한다. */
export async function processResendEvent(
  resendMessageId: string,
  eventType: string,
  createdAtRaw: string,
  tags?: Record<string, string>,
): Promise<void> {
  const fallbackRecipientId = await db.transaction((tx) =>
    applyResendEvent(tx, resendMessageId, eventType, createdAtRaw, tags),
  );
  if (fallbackRecipientId) await requestRecipientFallbacks([fallbackRecipientId]);
}

export interface VerifiedResendWebhookEvent {
  id: string;
  type: string;
  createdAt: string;
  resendMessageId?: string;
  tags?: Record<string, string>;
}

/**
 * webhook dedupe 기록과 recipient 전이를 한 transaction으로 커밋한다.
 * 전이 실패 시 dedupe insert도 rollback되어 provider retry가 이벤트를 다시 처리할 수 있다.
 */
export async function processResendWebhookEvent(
  event: VerifiedResendWebhookEvent,
): Promise<'processed' | 'deduped' | 'ignored'> {
  const outcome = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(webhookEvents)
      .values({ id: event.id, source: 'resend', eventType: event.type })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (inserted.length === 0) return { result: 'deduped' as const, fallbackRecipientId: null };
    if (!event.resendMessageId || !mapResendWebhookType(event.type)) {
      return { result: 'ignored' as const, fallbackRecipientId: null };
    }

    const fallbackRecipientId = await applyResendEvent(
      tx,
      event.resendMessageId,
      event.type,
      event.createdAt,
      event.tags,
    );
    return { result: 'processed' as const, fallbackRecipientId };
  });
  if (outcome.fallbackRecipientId) await requestRecipientFallbacks([outcome.fallbackRecipientId]);
  return outcome.result;
}
