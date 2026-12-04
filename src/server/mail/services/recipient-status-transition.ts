import { and, eq, isNull, sql } from 'drizzle-orm';
import 'server-only';

import type { DbTransaction as Tx } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { mailRecipients } from '@/db/schema/mail';
import type { MailRecipientStatus } from '@/shared/contracts/mail';

/**
 * newStatus 기준 역행 가드. webhook(eventType->status)과 reconcile(last_event->status)이
 * 동일한 newStatus에 대해 동일한 allowedPrev를 공유하기 위한 단일 출처.
 */
export const STATUS_ALLOWED_PREV: Partial<Record<MailRecipientStatus, MailRecipientStatus[]>> = {
  sent: ['queued', 'sending'],
  delivered: ['queued', 'sending', 'sent'],
  opened: ['queued', 'sending', 'sent', 'delivered'],
  bounced: ['queued', 'sending', 'sent', 'delivered', 'opened'],
  complained: ['queued', 'sending', 'sent', 'delivered', 'opened'],
  failed: ['queued', 'sending', 'sent'],
};

/** 대체 발송을 일으키는 수신자 상태. 스팸 신고(complained)는 수신거부라 넣지 않는다. */
export const FALLBACK_TRIGGER_STATUSES: readonly MailRecipientStatus[] = ['bounced', 'failed'];

/** 수신자 상태가 대체 발송을 일으키는가. */
export function triggersFallback(status: MailRecipientStatus): boolean {
  return FALLBACK_TRIGGER_STATUSES.includes(status);
}

/** prev -> next 전이가 허용되는지(역행/중복이면 false). */
export function canTransition(prev: MailRecipientStatus, next: MailRecipientStatus): boolean {
  return STATUS_ALLOWED_PREV[next]?.includes(prev) ?? false;
}

/** Resend webhook payload type -> 우리 status. 미매핑(delivery_delayed 등)은 null. */
export function mapResendWebhookType(eventType: string): MailRecipientStatus | null {
  switch (eventType) {
    case 'email.sent':
      return 'sent';
    case 'email.delivered':
      return 'delivered';
    case 'email.opened':
      return 'opened';
    case 'email.bounced':
      return 'bounced';
    case 'email.complained':
      return 'complained';
    default:
      return null;
  }
}

/** Resend GetEmail last_event -> 우리 status. 미전달/대기 상태는 null(변동 없음). */
export function mapResendLastEvent(lastEvent: string): MailRecipientStatus | null {
  switch (lastEvent) {
    case 'sent':
      return 'sent';
    case 'delivered':
      return 'delivered';
    case 'opened':
    case 'clicked':
      return 'opened';
    case 'bounced':
      return 'bounced';
    case 'complained':
      return 'complained';
    case 'failed':
    case 'canceled':
      return 'failed';
    case 'suppressed':
      return 'bounced';
    default:
      // queued, scheduled, delivery_delayed -> 아직 발송 미확정, 변동 없음
      return null;
  }
}

/** status별 타임스탬프 컬럼 채움. */
export function buildTimestampUpdate(
  status: MailRecipientStatus,
  at: Date,
): Partial<typeof mailRecipients.$inferInsert> {
  switch (status) {
    case 'sent':
      return { sentAt: at };
    case 'delivered':
      return { deliveredAt: at };
    case 'opened':
      return { openedAt: at };
    case 'bounced':
      return { bouncedAt: at };
    case 'complained':
      return { complainedAt: at };
    default:
      return {};
  }
}

/**
 * 캠페인이 종료 조건(미발송·발신중 0건)에 도달했으면 status를 finalize한다.
 *   - queued_count=0 AND sent_count=0 이고 보관되지 않은 회차만
 *   - bounced/failed/complained 가 하나라도 있으면 'partial', 아니면 'completed'
 *   - 'sending' 회차를 끝내고, 이미 끝난 회차는 집계가 바뀌면 같은 규칙으로 다시 맞춘다(끝난 시각은 그대로) —
 *     'completed' 에 늦은 반송 · 신고가 와 오류가 생기면 'partial', 'partial' 의 오류가 보관으로 0건이 되면
 *     'completed'. 같은 규칙인데 늦게 바뀐 집계만 빠지면 목록의 상태와 오류 수가 어긋난다
 *
 * webhook/reconcile(applyRecipientTransition)뿐 아니라 dispatch에서 전건 failed로
 * 끝난 캠페인(webhook 미도착)도 직접 종결시키기 위한 공용 진입점이다.
 */
