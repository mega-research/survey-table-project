import 'server-only';

import { and, eq, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { smsCampaigns, smsRecipients } from '@/db/schema/sms';
import { retryOnTxConflict } from '@/lib/pg-error';
import { classifySmsStatusCode } from '@/lib/sms/result-classification';
import type {
  SmsDeliveryChannel,
  SmsFailureCategory,
  SmsRecipientStatus,
} from '@/shared/contracts/sms';

import { addSmsOptoutFromRecipient } from './optout-numbers';

/**
 * 문자 수신자의 결과 전이 — 결과 하나를 받아 상태 · 실패 분류 · 받은 방식 · 회차 건수 · 회차 완료를
 * **한 트랜잭션**에서 정한다. 수신자의 결과가 들어오는 길(재조정 · 웹훅)은 전부 이 함수를 거친다.
 *
 * 잠금 순서는 회차 → 수신자다(메일과 같다). 회차 행을 먼저 `FOR UPDATE` 로 잡아 건수 증감과 완료
 * 판정이 한 줄로 서고, 회차의 스위치(`fallback_enabled`)도 이 잠금 아래에서 읽는다. 조사 대상 행을
 * 잠가야 하는 일이 생기면 회차와 수신자 사이(SHARE)에 넣는다.
 *
 * 같은 결과가 두 번 와도 한 번과 같다 — 이미 끝난 수신자(받음 · 실패 · 건너뜀)는 건드리지 않고
 * 건수도 움직이지 않는다. 짝이 맞지 않는 결과(솔라피 메시지 id 불일치)는 반영하지 않는다.
 *
 * 이 함수에 붙는 자리:
 *  - 조회 결과가 저장된 종결 상태와 다를 때 조회가 이기는 규칙 — `settled` 분기
 *  - 없는 번호이고 회차의 스위치가 켜져 있으면 `fallback_pending_at` 표식 — 수신자 UPDATE 와 같은 문장
 *  - 080 수신거부(`optout`)면 문자 수신거부 번호 목록에 더한다 — 같은 트랜잭션(`addSmsOptoutFromRecipient`).
 *    잠금 순서의 끝이다(회차 → 수신자 → 목록 삽입). 그 번호는 다음 번호 판정 · 발송 직전 재확인부터 빠진다.
 *  대체 발송 요청 자체는 이 트랜잭션이 **커밋된 뒤** 호출부가 따로 한다.
 */

export interface SmsRecipientResultInput {
  recipientId: string;
  /** 결과가 가리키는 솔라피 메시지 id — 수신자에 저장된 것과 같아야 반영한다 */
  messageId: string;
  /** 솔라피 상태코드 원본 */
  statusCode: string;
  /** 받은 방식 — 받음일 때만 쓴다 */
  channel: SmsDeliveryChannel | null;
}

export type SmsRecipientTransitionResult =
  | {
      changed: true;
      campaignId: string;
      status: Extract<SmsRecipientStatus, 'delivered' | 'failed'>;
      failureCategory: SmsFailureCategory | null;
      /** 이 전이로 회차가 완료됐는가 */
      campaignCompleted: boolean;
    }
  | {
      changed: false;
      /** not_found 수신자 없음 · mismatch 메시지 id 불일치 · pending 아직 결과 없음 · settled 이미 끝남 */
      reason: 'not_found' | 'mismatch' | 'pending' | 'settled';
    };

/**
 * 회차의 수신자가 전부 끝났으면(받음 + 실패 + 건너뜀 ≥ 대상) 「발송 중」 회차를 완료로 닫는다.
 * 회차 행 잠금을 쥔 트랜잭션에서 부른다. 닫았으면 true.
 */
export async function completeSmsCampaignIfSettled(
  tx: DbOrTx,
  campaignId: string,
): Promise<boolean> {
  const closed = await tx
    .update(smsCampaigns)
    .set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(smsCampaigns.id, campaignId),
        eq(smsCampaigns.status, 'sending'),
        sql`${smsCampaigns.deliveredCount} + ${smsCampaigns.failedCount} + ${smsCampaigns.skippedUnsubscribedCount} >= ${smsCampaigns.recipientCount}`,
      ),
    )
    .returning({ id: smsCampaigns.id });
  return closed.length > 0;
}

