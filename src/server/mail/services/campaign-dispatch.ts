import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { createElement } from 'react';

import * as Sentry from '@sentry/nextjs';

import { render } from '@react-email/render';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { db, type DbOrTx } from '@/db';
import { contactAttempts, contactTargets } from '@/db/schema/contacts';
import { mailCampaigns, mailRecipients } from '@/db/schema/mail';
import { surveys } from '@/db/schema/surveys';
import type { MailRecipientSendPayloadSnapshot } from '@/shared/contracts/mail';
import { logger } from '@/lib/logger';
import { buildInviteUrl } from '@/lib/survey-url';
import { extractMailContentKeys } from '@/server/storage-lifecycle/key-extract';
import { recordSentKeys } from '@/server/storage-lifecycle/sent-ledger';
import { requestRecipientFallbacks } from './campaign-fallback';
import { clearDispatchHeartbeat, createSharedBulkPace } from './campaign-dispatch-pace';
import {
  createCampaignProviderRateLimiter,
  FAST_LANE_SEND_INTERVAL_MS,
  fixedCampaignSendPace,
} from './campaign-send-rate-limit';
import { finalizeCampaignIfDone } from './recipient-status-transition';
import { resolveSendReplyTo } from './reply-to';
import { renderForCampaignSend } from './render-for-send';
import {
  RetryableCampaignSendError,
  resolveCampaignAttachments,
  sendCampaignRecipient,
  type CampaignRecipientSendResult,
  type ResolvedBulkAttachment,
} from './send-bulk';
import { MailWrapper } from './template-wrapper';
import { UNSUBSCRIBE_SANDBOX_TOKEN } from '@/lib/mail/constants';
import { getResultCodeStatuses } from '@/server/read-models/result-code-statuses';
import { isUnsubscribeResultCode } from '@/lib/operations/filter-shared';
import { InternalFailure } from '@/server/internal-failure';

type CampaignDispatchState = Pick<
  typeof mailCampaigns.$inferSelect,
  'status' | 'archivedAt'
>;

const DELIVERY_LEASE_MS = 30_000;
const DELIVERY_LEASE_POLL_MS = 50;
export const IDEMPOTENCY_RECOVERY_WINDOW_MS = 23 * 60 * 60 * 1_000;

/**
 * 메일 서비스 인증 오류(401·403)로 끝난 수신자의 실패 사유 — 상태 코드별 고정 문구. 회차의 첫 인증 오류인지(경보를 낼지)를
 * 이 문구로 가리므로 바꾸면 이미 실패한 행과 갈려 그 회차에서 경보가 한 번 더 날 뿐이다(다른 영향 없음).
 */
export function providerAuthFailureReason(statusCode: 401 | 403): string {
  return `메일 서비스 인증 오류(${statusCode}) — 발송 키·발신 도메인 설정을 확인한 뒤 다시 보내야 합니다.`;
}

const PROVIDER_AUTH_FAILURE_REASONS = [providerAuthFailureReason(401), providerAuthFailureReason(403)];

function activeRecipientErrorReason(errorReason: string | null) {
  return sql<string | null>`CASE
    WHEN ${mailRecipients.archivedAt} IS NULL THEN ${errorReason}
    ELSE NULL
  END`;
}

export interface DispatchChunkResult {
  sent: number;
  failed: number;
  cancelled?: true;
}

export interface DispatchCleanupResult {
  terminalized: number;
  busyUntil: string | null;
}

function canDispatchCampaign(campaign: CampaignDispatchState): boolean {
  return campaign.archivedAt === null
    && (campaign.status === 'queued' || campaign.status === 'sending');
}

/**
 * 설문이 삭제됐는가 — 발송 직전 재검증 (티켓 17 후속).
 *
 * 삭제가 soft delete 로 바뀌면서(구 hard delete + CASCADE) 캠페인·수신자 행이 살아남는다.
 * `deleteSurvey` 가 queued·sending 캠페인을 같은 트랜잭션에서 취소하므로 경합의 정본은
 * campaign 행 잠금이고, 이 검사는 그 앞의 그물이다 — 취소 이전에 이미 삭제된 설문의
 * 잔여 캠페인, 그리고 앞으로 캠페인을 세우는 새 경로가 취소를 비켜갈 때를 받는다.
 *
 * **surveys 행을 잠그지 않는다.** 잠그면 이 흐름의 잠금 순서가 「campaign → survey」가 되어
 * 「survey → campaign」으로 잠그는 `deleteSurvey` 와 정확히 반대가 되고, 그 둘이 겹치면
 * 데드락이다. 잠금 없는 읽기로 충분한 이유는 위와 같다 — 경합은 campaign 잠금이 막는다.
 */
async function isSurveyDeleted(dbc: DbOrTx, surveyId: string): Promise<boolean> {
  const [row] = await dbc
    .select({ deletedAt: surveys.deletedAt })
    .from(surveys)
    .where(eq(surveys.id, surveyId));
  return row === undefined || row.deletedAt !== null;
}

function recipientIdempotencyKey(campaignId: string, recipientId: string): string {
  return `campaign/${campaignId}/recipient/${recipientId}`;
}

function snapshotResolvedAttachments(
  attachments: ResolvedBulkAttachment[] | undefined,
): MailRecipientSendPayloadSnapshot['attachments'] {
  return (attachments ?? []).map((attachment) => ({
    filename: attachment.filename,
    ...(attachment.contentType !== undefined
      ? { contentType: attachment.contentType }
      : {}),
    sha256: createHash('sha256')
      .update(attachment.content.toString('base64'), 'base64')
      .digest('hex'),
  }));
}

function attachmentsMatchSnapshot(
  expected: MailRecipientSendPayloadSnapshot['attachments'],
  attachments: ResolvedBulkAttachment[] | undefined,
): boolean {
  return JSON.stringify(expected) === JSON.stringify(snapshotResolvedAttachments(attachments));
}

type DeliveryClaim =
  | {
      kind: 'claimed';
      leaseToken: string;
      payload: MailRecipientSendPayloadSnapshot;
    }
  | { kind: 'busy'; retryAt: Date }
  | { kind: 'payload_missing' }
  | { kind: 'recovery_blocked' }
  | { kind: 'skipped' }
  | { kind: 'terminalized' }
  | { kind: 'unavailable' }
  | { kind: 'cancelled' };