export async function finalizeCampaignIfDone(tx: Tx, campaignId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE mail_campaigns
    SET status = CASE
            WHEN bounced_count + failed_count + complained_count > 0 THEN 'partial'
            ELSE 'completed'
          END,
        completed_at = COALESCE(completed_at, now()),
        updated_at = now()
    WHERE id = ${campaignId}
      AND (
        status = 'sending'
        OR (status = 'completed' AND bounced_count + failed_count + complained_count > 0)
        OR (status = 'partial' AND bounced_count + failed_count + complained_count = 0)
      )
      AND archived_at IS NULL
      AND queued_count = 0
      AND sent_count = 0
  `);
}

/**
 * 단일 트랜잭션 안에서 recipient status를 newStatus로 전이하고 campaign 카운터를
 * atomic delta로 갱신한 뒤 finalize를 판정한다. 호출자는 row를 FOR UPDATE로 잠근 뒤
 * prevStatus와 회차의 fallback_enabled를 넘겨야 한다. 역행/중복(canTransition=false)이면 no-op하고 false 반환.
 *
 * webhook 핸들러(resend route)와 reconcile이 공유한다.
 */
export async function applyRecipientTransition(
  tx: Tx,
  args: {
    recipientId: string;
    campaignId: string;
    prevStatus: MailRecipientStatus;
    newStatus: MailRecipientStatus;
    eventAt: Date;
    recipientArchivedAt: Date | null;
    /**
     * 회차의 「다음 순위로 보내기」(mail_campaigns.fallback_enabled). 호출자가 회차 행을 잠글 때 함께 읽어
     * 넘긴다 — 꺼진 회차는 반송·거부로 바뀌어도 처리 대기 표식을 남기지 않는다.
     */
    campaignFallbackEnabled: boolean;
  },
): Promise<boolean> {
  const {
    recipientId,
    campaignId,
    prevStatus,
    newStatus,
    eventAt,
    recipientArchivedAt,
    campaignFallbackEnabled,
  } = args;
  if (!canTransition(prevStatus, newStatus)) return false;

  await tx
    .update(mailRecipients)
    .set({
      status: newStatus,
      ...buildTimestampUpdate(newStatus, eventAt),
      // 대체 발송 처리 대기 — 전이와 같은 트랜잭션에 남겨, 커밋 뒤 대체 발송 등록이 빠져도
      // 정기 점검이 다시 처리한다(campaign-fallback). 보관된 수신자와 「다음 순위로 보내기」를 끈
      // 회차의 수신자는 대체 발송하지 않으므로 표식도 남기지 않는다.
      ...(triggersFallback(newStatus) && recipientArchivedAt === null && campaignFallbackEnabled
        ? { fallbackPendingAt: new Date() }
        : {}),
      ...(prevStatus === 'sending'
        ? {
            sendAttemptedAt: null,
            sendLeaseToken: null,
            sendLeaseExpiresAt: null,
            sendPayloadSnapshot: null,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(mailRecipients.id, recipientId));

  // 신고(complained)는 수신거부 동급 취급 (2026-08-27 결정) — 컨택의 unsubscribed_at 을
  // 세워 이후 단체·단건 발송 제외와 수신거부자 명단에 수렴시킨다. 이미 해지된 컨택은
  // 최초 해지 시각을 유지한다. 보관(archived) 회차의 신고도 컨택 차원 사실이므로 반영.
  if (newStatus === 'complained') {
    const [recipientRef] = await tx
      .select({ contactTargetId: mailRecipients.contactTargetId })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, recipientId));
    if (recipientRef?.contactTargetId) {
      await tx
        .update(contactTargets)
        .set({ unsubscribedAt: eventAt, updatedAt: new Date() })
        .where(
          and(
            eq(contactTargets.id, recipientRef.contactTargetId),
            isNull(contactTargets.unsubscribedAt),
          ),
        );
    }
  }

  if (recipientArchivedAt !== null) return true;

  await tx.execute(sql`
    UPDATE mail_campaigns
    SET
      queued_count    = queued_count    - CASE WHEN ${prevStatus} IN ('queued', 'sending') THEN 1 ELSE 0 END,
      sent_count      = sent_count      - CASE WHEN ${prevStatus} = 'sent'      THEN 1 ELSE 0 END
                                        + CASE WHEN ${newStatus} = 'sent'        THEN 1 ELSE 0 END,
      delivered_count = delivered_count - CASE WHEN ${prevStatus} = 'delivered' THEN 1 ELSE 0 END
                                        + CASE WHEN ${newStatus} = 'delivered'   THEN 1 ELSE 0 END,
      -- 회차 칸은 「지금 상태별」 수다 — 열람 → 반송 · 신고로 바뀐 사람이 성공과 오류 양쪽에 남지 않게 뺀다
      opened_count     = opened_count     - CASE WHEN ${prevStatus} = 'opened'    THEN 1 ELSE 0 END
                                        + CASE WHEN ${newStatus} = 'opened'      THEN 1 ELSE 0 END,
      bounced_count    = bounced_count    + CASE WHEN ${newStatus} = 'bounced'    THEN 1 ELSE 0 END,
      complained_count = complained_count + CASE WHEN ${newStatus} = 'complained' THEN 1 ELSE 0 END,
      failed_count     = failed_count     + CASE WHEN ${newStatus} = 'failed'     THEN 1 ELSE 0 END,
      updated_at = now()
    WHERE id = ${campaignId}
  `);

  await finalizeCampaignIfDone(tx, campaignId);

  return true;
}
