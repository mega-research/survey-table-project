import 'server-only';

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { type DbOrTx, db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import { retryOnTxConflict } from '@/lib/pg-error';
import { classifySmsStatusCode, isListedSmsStatusCode } from '@/lib/sms/result-classification';
import type {
  SmsDeliveryChannel,
  SmsFailureCategory,
  SmsRecipientStatus,
} from '@/shared/contracts/sms';

import { confirmSmsCampaignZeroCostIfUnsent } from './charge-state';
import { addSmsOptoutFromRecipient } from './optout-numbers';

/**
 * 문자 수신자의 결과 전이 — 결과 하나를 받아 상태 · 실패 분류 · 받은 방식 · 회차 건수 · 회차 완료를
 * **한 트랜잭션**에서 정한다. 수신자의 결과가 들어오는 길(재조정 · 웹훅)은 전부 이 함수를 거친다.
 *
 * 잠금 순서는 회차 → 수신자다(메일과 같다). 회차 행을 먼저 `FOR UPDATE` 로 잡아 건수 증감과 완료
 * 판정이 한 줄로 서고, 회차의 스위치(`fallback_enabled`)도 이 잠금 아래에서 읽는다. 조사 대상 행을
 * 잠가야 하는 일이 생기면 회차와 수신자 사이(SHARE)에 넣는다.
 *
 * 규칙:
 *  - 같은 결과가 두 번 와도 한 번과 같다 — 이미 끝난 수신자(받음 · 실패 · 건너뜀)는 건드리지 않고
 *    건수도 움직이지 않는다. 순서가 뒤바뀌어 온 결과(끝난 뒤의 「접수」 등)도 같다.
 *  - 짝이 맞지 않는 결과(솔라피 메시지 id 불일치)는 반영하지 않는다.
 *  - **받음 · 실패는 한 번 정해지면 웹훅으로 바뀌지 않는다.** 웹훅은 본문 서명이 없는 공유 토큰이라
 *    그 내용만으로 정해진 결과를 뒤집지 않는다.
 *  - **조회 결과가 저장된 결과와 다르면 조회가 이긴다**(`source: 'lookup'`). 상태 · 분류 · 받은 방식 ·
 *    상태코드를 조회 값으로 덮고 건수를 옮긴다(앞 결과의 건수를 빼고 새 결과의 건수를 더한다).
 *    받음 ↔ 실패나 실패 분류가 바뀌면 경고 로그를 남긴다.
 *  - 표에 없는 상태코드는 「우리 쪽 문제」로 반영하고 경고 로그를 남긴다.
 *
 * 로그에는 회차 · 수신자 id · 솔라피 메시지 id · 상태코드만 싣는다 — 번호 · 본문 · 링크는 싣지 않는다.
 *
 * 이 함수에 붙는 자리(전부 `settle` 안 — 처음 정해질 때와 조회가 덮을 때가 같은 자리를 지난다):
 *  - 없는 번호이고 회차의 스위치가 켜져 있으면 `fallback_pending_at` 표식 — 수신자 UPDATE 와 같은 문장.
 *    조회가 「없는 번호」를 다른 결과로 덮으면 그 표식을 거두는 것도 같은 문장이다.
 *  - 수신거부(`optout`)면 문자 수신거부 번호 목록에 더한다 — 같은 트랜잭션(`addSmsOptoutFromRecipient`).
 *    잠금 순서의 끝이다(회차 → 수신자 → 목록 삽입). 그 번호는 다음 번호 판정 · 발송 직전 재확인부터 빠진다.
 *    조회가 「수신거부」로 덮을 때도 넣는다. 반대로 조회가 「수신거부」를 다른 결과로 덮어도 목록에서
 *    빼지는 않는다 — 한 번 들어간 번호를 거두는 것은 관리자 페이지의 지우기뿐이다.
 *  대체 발송 요청 자체는 이 트랜잭션이 **커밋된 뒤** 따로 한다(`campaign-fallback`). 요청은 **조회로
 *  확인된** 없는 번호에만 낸다 — 웹훅만으로 정해진 없는 번호는 표식만 남고, 재조정(또는 스위퍼)의
 *  조회가 같은 결과를 확인한 뒤에 나간다(웹훅은 본문 서명이 없어 위조된 결과로 문자가 나가지 않게).
 */

const RECIPIENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 문자 수신자 id 모양인가. 결과에 실려 온 식별자는 바깥(웹훅 본문 · 조회 응답)에서 온 글자라,
 * uuid 모양이 아니면 DB 에 넘기지 않는다(형 변환 오류로 요청 전체가 죽지 않게).
 */
export function isSmsRecipientId(value: unknown): value is string {
  return typeof value === 'string' && RECIPIENT_ID_PATTERN.test(value);
}

/** 결과가 들어온 길 — 웹훅(솔라피가 밀어 준 것)과 조회(우리가 조회 API 로 읽은 것). */
export type SmsResultSource = 'webhook' | 'lookup';

export interface SmsRecipientResultInput {
  recipientId: string;
  /** 결과가 가리키는 솔라피 메시지 id — 수신자에 저장된 것과 같아야 반영한다 */
  messageId: string;
  /** 솔라피 상태코드 원본 */
  statusCode: string;
  /** 받은 방식 — 받음일 때만 쓴다. 모르면 null */
  channel: SmsDeliveryChannel | null;
  /**
   * 결과가 들어온 길. 안 주면 웹훅으로 본다(좁은 쪽 — 정해진 결과를 덮지 못한다).
   * 조회 API 로 읽은 결과만 `lookup` 을 준다.
   */
  source?: SmsResultSource;
}

/** 조회가 덮기 전에 저장돼 있던 결과 */
export interface SmsRecipientPreviousResult {
  status: Extract<SmsRecipientStatus, 'delivered' | 'failed'>;
  statusCode: string | null;
  failureCategory: SmsFailureCategory | null;
  deliveryChannel: SmsDeliveryChannel | null;
}

export type SmsRecipientTransitionResult =
  | {
      changed: true;
      campaignId: string;
      status: Extract<SmsRecipientStatus, 'delivered' | 'failed'>;
      failureCategory: SmsFailureCategory | null;
      /** 이 전이로 회차가 완료됐는가 */
      campaignCompleted: boolean;
      /** 조회 결과가 저장된 결과를 덮었으면 덮기 전의 결과. 처음 정해진 것이면 null */
      overrode: SmsRecipientPreviousResult | null;
    }
  | {
      changed: false;
      /** not_found 수신자 없음 · mismatch 메시지 id 불일치 · pending 아직 결과 없음 · settled 이미 끝남 */
      reason: 'not_found' | 'mismatch' | 'pending' | 'settled';
    };

/**
 * 회차의 수신자가 전부 끝났으면(받음 + 실패 + 건너뜀 ≥ 대상) 「발송 중」 회차를 완료로 닫는다.
 * 회차 행 잠금을 쥔 트랜잭션에서 부른다. 닫았으면 true.
 *
 * 닫을 때 그 회차에 실제로 나간 문자가 한 통도 없으면(전원 건너뜀) 실제 비용 0원으로 확정한다 —
 * 같은 트랜잭션(`confirmSmsCampaignZeroCostIfUnsent`, Q15). 가짜 회차는 손대지 않는다.
 */
export async function completeSmsCampaignIfSettled(
  tx: DbOrTx,
  campaignId: string,
): Promise<boolean> {
  const now = new Date();
  const closed = await tx
    .update(smsCampaigns)
    .set({ status: 'completed', completedAt: now, updatedAt: now })
    .where(
      and(
        eq(smsCampaigns.id, campaignId),
        eq(smsCampaigns.status, 'sending'),
        sql`${smsCampaigns.deliveredCount} + ${smsCampaigns.failedCount} + ${smsCampaigns.skippedUnsubscribedCount} >= ${smsCampaigns.recipientCount}`,
      ),
    )
    .returning({ id: smsCampaigns.id });
  if (closed.length === 0) return false;
  await confirmSmsCampaignZeroCostIfUnsent(tx, campaignId, now);
  return true;
}

/** 0 이 아닌 증감만 SET 에 싣는다. */
function countDelta(column: AnyPgColumn, delta: number) {
  return delta === 0 ? null : sql`${column} + ${delta}`;
}

interface SettleArgs {
  campaignId: string;
  recipientId: string;
  statusCode: string;
  delivered: boolean;
  failureCategory: SmsFailureCategory | null;
  channel: SmsDeliveryChannel | null;
  /** 발송 단계의 커밋보다 결과가 먼저 닿은 수신자(`sending`) — 접수 건수도 여기서 센다 */
  arrivedBeforeSent: boolean;
  /** 조회가 덮는 경우의 앞 결과. 처음 정해지는 것이면 null */
  previous: SmsRecipientPreviousResult | null;
  /** 회차의 「다음 순위로 보내기」 — 회차 잠금 아래에서 읽은 값 */
  fallbackEnabled: boolean;
}

/**
 * 결과를 수신자와 회차 건수에 적는다 — 처음 정해질 때와 조회가 덮을 때가 같이 쓴다.
 * 회차 → 수신자 잠금을 쥔 트랜잭션에서만 부른다.
 */
async function settle(tx: DbOrTx, args: SettleArgs): Promise<void> {
  const now = new Date();
  const { delivered, channel, previous } = args;
  // 다음 순위로 보내기 처리 대기 표식 — 없는 번호로 **바뀔 때** 찍고(회차의 스위치가 켜져 있을 때만),
  // 없는 번호가 다른 결과로 덮이면 거둔다. 없는 번호 → 없는 번호(상태코드만 다름)는 그대로 둔다 —
  // 이미 대체 발송을 처리해 지운 표식을 다시 세우지 않는다.
  const dead = args.failureCategory === 'dead_number';
  const wasDead = previous?.failureCategory === 'dead_number';

  await tx
    .update(smsRecipients)
    .set({
      status: delivered ? 'delivered' : 'failed',
      statusCode: args.statusCode,
      failureCategory: args.failureCategory,
      deliveryChannel: channel,
      ...(args.arrivedBeforeSent ? { sentAt: now } : {}),
      // 덮을 때는 반대쪽 시각을 비운다 — 「결과 일시」가 지금 결과의 시각을 가리키게.
      deliveredAt: delivered ? now : null,
      failedAt: delivered ? null : now,
      ...(dead && wasDead ? {} : { fallbackPendingAt: dead && args.fallbackEnabled ? now : null }),
      updatedAt: now,
    })
    .where(eq(smsRecipients.id, args.recipientId));

  // 수신거부로 확정된 번호는 그 자리에서 전사 공통 목록에 넣는다.
  if (args.failureCategory === 'optout') await addSmsOptoutFromRecipient(tx, args.recipientId);

  const deliveredDelta = (delivered ? 1 : 0) - (previous?.status === 'delivered' ? 1 : 0);
  const failedDelta = (delivered ? 0 : 1) - (previous?.status === 'failed' ? 1 : 0);
  const rcsDelta = (channel === 'rcs' ? 1 : 0) - (previous?.deliveryChannel === 'rcs' ? 1 : 0);
  const lmsDelta = (channel === 'lms' ? 1 : 0) - (previous?.deliveryChannel === 'lms' ? 1 : 0);
  const sent = countDelta(smsCampaigns.sentCount, args.arrivedBeforeSent ? 1 : 0);
  const deliveredCount = countDelta(smsCampaigns.deliveredCount, deliveredDelta);
  const failedCount = countDelta(smsCampaigns.failedCount, failedDelta);
  const rcs = countDelta(smsCampaigns.deliveredRcsCount, rcsDelta);
  const lms = countDelta(smsCampaigns.deliveredLmsCount, lmsDelta);

  await tx
    .update(smsCampaigns)
    .set({
      ...(sent ? { sentCount: sent } : {}),
      ...(deliveredCount ? { deliveredCount } : {}),
      ...(failedCount ? { failedCount } : {}),
      ...(rcs ? { deliveredRcsCount: rcs } : {}),
      ...(lms ? { deliveredLmsCount: lms } : {}),
      updatedAt: now,
    })
    .where(eq(smsCampaigns.id, args.campaignId));
}

async function applyOnce(input: SmsRecipientResultInput): Promise<SmsRecipientTransitionResult> {
  const classification = classifySmsStatusCode(input.statusCode);
  if (classification.kind === 'pending') return { changed: false, reason: 'pending' };
  if (!isSmsRecipientId(input.recipientId)) return { changed: false, reason: 'not_found' };
  const source: SmsResultSource = input.source ?? 'webhook';

  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ campaignId: smsRecipients.campaignId })
      .from(smsRecipients)
      .where(eq(smsRecipients.id, input.recipientId))
      .limit(1);
    if (!owner) return { changed: false, reason: 'not_found' } as const;

    // 회차 → 수신자 순서로 잠근다. 회차의 스위치(다음 순위로 보내기)는 이 잠금 아래에서 읽는다.
    const [campaign] = await tx
      .select({ id: smsCampaigns.id, fallbackEnabled: smsCampaigns.fallbackEnabled })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, owner.campaignId))
      .for('update');
    const fallbackEnabled = campaign?.fallbackEnabled ?? false;
    const [recipient] = await tx
      .select({
        status: smsRecipients.status,
        solapiMessageId: smsRecipients.solapiMessageId,
        statusCode: smsRecipients.statusCode,
        failureCategory: smsRecipients.failureCategory,
        deliveryChannel: smsRecipients.deliveryChannel,
      })
      .from(smsRecipients)
      .where(eq(smsRecipients.id, input.recipientId))
      .for('update');
    if (!recipient) return { changed: false, reason: 'not_found' } as const;
    if (recipient.solapiMessageId !== input.messageId) {
      return { changed: false, reason: 'mismatch' } as const;
    }

    const delivered = classification.kind === 'delivered';
    const status = delivered ? ('delivered' as const) : ('failed' as const);
    const failureCategory = classification.kind === 'failed' ? classification.category : null;

    // 묶음에 들어간 뒤(sending) · 접수된 뒤(sent)의 수신자 — 결과가 처음 정해진다.
    if (recipient.status === 'sending' || recipient.status === 'sent') {
      await settle(tx, {
        campaignId: owner.campaignId,
        recipientId: input.recipientId,
        statusCode: input.statusCode,
        delivered,
        failureCategory,
        channel: delivered ? input.channel : null,
        arrivedBeforeSent: recipient.status === 'sending',
        previous: null,
        fallbackEnabled,
      });
      const campaignCompleted = await completeSmsCampaignIfSettled(tx, owner.campaignId);
      return {
        changed: true,
        campaignId: owner.campaignId,
        status,
        failureCategory,
        campaignCompleted,
        overrode: null,
      } as const;
    }

    // 이미 받음 · 실패로 끝난 수신자 — 웹훅은 바꾸지 못하고, 조회 결과가 다를 때만 조회로 덮는다.
    if (
      source === 'lookup' &&
      (recipient.status === 'delivered' || recipient.status === 'failed')
    ) {
      // 조회가 받은 방식을 모르면(null) 저장된 방식을 그대로 둔다.
      const channel = delivered ? (input.channel ?? recipient.deliveryChannel) : null;
      const same =
        recipient.status === status &&
        recipient.statusCode === input.statusCode &&
        recipient.failureCategory === failureCategory &&
        recipient.deliveryChannel === channel;
      if (same) return { changed: false, reason: 'settled' } as const;

      const previous: SmsRecipientPreviousResult = {
        status: recipient.status,
        statusCode: recipient.statusCode,
        failureCategory: recipient.failureCategory,
        deliveryChannel: recipient.deliveryChannel,
      };
      await settle(tx, {
        campaignId: owner.campaignId,
        recipientId: input.recipientId,
        statusCode: input.statusCode,
        delivered,
        failureCategory,
        channel,
        arrivedBeforeSent: false,
        previous,
        fallbackEnabled,
      });
      // 끝난 수신자 수는 그대로라 회차 완료 판정은 움직이지 않는다.
      return {
        changed: true,
        campaignId: owner.campaignId,
        status,
        failureCategory,
        campaignCompleted: false,
        overrode: previous,
      } as const;
    }

    // 나머지는 이미 끝났거나(건너뜀 포함) 아직 묶음에 넣지도 않은 수신자다.
    return { changed: false, reason: 'settled' } as const;
  });
}

