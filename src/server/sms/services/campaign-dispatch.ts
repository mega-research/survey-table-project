import 'server-only';

import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { surveys } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { decryptPii } from '@/lib/crypto/aes';
import { isSmsNightTime, isSmsRetentionExpired } from '@/lib/sms/send-availability';
import type { SmsCampaignKind } from '@/shared/contracts/sms';

import {
  SMS_GATEWAY_ADD_CHUNK,
  type SmsGateway,
  type SmsGatewayError,
  type SmsGatewayMessage,
  type SmsGatewaySendOutcome,
  isSmsGatewayBatchRejection,
  isSmsGatewayGroupMissing,
} from '../domain/sms-gateway';
import { confirmSmsCampaignZeroCostIfUnsent } from './charge-state';
import { planBatchMessages } from './dispatch-plan';
import { getSmsGatewayFor } from './gateway';
import { completeSmsCampaignIfSettled } from './recipient-transition';
import { InternalFailure } from '@/server/internal-failure';

/**
 * 발송 묶음 하나를 보낸다 — 발송 잡(`smsCampaignDispatcher`)의 단계들.
 *
 *   prepare        발송 직전 문지기 + 회차를 「발송 중」으로
 *   ensureGroup    묶음에 그룹 id 가 없으면 그룹을 만들고 저장
 *   addMessages    발송 직전 문지기 + 그룹을 조회해 아직 없는 수신자만 넣고 메시지 id 저장
 *   send           발송 직전 문지기 + 그룹 발송(「이미 발송됨」은 성공) → 수신자 접수됨
 *
 * 잡은 단계마다 결과를 저장하고 실패한 단계부터 다시 돈다. 그래서 **어느 단계든 다시 불려도 같은
 * 결과**여야 한다 — 그룹은 묶음에 하나, 수신자는 그룹에 한 번, 발송은 그룹에 한 번.
 * 단계 함수는 묶음 id 만 받고 필요한 것은 그때 표에서 읽는다(잡이 넘긴 값을 믿지 않는다).
 *
 * **발송 직전 문지기는 한 곳이고(`evaluateSmsDispatchGate`) 세 단계가 다 선다.** 끝난 단계는 다시
 * 돌지 않으므로, 앞 단계의 확인은 뒤 단계의 재시도에 닿지 않는다 — 번호를 서비스에 넘기거나 문자를
 * 내보내는 단계는 그 단계 안에서 다시 본다. 보는 것은 다섯이다: 설문의 개인정보 보관기한 · 조사
 * 대상 삭제 · 문자 수신거부 번호 · (대체 회차만) 응답 완료 · 야간. 상세는 아래 「발송 직전 문지기」.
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

/** 발송 직전 문지기가 보는 시각 — 테스트가 못박는다. 운영은 서버 시계다. */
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
  /** 발송 요청 전에 그룹이 서비스에서 지워졌다(발송 요청이 없는 그룹은 24시간 뒤 스스로 지워진다) */
  group_missing: '발송 전에 솔라피 그룹이 지워져 보내지 못했습니다',
  /** 「메시지 넣음」에 멈춘 채 하루가 지났다 — 이어 보내면 늦은 문자가 된다 */
  stalled: '발송이 하루 넘게 멈춰 보내지 않았습니다',
} as const;

/**
 * 「메시지 넣음」에 이만큼 머문 묶음은 발송 잡의 재시도가 끝난 것으로 본다(잡의 재시도는 몇 분 안에
 * 끝난다). 스위퍼가 이런 묶음을 다시 큐에 올리고(`listStalledSendingSmsBatches`), 발송 단계는 이런
 * 묶음을 야간에 이어 보내지 않는다 — 방금 넣은 묶음만 야간에도 하던 발송을 마친다.
 */
export const SMS_SENDING_STALL_MS = 10 * 60_000;

/** 만든 지 이만큼 지난 묶음은 보내지 않는다 — 늦은 문자가 된다. 발송 단계가 「접수 실패」로 닫는다. */
export const SMS_DISPATCH_MAX_AGE_MS = 24 * 60 * 60_000;

interface BatchContext {
  batchId: string;
  campaignId: string;
  surveyId: string;
  simulated: boolean;
  kind: SmsCampaignKind;
  stage: (typeof smsSendBatches.$inferSelect)['stage'];
  solapiGroupId: string | null;
  campaignStatus: (typeof smsCampaigns.$inferSelect)['status'];
  /** 묶음을 만든 시각 — 늦은 발송을 가린다 */
  createdAt: Date;
  /** 묶음이 마지막으로 움직인 시각(그룹 저장 · 메시지 넣음) — 「메시지 넣음」에 얼마나 머물렀는가 */
  updatedAt: Date;
}