async function claimRecipientDelivery(
  campaignId: string,
  surveyId: string,
  recipientId: string,
  now: Date,
  proposedPayload: MailRecipientSendPayloadSnapshot | null,
  negativeResultCodes: string[],
): Promise<DeliveryClaim> {
  const leaseToken = randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + DELIVERY_LEASE_MS);

  return db.transaction(async (tx) => {
    // 잠금 순서는 campaign → contact → recipient로 통일한다. recipient의 contact FK는
    // 먼저 non-locking read로 찾고, 실제 claim 직전에 잠근 recipient 값과 다시 대조한다.
    const [recipientRef] = await tx
      .select({ id: mailRecipients.id, contactTargetId: mailRecipients.contactTargetId })
      .from(mailRecipients)
      .where(
        and(
          eq(mailRecipients.id, recipientId),
          eq(mailRecipients.campaignId, campaignId),
        ),
      );
    if (!recipientRef) return { kind: 'unavailable' };

    const [campaign] = await tx
      .select({
        status: mailCampaigns.status,
        archivedAt: mailCampaigns.archivedAt,
        kind: mailCampaigns.kind,
      })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId))
      .for('update');
    if (!campaign || !canDispatchCampaign(campaign)) return { kind: 'cancelled' };
    // 삭제된 설문의 초대 메일은 열리지 않는 링크다 — 보내고 과금까지 하면 안 된다.
    if (await isSurveyDeleted(tx, surveyId)) return { kind: 'cancelled' };

    const [lockedContact] = recipientRef.contactTargetId === null
      ? []
      : await tx
          .select({
            id: contactTargets.id,
            unsubscribedAt: contactTargets.unsubscribedAt,
            respondedAt: contactTargets.respondedAt,
          })
          .from(contactTargets)
          .where(eq(contactTargets.id, recipientRef.contactTargetId))
          .for('share');

    const [recipient] = await tx
      .select({
        id: mailRecipients.id,
        status: mailRecipients.status,
        archivedAt: mailRecipients.archivedAt,
        emailSnapshot: mailRecipients.emailSnapshot,
        resendMessageId: mailRecipients.resendMessageId,
        sendAttemptedAt: mailRecipients.sendAttemptedAt,
        sendLeaseExpiresAt: mailRecipients.sendLeaseExpiresAt,
        sendPayloadSnapshot: mailRecipients.sendPayloadSnapshot,
        contactTargetId: mailRecipients.contactTargetId,
      })
      .from(mailRecipients)
      .where(
        and(
          eq(mailRecipients.id, recipientId),
          eq(mailRecipients.campaignId, campaignId),
        ),
      )
      .for('update');
    if (!recipient || recipient.resendMessageId !== null) return { kind: 'unavailable' };

    const finishWithoutSend = async (
      status: 'failed' | 'skipped_unsubscribed',
      errorReason: string | null,
    ): Promise<DeliveryClaim> => {
      const expired = await tx
        .update(mailRecipients)
        .set({
          status,
          errorReason: activeRecipientErrorReason(errorReason),
          sendAttemptedAt: null,
          sendLeaseToken: null,
          sendLeaseExpiresAt: null,
          sendPayloadSnapshot: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(mailRecipients.id, recipientId),
            eq(mailRecipients.status, recipient.status),
            isNull(mailRecipients.resendMessageId),
          ),
        )
        .returning({ id: mailRecipients.id, archivedAt: mailRecipients.archivedAt });
      const terminalized = expired[0];
      if (!terminalized) return { kind: 'unavailable' };

      if (terminalized.archivedAt === null) {
        await tx
          .update(mailCampaigns)
          .set(status === 'failed'
            ? {
                queuedCount: sql`${mailCampaigns.queuedCount} - 1`,
                failedCount: sql`${mailCampaigns.failedCount} + 1`,
                updatedAt: now,
              }
            : {
                queuedCount: sql`${mailCampaigns.queuedCount} - 1`,
                skippedUnsubscribedCount:
                  sql`${mailCampaigns.skippedUnsubscribedCount} + 1`,
                updatedAt: now,
              })
          .where(eq(mailCampaigns.id, campaignId));
        await finalizeCampaignIfDone(tx, campaignId);
      }
      return { kind: status === 'failed' ? 'terminalized' : 'skipped' };
    };

    const currentContact = recipient.contactTargetId !== null
      && recipient.contactTargetId === lockedContact?.id
      ? lockedContact
      : null;

    // 최근 회차 결과코드가 수신거부인지 — 결과코드 status(negative) 무관 (수신거부 3축).
    // queued 스킵과 sending 복구 차단이 공유한다. busy 조기 반환 뒤에만 호출해
    // lease 대기 폴링마다 조회하지 않는다.
    const latestResultCodeUnsubscribed = async (contactId: string): Promise<boolean> => {
      const [latestAttempt] = await tx
        .select({ resultCode: contactAttempts.resultCode })
        .from(contactAttempts)
        .where(eq(contactAttempts.contactTargetId, contactId))
        .orderBy(desc(contactAttempts.attemptNo))
        .limit(1);
      return isUnsubscribeResultCode(latestAttempt?.resultCode ?? null);
    };

    let sendAttemptedAt = recipient.sendAttemptedAt;
    let sendPayloadSnapshot = recipient.sendPayloadSnapshot;
    if (recipient.status === 'queued') {
      if (recipient.archivedAt !== null) {
        return { kind: 'unavailable' };
      }
      if (!currentContact) {
        return finishWithoutSend('failed', '발송 대상 contact가 삭제되었습니다.');
      }
      if (currentContact.unsubscribedAt !== null) {
        return finishWithoutSend('skipped_unsubscribed', null);
      }
      // 대체 발송은 응답을 받으려는 재시도다 — 큐잉 → dispatch 사이에 응답을 마친 사람에게는 보내지 않는다.
      // 단체·단건 발송은 응답자에게 일부러 보내는 경우(감사 메일 등)가 있어 여기서 거르지 않는다.
      if (campaign.kind === 'fallback' && currentContact.respondedAt !== null) {
        return finishWithoutSend('skipped_unsubscribed', '응답 완료로 대체 발송 생략');
      }
      // 큐잉 → dispatch 사이에 수신거부 결과코드 회차가 기록된 컨택 재검증.
      if (await latestResultCodeUnsubscribed(currentContact.id)) {
        return finishWithoutSend(
          'skipped_unsubscribed',
          '수신거부 결과코드가 기록되어 발송을 건너뛰었습니다.',
        );
      }
      // 큐잉 → dispatch 사이에 negative(모집단 제외) 결과코드 회차가 기록된 컨택 재검증.
      // 캠페인 생성 시점 배제(preflightRecipients·buildNegativeCodeExists)와 같은
      // 판정(회차 이력 EXISTS)을 발송 직전에 반복한다 — unsubscribed_at 재검증과
      // 동일한 TOCTOU 방어.
      if (negativeResultCodes.length > 0) {
        const [negativeAttempt] = await tx
          .select({ attemptId: contactAttempts.id })
          .from(contactAttempts)
          .where(
            and(
              eq(contactAttempts.contactTargetId, currentContact.id),
              inArray(contactAttempts.resultCode, negativeResultCodes),
            ),
          )
          .limit(1);
        if (negativeAttempt) {
          return finishWithoutSend(
            'skipped_unsubscribed',
            '모집단 제외 결과코드가 기록되어 발송을 건너뛰었습니다.',
          );
        }
      }
      if (proposedPayload === null) {
        return finishWithoutSend('failed', '발송에 필요한 recipient snapshot이 없습니다.');
      }
      sendAttemptedAt = now;
      sendPayloadSnapshot = proposedPayload;
    } else if (recipient.status === 'sending') {
      if (recipient.sendLeaseExpiresAt && recipient.sendLeaseExpiresAt > now) {
        return { kind: 'busy', retryAt: recipient.sendLeaseExpiresAt };
      }
      const recoveryExpired = sendAttemptedAt === null
        || now.getTime() - sendAttemptedAt.getTime() >= IDEMPOTENCY_RECOVERY_WINDOW_MS;
      if (recoveryExpired) {
        return finishWithoutSend('failed', '발송 복구 가능 시간이 만료되었습니다.');
      }
      if (sendPayloadSnapshot === null) {
        return { kind: 'payload_missing' };
      }
      if (!currentContact || currentContact.unsubscribedAt !== null) {
        return { kind: 'recovery_blocked' };
      }
      // sending 복구 재시도도 수신거부 결과코드를 차단한다 — 결과코드 수신거부는
      // unsubscribed_at 을 세우지 않으므로 위 검사만으로는 재발송이 나갈 수 있다.
      if (await latestResultCodeUnsubscribed(currentContact.id)) {
        return { kind: 'recovery_blocked' };
      }
    } else {
      return { kind: 'unavailable' };
    }

    if (sendPayloadSnapshot === null) return { kind: 'unavailable' };

    const claimed = await tx
      .update(mailRecipients)
      .set({
        status: 'sending',
        sendAttemptedAt,
        sendLeaseToken: leaseToken,
        sendLeaseExpiresAt: leaseExpiresAt,
        sendPayloadSnapshot,
        updatedAt: now,
      })
      .where(
        and(
          eq(mailRecipients.id, recipientId),
          eq(mailRecipients.status, recipient.status),
          isNull(mailRecipients.resendMessageId),
        ),
      )
      .returning({ id: mailRecipients.id });

    return claimed.length > 0
      ? { kind: 'claimed', leaseToken, payload: sendPayloadSnapshot }
      : { kind: 'unavailable' };
  });
}

