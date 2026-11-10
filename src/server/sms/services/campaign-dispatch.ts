import 'server-only';

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { surveys } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { decryptPii } from '@/lib/crypto/aes';
import { isSmsNightTime, isSmsRetentionExpired } from '@/lib/sms/send-availability';

import {
  SMS_GATEWAY_ADD_CHUNK,
  type SmsGateway,
  type SmsGatewayError,
  type SmsGatewayMessage,
  type SmsGatewaySendOutcome,
  isSmsGatewayBatchRejection,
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
 * **접수 실패** — 서비스가 묶음을 통째로 받지 않으면(잔액 · 하루 한도, 또는 이유 없이 그룹을 실패로
 * 돌려줌 — `isSmsGatewayBatchRejection`)
 * 다시 해도 같으므로 묶음 · 회차를 「접수 실패」로 닫고 수신자 전원을 「우리 쪽 문제」 실패로 적는다
 * (`closeRejectedSmsBatch`). 결과 전이를 거치지 않으므로 다음 순위로 넘기지 않는다(표식을 찍지 않는다).
 * 닫힌 묶음은 어느 단계가 다시 불려도 서비스를 부르지 않는다. 그 밖의 오류(타임아웃 · 5xx)는 닫지
 * 않고 그대로 올려 잡이 다시 돈다.
 *
 * 로그에는 회차 · 묶음 id 와 건수만 남긴다 — 번호 · 본문 · 링크는 싣지 않는다.
 */

/** 테스트가 게이트웨이를 갈아 끼우는 자리. 운영은 회차의 표식(`simulated`)으로 고른다. */
export interface SmsDispatchDeps {
  gateway?: SmsGateway;
}

/** 발송 직전 문지기(보관기한 · 야간)가 보는 시각 — 테스트가 못박는다. 운영은 서버 시계다. */
export interface SmsDispatchClock {
  now?: Date;
}

/** 건너뛴 수신자에 남기는 이유 */
export const SMS_SKIP_REASON_TARGET_DELETED = '조사 대상이 삭제됨';
export const SMS_SKIP_REASON_OPTED_OUT = '수신거부 번호';
export const SMS_SKIP_REASON_RESPONDED = '응답 완료로 대체 발송 생략';
export const SMS_SKIP_REASON_RETENTION_EXPIRED = '개인정보 보관기한 경과';
const SMS_FAIL_REASON_NUMBER_UNREADABLE = '번호를 읽지 못함';
/** 접수 실패로 닫힌 수신자에 남기는 이유 */
export const SMS_FAIL_REASON_REJECTED = '접수 실패';
/** 접수 실패한 묶음 · 회차에 남기는 한 줄 — 회차 상세가 「접수 실패 — …」로 보인다 */
export const SMS_REJECT_REASON = {
  insufficient_balance: '솔라피 잔액이 모자라 접수되지 않았습니다',
  quota_exceeded: '오늘 발송 한도를 넘어 접수되지 않았습니다',
  /** 서비스가 이유를 주지 않고 그룹을 실패로 돌려줬다 */
  group_failed: '솔라피가 접수하지 않았습니다',
} as const;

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
// 발송 직전 문지기 — 보관기한
// ─────────────────────────────────────────────────────────────────────────────
//
// 회차를 만들 때의 발송 가능 판정은 보관기한을 본다. 그런데 잡은 늦게 돌 수 있다(유실된 큐 발행을
// 스위퍼가 다시 올림 · 야간에 미뤄져 다음 날 아침에 나감 · 대기 중에 담당자가 기한을 앞당김).
// 그래서 **번호를 서비스에 넘기는 자리마다 지금의 기한을 다시 본다** — prepare(새 실행)와 메시지를
// 넣는 단계(같은 실행의 재시도는 저장된 prepare 결과를 쓰므로 그 단계가 스스로 본다) 두 곳이다.
// 지난 설문의 수신자는 보내지 않고 건너뛴다. 가짜 회차도 같다(회차 만들기의 판정과 같은 범위).

async function isSurveyRetentionExpired(
  executor: DbOrTx,
  surveyId: string,
  now: Date,
): Promise<boolean> {
  const [survey] = await executor
    .select({ piiRetentionUntil: surveys.piiRetentionUntil })
    .from(surveys)
    .where(eq(surveys.id, surveyId))
    .limit(1);
  return isSmsRetentionExpired(survey?.piiRetentionUntil ?? null, now);
}

/**
 * 묶음의 아직 나가지 않은 수신자(대기 · 묶음에 넣음) 전원을 「보관기한 경과」로 건너뛴다.
 * 호출부가 회차 행을 잠근 트랜잭션 안에서 부르고, 돌려받은 수만큼 회차의 건너뜀 건수를 올린다.
 */
async function skipRetentionExpiredRecipients(tx: DbOrTx, batchId: string): Promise<number> {
  const rows = await tx
    .update(smsRecipients)
    .set({
      status: 'skipped_unsubscribed',
      errorReason: SMS_SKIP_REASON_RETENTION_EXPIRED,
      updatedAt: new Date(),
    })
    .where(
      and(eq(smsRecipients.batchId, batchId), inArray(smsRecipients.status, ['queued', 'sending'])),
    )
    .returning({ id: smsRecipients.id });
  return rows.length;
}

/**
 * 메시지를 넣기 직전에 보관기한이 지난 것을 알았다 — 수신자를 건너뛰고 묶음을 닫는다(한 트랜잭션,
 * 잠금 순서 회차 → 수신자). 닫힌 묶음은 어느 단계가 다시 불려도 서비스를 부르지 않는다.
 * 서비스에 만들어 둔 빈 그룹은 발송되지 않은 채 스스로 지워진다.
 */
async function closeRetentionExpiredSmsBatch(ctx: BatchContext): Promise<number> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const now = new Date();
    const skipped = await skipRetentionExpiredRecipients(tx, ctx.batchId);
    await tx
      .update(smsCampaigns)
      .set({
        skippedUnsubscribedCount: sql`${smsCampaigns.skippedUnsubscribedCount} + ${skipped}`,
        updatedAt: now,
      })
      .where(eq(smsCampaigns.id, ctx.campaignId));
    await tx
      .update(smsSendBatches)
      .set({ stage: 'sent', sentAt: now, updatedAt: now })
      .where(
        and(
          eq(smsSendBatches.id, ctx.batchId),
          inArray(smsSendBatches.stage, ['created', 'messages_added']),
        ),
      );
    await completeSmsCampaignIfSettled(tx, ctx.campaignId);
    return skipped;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 접수 실패 닫기
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 서비스가 받지 않은 묶음을 닫는다 — 한 트랜잭션, 잠금 순서는 회차 → 수신자(전이와 같다).
 *
 *  - 묶음: `stage='rejected'` + 이유. 이미 닫힌 묶음이면 아무것도 하지 않는다(다시 불려도 한 번).
 *  - 수신자: 아직 끝나지 않은 전원(대기 · 묶음에 넣음)을 `failed / platform` 으로. 건수는 실제로
 *    바뀐 행 수만큼 올린다.
 *  - 회차: 단체 · 단건(묶음이 하나다)은 `status='rejected'` + 이유. **대체 회차는 닫지 않는다** —
 *    부모당 하나라 닫으면 그 부모의 뒤 대체 발송이 전부 버려진다. 묶음만 닫고 완료 판정만 본다.
 *
 * 닫은 수신자 수를 돌려준다.
 */
async function closeRejectedSmsBatch(ctx: BatchContext, error: SmsGatewayError): Promise<number> {
  const reason =
    error.kind === 'insufficient_balance'
      ? SMS_REJECT_REASON.insufficient_balance
      : error.kind === 'quota_exceeded'
        ? SMS_REJECT_REASON.quota_exceeded
        : SMS_REJECT_REASON.group_failed;
  return db.transaction(async (tx) => {
    const [campaign] = await tx
      .select({ id: smsCampaigns.id, kind: smsCampaigns.kind })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const now = new Date();
    const closedBatch = await tx
      .update(smsSendBatches)
      .set({ stage: 'rejected', rejectReason: reason, updatedAt: now })
      .where(
        and(
          eq(smsSendBatches.id, ctx.batchId),
          inArray(smsSendBatches.stage, ['created', 'messages_added']),
        ),
      )
      .returning({ id: smsSendBatches.id });
    if (closedBatch.length === 0) return 0;

    const failed = await tx
      .update(smsRecipients)
      .set({
        status: 'failed',
        failureCategory: 'platform',
        errorReason: SMS_FAIL_REASON_REJECTED,
        failedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(smsRecipients.batchId, ctx.batchId),
          inArray(smsRecipients.status, ['queued', 'sending']),
        ),
      )
      .returning({ id: smsRecipients.id });
    if (failed.length > 0) {
      await tx
        .update(smsCampaigns)
        .set({ failedCount: sql`${smsCampaigns.failedCount} + ${failed.length}`, updatedAt: now })
        .where(eq(smsCampaigns.id, ctx.campaignId));
    }

    const [sentBatches] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(smsSendBatches)
      .where(and(eq(smsSendBatches.campaignId, ctx.campaignId), eq(smsSendBatches.stage, 'sent')));
    if (campaign?.kind !== 'fallback' && (sentBatches?.n ?? 0) === 0) {
      await tx
        .update(smsCampaigns)
        .set({ status: 'rejected', rejectReason: reason, completedAt: now, updatedAt: now })
        .where(
          and(eq(smsCampaigns.id, ctx.campaignId), inArray(smsCampaigns.status, ['queued', 'sending'])),
        );
    } else {
      await completeSmsCampaignIfSettled(tx, ctx.campaignId);
    }
    return failed.length;
  });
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
  /**
   * 지금은 보내지 않고 미뤘다 — 야간이다. 아무것도 쓰지 않았고 묶음은 「만듦」 그대로다.
   * 잡은 여기서 끝내고, 스위퍼가 오래된 「만듦」 묶음을 다시 큐에 올릴 때(아침) 나간다.
   */
  deferred?: 'night';
}

/**
 * 발송 직전 재확인 + 회차를 「발송 중」으로. 보낼 것이 없는 묶음(이미 발송됨 · 접수 실패 · 취소된
 * 회차 · 없는 묶음)이면 null — 잡은 그대로 끝낸다.
 *
 * **야간(밤 9시 ~ 아침 8시)에는 실제로 나갈 묶음을 보내지 않는다** — 회차를 만들 때의 발송 가능
 * 판정을 통과했어도 잡이 늦게 돌 수 있다(20:59 에 만든 회차 · 유실된 큐 발행을 스위퍼가 밤에 다시
 * 올림 · 밤사이 확인된 대체 발송). 아직 아무것도 넣지 않은 묶음(「만듦」)이면 손대지 않고
 * `deferred: 'night'` 로 돌려준다. 이미 메시지를 넣은 묶음은 하던 발송을 마친다(경계에서 재시도된
 * 잡 — 「메시지 넣음」에 멈춘 묶음은 다시 올려 줄 장치가 없다). 가짜 회차는 아무에게도 가지 않아 보지 않는다.
 *
 * **설문의 개인정보 보관기한이 지났으면 아직 나가지 않은 수신자 전원을 건너뛴다**(가짜 회차도) —
 * 회차를 만들 때는 기한 안이었어도 잡이 늦게 돌면 지나 있을 수 있다. 야간보다 먼저 본다(미뤄도
 * 보낼 수 없다). 같은 두 판정을 메시지를 넣는 단계가 한 번 더 본다 — 이 함수의 결과는 잡이 저장해
 * 두므로 같은 실행의 재시도에서는 다시 불리지 않는다.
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
  deps: SmsDispatchClock = {},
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

    const clock = deps.now ?? new Date();
    // 보관기한이 지난 설문은 야간이든 아니든 보내지 않는다 — 미루지 않고 아래에서 건너뛴다.
    const retentionExpired = await isSurveyRetentionExpired(tx, campaign.surveyId, clock);

    if (
      !retentionExpired &&
      !campaign.simulated &&
      batch.stage === 'created' &&
      isSmsNightTime(clock)
    ) {
      return {
        campaignId: campaign.id,
        surveyId: campaign.surveyId,
        simulated: false,
        pending: 0,
        skipped: 0,
        deferred: 'night',
      };
    }

    const now = new Date();
    const retentionSkipped = retentionExpired
      ? await skipRetentionExpiredRecipients(tx, batchId)
      : 0;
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
    const skipped =
      retentionSkipped + skippedRows.length + optedOutRows.length + respondedRows.length;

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
  /** 넣다가 실패로 닫은 수신자(서비스가 거부 · 번호를 읽지 못함 · 접수 실패) */
  failed: number;
  /** 서비스가 묶음을 통째로 받지 않아 「접수 실패」로 닫았다 — 발송 단계로 가지 않는다 */
  rejected?: true;
  /**
   * 아무것도 넣지 않고 멈췄다 — 발송 단계로 가지 않는다.
   *  - `night`: 야간이라 미뤘다. 묶음은 「만듦」 그대로이고 스위퍼가 아침에 다시 큐에 올린다.
   *  - `retention_expired`: 설문의 개인정보 보관기한이 지났다. 수신자를 건너뛰고 묶음을 닫았다.
   */
  halted?: 'night' | 'retention_expired';
  /** `retention_expired` 로 멈추며 건너뛴 수신자 수 */
  skipped?: number;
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
 *
 * **번호를 서비스에 넘기는 자리라 부를 때마다 발송 직전 문지기를 다시 선다.** prepare 의 결과는 잡이
 * 단계째 저장해 두므로, 20:59 에 prepare 가 통과한 뒤 앞 단계가 실패해 밤에 다시 도는 실행은 prepare 를
 * 다시 거치지 않는다 — 여기서 보지 않으면 야간 · 보관기한을 그대로 넘는다.
 *  - 보관기한이 지났으면 수신자를 건너뛰고 묶음을 닫는다(`halted: 'retention_expired'`).
 *  - 실제 회차이고 아직 발송 전 단계(「만듦」)인데 야간이면 아무것도 넣지 않고 미룬다
 *    (`halted: 'night'`). 이미 「메시지 넣음」인 묶음은 하던 발송을 마친다(prepare 와 같은 규칙).
 */
export async function addSmsBatchMessages(
  batchId: string,
  deps: SmsDispatchDeps & SmsDispatchClock = {},
): Promise<SmsBatchAddResult> {
  const ctx = await requireBatchContext(batchId);
  if (isBatchClosed(ctx)) return { added: 0, adopted: 0, failed: 0 };

  const clock = deps.now ?? new Date();
  if (await isSurveyRetentionExpired(db, ctx.surveyId, clock)) {
    const skipped = await closeRetentionExpiredSmsBatch(ctx);
    return { added: 0, adopted: 0, failed: 0, halted: 'retention_expired', skipped };
  }
  if (!ctx.simulated && ctx.stage === 'created' && isSmsNightTime(clock)) {
    return { added: 0, adopted: 0, failed: 0, halted: 'night' };
  }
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
    let result: Awaited<ReturnType<SmsGateway['addMessages']>>;
    try {
      result = await gateway.addMessages(groupId, messages.slice(i, i + SMS_GATEWAY_ADD_CHUNK));
    } catch (error) {
      if (!isSmsGatewayBatchRejection(error)) throw error;
      // 넣는 단계에서 접수가 거부됐다 — 앞 조각에서 넣은 수신자까지 묶음째 닫는다.
      const closed = await closeRejectedSmsBatch(ctx, error);
      return { added, adopted: plan.toAdopt.length, failed: closed, rejected: true };
    }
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
  /**
   * skipped = 이미 닫힌 묶음이거나 보낼 수신자가 없어 서비스를 부르지 않았다.
   * rejected = 서비스가 발송을 받지 않아(잔액 · 하루 한도) 묶음 · 회차를 「접수 실패」로 닫았다.
   */
  outcome: SmsGatewaySendOutcome | 'skipped' | 'rejected';
  /** 이번에 「접수됨」으로 바뀐 수신자 */
  sent: number;
  /** 접수 실패로 닫은 수신자 — outcome 이 rejected 일 때만 */
  failed?: number;
}

/**
 * 그룹을 발송하고 수신자를 「접수됨」으로 바꾼다. 「이미 발송됨」은 성공이다 — 발송은 됐는데 우리
 * 표에 적기 전에 죽은 경우라, 다시 불렸을 때 적기만 마저 한다.
 *
 * 서비스가 그룹을 접수 실패(잔액 · 하루 한도)로 돌려주면 묶음 · 회차를 「접수 실패」로 닫고 수신자
 * 전원을 「우리 쪽 문제」 실패로 적은 뒤 `outcome: 'rejected'` 를 돌려준다 — 던지지 않는다(다시 해도
 * 같아서 잡이 재시도할 이유가 없다). 그 밖의 서비스 오류는 그대로 올라간다.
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
  let outcome: SmsGatewaySendOutcome | 'skipped' = 'skipped';
  if (hasMessages) {
    try {
      outcome = (await gatewayOf(ctx, deps).sendGroup(ctx.solapiGroupId)).outcome;
    } catch (error) {
      if (!isSmsGatewayBatchRejection(error)) throw error;
      const failed = await closeRejectedSmsBatch(ctx, error);
      return { outcome: 'rejected', sent: 0, failed };
    }
  }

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