async function loadBatchContext(batchId: string): Promise<BatchContext | null> {
  const [row] = await db
    .select({
      batchId: smsSendBatches.id,
      campaignId: smsCampaigns.id,
      surveyId: smsCampaigns.surveyId,
      simulated: smsCampaigns.simulated,
      kind: smsCampaigns.kind,
      stage: smsSendBatches.stage,
      solapiGroupId: smsSendBatches.solapiGroupId,
      campaignStatus: smsCampaigns.status,
      createdAt: smsSendBatches.createdAt,
      updatedAt: smsSendBatches.updatedAt,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(eq(smsSendBatches.id, batchId))
    .limit(1);
  return row ?? null;
}

async function requireBatchContext(batchId: string): Promise<BatchContext> {
  const ctx = await loadBatchContext(batchId);
  if (!ctx) throw new InternalFailure('발송 묶음을 찾을 수 없습니다.');
  return ctx;
}

function gatewayOf(ctx: BatchContext, deps: SmsDispatchDeps): SmsGateway {
  return deps.gateway ?? getSmsGatewayFor({ simulated: ctx.simulated });
}

function isBatchClosed(ctx: BatchContext): boolean {
  return ctx.stage === 'sent' || ctx.stage === 'rejected';
}

// ─────────────────────────────────────────────────────────────────────────────
// 발송 직전 문지기
// ─────────────────────────────────────────────────────────────────────────────
//
// 회차를 만들 때의 판정(발송 가능 판정 · 번호 판정)은 그 시점의 사정만 본다. 잡은 늦게 돌고(유실된
// 큐 발행을 스위퍼가 다시 올림 · 야간에 미뤄져 다음 날 아침에 나감), 단계 사이에서 실패해 다시 돌고,
// 그사이 사정이 바뀐다 — 수신거부 번호가 들어오고 · 조사 대상이 지워지고 · 응답이 끝나고 · 보관기한이
// 지난다. 그래서 **수신자를 서비스에 넘기거나 내보내는 단계마다 같은 판정을 다시 한다.**
//
//   보는 것                          걸리면
//   설문의 개인정보 보관기한 경과     아직 나가지 않은 수신자 전원을 건너뜀(가짜 회차도)
//   조사 대상이 지워짐                그 수신자를 건너뜀
//   문자 수신거부 번호가 됨           그 수신자를 건너뜀(회차 종류를 가리지 않는다 — 단건도)
//   대체 회차의 응답 완료             그 수신자를 건너뜀(단체 · 단건은 응답자에게 일부러 보내기도 한다)
//   야간(실제 회차만)                 아무것도 쓰지 않고 미룸 — 스위퍼가 아침에 다시 올린다
//
// 단계마다 닿는 수신자가 다르다:
//   prepare · 메시지 넣기   아직 그룹에 넣지 않은 수신자(대기)만 닫는다. 그룹에 든 수신자는 그 그룹이
//                           이미 발송됐을 수 있어 여기서 닫지 않는다 — 발송 단계가 그룹을 조회해 정한다.
//   발송                    그룹에 든 수신자까지 본다. 걸린 것이 있으면 먼저 그룹을 조회하고
//                           (이미 발송된 그룹은 문지기 밖이다 — 기록만 맞춘다), 발송 전이면 그 그룹을
//                           **보내지 않고 버린다.** 그룹에서 메시지를 빼는 길이 없으므로, 남은 수신자를
//                           대기로 되돌리고 묶음을 「만듦」으로 돌려 새 그룹으로 다시 보낸다.
//
// 수신거부 대조는 수신자의 blind index 와 목록의 blind index 다(평문 없음). 걸린 수신자를 다음 순위
// 번호로 바꿔 보내지는 않는다 — 번호를 고르는 일은 회차를 만들 때의 번호 판정이 이미 했다.

/** 문지기가 수신자를 막는 까닭 — 앞의 것이 먼저다. */
const SMS_GATE_BLOCKS = ['retention_expired', 'target_deleted', 'opted_out', 'responded'] as const;
type SmsGateBlock = (typeof SMS_GATE_BLOCKS)[number];

const SMS_GATE_SKIP_REASON: Record<SmsGateBlock, string> = {
  retention_expired: SMS_SKIP_REASON_RETENTION_EXPIRED,
  target_deleted: SMS_SKIP_REASON_TARGET_DELETED,
  opted_out: SMS_SKIP_REASON_OPTED_OUT,
  responded: SMS_SKIP_REASON_RESPONDED,
};

/** 문지기가 보는 묶음 */
interface SmsGateSubject {
  batchId: string;
  campaignId: string;
  surveyId: string;
  kind: SmsCampaignKind;
}

interface SmsGatedRecipient {
  id: string;
  /** 대기 = 아직 그룹에 넣지 않았다 · 묶음에 넣음 = 그룹에 메시지가 들어 있다 */
  status: 'queued' | 'sending';
  block: SmsGateBlock;
}

interface SmsDispatchGate {
  retentionExpired: boolean;
  /** 지금 보내면 안 되는 수신자 — 아직 나가지 않은 수신자(대기 · 묶음에 넣음) 가운데 */
  gated: SmsGatedRecipient[];
}

/**
 * 발송 직전 문지기의 판정 — 읽기만 한다. 묶음의 아직 나가지 않은 수신자 가운데 지금 보내면 안 되는
 * 수신자와 그 까닭을 돌려준다. **세 단계가 이 함수 하나를 쓴다** — 보는 것을 늘리면 여기만 고친다.
 */
async function evaluateSmsDispatchGate(
  executor: DbOrTx,
  subject: SmsGateSubject,
  now: Date,
): Promise<SmsDispatchGate> {
  const [survey] = await executor
    .select({ piiRetentionUntil: surveys.piiRetentionUntil })
    .from(surveys)
    .where(eq(surveys.id, subject.surveyId))
    .limit(1);
  const retentionExpired = isSmsRetentionExpired(survey?.piiRetentionUntil ?? null, now);

  // 열 이름은 표 이름을 붙여 글자로 적는다 — 표 하나짜리 SELECT 의 선택 열에서는 drizzle 이 열 참조의
  // 표 이름을 떼는데, 그러면 아래 EXISTS 안의 `phone_blind_index` 가 안쪽 표(`o`)의 열로 읽혀
  // 「목록에 번호가 하나라도 있으면 전원이 수신거부」가 된다.
  // 대체 발송은 응답을 받으려는 재시도다 — 대체 수신자를 넣은 뒤 응답을 마친 대상에게는 보내지 않는다.
  const responded =
    subject.kind === 'fallback'
      ? sql`WHEN EXISTS (
            SELECT 1 FROM contact_targets AS t
             WHERE t.id = sms_recipients.contact_target_id
               AND t.responded_at IS NOT NULL
          ) THEN 'responded'`
      : sql``;
  const block = retentionExpired
    ? sql<SmsGateBlock | null>`'retention_expired'`
    : sql<SmsGateBlock | null>`CASE
        WHEN sms_recipients.contact_target_id IS NULL THEN 'target_deleted'
        WHEN EXISTS (
          SELECT 1 FROM sms_optout_numbers AS o
           WHERE o.phone_blind_index = sms_recipients.phone_blind_index
        ) THEN 'opted_out'
        ${responded}
        ELSE NULL
      END`;
  const rows = await executor
    .select({ id: smsRecipients.id, status: smsRecipients.status, block })
    .from(smsRecipients)
    .where(
      and(
        eq(smsRecipients.batchId, subject.batchId),
        inArray(smsRecipients.status, ['queued', 'sending']),
      ),
    );

  const gated: SmsGatedRecipient[] = [];
  for (const row of rows) {
    if (row.block === null) continue;
    if (row.status !== 'queued' && row.status !== 'sending') continue;
    gated.push({ id: row.id, status: row.status, block: row.block });
  }
  return { retentionExpired, gated };
}

/**
 * 문지기가 고른 수신자를 건너뜀으로 닫고 회차의 건너뜀 건수를 올린다 — 실제로 바뀐 행 수만큼.
 * 회차 행을 잠근 트랜잭션에서 부른다. 그룹에 넣었던 수신자는 메시지 id 도 지운다 — 그 메시지는
 * 발송되지 않는다(호출부가 그 그룹을 버리거나 묶음을 닫는다).
 */
async function skipGatedSmsRecipients(
  tx: DbOrTx,
  campaignId: string,
  gated: readonly SmsGatedRecipient[],
): Promise<number> {
  if (gated.length === 0) return 0;
  const now = new Date();
  let skipped = 0;
  for (const block of SMS_GATE_BLOCKS) {
    const ids = gated.filter((g) => g.block === block).map((g) => g.id);
    if (ids.length === 0) continue;
    const rows = await tx
      .update(smsRecipients)
      .set({
        status: 'skipped_unsubscribed',
        errorReason: SMS_GATE_SKIP_REASON[block],
        solapiMessageId: null,
        updatedAt: now,
      })
      .where(
        and(inArray(smsRecipients.id, ids), inArray(smsRecipients.status, ['queued', 'sending'])),
      )
      .returning({ id: smsRecipients.id });
    skipped += rows.length;
  }
  if (skipped > 0) {
    await tx
      .update(smsCampaigns)
      .set({
        skippedUnsubscribedCount: sql`${smsCampaigns.skippedUnsubscribedCount} + ${skipped}`,
        updatedAt: now,
      })
      .where(eq(smsCampaigns.id, campaignId));
  }
  return skipped;
}

type SmsQueuedGateResult =
  | { deferred: true }
  | { deferred: false; retentionExpired: boolean; skipped: number };

/**
 * 아직 그룹에 넣지 않은 수신자(대기)에 문지기를 세운다 — prepare 와 메시지를 넣는 단계가 같이 쓴다.
 * 회차 행을 잠근 트랜잭션에서 부른다.
 *
 * 실제 회차이고 묶음이 아직 「만듦」인데 야간이면 **아무것도 쓰지 않고** 미룬다. 보관기한이 지났으면
 * 미루지 않는다(미뤄도 보낼 수 없다). 그룹에 이미 든 수신자는 건드리지 않는다 — 그 그룹이 발송됐는지는
 * 발송 단계가 조회해 정한다.
 */
async function gateQueuedSmsRecipients(
  tx: DbOrTx,
  subject: SmsGateSubject & { simulated: boolean; stage: BatchContext['stage'] },
  now: Date,
): Promise<SmsQueuedGateResult> {
  const gate = await evaluateSmsDispatchGate(tx, subject, now);
  if (
    !gate.retentionExpired &&
    !subject.simulated &&
    subject.stage === 'created' &&
    isSmsNightTime(now)
  ) {
    return { deferred: true };
  }
  const skipped = await skipGatedSmsRecipients(
    tx,
    subject.campaignId,
    gate.gated.filter((g) => g.status === 'queued'),
  );
  return { deferred: false, retentionExpired: gate.retentionExpired, skipped };
}

async function countPendingSmsRecipients(tx: DbOrTx, batchId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(
      and(eq(smsRecipients.batchId, batchId), inArray(smsRecipients.status, ['queued', 'sending'])),
    );
  return row?.n ?? 0;
}

interface SmsGatedSettleResult {
  /** 이번에 건너뜀으로 닫은 수신자 */
  skipped: number;
  /** 아직 보낼 수신자 */
  remaining: number;
  retentionExpired: boolean;
  /** 그룹을 버리고 묶음을 「만듦」으로 되돌렸다 — 남은 수신자가 새 그룹으로 나간다 */
  regrouped: boolean;
}

/**
 * 메시지를 넣은 뒤 문지기에 걸린 묶음을 정리한다 — 발송 단계가 **그룹이 아직 발송 전임을 확인한 뒤**
 * 부른다. 한 트랜잭션, 잠금 순서 회차 → 수신자.
 *
 * 걸린 수신자를 건너뜀으로 닫는다. 그 수신자의 메시지가 든 그룹은 보낼 수 없고 그룹에서 메시지를 빼는
 * 길도 없으므로 **그 그룹은 버린다**(발송 요청이 없는 그룹은 서비스가 스스로 지운다):
 *  - 남은 수신자가 있으면 대기로 되돌리고(메시지 id 를 지운다) 묶음에서 그룹 id 를 떼어 「만듦」으로
 *    돌린다. 잡이 같은 묶음을 다시 큐에 올리면 새 그룹을 만들어 남은 수신자만 넣고 보낸다. 큐 발행이
 *    유실돼도 「만듦」에 머문 묶음은 스위퍼가 다시 올린다.
 *  - 남은 수신자가 없으면(보관기한 경과 · 전원이 걸림) 묶음을 닫고 회차 완료를 본다.
 * 판정은 트랜잭션 안에서 다시 한다 — 그사이 걸린 수신자가 없어졌으면 아무것도 바꾸지 않는다.
 */
async function settleGatedSmsBatch(ctx: BatchContext, clock: Date): Promise<SmsGatedSettleResult> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const gate = await evaluateSmsDispatchGate(tx, ctx, clock);
    const skipped = await skipGatedSmsRecipients(tx, ctx.campaignId, gate.gated);
    if (skipped === 0) {
      return {
        skipped: 0,
        remaining: await countPendingSmsRecipients(tx, ctx.batchId),
        retentionExpired: gate.retentionExpired,
        regrouped: false,
      };
    }

    const now = new Date();
    await tx
      .update(smsRecipients)
      .set({ status: 'queued', solapiMessageId: null, updatedAt: now })
      .where(and(eq(smsRecipients.batchId, ctx.batchId), eq(smsRecipients.status, 'sending')));
    const remaining = await countPendingSmsRecipients(tx, ctx.batchId);
    const open = inArray(smsSendBatches.stage, ['created', 'messages_added']);
    if (remaining === 0) {
      await tx
        .update(smsSendBatches)
        .set({ stage: 'sent', sentAt: now, updatedAt: now })
        .where(and(eq(smsSendBatches.id, ctx.batchId), open));
      await completeSmsCampaignIfSettled(tx, ctx.campaignId);
      return { skipped, remaining, retentionExpired: gate.retentionExpired, regrouped: false };
    }
    await tx
      .update(smsSendBatches)
      .set({ stage: 'created', solapiGroupId: null, updatedAt: now })
      .where(and(eq(smsSendBatches.id, ctx.batchId), open));
    return { skipped, remaining, retentionExpired: gate.retentionExpired, regrouped: true };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 접수 실패 닫기
// ─────────────────────────────────────────────────────────────────────────────

/** 서비스가 묶음을 받지 않은 오류 → 묶음 · 회차에 남길 한 줄 */
function rejectReasonOf(error: SmsGatewayError): string {
  if (error.kind === 'insufficient_balance') return SMS_REJECT_REASON.insufficient_balance;
  if (error.kind === 'quota_exceeded') return SMS_REJECT_REASON.quota_exceeded;
  if (isSmsGatewayGroupMissing(error)) return SMS_REJECT_REASON.group_missing;
  return SMS_REJECT_REASON.group_failed;
}

/**
 * 서비스가 받지 않은 묶음을 닫는다 — 한 트랜잭션, 잠금 순서는 회차 → 수신자(전이와 같다).
 * 그룹이 서비스에서 사라졌거나 하루 넘게 멈춘 묶음도 같은 모양으로 닫는다(이유 글자만 다르다) —
 * 어느 쪽이든 문자는 나가지 않았고, 단체 회차는 「같은 대상으로 다시 보내기」가 열린다.
 *
 *  - 묶음: `stage='rejected'` + 이유. 이미 닫힌 묶음이면 아무것도 하지 않는다(다시 불려도 한 번).
 *  - 수신자: 아직 끝나지 않은 전원(대기 · 묶음에 넣음)을 `failed / platform` 으로. 건수는 실제로
 *    바뀐 행 수만큼 올린다.
 *  - 회차: 단체 · 단건(묶음이 하나다)은 `status='rejected'` + 이유. **대체 회차는 닫지 않는다** —
 *    부모당 하나라 닫으면 그 부모의 뒤 대체 발송이 전부 버려진다. 묶음만 닫고 완료 판정만 본다.
 *    닫은 회차에 나간 문자가 없으면 실제 비용을 0원으로 확정한다(`confirmSmsCampaignZeroCostIfUnsent`).
 *
 * 닫은 수신자 수를 돌려준다.
 */
async function closeRejectedSmsBatch(ctx: BatchContext, reason: string): Promise<number> {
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
      // 접수되지 않았으니 과금도 없다 — 나간 문자가 없으면 0원으로 확정한다(Q15).
      await confirmSmsCampaignZeroCostIfUnsent(tx, ctx.campaignId, now);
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
 * 발송 직전 문지기 + 회차를 「발송 중」으로. 보낼 것이 없는 묶음(이미 발송됨 · 접수 실패 · 취소된
 * 회차 · 없는 묶음)이면 null — 잡은 그대로 끝낸다.
 *
 * 문지기(`gateQueuedSmsRecipients`)는 회차를 만든 뒤 바뀐 사정을 본다 — 보관기한이 지났거나 · 조사
 * 대상이 지워졌거나 · 그사이 문자 수신거부 번호가 됐거나(엑셀 들여오기 · 080 목록 · 다른 회차의 발송
 * 결과) · 대체 회차에서 응답을 마친 수신자를 건너뛴다(`skipped_unsubscribed` + 이유 + 건수).
 *
 * **야간(밤 9시 ~ 아침 8시)에는 실제로 나갈 묶음을 보내지 않는다** — 회차를 만들 때의 발송 가능
 * 판정을 통과했어도 잡이 늦게 돌 수 있다(20:59 에 만든 회차 · 유실된 큐 발행을 스위퍼가 밤에 다시
 * 올림 · 밤사이 확인된 대체 발송). 아직 아무것도 넣지 않은 묶음(「만듦」)이면 손대지 않고
 * `deferred: 'night'` 로 돌려준다. 가짜 회차는 아무에게도 가지 않아 보지 않는다. 이미 메시지를 넣은
 * 묶음은 여기서 미루지 않는다 — 발송 단계가 방금 넣은 묶음인지 오래 멈춘 묶음인지 보고 정한다.
 *
 * 이 함수는 **아직 그룹에 넣지 않은 수신자만** 닫는다. 그룹에 든 수신자(묶음에 넣음)는 그 그룹이 이미
 * 발송됐을 수 있어 발송 단계에 맡긴다. 이 함수의 결과는 잡이 저장해 두므로 같은 실행의 재시도에서는
 * 다시 불리지 않는다 — 그래서 같은 문지기를 메시지를 넣는 단계와 발송 단계가 다시 선다.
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

    const gated = await gateQueuedSmsRecipients(
      tx,
      {
        batchId,
        campaignId: campaign.id,
        surveyId: campaign.surveyId,
        kind: campaign.kind,
        simulated: campaign.simulated,
        stage: batch.stage,
      },
      deps.now ?? new Date(),
    );
    if (gated.deferred) {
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
    // 이미 완료된 회차는 다시 열지 않는다 — 발송은 됐는데 묶음을 「발송함」으로 적지 못한 사이 웹훅이
    // 수신자 전원의 결과를 먼저 적어 회차가 완료된 경우, 스위퍼가 그 묶음을 다시 올린다. 그때는 아래에서
    // 묶음만 닫는다(보낼 수신자가 없다). 대체 회차에 묶음이 더해질 때는 넣는 쪽이 회차를 「대기」로 되돌린다.
    await tx
      .update(smsCampaigns)
      .set({
        status: 'sending',
        startedAt: sql`COALESCE(${smsCampaigns.startedAt}, now())`,
        updatedAt: now,
      })
      .where(
        and(eq(smsCampaigns.id, campaign.id), inArray(smsCampaigns.status, ['queued', 'sending'])),
      );

    const pending = await countPendingSmsRecipients(tx, batchId);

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
      skipped: gated.skipped,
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
  if (!again.solapiGroupId) throw new InternalFailure('발송 묶음의 그룹을 저장하지 못했습니다.');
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
  /** 이번에 문지기가 건너뜀으로 닫은 수신자 수 — 있을 때만 */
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
 * **번호를 서비스에 넘기는 자리라 부를 때마다 발송 직전 문지기를 다시 선다**(`gateQueuedSmsRecipients`
 * — prepare 와 같은 판정). prepare 의 결과는 잡이 단계째 저장해 두므로, prepare 가 통과한 뒤 앞 단계가
 * 실패해 다시 도는 실행은 prepare 를 다시 거치지 않는다 — 여기서 보지 않으면 그사이 들어온 수신거부
 * 번호 · 지워진 대상 · 응답 완료 · 보관기한 · 야간을 그대로 넘는다.
 *  - 걸린 수신자(아직 넣지 않은 것)는 건너뜀으로 닫고 나머지만 넣는다.
 *  - 보관기한이 지났으면 아무도 더 넣지 않는다. 그룹에 든 수신자가 없으면 묶음을 닫고
 *    `halted: 'retention_expired'`, 있으면 그 그룹이 발송됐는지를 발송 단계가 조회해 정한다.
 *  - 실제 회차이고 아직 발송 전 단계(「만듦」)인데 야간이면 아무것도 쓰지 않고 미룬다
 *    (`halted: 'night'`). 이미 「메시지 넣음」인 묶음은 여기서 미루지 않는다(발송 단계가 본다).
 *
 * 넣을 수신자가 없으면 그룹을 조회하지 않는다 — 「메시지 넣음」에 멈췄다가 다시 올라온 묶음은 그룹이
 * 서비스에서 지워졌을 수 있고, 그 판정은 발송 단계가 한다.
 */
export async function addSmsBatchMessages(
  batchId: string,
  deps: SmsDispatchDeps & SmsDispatchClock = {},
): Promise<SmsBatchAddResult> {
  const ctx = await requireBatchContext(batchId);
  if (isBatchClosed(ctx)) return { added: 0, adopted: 0, failed: 0 };

  const clock = deps.now ?? new Date();
  const gated = await db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const result = await gateQueuedSmsRecipients(tx, ctx, clock);
    if (result.deferred || !result.retentionExpired) return { ...result, closed: false };
    // 보관기한이 지났다 — 그룹에 든 수신자도 없으면 여기서 묶음을 닫는다.
    if ((await countPendingSmsRecipients(tx, batchId)) > 0) return { ...result, closed: false };
    const now = new Date();
    await tx
      .update(smsSendBatches)
      .set({ stage: 'sent', sentAt: now, updatedAt: now })
      .where(
        and(
          eq(smsSendBatches.id, batchId),
          inArray(smsSendBatches.stage, ['created', 'messages_added']),
        ),
      );
    await completeSmsCampaignIfSettled(tx, ctx.campaignId);
    return { ...result, closed: true };
  });
  if (gated.deferred) return { added: 0, adopted: 0, failed: 0, halted: 'night' };
  const skipped = gated.skipped > 0 ? { skipped: gated.skipped } : {};
  if (gated.retentionExpired) {
    return gated.closed
      ? { added: 0, adopted: 0, failed: 0, halted: 'retention_expired', skipped: gated.skipped }
      : { added: 0, adopted: 0, failed: 0, ...skipped };
  }
  if (!ctx.solapiGroupId) throw new InternalFailure('발송 묶음에 그룹이 없습니다.');
  const groupId = ctx.solapiGroupId;
  const gateway = gatewayOf(ctx, deps);

  const [recipients, senderRow] = await Promise.all([
    db
      .select({
        id: smsRecipients.id,
        status: smsRecipients.status,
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
    db
      .select({ sender: smsCampaigns.senderNumberSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .limit(1),
  ]);
  const sender = senderRow[0]?.sender ?? '';

  let added = 0;
  let adopted = 0;
  let failed = 0;
  // 넣을 수신자(대기)가 있을 때만 그룹을 조회한다 — 「묶음에 넣음」 수신자는 메시지 id 까지 적혀 있다.
  if (recipients.some((r) => r.status === 'queued')) {
    const groupMessages = await listAllGroupMessages(gateway, groupId);
    const plan = planBatchMessages(recipients, groupMessages);
    await saveMessageIds(plan.toAdopt);
    adopted = plan.toAdopt.length;

    const byId = new Map(recipients.map((r) => [r.id, r]));
    const failures: { recipientId: string; statusCode: string | null; reason: string | null }[] =
      [];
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

    for (let i = 0; i < messages.length; i += SMS_GATEWAY_ADD_CHUNK) {
      let result: Awaited<ReturnType<SmsGateway['addMessages']>>;
      try {
        result = await gateway.addMessages(groupId, messages.slice(i, i + SMS_GATEWAY_ADD_CHUNK));
      } catch (error) {
        if (!isSmsGatewayBatchRejection(error)) throw error;
        // 넣는 단계에서 접수가 거부됐다 — 앞 조각에서 넣은 수신자까지 묶음째 닫는다.
        const closed = await closeRejectedSmsBatch(ctx, rejectReasonOf(error));
        return { added, adopted, failed: closed, rejected: true, ...skipped };
      }
      await saveMessageIds(result.accepted);
      added += result.accepted.length;
      for (const rejected of result.rejected) {
        failures.push({
          recipientId: rejected.recipientId,
          statusCode: rejected.statusCode,
          reason: null,
        });
      }
    }

    failed = await failRecipientsOnAdd(ctx.campaignId, failures);
  }

  await db
    .update(smsSendBatches)
    .set({ stage: 'messages_added', updatedAt: new Date() })
    .where(and(eq(smsSendBatches.id, batchId), eq(smsSendBatches.stage, 'created')));

  return { added, adopted, failed, ...skipped };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4) send
// ─────────────────────────────────────────────────────────────────────────────

export interface SmsBatchSendResult {
  /**
   * skipped = 이미 닫힌 묶음이거나 보낼 수신자가 없어 서비스를 부르지 않았다.
   * rejected = 문자가 나가지 않은 채 묶음 · 회차를 「접수 실패」로 닫았다 — 서비스가 발송을 받지
   *   않았거나(잔액 · 하루 한도) · 그룹이 서비스에서 사라졌거나 · 하루 넘게 멈춘 묶음이다.
   * held = 발송 직전 문지기가 발송을 멈췄다(`held` 가 까닭) — 서비스에 발송을 요청하지 않았다.
   */
  outcome: SmsGatewaySendOutcome | 'skipped' | 'rejected' | 'held';
  /** 이번에 「접수됨」으로 바뀐 수신자 */
  sent: number;
  /** 접수 실패로 닫은 수신자 — outcome 이 rejected 일 때만 */
  failed?: number;
  /**
   * 문지기가 발송을 멈춘 까닭 — outcome 이 held 일 때만.
   *  - `retention_expired`: 설문의 개인정보 보관기한이 지났다. 수신자를 건너뛰고 묶음을 닫았다.
   *  - `all_skipped`: 그룹의 수신자 전원이 걸렸다. 건너뛰고 묶음을 닫았다.
   *  - `regrouped`: 걸린 수신자가 든 그룹을 버리고 묶음을 「만듦」으로 되돌렸다 — 잡이 같은 묶음을
   *    다시 큐에 올려 남은 수신자를 새 그룹으로 보낸다.
   *  - `night`: 「메시지 넣음」에 오래 멈췄던 묶음인데 지금이 야간이다. 아무것도 쓰지 않았다 —
   *    스위퍼가 다시 올릴 때(아침) 나간다.
   */
  held?: 'retention_expired' | 'all_skipped' | 'regrouped' | 'night';
  /** 이번에 문지기가 건너뜀으로 닫은 수신자 수 — outcome 이 held 일 때만 */
  skipped?: number;
  /**
   * 보내지 않고 버린 그룹의 id — `all_skipped` · `regrouped` 일 때. 서비스 쪽에서 그 그룹이 발송되지
   * 않았음을 확인할 때 쓰는 식별자라 로그에 싣는다(번호 · 본문이 아니다).
   */
  discardedGroupId?: string;
}

/** 묶음을 「발송함」으로, 묶음에 넣은 수신자를 「접수됨」으로 적는다. 바뀐 수신자 수를 돌려준다. */
async function markSmsBatchSent(ctx: BatchContext): Promise<number> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, ctx.campaignId))
      .for('update');
    const now = new Date();
    await tx
      .update(smsSendBatches)
      .set({ stage: 'sent', sentAt: now, updatedAt: now })
      .where(
        and(
          eq(smsSendBatches.id, ctx.batchId),
          inArray(smsSendBatches.stage, ['created', 'messages_added']),
        ),
      );
    const rows = await tx
      .update(smsRecipients)
      .set({ status: 'sent', sentAt: now, updatedAt: now })
      .where(and(eq(smsRecipients.batchId, ctx.batchId), eq(smsRecipients.status, 'sending')))
      .returning({ id: smsRecipients.id });
    await tx
      .update(smsCampaigns)
      .set({ sentCount: sql`${smsCampaigns.sentCount} + ${rows.length}`, updatedAt: now })
      .where(eq(smsCampaigns.id, ctx.campaignId));
    await completeSmsCampaignIfSettled(tx, ctx.campaignId);
    return rows.length;
  });
}

/** 그룹이 서비스에서 어떤 상태인가 — 발송됐는가 · 아직 발송 전인가 · 사라졌는가. */
async function loadSmsGroupState(
  gateway: SmsGateway,
  groupId: string,
): Promise<'sent' | 'pending' | 'missing'> {
  try {
    return (await gateway.getGroup(groupId)).sent ? 'sent' : 'pending';
  } catch (error) {
    if (isSmsGatewayGroupMissing(error)) return 'missing';
    throw error;
  }
}

/**
 * 그룹을 발송하고 수신자를 「접수됨」으로 바꾼다. 「이미 발송됨」은 성공이다 — 발송은 됐는데 우리
 * 표에 적기 전에 죽은 경우라, 다시 불렸을 때 적기만 마저 한다.
 *
 * **문자가 실제로 나가는 자리라 부를 때마다 발송 직전 문지기를 다시 선다.** 메시지를 넣은 뒤 발송이
 * 일시 실패해 다시 돌거나(같은 실행의 재시도는 저장된 앞 단계 결과를 쓴다), 「메시지 넣음」에 멈췄다가
 * 스위퍼가 다시 올린 묶음이 여기로 온다 — 그사이 수신거부 번호가 들어오고 보관기한이 지난다.
 * 멈출 까닭이 있으면 **먼저 그룹을 조회한다**:
 *  - 그룹이 이미 발송됐으면 문지기 밖이다. 나간 문자는 되돌릴 수 없으므로 기한 · 수신거부와 무관하게
 *    기록만 「발송함」으로 맞추고(`already_sent`) 결과를 받는다.
 *  - 그룹이 서비스에서 사라졌으면(발송 요청 없이 지워짐) 「접수 실패」로 닫는다.
 *  - 발송 전이면 까닭대로 한다 — 보관기한 경과는 전원을 건너뛰고 묶음을 닫는다 · 만든 지 하루가
 *    넘었으면 「접수 실패」로 닫는다(늦은 문자를 내지 않는다) · 걸린 수신자가 있으면 그 그룹을 버리고
 *    남은 수신자를 다시 묶게 한다(`settleGatedSmsBatch`) · 오래 멈췄던 실제 묶음인데 야간이면 미룬다.
 * 방금 메시지를 넣은 묶음은 야간에도 하던 발송을 마친다(발송 잡의 몇 분짜리 재시도).
 *
 * 서비스가 그룹을 접수 실패(잔액 · 하루 한도)로 돌려주면 묶음 · 회차를 「접수 실패」로 닫고 수신자
 * 전원을 「우리 쪽 문제」 실패로 적은 뒤 `outcome: 'rejected'` 를 돌려준다 — 던지지 않는다(다시 해도
 * 같아서 잡이 재시도할 이유가 없다). 그 밖의 서비스 오류는 그대로 올라간다 — 그룹 조회가 실패한
 * 경우도 같다(아무것도 바꾸지 않는다).
 */
export async function sendSmsBatch(
  batchId: string,
  deps: SmsDispatchDeps & SmsDispatchClock = {},
): Promise<SmsBatchSendResult> {
  const ctx = await requireBatchContext(batchId);
  if (isBatchClosed(ctx)) return { outcome: 'skipped', sent: 0 };
  if (!ctx.solapiGroupId) throw new InternalFailure('발송 묶음에 그룹이 없습니다.');
  const groupId = ctx.solapiGroupId;
  const gateway = gatewayOf(ctx, deps);

  const [sendingRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(smsRecipients)
    .where(and(eq(smsRecipients.batchId, batchId), eq(smsRecipients.status, 'sending')));
  // 넣은 메시지가 하나도 없는 그룹(전원 실패 · 전원 건너뜀)은 보내지 않는다 — 묶음만 닫는다.
  if ((sendingRow?.n ?? 0) === 0) return { outcome: 'skipped', sent: await markSmsBatchSent(ctx) };

  const clock = deps.now ?? new Date();
  const gate = await evaluateSmsDispatchGate(db, ctx, clock);
  const tooLate = clock.getTime() - ctx.createdAt.getTime() > SMS_DISPATCH_MAX_AGE_MS;
  const stalled = clock.getTime() - ctx.updatedAt.getTime() > SMS_SENDING_STALL_MS;
  const nightHold = !ctx.simulated && stalled && isSmsNightTime(clock);

  if (gate.retentionExpired || gate.gated.length > 0 || tooLate || nightHold) {
    const state = await loadSmsGroupState(gateway, groupId);
    if (state === 'sent') return { outcome: 'already_sent', sent: await markSmsBatchSent(ctx) };
    if (state === 'missing') {
      const failed = await closeRejectedSmsBatch(ctx, SMS_REJECT_REASON.group_missing);
      return { outcome: 'rejected', sent: 0, failed };
    }
    // 하루 넘게 멈춘 묶음 — 보관기한이 지난 설문이면 「접수 실패」가 아니라 건너뜀으로 닫는다
    // (다시 보내도 같은 까닭으로 막힌다).
    if (tooLate && !gate.retentionExpired) {
      const failed = await closeRejectedSmsBatch(ctx, SMS_REJECT_REASON.stalled);
      return { outcome: 'rejected', sent: 0, failed };
    }
    if (gate.gated.length > 0) {
      const settled = await settleGatedSmsBatch(ctx, clock);
      if (settled.remaining === 0) {
        return settled.retentionExpired
          ? { outcome: 'held', held: 'retention_expired', sent: 0, skipped: settled.skipped }
          : {
              outcome: 'held',
              held: 'all_skipped',
              sent: 0,
              skipped: settled.skipped,
              discardedGroupId: groupId,
            };
      }
      // 그룹을 버렸다 — 이 그룹으로는 더 가지 않는다.
      if (settled.regrouped) {
        return {
          outcome: 'held',
          held: 'regrouped',
          sent: 0,
          skipped: settled.skipped,
          discardedGroupId: groupId,
        };
      }
      // 그사이 걸린 수신자가 없어졌다(아무것도 바꾸지 않았다) — 아래 판정으로 이어 간다.
    }
    if (tooLate) {
      const failed = await closeRejectedSmsBatch(ctx, SMS_REJECT_REASON.stalled);
      return { outcome: 'rejected', sent: 0, failed };
    }
    if (nightHold) return { outcome: 'held', held: 'night', sent: 0, skipped: 0 };
  }

  let outcome: SmsGatewaySendOutcome;
  try {
    outcome = (await gateway.sendGroup(groupId)).outcome;
  } catch (error) {
    if (!isSmsGatewayBatchRejection(error) && !isSmsGatewayGroupMissing(error)) throw error;
    const failed = await closeRejectedSmsBatch(ctx, rejectReasonOf(error));
    return { outcome: 'rejected', sent: 0, failed };
  }

  return { outcome, sent: await markSmsBatchSent(ctx) };
}