async function claimRecipientDeliveryWithWait(
  campaignId: string,
  surveyId: string,
  recipientId: string,
  proposedPayload: MailRecipientSendPayloadSnapshot | null,
  negativeResultCodes: string[],
): Promise<DeliveryClaim> {
  let claim = await claimRecipientDelivery(
    campaignId,
    surveyId,
    recipientId,
    new Date(),
    proposedPayload,
    negativeResultCodes,
  );
  if (claim.kind !== 'busy') return claim;

  const deadline = Math.min(
    claim.retryAt.getTime() + 1,
    Date.now() + DELIVERY_LEASE_MS + 1,
  );
  while (claim.kind === 'busy' && Date.now() < deadline) {
    const waitMs = Math.min(DELIVERY_LEASE_POLL_MS, deadline - Date.now());
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    claim = await claimRecipientDelivery(
      campaignId,
      surveyId,
      recipientId,
      new Date(),
      proposedPayload,
      negativeResultCodes,
    );
  }
  if (claim.kind === 'busy') {
    throw new RetryableCampaignSendError('recipient 발송 lease가 아직 사용 중입니다.');
  }
  return claim;
}

async function releaseRecipientLease(
  recipientId: string,
  leaseToken: string,
): Promise<void> {
  await db
    .update(mailRecipients)
    .set({ sendLeaseToken: null, sendLeaseExpiresAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(mailRecipients.id, recipientId),
        eq(mailRecipients.status, 'sending'),
        eq(mailRecipients.sendLeaseToken, leaseToken),
      ),
    );
}

/**
 * 메일 서비스 인증 오류 경보 — 회차의 첫 인증 오류에서 한 번(앞서 같은 고정 사유로 실패한 수신자가 없을 때). fingerprint 가 회차별이라 Sentry 이슈도 회차마다 하나다.
 * 오류 원문·주소는 싣지 않는다(상태 코드·오류 이름만).
 * **실패 확정을 커밋하기 전에 부른다**(`settleClaimedRecipient` 트랜잭션 안, 수신자 확정 문장 앞) — 커밋 뒤에 부르면 그 사이 워커가 죽었을 때
 * 다음 실행은 앞선 실패 행을 보고 「첫 오류가 아니다」로 넘어가 회차 경보가 영영 빠진다. 커밋 전이면 커밋이 실패해도
 * 다시 시도한 실행이 한 번 더 낼 뿐이다(같은 이슈로 묶인다). 경보가 말하는 사실은 「메일 서비스가 인증 오류를 돌려줬다」라
 * 커밋 여부와 무관하다.
 */
function alertProviderAuthFailure(
  campaignId: string,
  result: Extract<CampaignRecipientSendResult, { kind: 'provider_auth_failure' }>,
): void {
  // 문구는 어느 경로에서도 참인 사실만 — lease 를 잃은 요청이면 새 소유자가 성공했을 수 있어 「실패」라고 쓰지 않는다.
  Sentry.captureMessage('메일 서비스가 발송 요청에 인증 오류를 돌려줌 — 발송 키·발신 도메인 확인 필요', {
    level: 'error',
    fingerprint: ['mail-provider-auth', campaignId],
    tags: { operation: 'campaign_send_auth_error', statusCode: String(result.statusCode) },
    extra: { campaignId, errorName: result.errorName },
  });
  logger.error(
    { campaignId, statusCode: result.statusCode, errorName: result.errorName },
    '[mail-dispatch] 메일 서비스가 발송 요청에 인증 오류를 돌려줌 — 대체 발송은 걸지 않는다',
  );
}