/**
 * 결과 하나를 수신자에 반영한다. 교착 · 직렬화 실패는 처음부터 다시 돈다.
 * 경고 로그(표에 없는 상태코드 · 조회가 저장된 결과를 덮음)는 커밋된 뒤 한 번 남긴다.
 */
export async function applySmsRecipientResult(
  input: SmsRecipientResultInput,
): Promise<SmsRecipientTransitionResult> {
  const result = await retryOnTxConflict(() => applyOnce(input));
  if (!result.changed) return result;

  const ids = {
    campaignId: result.campaignId,
    recipientId: input.recipientId,
    solapiMessageId: input.messageId,
    statusCode: input.statusCode,
    source: input.source ?? 'webhook',
  };
  if (!isListedSmsStatusCode(input.statusCode)) {
    logger.warn(ids, '[sms-result] 표에 없는 상태코드 — 우리 쪽 문제로 분류');
  }
  const previous = result.overrode;
  if (
    previous &&
    (previous.status !== result.status || previous.failureCategory !== result.failureCategory)
  ) {
    logger.warn(
      {
        ...ids,
        previousStatus: previous.status,
        previousStatusCode: previous.statusCode,
        previousFailureCategory: previous.failureCategory,
        status: result.status,
        failureCategory: result.failureCategory,
      },
      '[sms-result] 조회 결과가 저장된 결과와 달라 조회로 덮음',
    );
  }
  return result;
}

