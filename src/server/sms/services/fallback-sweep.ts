import { and, asc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { logger } from '@/lib/logger';

import type { SmsCampaignBatchEventData } from '../domain/sms-campaign';
import type { SmsGateway } from '../domain/sms-gateway';
import { confirmSmsBatchCost } from './campaign-cost';
import { SMS_DISPATCH_MAX_AGE_MS, SMS_SENDING_STALL_MS } from './campaign-dispatch';
import { resolveSmsFallbackGate } from './campaign-fallback';
import { reconcileSmsBatch } from './campaign-reconcile';
import { closeUnconfirmedSmsRecipients } from './recipient-transition';

/**
 * 문자 대체 발송 정기 점검(`smsFallbackSweeper`, 한국 시간 8~21시 매시)이 하는 일 넷 — 즉시 경로가 놓친 것을 메운다.
 *
 * 1) **처리 대기 표식이 남은 수신자** (`confirmPendingSmsFallbacks`) — 없는 번호 전이는 커밋됐는데
 *    대체 발송이 아직 나가지 않은 수신자다. 까닭은 셋이다: 웹훅만으로 정해져 조회 확인을 기다린다 ·
 *    발송 가능 판정이 보류했다 · 요청이 DB 오류 · 프로세스 종료로 빠졌다. 어느 쪽이든 그 수신자의
 *    **발송 묶음을 한 번 조회**한다(`reconcileSmsBatch`) — 조회가 없는 번호를 확인하면 그 안에서 대체
 *    발송이 요청되고, 다른 결과면 표식이 거둬진다. 발송 가능 판정이 아직 「보류」면 조회도 하지 않고
 *    넘어간다(밤새 매시 같은 묶음을 조회하지 않게) — 표식은 그대로 남아 다음 점검이 다시 본다.
 *
 * 2) **큐에 오르지 못한 발송 묶음** (`listStalledSmsBatches`) — 회차 · 묶음 · 수신자를 커밋한 뒤
 *    `sms/campaign.queued` 를 따로 낸다. 그 발행이 유실되면 묶음이 「만듦」 단계에, 회차가 「대기」에
 *    남는다(단체 · 단건 · 대체 모두). 오래 그대로인 묶음을 다시 큐에 올린다. 발송 잡은 묶음마다 동시
 *    1 이고 단계가 다시 불려도 같은 결과라 겹쳐 올려도 문자는 한 번만 나간다.
 *
 * 2-1) **「메시지 넣음」에 멈춘 발송 묶음** (`listStalledSendingSmsBatches`) — 메시지를 다 넣은 뒤
 *    발송 요청이 타임아웃 · 5xx 로, 또는 발송 뒤 우리 쪽 기록이 재시도까지 다 실패하면 묶음이
 *    「메시지 넣음」에 남는다. 2) 는 「만듦」만, 3) 은 「발송함」만 보므로 이 묶음은 따로 집는다.
 *    **여기서는 다시 큐에 올리기만 한다** — 그룹을 조회해 이미 발송됐으면 기록을 맞추고 · 아직이면
 *    발송 직전 문지기를 다시 거쳐 이어 보내고 · 그룹이 사라졌거나 접수 실패면 닫는 일은 전부 발송
 *    잡의 발송 단계가 한다(`sendSmsBatch`). 묶음의 상태를 바꾸는 손이 하나(묶음마다 동시 1 인 발송
 *    잡)여야 「발송은 됐는데 접수 실패로 닫힘」 같은 엇갈림이 없다. 야간에도 올린다 — 발송 단계가
 *    오래 멈춘 묶음을 밤에 이어 보내지 않고 미루며(이미 발송된 그룹의 기록은 밤에도 맞춘다),
 *    아침의 점검이 다시 올린다.
 *
 * 3) **사흘이 지났는데 결과를 기다리는 묶음** (`closeOverdueSmsBatches`) — 재조정 잡의 마지막 회차
 *    (73시간)가 실패로 끝나면 수신자가 「발송 중」에 남는다. 한 번 조회해 보고, 그래도 결과가 없는
 *    수신자를 「결과 미확인」으로 닫는다. 조회하지 못하면 닫지 않는다(다음 점검이 다시 본다).
 *    **실제 비용이 아직 적히지 않은 묶음도 같이 본다** — 수신자는 다 정해졌는데 과금 합계 조회가
 *    실패한 묶음(재조정 잡의 확정 단계 · 앞 점검의 확정)은 여기서 다시 확정한다. 14일까지.
 *
 * 로그에는 회차 · 묶음 id 와 건수만 싣는다.
 */

/** 즉시 경로와 겹치지 않게 기다리는 시간 — 이보다 오래 그대로인 것만 본다. */
export const SMS_SWEEP_STALL_MS = 2 * 60_000;

/** 처리 대기 표식을 다시 볼 나이 상한 — 이보다 오래된 표식은 늦은 대체 발송이 되므로 건너뛴다. */
export const SMS_FALLBACK_PENDING_MAX_AGE_MS = 3 * 24 * 60 * 60_000;

/** 큐에 다시 올릴 묶음의 나이 상한 — 하루가 지난 묶음은 늦은 발송이 되므로 사람이 본다. */
export const SMS_STALLED_BATCH_MAX_AGE_MS = SMS_DISPATCH_MAX_AGE_MS;

/** 재조정 잡의 마지막 회차(73시간) + 그 재시도가 끝났다고 보는 시점. */
export const SMS_OVERDUE_BATCH_MS = 75 * 60 * 60_000;

/** 그보다 오래된 묶음은 더 훑지 않는다 — 점검이 지난 묶음 전체를 매번 다시 보지 않게. */
export const SMS_OVERDUE_BATCH_MAX_AGE_MS = 14 * 24 * 60 * 60_000;

/** 점검 한 번에 다시 보는 수신자 · 묶음 수 */
const PENDING_RECIPIENT_LIMIT = 500;
const BATCH_LIMIT = 50;

/** 점검의 범위와 재료 — 운영의 잡은 아무것도 주지 않는다(전 설문, 회차의 표식대로 고른 게이트웨이). */
export interface SmsSweepDeps {
  /** 테스트가 게이트웨이를 갈아 끼우는 자리 */
  gateway?: SmsGateway;
  /**
   * 한 설문만 본다. 실DB 테스트가 같은 DB 를 쓰는 다른 스위트의 묶음을 닫지 않게 하고, 한 설문만
   * 손으로 다시 돌릴 때도 쓴다.
   */
  surveyId?: string;
}

export interface SmsPendingFallbackSweepResult {
  /** 표식이 남아 다시 본 수신자 수 */
  recipients: number;
  /** 조회한 묶음 */
  batchIds: string[];
  /** 발송 가능 판정이 보류라 이번에는 넘어간 수신자 수 */
  held: number;
  /** 조회에 실패한 묶음 수 — 다음 점검이 다시 본다 */
  failedBatches: number;
}

/** 1) 처리 대기 표식이 오래 남은 수신자의 묶음을 한 번 조회해 대체 발송을 확인 · 요청한다. */
export async function confirmPendingSmsFallbacks(
  now = new Date(),
  deps: SmsSweepDeps = {},
): Promise<SmsPendingFallbackSweepResult> {
  const stalledBefore = new Date(now.getTime() - SMS_SWEEP_STALL_MS);
  const notOlderThan = new Date(now.getTime() - SMS_FALLBACK_PENDING_MAX_AGE_MS);
  const rows = await db
    .select({
      id: smsRecipients.id,
      batchId: smsRecipients.batchId,
      surveyId: smsCampaigns.surveyId,
      isTest: smsCampaigns.isTest,
      simulated: smsCampaigns.simulated,
    })
    .from(smsRecipients)
    .innerJoin(smsCampaigns, eq(smsRecipients.campaignId, smsCampaigns.id))
    .where(
      and(
        lt(smsRecipients.fallbackPendingAt, stalledBefore),
        gte(smsRecipients.fallbackPendingAt, notOlderThan),
        deps.surveyId ? eq(smsCampaigns.surveyId, deps.surveyId) : undefined,
      ),
    )
    .orderBy(asc(smsRecipients.fallbackPendingAt))
    .limit(PENDING_RECIPIENT_LIMIT);

  const result: SmsPendingFallbackSweepResult = {
    recipients: rows.length,
    batchIds: [],
    held: 0,
    failedBatches: 0,
  };
  if (rows.length === 0) return result;

  // 조회는 묶음(그룹) 단위다. 묶음이 없는 수신자는 확인할 길이 없어 건너뛴다.
  const byBatch = new Map<
    string,
    { surveyId: string; isTest: boolean; simulated: boolean; count: number }
  >();
  for (const row of rows) {
    if (row.batchId === null) continue;
    const entry = byBatch.get(row.batchId);
    if (entry) entry.count += 1;
    else {
      byBatch.set(row.batchId, {
        surveyId: row.surveyId,
        isTest: row.isTest,
        simulated: row.simulated,
        count: 1,
      });
    }
  }

  for (const [batchId, parent] of byBatch) {
    try {
      if ((await resolveSmsFallbackGate(parent)) === 'hold') {
        result.held += parent.count;
        continue;
      }
      result.batchIds.push(batchId);
      await reconcileSmsBatch(batchId, deps);
    } catch (err) {
      result.failedBatches += 1;
      logger.error({ err, batchId }, '[sms-fallback] 처리 대기 표식의 묶음 조회 실패');
    }
  }
  logger.warn(
    {
      recipients: rows.length,
      batchIds: result.batchIds,
      held: result.held,
      failedBatches: result.failedBatches,
    },
    '[sms-fallback] 처리되지 않은 대체 발송을 다시 확인',
  );
  return result;
}

/**
 * 2) 큐에 오르지 못한 발송 묶음 — 「만듦」 단계에서 오래 그대로인 묶음.
 * 묶음의 `updated_at` 은 그룹을 만들거나 메시지를 넣을 때 움직이므로, 오래 그대로인 「만듦」 묶음은
 * 발송 잡이 집어 가지 않은 것이다. 닫힌 회차(취소 · 접수 실패)의 묶음은 올리지 않는다.
 */
export async function listStalledSmsBatches(
  now = new Date(),
  deps: Pick<SmsSweepDeps, 'surveyId'> = {},
): Promise<SmsCampaignBatchEventData[]> {
  const stalledBefore = new Date(now.getTime() - SMS_SWEEP_STALL_MS);
  const notOlderThan = new Date(now.getTime() - SMS_STALLED_BATCH_MAX_AGE_MS);
  return db
    .select({
      campaignId: smsCampaigns.id,
      surveyId: smsCampaigns.surveyId,
      batchId: smsSendBatches.id,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(
      and(
        eq(smsSendBatches.stage, 'created'),
        lt(smsSendBatches.updatedAt, stalledBefore),
        gte(smsSendBatches.createdAt, notOlderThan),
        inArray(smsCampaigns.status, ['queued', 'sending']),
        deps.surveyId ? eq(smsCampaigns.surveyId, deps.surveyId) : undefined,
      ),
    )
    .orderBy(asc(smsSendBatches.createdAt))
    .limit(BATCH_LIMIT);
}

/**
 * 2-1) 「메시지 넣음」에 오래 머문 발송 묶음 — 발송 잡의 재시도가 끝났는데 발송되지 않았거나, 발송은
 * 됐는데 우리 표에 적히지 않은 묶음이다. 묶음의 `updated_at` 은 메시지를 넣을 때 마지막으로 움직인다.
 *
 * 하루가 넘은 묶음도 집는다(14일까지) — 그런 묶음은 발송 단계가 이어 보내지 않고, 그룹이 이미
 * 발송됐으면 기록을 맞추고 아니면 「접수 실패」로 닫는다(그룹이 사라진 것도 그때 드러난다).
 * 닫힌 회차(취소 · 접수 실패)의 묶음은 올리지 않는다. **완료된 회차의 묶음은 올린다** — 발송은 됐는데
 * 묶음을 「발송함」으로 적지 못한 사이 웹훅이 수신자 전원의 결과를 먼저 적으면 회차는 완료인데 묶음만
 * 「메시지 넣음」에 남는다(재조정도 비용 확정도 그 묶음을 보지 못한다). 발송 잡이 그 묶음을 닫는다.
 */
export async function listStalledSendingSmsBatches(
  now = new Date(),
  deps: Pick<SmsSweepDeps, 'surveyId'> = {},
): Promise<SmsCampaignBatchEventData[]> {
  const stalledBefore = new Date(now.getTime() - SMS_SENDING_STALL_MS);
  const notOlderThan = new Date(now.getTime() - SMS_OVERDUE_BATCH_MAX_AGE_MS);
  return db
    .select({
      campaignId: smsCampaigns.id,
      surveyId: smsCampaigns.surveyId,
      batchId: smsSendBatches.id,
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(
      and(
        eq(smsSendBatches.stage, 'messages_added'),
        lt(smsSendBatches.updatedAt, stalledBefore),
        gte(smsSendBatches.createdAt, notOlderThan),
        inArray(smsCampaigns.status, ['queued', 'sending', 'completed']),
        deps.surveyId ? eq(smsCampaigns.surveyId, deps.surveyId) : undefined,
      ),
    )
    .orderBy(asc(smsSendBatches.createdAt))
    .limit(BATCH_LIMIT);
}

export interface SmsOverdueBatchSweepResult {
  /** 다시 본 묶음 */
  batchIds: string[];
  /** 「결과 미확인」으로 닫은 수신자 수 */
  closed: number;
  /** 조회하지 못해 닫지 않은 묶음 수 */
  failedBatches: number;
}

/** 3) 사흘이 지났는데 결과를 기다리는 묶음을 한 번 조회하고 「결과 미확인」으로 닫는다. */
export async function closeOverdueSmsBatches(
  now = new Date(),
  deps: SmsSweepDeps = {},
): Promise<SmsOverdueBatchSweepResult> {
  const overdueBefore = new Date(now.getTime() - SMS_OVERDUE_BATCH_MS);
  const notOlderThan = new Date(now.getTime() - SMS_OVERDUE_BATCH_MAX_AGE_MS);
  // 결과를 기다리는 수신자가 남은 묶음.
  const waitingSql = sql<boolean>`EXISTS (
    SELECT 1 FROM sms_recipients AS r
     WHERE r.batch_id = ${smsSendBatches.id}
       AND r.status IN ('sending', 'sent')
  )`;
  // 수신자는 다 정해졌는데 실제 비용이 아직 적히지 않은 묶음 — 재조정 잡의 확정 단계나 앞 점검의
  // 확정이 실패한 것이다. 실제로 나간 문자가 있는 실제 회차의 묶음만 본다(가짜 회차 · 전원이
  // 건너뛰어졌거나 넣기에서 실패해 발송되지 않은 묶음은 과금이 없어 영영 확정되지 않는다).
  const costPendingSql = sql<boolean>`(
    ${smsCampaigns.simulated} = false
    AND ${smsSendBatches.chargedAmount} IS NULL
    AND ${smsSendBatches.solapiGroupId} IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM sms_recipients AS r
       WHERE r.batch_id = ${smsSendBatches.id}
         AND r.sent_at IS NOT NULL
    )
  )`;
  const batches = await db
    .select({
      id: smsSendBatches.id,
      campaignId: smsSendBatches.campaignId,
      waiting: waitingSql.as('waiting'),
    })
    .from(smsSendBatches)
    .innerJoin(smsCampaigns, eq(smsSendBatches.campaignId, smsCampaigns.id))
    .where(
      and(
        deps.surveyId ? eq(smsCampaigns.surveyId, deps.surveyId) : undefined,
        eq(smsSendBatches.stage, 'sent'),
        isNotNull(smsSendBatches.sentAt),
        lt(smsSendBatches.sentAt, overdueBefore),
        gte(smsSendBatches.sentAt, notOlderThan),
        sql`(${waitingSql} OR ${costPendingSql})`,
      ),
    )
    .orderBy(asc(smsSendBatches.sentAt))
    .limit(BATCH_LIMIT);

  const result: SmsOverdueBatchSweepResult = {
    batchIds: batches.map((b) => b.id),
    closed: 0,
    failedBatches: 0,
  };
  for (const batch of batches) {
    // 비용만 남은 묶음은 조회 · 닫기를 건너뛴다 — 수신자는 이미 다 정해져 있다.
    if (batch.waiting) {
      try {
        // 조회하지 못한 채 닫지 않는다 — 실제 결과가 있는데 「결과 미확인」으로 적지 않게.
        await reconcileSmsBatch(batch.id, deps);
        const closed = await closeUnconfirmedSmsRecipients(batch.id);
        result.closed += closed.closed;
        logger.warn(
          { campaignId: batch.campaignId, batchId: batch.id, closed: closed.closed },
          '[sms-fallback] 사흘이 지난 발송 묶음을 다시 조회하고 결과 미확인으로 닫음',
        );
      } catch (err) {
        result.failedBatches += 1;
        logger.error(
          { err, campaignId: batch.campaignId, batchId: batch.id },
          '[sms-fallback] 사흘이 지난 발송 묶음 조회 실패 — 닫지 않음',
        );
        continue;
      }
    }
    // 결과가 다 정해졌으니 실제 비용도 여기서 확정한다 — 재조정 잡이 끝까지 가지 못한 묶음이라
    // 그 잡의 확정 단계가 돌지 않았다. 확정이 실패해도 닫은 것은 그대로이고(잠정으로 남는다),
    // 비용이 미확정인 묶음은 위 조건으로 다음 점검이 다시 집는다.
    try {
      await confirmSmsBatchCost(batch.id, deps.gateway ? { gateway: deps.gateway } : {});
    } catch (err) {
      logger.error(
        { err, campaignId: batch.campaignId, batchId: batch.id },
        '[sms-fallback] 사흘이 지난 발송 묶음의 실제 비용 확정 실패 — 잠정으로 남는다',
      );
    }
  }
  return result;
}