async function settleClaimedRecipient(
  campaignId: string,
  recipientId: string,
  leaseToken: string,
  result: CampaignRecipientSendResult,
): Promise<boolean> {
  const now = new Date();
  // 인증 오류의 경보 판정을 마쳤는가 — 마치기 전에(회차 잠금 · 앞선 실패 조회) DB 오류로 던지면 아래 catch 가 경보를 내고 다시 던진다.
  let authAlertDecided = false;
  try {
    return await settleClaimedRecipientTx(campaignId, recipientId, leaseToken, result, now, () => {
      authAlertDecided = true;
    });
  } catch (error) {
    // 경보의 사실(메일 서비스가 인증 오류를 돌려줬다)은 DB 오류와 무관하다 — 판정 전에 끊겨도 그 회차의 신호를 남긴다.
    // 재시도가 다시 403 을 받으면 같은 이슈로 한 번 더 올 수 있다.
    if (result.kind === 'provider_auth_failure' && !authAlertDecided) {
      alertProviderAuthFailure(campaignId, result);
    }
    throw error;
  }
}

async function settleClaimedRecipientTx(
  campaignId: string,
  recipientId: string,
  leaseToken: string,
  result: CampaignRecipientSendResult,
  now: Date,
  markAuthAlertDecided: () => void,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [campaign] = await tx
      .select({ id: mailCampaigns.id, fallbackEnabled: mailCampaigns.fallbackEnabled })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId))
      .for('update');
    // 회차가 없으면(지워짐) 경보도 내지 않는다 — 알릴 회차가 없다.
    if (!campaign) {
      markAuthAlertDecided();
      return false;
    }

    // 회차의 첫 인증 오류면 경보 — 회차 행을 잠근 뒤 보므로 같은 회차의 묶음·실행이 겹쳐도 하나만 낸다.
    if (result.kind === 'provider_auth_failure') {
      const [earlier] = await tx
        .select({ id: mailRecipients.id })
        .from(mailRecipients)
        .where(
          and(
            eq(mailRecipients.campaignId, campaignId),
            eq(mailRecipients.status, 'failed'),
            inArray(mailRecipients.errorReason, PROVIDER_AUTH_FAILURE_REASONS),
          ),
        )
        .limit(1);
      // 수신자 확정 문장보다 먼저 낸다 — 그 문장이 0행(lease 를 잃음)이거나 DB 오류로 던져도, 메일 서비스가 인증 오류를
      // 돌려줬다는 사실은 남아야 한다(새 소유자가 성공하면 그 회차의 유일한 신호다). 새 소유자도 같은 오류면 같은 이슈로 한 번 더 온다.
      markAuthAlertDecided();
      if (earlier === undefined) alertProviderAuthFailure(campaignId, result);
    }

    const updated = await tx
      .update(mailRecipients)
      .set(result.kind === 'accepted'
        ? {
            status: 'sent',
            resendMessageId: result.resendMessageId,
            sentAt: now,
            errorReason: null,
            sendAttemptedAt: null,
            sendLeaseToken: null,
            sendLeaseExpiresAt: null,
            sendPayloadSnapshot: null,
            updatedAt: now,
          }
        : result.kind === 'permanent_failure'
          ? {
              status: 'failed',
              errorReason: activeRecipientErrorReason(result.errorReason),
              // 대체 발송 처리 대기 — 커밋 뒤 대체 발송 등록이 빠져도 정기 점검이 다시 처리한다.
              // 「다음 순위로 보내기」를 끈 회차는 대체 발송하지 않으므로 표식도 남기지 않는다.
              ...(campaign.fallbackEnabled ? { fallbackPendingAt: now } : {}),
              sendAttemptedAt: null,
              sendLeaseToken: null,
              sendLeaseExpiresAt: null,
              sendPayloadSnapshot: null,
              updatedAt: now,
            }
          : {
              // 인증 오류는 받는 주소와 무관하다 — 대체 발송 표식을 찍지 않아 다음 순위 주소로 번지지 않는다.
              status: 'failed',
              errorReason: activeRecipientErrorReason(providerAuthFailureReason(result.statusCode)),
              sendAttemptedAt: null,
              sendLeaseToken: null,
              sendLeaseExpiresAt: null,
              sendPayloadSnapshot: null,
              updatedAt: now,
            })
      .where(
        and(
          eq(mailRecipients.id, recipientId),
          eq(mailRecipients.status, 'sending'),
          eq(mailRecipients.sendLeaseToken, leaseToken),
        ),
      )
      .returning({ id: mailRecipients.id, archivedAt: mailRecipients.archivedAt });
    const settled = updated[0];
    if (!settled) return false;

    if (settled.archivedAt === null) {
      await tx
        .update(mailCampaigns)
        .set(result.kind === 'accepted'
          ? {
              queuedCount: sql`${mailCampaigns.queuedCount} - 1`,
              sentCount: sql`${mailCampaigns.sentCount} + 1`,
              updatedAt: now,
            }
          : {
              queuedCount: sql`${mailCampaigns.queuedCount} - 1`,
              failedCount: sql`${mailCampaigns.failedCount} + 1`,
              updatedAt: now,
            })
        .where(eq(mailCampaigns.id, campaignId));
    }
    return true;
  });
}

/**
 * Inngest의 최종 retry까지 소진된 뒤 남은 미확정 recipient를 종결한다.
 * 외부 호출 중인 lease는 잠금이 끝날 때까지 건드리지 않고 재호출 시각을 반환한다.
 */