export interface SmsUnconfirmedCloseResult {
  /** 「결과 미확인」으로 닫은 수신자 수 */
  closed: number;
  campaignId: string | null;
  /** 이 닫기로 회차가 완료됐는가 */
  campaignCompleted: boolean;
}

async function closeUnconfirmedOnce(batchId: string): Promise<SmsUnconfirmedCloseResult> {
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select({ campaignId: smsSendBatches.campaignId, stage: smsSendBatches.stage })
      .from(smsSendBatches)
      .where(eq(smsSendBatches.id, batchId))
      .limit(1);
    // 발송되지 않은 묶음에는 기다리던 결과가 없다.
    if (!batch || batch.stage !== 'sent') {
      return { closed: 0, campaignId: batch?.campaignId ?? null, campaignCompleted: false };
    }

    // 회차 → 수신자 순서(전이와 같다). 수신자 행 잠금은 아래 UPDATE 가 잡는다.
    await tx
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, batch.campaignId))
      .for('update');

    const now = new Date();
    const rows = await tx
      .update(smsRecipients)
      .set({ status: 'failed', failureCategory: 'unknown', failedAt: now, updatedAt: now })
      .where(
        and(eq(smsRecipients.batchId, batchId), inArray(smsRecipients.status, ['sending', 'sent'])),
      )
      .returning({ id: smsRecipients.id });

    if (rows.length > 0) {
      await tx
        .update(smsCampaigns)
        .set({ failedCount: sql`${smsCampaigns.failedCount} + ${rows.length}`, updatedAt: now })
        .where(eq(smsCampaigns.id, batch.campaignId));
    }
    const campaignCompleted = await completeSmsCampaignIfSettled(tx, batch.campaignId);
    return { closed: rows.length, campaignId: batch.campaignId, campaignCompleted };
  });
}

/**
 * 마지막 재조정(73시간)에도 결과가 없는 수신자를 「결과 미확인」 실패로 닫는다 — 묶음 단위, 한 트랜잭션.
 *
 * 상태코드에서 나오는 분류가 아니라 「끝내 결과를 받지 못했다」는 닫기다. 그래서 상태코드 원본은
 * 건드리지 않고(없으면 없는 대로) 분류만 `unknown` 으로 적는다. 「결과 미확인」은 「없는 번호」가
 * 아니므로 다음 순위로 넘기지 않는다(`fallback_pending_at` 을 찍지 않는다).
 *
 * 닫힌 뒤에 뒤늦게 온 웹훅은 다른 종결과 같이 반영되지 않는다. 다시 불러도 닫을 수신자가 없으면
 * 아무것도 하지 않는다.
 */
export function closeUnconfirmedSmsRecipients(batchId: string): Promise<SmsUnconfirmedCloseResult> {
  return retryOnTxConflict(() => closeUnconfirmedOnce(batchId));
}