async function applyOnce(input: SmsRecipientResultInput): Promise<SmsRecipientTransitionResult> {
  const classification = classifySmsStatusCode(input.statusCode);
  if (classification.kind === 'pending') return { changed: false, reason: 'pending' };

  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ campaignId: smsRecipients.campaignId })
      .from(smsRecipients)
      .where(eq(smsRecipients.id, input.recipientId))
      .limit(1);
    if (!owner) return { changed: false, reason: 'not_found' } as const;

    // 회차 → 수신자 순서로 잠근다.
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, owner.campaignId))
      .for('update');
    const [recipient] = await tx
      .select({ status: smsRecipients.status, solapiMessageId: smsRecipients.solapiMessageId })
      .from(smsRecipients)
      .where(eq(smsRecipients.id, input.recipientId))
      .for('update');
    if (!recipient) return { changed: false, reason: 'not_found' } as const;
    if (recipient.solapiMessageId !== input.messageId) {
      return { changed: false, reason: 'mismatch' } as const;
    }
    // 묶음에 들어간 뒤(sending) · 접수된 뒤(sent)의 수신자만 결과를 받는다. 나머지는 이미 끝났거나
    // 아직 묶음에 넣지도 않은 수신자다.
    if (recipient.status !== 'sending' && recipient.status !== 'sent') {
      return { changed: false, reason: 'settled' } as const;
    }

    const now = new Date();
    const delivered = classification.kind === 'delivered';
    const failureCategory = classification.kind === 'failed' ? classification.category : null;
    const channel = delivered ? input.channel : null;
    // 발송 단계의 커밋보다 결과가 먼저 닿은 수신자 — 접수된 것이 분명하므로 접수 건수도 여기서 센다.
    const arrivedBeforeSent = recipient.status === 'sending';

    await tx
      .update(smsRecipients)
      .set({
        status: delivered ? 'delivered' : 'failed',
        statusCode: input.statusCode,
        failureCategory,
        deliveryChannel: channel,
        ...(arrivedBeforeSent ? { sentAt: now } : {}),
        ...(delivered ? { deliveredAt: now } : { failedAt: now }),
        updatedAt: now,
      })
      .where(eq(smsRecipients.id, input.recipientId));

    // 080 수신거부로 확정된 번호는 그 자리에서 전사 공통 목록에 넣는다.
    if (failureCategory === 'optout') await addSmsOptoutFromRecipient(tx, input.recipientId);

    await tx
      .update(smsCampaigns)
      .set({
        ...(arrivedBeforeSent ? { sentCount: sql`${smsCampaigns.sentCount} + 1` } : {}),
        ...(delivered
          ? { deliveredCount: sql`${smsCampaigns.deliveredCount} + 1` }
          : { failedCount: sql`${smsCampaigns.failedCount} + 1` }),
        ...(channel === 'rcs' ? { deliveredRcsCount: sql`${smsCampaigns.deliveredRcsCount} + 1` } : {}),
        ...(channel === 'lms' ? { deliveredLmsCount: sql`${smsCampaigns.deliveredLmsCount} + 1` } : {}),
        updatedAt: now,
      })
      .where(eq(smsCampaigns.id, owner.campaignId));

    const campaignCompleted = await completeSmsCampaignIfSettled(tx, owner.campaignId);

    return {
      changed: true,
      campaignId: owner.campaignId,
      status: delivered ? 'delivered' : 'failed',
      failureCategory,
      campaignCompleted,
    } as const;
  });
}

/** 결과 하나를 수신자에 반영한다. 교착 · 직렬화 실패는 처음부터 다시 돈다. */
export function applySmsRecipientResult(
  input: SmsRecipientResultInput,
): Promise<SmsRecipientTransitionResult> {
  return retryOnTxConflict(() => applyOnce(input));
}