export async function terminalizeUnresolvedCampaignDispatch(
  campaignId: string,
  now = new Date(),
): Promise<DispatchCleanupResult> {
  return db.transaction(async (tx) => {
    const [campaign] = await tx
      .select({ status: mailCampaigns.status, archivedAt: mailCampaigns.archivedAt })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId))
      .for('update');
    if (!campaign) {
      return { terminalized: 0, busyUntil: null };
    }
    const campaignIsActive = canDispatchCampaign(campaign);

    const unresolved = await tx
      .select({
        id: mailRecipients.id,
        status: mailRecipients.status,
        archivedAt: mailRecipients.archivedAt,
        resendMessageId: mailRecipients.resendMessageId,
        sendLeaseExpiresAt: mailRecipients.sendLeaseExpiresAt,
      })
      .from(mailRecipients)
      .where(
        and(
          eq(mailRecipients.campaignId, campaignId),
          campaignIsActive
            ? or(
                eq(mailRecipients.status, 'queued'),
                eq(mailRecipients.status, 'sending'),
              )
            : eq(mailRecipients.status, 'sending'),
        ),
      )
      .for('update');

    const busyRows = unresolved.filter(
      (row) => row.status === 'sending'
        && row.sendLeaseExpiresAt !== null
        && row.sendLeaseExpiresAt > now,
    );
    const busyIds = new Set(busyRows.map((row) => row.id));
    const terminalizableRows = unresolved.filter((row) => !busyIds.has(row.id));
    const acceptedIds = terminalizableRows
      .filter((row) => row.status === 'sending' && row.resendMessageId !== null)
      .map((row) => row.id);
    const failedIds = terminalizableRows
      .filter((row) => row.resendMessageId === null)
      .map((row) => row.id);

    let failedRows: Array<{ id: string; archivedAt: Date | null }> = [];
    if (failedIds.length > 0) {
      failedRows = await tx
        .update(mailRecipients)
        .set({
          status: 'failed',
          errorReason: activeRecipientErrorReason(
            '발송 작업의 최종 재시도까지 실패했습니다.',
          ),
          sendAttemptedAt: null,
          sendLeaseToken: null,
          sendLeaseExpiresAt: null,
          sendPayloadSnapshot: null,
          updatedAt: now,
        })
        .where(
          and(
            inArray(mailRecipients.id, failedIds),
            isNull(mailRecipients.resendMessageId),
          ),
        )
        .returning({ id: mailRecipients.id, archivedAt: mailRecipients.archivedAt });

      const activeFailedCount = campaignIsActive
        ? failedRows.filter((row) => row.archivedAt === null).length
        : 0;
      if (activeFailedCount > 0) {
        await tx
          .update(mailCampaigns)
          .set({
            queuedCount: sql`${mailCampaigns.queuedCount} - ${activeFailedCount}`,
            failedCount: sql`${mailCampaigns.failedCount} + ${activeFailedCount}`,
            updatedAt: now,
          })
          .where(eq(mailCampaigns.id, campaignId));
      }
    }

    let acceptedRows: Array<{ id: string; archivedAt: Date | null }> = [];
    if (acceptedIds.length > 0) {
      acceptedRows = await tx
        .update(mailRecipients)
        .set({
          status: 'sent',
          sentAt: now,
          errorReason: null,
          sendAttemptedAt: null,
          sendLeaseToken: null,
          sendLeaseExpiresAt: null,
          sendPayloadSnapshot: null,
          updatedAt: now,
        })
        .where(
          and(
            inArray(mailRecipients.id, acceptedIds),
            eq(mailRecipients.status, 'sending'),
            isNotNull(mailRecipients.resendMessageId),
          ),
        )
        .returning({ id: mailRecipients.id, archivedAt: mailRecipients.archivedAt });

      const activeAcceptedCount = campaignIsActive
        ? acceptedRows.filter((row) => row.archivedAt === null).length
        : 0;
      if (activeAcceptedCount > 0) {
        await tx
          .update(mailCampaigns)
          .set({
            queuedCount: sql`${mailCampaigns.queuedCount} - ${activeAcceptedCount}`,
            sentCount: sql`${mailCampaigns.sentCount} + ${activeAcceptedCount}`,
            updatedAt: now,
          })
          .where(eq(mailCampaigns.id, campaignId));
      }
    }

    if (campaignIsActive) {
      await finalizeCampaignIfDone(tx, campaignId);
    }

    const busyUntilDate = busyRows.reduce<Date | null>((latest, row) => {
      if (!row.sendLeaseExpiresAt) return latest;
      return latest === null || row.sendLeaseExpiresAt > latest
        ? row.sendLeaseExpiresAt
        : latest;
    }, null);
    return {
      terminalized: failedRows.length + acceptedRows.length,
      busyUntil: busyUntilDate?.toISOString() ?? null,
    };
  });
}

/**
 * Inngest dispatcher 의 'prepare' step.
 *   - campaign 검증 (queued/sending + non-archived만 허용)
 *   - status='sending' + started_at 마킹 (이미 sending 이면 변동 없음)
 *   - queued 또는 복구 가능한 sending recipient id 목록 반환
 *
 * Inngest step output 으로 직렬화되므로 recipientIds 만 반환 (Buffer 등 무거운 객체 X).
 */
export async function prepareCampaignDispatch(
  campaignId: string,
): Promise<{ recipientIds: string[]; requiresCleanup?: true } | null> {
  return db.transaction(async (tx) => {
    // prepare의 상태 판정과 활성화를 같은 campaign 행 잠금 아래 수행한다. 이 잠금은
    // cancel/archive와 경합할 때 오래된 active 판정으로 recipient를 반환하지 않게 한다.
    const [campaign] = await tx
      .select()
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId))
      .for('update');
    if (!campaign) return null;
    // 삭제된 설문이면 이 캠페인은 더 이상 발송 대상이 아니다 (티켓 17 후속).
    if (await isSurveyDeleted(tx, campaign.surveyId)) return null;
    if (!canDispatchCampaign(campaign)) {
      const ambiguous = await tx
        .select({ id: mailRecipients.id })
        .from(mailRecipients)
        .where(
          and(
            eq(mailRecipients.campaignId, campaignId),
            eq(mailRecipients.status, 'sending'),
          ),
        );
      return ambiguous.length > 0
        ? { recipientIds: [], requiresCleanup: true }
        : null;
    }

    const activated = await tx
      .update(mailCampaigns)
      .set({
        status: 'sending',
        startedAt: campaign.startedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(mailCampaigns.id, campaignId),
          isNull(mailCampaigns.archivedAt),
          or(eq(mailCampaigns.status, 'queued'), eq(mailCampaigns.status, 'sending')),
        ),
      )
      .returning({ id: mailCampaigns.id });
    if (activated.length === 0) return null;

    // 발송 장부 기록 — 발신 콘텐츠(캠페인 스냅샷)의 R2 키를 dispatch 활성화와
    // 같은 트랜잭션에서 기록한다. 기록 실패는 throw 로 발송을 중단한다: 장부는
    // 발송 파일 보호 장치라 기록 없이 발송이 진행되면 안 된다 (같은 흐름의 DB
    // 오류와 동일 취급). isTest 캠페인도 이 경로를 타므로 별도 처리는 불요.
    // tmp/* 등 게이트 불통과 키는 recordSentKeys 내장 게이트가 거른다.
    await recordSentKeys(
      tx,
      extractMailContentKeys({
        bodyHtml: campaign.bodyHtmlSnapshot,
        attachments: campaign.attachmentsSnapshot,
      }),
    );

    const dispatchable = await tx
      .select({ id: mailRecipients.id })
      .from(mailRecipients)
      .where(
        and(
          eq(mailRecipients.campaignId, campaignId),
          or(
            and(
              eq(mailRecipients.status, 'queued'),
              isNull(mailRecipients.archivedAt),
            ),
            and(
              eq(mailRecipients.status, 'sending'),
              isNull(mailRecipients.resendMessageId),
            ),
          ),
        ),
      );

    if (dispatchable.length === 0) {
      await finalizeCampaignIfDone(tx, campaignId);
    }

    return { recipientIds: dispatchable.map((r) => r.id) };
  });
}

