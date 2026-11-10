import 'server-only';

import { and, eq, inArray } from 'drizzle-orm';

import { db } from '@/db';
import { mailCampaigns, mailRecipients } from '@/db/schema/mail';
import { requestRecipientFallbacks } from './campaign-fallback';
import { getResend } from './resend-client';
import {
  mapResendLastEvent,
  canTransition,
  applyRecipientTransition,
  triggersFallback,
} from './recipient-status-transition';
import type { MailRecipientStatus } from '@/shared/contracts/mail';

export interface StuckRecipient {
  id: string;
  campaignId: string;
  status: MailRecipientStatus;
  resendMessageId: string;
}

/** Resend 조회 결과: 성공 시 lastEvent, 실패 시 error=true (해당 건 skip). */
export interface ResendLookup {
  recipientId: string;
  lastEvent?: string;
  error?: boolean;
}

export interface ReconcileAction {
  recipientId: string;
  campaignId: string;
  prevStatus: MailRecipientStatus;
  newStatus: MailRecipientStatus;
}

/**
 * stuck recipient + Resend 조회 결과를 받아 적용할 전이 목록을 계산한다(순수).
 * 조회 실패/미매핑/역행은 제외.
 */
export function planReconcileTransitions(
  stuck: StuckRecipient[],
  lookups: ResendLookup[],
): ReconcileAction[] {
  const byId = new Map(stuck.map((s) => [s.id, s]));
  const actions: ReconcileAction[] = [];
  for (const lk of lookups) {
    if (lk.error || !lk.lastEvent) continue;
    const recipient = byId.get(lk.recipientId);
    if (!recipient) continue;
    const newStatus = mapResendLastEvent(lk.lastEvent);
    if (!newStatus) continue;
    if (!canTransition(recipient.status, newStatus)) continue;
    actions.push({
      recipientId: recipient.id,
      campaignId: recipient.campaignId,
      prevStatus: recipient.status,
      newStatus,
    });
  }
  return actions;
}

const STUCK_STATUSES: MailRecipientStatus[] = ['queued', 'sending', 'sent'];
const RESEND_LOOKUP_CHUNK = 10;

/**
 * 한 캠페인의 stuck recipient(message_id 보유)를 Resend 실제 상태와 동기화한다.
 * race window로 유실된 webhook 보강용. 정상 캠페인은 stuck 0건 -> Resend 호출 0회.
 */
export async function reconcileCampaignRecipients(
  campaignId: string,
): Promise<{ checked: number; updated: number }> {
  const stuck = await db
    .select({
      id: mailRecipients.id,
      campaignId: mailRecipients.campaignId,
      status: mailRecipients.status,
      resendMessageId: mailRecipients.resendMessageId,
    })
    .from(mailRecipients)
    .where(
      and(
        eq(mailRecipients.campaignId, campaignId),
        inArray(mailRecipients.status, STUCK_STATUSES),
      ),
    );

  const targets: StuckRecipient[] = stuck
    .filter((r) => r.resendMessageId != null)
    .map((r) => ({
      id: r.id,
      campaignId: r.campaignId,
      status: r.status as MailRecipientStatus,
      resendMessageId: r.resendMessageId!,
    }));

  if (targets.length === 0) return { checked: 0, updated: 0 };

  const resend = getResend();
  const lookups: ResendLookup[] = [];
  for (const group of chunk(targets, RESEND_LOOKUP_CHUNK)) {
    const groupLookups = await Promise.all(
      group.map(async (t): Promise<ResendLookup> => {
        try {
          const { data } = await resend.emails.get(t.resendMessageId);
          return { recipientId: t.id, ...(data?.last_event !== undefined ? { lastEvent: data.last_event } : {}) };
        } catch {
          return { recipientId: t.id, error: true };
        }
      }),
    );
    lookups.push(...groupLookups);
  }

  const actions = planReconcileTransitions(targets, lookups);
  const eventAt = new Date();
  let updated = 0;
  const fallbackRecipientIds: string[] = [];

  for (const action of actions) {
    await db.transaction(async (tx) => {
      const [campaign] = await tx
        .select({ id: mailCampaigns.id, fallbackEnabled: mailCampaigns.fallbackEnabled })
        .from(mailCampaigns)
        .where(eq(mailCampaigns.id, action.campaignId))
        .for('update');
      if (!campaign) return;

      const rows = await tx
        .select({
          id: mailRecipients.id,
          campaignId: mailRecipients.campaignId,
          status: mailRecipients.status,
          archivedAt: mailRecipients.archivedAt,
        })
        .from(mailRecipients)
        .where(eq(mailRecipients.id, action.recipientId))
        .for('update');
      const row = rows[0];
      if (!row) return;
      const ok = await applyRecipientTransition(tx, {
        recipientId: row.id,
        campaignId: row.campaignId,
        prevStatus: row.status as MailRecipientStatus,
        newStatus: action.newStatus,
        eventAt,
        recipientArchivedAt: row.archivedAt,
        campaignFallbackEnabled: campaign.fallbackEnabled,
      });
      if (ok) updated += 1;
      if (ok && triggersFallback(action.newStatus)) fallbackRecipientIds.push(row.id);
    });
  }
  // 반송·실패로 바뀐 수신자 — 전이가 커밋된 뒤 다음 순위 주소로 대체 발송을 건다.
  if (fallbackRecipientIds.length > 0) await requestRecipientFallbacks(fallbackRecipientIds);

  return { checked: targets.length, updated };
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