/**
 * 청크 안에서 동시에 처리하는 수신자 수. 처리량 상한은 레이트리미터(초당 8건)가 정하고, 이 값은 한 건의
 * 왕복(claim → Resend 평균 250ms → settle, 약 0.35초)을 겹쳐 그 상한에 닿게 할 만큼이면 된다 — 4 × 1/0.35s ≈ 11 > 8.
 * 운영 DB 풀이 5라(postgres-options) 더 올리지 않는다 — 작업자는 트랜잭션 동안만 연결을 잡는다.
 */
export const DISPATCH_CONCURRENCY = 4;

/**
 * 수신자를 최대 `DISPATCH_CONCURRENCY` 건씩 겹쳐 처리한다.
 *
 * 중단 규칙 — 한 건이 `cancelled` 를 돌려주거나 던지면 새 수신자는 시작하지 않고, **이미 시작한 수신자는
 * 끝(결과 기록)까지 기다린다**. 기다리지 않고 돌아가면 진행 중인 발송의 결과 기록이 step 재시도와 겹친다 —
 * lease 가 중복 발송은 막지만 그 수신자는 lease 가 풀릴 때까지 재시도에서 기다리게 된다. 던진 경우는 첫 오류를 던진다.
 */
async function runWithDispatchConcurrency<T>(
  items: readonly T[],
  deliver: (item: T, stop: () => void) => Promise<'sent' | 'failed' | 'none' | 'cancelled'>,
): Promise<{ sent: number; failed: number; cancelled: boolean }> {
  let sent = 0;
  let failed = 0;
  let cancelled = false;
  // 오류를 잡은 작업자가 정리(lease 해제)를 기다리기 **전에** 세운다 — 그 사이 다른 작업자가 새 수신자를
  // 인수하지 않게(Codex 리뷰). 던진 오류는 정리가 끝난 뒤 errors 에 쌓인다.
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  // 작업자 클로저가 채운다 — 배열로 두는 것은 TS 가 클로저 밖에서 null 로 좁혀 두는 것을 피하려는 것이다.
  const errors: unknown[] = [];
  let next = 0;

  const worker = async () => {
    while (!cancelled && !stopping && errors.length === 0 && next < items.length) {
      const item = items[next];
      next += 1;
      if (item === undefined) continue;
      try {
        const outcome = await deliver(item, stop);
        if (outcome === 'sent') sent += 1;
        else if (outcome === 'failed') failed += 1;
        else if (outcome === 'cancelled') cancelled = true;
      } catch (error) {
        stopping = true;
        errors.push(error);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(DISPATCH_CONCURRENCY, items.length) }, () => worker()),
  );
  if (errors.length > 0) throw errors[0];
  return { sent, failed, cancelled };
}

/** 이보다 오래 걸린 청크만 시간을 남긴다 — 동시 발송이면 50건에 약 6초다. 매 청크 남기면 Axiom 전송이 요청마다 붙는다. */
const SLOW_CHUNK_MS = 15_000;

/**
 * Inngest dispatcher 의 'send-chunk' step. 청크 1개 처리:
 *   1. campaign + recipients + contact_targets 페치
 *   2. 첨부 R2 다운로드 (있으면 — 청크당 1회)
 *   3. recipient 별 html 빌드 (renderForCampaignSend → MailWrapper)
 *   4. campaign 재확인 + recipient별 durable lease 원자 인수
 *   5. 인수된 recipient만 안정 idempotency key로 단건 발송
 *   6. 결과별 mail_recipients UPDATE + mail_campaigns 카운터 atomic delta
 */
/**
 * 발송 줄 — 큰 회차(`bulk`)는 동시에 도는 큰 회차끼리 초당 8건을 나눠 쓰고, 작은 회차(`fast`)는 고정 초당 1건이다
 * (PRD .scratch/mail-dispatch-fair-share). 줄은 Inngest 함수가 정한다 — `campaign-dispatcher` · `campaign-dispatcher-fast`.
 */
export type DispatchLane = 'bulk' | 'fast';

export interface DispatchChunkOptions {
  lane?: DispatchLane;
  /** 이 회차의 마지막 묶음인가 — 끝나면 발송 중 표시를 지워 남은 회차가 곧바로 제 속도로 돌아가게 한다. */
  finalChunk?: boolean;
}

/** Resend 속도 초과(429)를 묶음 안에서 기다렸다 다시 보내는 간격. 다 쓰면 지금처럼 던져 묶음 단계 재시도로 간다. */
export const RATE_LIMIT_RESEND_DELAYS_MS = [1_000, 2_000, 4_000] as const;

function isProviderRateLimited(error: unknown): boolean {
  return error instanceof RetryableCampaignSendError && error.reason === 'rate_limited';
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function dispatchCampaignChunk(
  campaignId: string,
  recipientIds: string[],
  options: DispatchChunkOptions = {},
): Promise<DispatchChunkResult> {
  const lane = options.lane ?? 'bulk';
  const chunkStartedAt = Date.now();
  /**
   * 큰 회차의 실행이 이 묶음으로 끝나면(마지막 묶음·취소) 발송 중 표시를 지운다 — 일찍 돌아가는 자리도 모두 지난다.
   * 지우지 못해도 HEARTBEAT_TTL_SECONDS 뒤 저절로 빠지므로 발송 결과를 깨지 않는다.
   */
  const endHeartbeatIfLast = async (cancelled: boolean) => {
    if (lane !== 'bulk' || (options.finalChunk !== true && !cancelled)) return;
    await clearDispatchHeartbeat(campaignId).catch((err: unknown) => {
      logger.warn({ err, campaignId }, '[mail-dispatch] 발송 중 표시 지우기 실패');
    });
  };
  const [campaign] = await db.select().from(mailCampaigns).where(eq(mailCampaigns.id, campaignId));
  if (!campaign || !canDispatchCampaign(campaign)) {
    await endHeartbeatIfLast(true);
    return { sent: 0, failed: 0, cancelled: true };
  }
  if (await isSurveyDeleted(db, campaign.surveyId)) {
    await endHeartbeatIfLast(true);
    return { sent: 0, failed: 0, cancelled: true };
  }

  // 발송 직전 재검증용 negative(모집단 제외) 결과코드 — 청크당 1회 로드.
  const { negative: negativeResultCodes } = await getResultCodeStatuses(campaign.surveyId);

  const baseUrl = (process.env['NEXT_PUBLIC_APP_URL'] ?? '').replace(/\/+$/, '');
  const fromDomain = process.env['RESEND_FROM_DOMAIN'];

  // recipient를 기준으로 contact_targets를 LEFT JOIN한다. contact가 삭제된 queued row도
  // 누락시키지 않고 failed로 종결하며, sending retry는 최초 claim 때 저장한 payload를 쓴다.
  const rows = await db
    .select({
      recipientId: mailRecipients.id,
      emailSnapshot: mailRecipients.emailSnapshot,
      contactTargetId: contactTargets.id,
      inviteCode: contactTargets.inviteCode,
      unsubscribeToken: contactTargets.unsubscribeToken,
      attrs: contactTargets.attrs,
      unsubscribedAt: contactTargets.unsubscribedAt,
      status: mailRecipients.status,
      archivedAt: mailRecipients.archivedAt,
      resendMessageId: mailRecipients.resendMessageId,
      sendAttemptedAt: mailRecipients.sendAttemptedAt,
      sendLeaseToken: mailRecipients.sendLeaseToken,
      sendLeaseExpiresAt: mailRecipients.sendLeaseExpiresAt,
      sendPayloadSnapshot: mailRecipients.sendPayloadSnapshot,
    })
    .from(mailRecipients)
    .leftJoin(contactTargets, eq(mailRecipients.contactTargetId, contactTargets.id))
    .where(
      and(
        eq(mailRecipients.campaignId, campaignId),
        inArray(mailRecipients.id, recipientIds),
        or(
          and(
            eq(mailRecipients.status, 'queued'),
            isNull(mailRecipients.archivedAt),
          ),
          and(
            eq(mailRecipients.status, 'sending'),
            isNull(mailRecipients.resendMessageId),
          ),
        ),
      ),
    );

  if (rows.length === 0) {
    await db.transaction((tx) => finalizeCampaignIfDone(tx, campaignId));
    await endHeartbeatIfLast(false);
    return { sent: 0, failed: 0 };
  }

  // 이 조회 결과는 렌더링 최적화용 snapshot일 뿐 발송 적격성의 근거가 아니다.
  // 수신거부/삭제와 campaign 활성 여부는 campaign → contact → recipient 잠금 순서를
  // 따르는 claimRecipientDelivery 트랜잭션에서 다시 판정하고 카운터까지 함께 반영한다.
  const activeRows = rows;

  const attachments =
    campaign.attachmentsSnapshot.length > 0
      ? await resolveCampaignAttachments(campaign.attachmentsSnapshot)
      : undefined;

  const from = fromDomain
    ? `${campaign.fromNameSnapshot} <${campaign.fromLocalSnapshot}@${fromDomain}>`
    : null;
  // 회신 주소만 스냅샷이 아니라 **발송 시점**에 해석된다(티켓 20) — 소유권이 이전되면
  // 그 다음 발송분부터 새 소유자에게 답장이 간다. 발신 주소(from)·제목·본문은 종전대로
  // 스냅샷 그대로다.
  //
  // 해석 단위는 **청크**다 — from·제목·본문·첨부와 같은 자리에서 한 번 정한다. 청크를
  // 처리하는 도중에 소유권이 이전되면 그 청크의 나머지 수신자까지 이전 소유자 주소로
  // 나가지만, 계약의 단위가 캠페인 발송이지 개별 수신자가 아니라 그것이 경계다. 수신자마다
  // 다시 읽으면 왕복이 수신자 수만큼 늘고, 한 청크 안에서 회신 주소가 갈리는 편이 더 나쁘다.
  //
  // **새 payload 를 만들 수신자가 있을 때만 조회한다.** 전원이 이미 claim 돼 있는 재시도
  // 청크는 sendPayloadSnapshot 의 값을 그대로 쓰므로 이 값을 쓰지 않는데, 그때도 조회하면
  // 소유자 조회 한 번의 실패가 「값이 이미 정해진」 재시도를 통째로 막는다.
  const needsFreshPayload = activeRows.some((row) => row.sendPayloadSnapshot === null);
  const replyTo = needsFreshPayload
    ? await resolveSendReplyTo({
        surveyId: campaign.surveyId,
        replyTo: campaign.replyToSnapshot,
        fromLocal: campaign.fromLocalSnapshot,
        fromDomain,
      })
    : null;

  const proposedSends = await Promise.all(
    activeRows.map(async (row): Promise<{
      recipientId: string;
      payload: MailRecipientSendPayloadSnapshot | null;
    }> => {
      if (row.sendPayloadSnapshot !== null) {
        return { recipientId: row.recipientId, payload: row.sendPayloadSnapshot };
      }
      if (row.status === 'queued' && row.unsubscribedAt !== null) {
        return { recipientId: row.recipientId, payload: null };
      }
      if (!baseUrl) throw new InternalFailure('NEXT_PUBLIC_APP_URL 환경변수가 설정되지 않았습니다.');
      if (!from || !replyTo) {
        throw new InternalFailure('RESEND_FROM_DOMAIN 환경변수가 설정되지 않았습니다.');
      }
      if (
        row.contactTargetId === null
        || row.emailSnapshot === null
        || row.inviteCode === null
        || row.attrs === null
        || (!campaign.isTest && row.unsubscribeToken === null)
      ) {
        return { recipientId: row.recipientId, payload: null };
      }

      const inviteUrl = buildInviteUrl(row.inviteCode, baseUrl);
      const unsubscribeToken = campaign.isTest
        ? UNSUBSCRIBE_SANDBOX_TOKEN
        : row.unsubscribeToken;
      const unsubscribeUrl = `${baseUrl}/unsubscribe/${unsubscribeToken}`;

      const rendered = renderForCampaignSend({
        subject: campaign.subjectSnapshot,
        bodyHtml: campaign.bodyHtmlSnapshot,
        fromName: campaign.fromNameSnapshot,
        contactAttrs: row.attrs,
        contactEmail: row.emailSnapshot,
        inviteUrl,
      });

      const html = await render(
        createElement(MailWrapper, {
          bodyHtml: rendered.bodyHtml,
          previewText: rendered.subject,
          unsubscribeUrl,
          testFooterKind: campaign.isTest ? 'campaign' : null,
        }),
      );

      return {
        recipientId: row.recipientId,
        payload: {
          from,
          replyTo,
          to: row.emailSnapshot,
          subject: rendered.subject,
          html,
          attachments: snapshotResolvedAttachments(attachments),
        },
      };
    }),
  );

  // 큰 회차는 묶음 시작 때 발송 중 표시를 찍고 지금 도는 큰 회차 수를 센 뒤 그 수로 간격을 정한다.
  // 작은 회차 줄은 나눠 쓰기 대상이 아니다 — 고정 초당 1건(큰 회차 8 + 1 이 Resend 한도 10 안).
  const pace = lane === 'fast'
    ? fixedCampaignSendPace(FAST_LANE_SEND_INTERVAL_MS)
    : createSharedBulkPace(campaignId);
  await pace.refresh();
  const providerRateLimiter = createCampaignProviderRateLimiter(undefined, pace);

  // recipient마다 lease를 인수한 직후 고정 idempotency key로 단건 발송한다.
  const deliverOnce = async (
    proposed: (typeof proposedSends)[number],
    stop: () => void,
  ): Promise<'sent' | 'failed' | 'none' | 'cancelled'> => {
    const claim = await claimRecipientDeliveryWithWait(
      campaignId,
      campaign.surveyId,
      proposed.recipientId,
      proposed.payload,
      negativeResultCodes,
    );
    if (claim.kind === 'cancelled') return 'cancelled';
    if (claim.kind === 'terminalized') return 'failed';
    if (claim.kind === 'skipped') return 'none';
    if (claim.kind === 'payload_missing') {
      throw new RetryableCampaignSendError(
        '발송 payload snapshot이 없어 webhook 복구를 기다립니다.',
      );
    }
    if (claim.kind === 'recovery_blocked') {
      throw new RetryableCampaignSendError(
        'contact가 삭제 또는 수신거부되어 webhook 복구를 기다립니다.',
      );
    }
    if (claim.kind !== 'claimed') return 'none';

    let result: Awaited<ReturnType<typeof sendCampaignRecipient>>;
    try {
      if (!attachmentsMatchSnapshot(claim.payload.attachments, attachments)) {
        throw new RetryableCampaignSendError(
          '첨부 파일이 최초 발송 payload와 달라 webhook 복구를 기다립니다.',
        );
      }
      await providerRateLimiter.waitForTurn();
      result = await sendCampaignRecipient({
        from: claim.payload.from,
        replyTo: claim.payload.replyTo,
        campaignId,
        idempotencyKey: recipientIdempotencyKey(campaignId, proposed.recipientId),
        recipient: {
          recipientId: proposed.recipientId,
          to: claim.payload.to,
          subject: claim.payload.subject,
          html: claim.payload.html,
        },
        ...(attachments !== undefined ? { attachments } : {}),
      });
    } catch (error) {
      // 429 는 이 수신자만 다시 시도한다(아래 deliverOne) — 묶음의 다른 수신자 인수를 멈추지 않는다.
      if (!isProviderRateLimited(error)) stop();
      try {
        await releaseRecipientLease(proposed.recipientId, claim.leaseToken);
      } catch (releaseError) {
        // 해제 실패는 lease 만료(DELIVERY_LEASE_MS) 뒤 재시도가 다시 인수한다 — 원래 발송 오류를 덮지 않는다.
        logger.warn(
          { err: releaseError, campaignId, recipientId: proposed.recipientId },
          '[mail-dispatch] 발송 오류 뒤 lease 해제 실패',
        );
      }
      throw error;
    }

    const applied = await settleClaimedRecipient(
      campaignId,
      proposed.recipientId,
      claim.leaseToken,
      result,
    );
    if (!applied) return 'none';
    if (result.kind === 'accepted') return 'sent';
    // 키·발신 도메인 문제 — 대체 발송을 걸지 않는다(다음 순위 주소도 같은 이유로 거절된다). 경보는 settle 이 냈다.
    // 다시 보내기는 운영자 몫.
    if (result.kind === 'provider_auth_failure') return 'failed';
    // 메일 서비스가 주소를 거부한 실패 — 다음 순위 주소로 대체 발송을 건다. 청크 뒤로 모으지 않고
    // 바로 거는 것은 이후 수신자에서 재시도 오류가 나 청크가 끊겨도 이미 확정된 실패를 놓치지 않기 위해서다.
    await requestRecipientFallbacks([proposed.recipientId]);
    return 'failed';
  };

  /**
   * Resend 429 는 lease 를 풀고 기다렸다가 **claim 부터 다시** 한다 — 같은 멱등 키·같은 payload 스냅샷으로 다시 보내되,
   * 그 사이 수신거부·설문 삭제·회차 취소가 커밋됐으면 claim 이 막는다(묶음 단계 재시도와 같은 판정, Codex 리뷰).
   * lease 를 쥔 채 기다리면 30초 lease 가 끝난 뒤에도 소유권 없이 보낼 수 있다.
   * 기다림을 다 쓰면 종전대로 던져 묶음 단계 재시도로 간다.
   */
  const deliverOne = async (
    proposed: (typeof proposedSends)[number],
    stop: () => void,
  ): Promise<'sent' | 'failed' | 'none' | 'cancelled'> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await deliverOnce(proposed, stop);
      } catch (error) {
        const delayMs = RATE_LIMIT_RESEND_DELAYS_MS[attempt];
        if (!isProviderRateLimited(error) || delayMs === undefined) {
          stop();
          throw error;
        }
        logger.warn(
          { campaignId, recipientId: proposed.recipientId, attempt: attempt + 1, delayMs, lane },
          '[mail-dispatch] Resend 속도 초과 — 기다렸다 다시 인수해 보냄',
        );
        await sleep(delayMs);
      }
    }
  };

  let outcome: 'done' | 'cancelled' | 'error' = 'error';
  let counts = { sent: 0, failed: 0, cancelled: false };
  try {
    counts = await runWithDispatchConcurrency(proposedSends, deliverOne);
    outcome = counts.cancelled ? 'cancelled' : 'done';
  } finally {
    const durationMs = Date.now() - chunkStartedAt;
    if (durationMs >= SLOW_CHUNK_MS) {
      // 발송 건수의 정본은 회차 카운터다 — 이 줄은 느린 청크를 찾는 용도라 던진 청크의 건수는 0 으로 남는다.
      logger.warn(
        { campaignId, recipients: recipientIds.length, ...counts, outcome, durationMs },
        '[mail-dispatch] 느린 발송 청크',
      );
    }
  }
  const { sent, failed } = counts;
  await endHeartbeatIfLast(counts.cancelled);
  if (counts.cancelled) return { sent, failed, cancelled: true };

  // 전건 failed(message_id 없음)로 끝나면 webhook이 도착하지 않아 finalize가 영영
  // 실행되지 않는다. 청크 처리 후 종료 조건(queued_count=0 AND sent_count=0)을 직접 판정해
  // 'sending'에 갇히는 것을 막는다. sent가 있으면 webhook이 finalize하므로 여기선 no-op.
  await db.transaction((tx) => finalizeCampaignIfDone(tx, campaignId));

  return { sent, failed };
}
