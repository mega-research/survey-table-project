import { ctxLogger, inngest } from '@/lib/inngest/client';
import {
  SMS_CAMPAIGN_DISPATCHED_EVENT,
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '@/server/sms/domain/sms-campaign';
import {
  type SmsBatchAddResult,
  type SmsBatchPrepareResult,
  type SmsBatchSendResult,
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import {
  type SmsBatchReconcileResult,
  reconcileSmsBatch,
} from '@/server/sms/services/campaign-reconcile';

const FUNCTION_ID = 'sms-campaign-dispatcher';

/** 잡이 쓰는 step 의 얼굴 — 테스트가 가짜 step 으로 흐름을 돌릴 수 있게 좁혀 둔다. */
export interface SmsDispatchStep {
  run: <T>(id: string, callback: () => Promise<T>) => Promise<T>;
  sendEvent: (
    id: string,
    event: { name: typeof SMS_CAMPAIGN_DISPATCHED_EVENT; data: SmsCampaignBatchEventData },
  ) => Promise<unknown>;
}

/** 단계 함수 묶음 — 테스트가 게이트웨이를 주입한 함수로 갈아 끼운다. */
export interface SmsDispatchOps {
  prepare: (batchId: string) => Promise<SmsBatchPrepareResult | null>;
  ensureGroup: (batchId: string) => Promise<{ groupId: string; created: boolean }>;
  addMessages: (batchId: string) => Promise<SmsBatchAddResult>;
  send: (batchId: string) => Promise<SmsBatchSendResult>;
  reconcile: (batchId: string) => Promise<SmsBatchReconcileResult>;
}

const DEFAULT_OPS: SmsDispatchOps = {
  prepare: prepareSmsBatchDispatch,
  ensureGroup: (batchId) => ensureSmsBatchGroup(batchId),
  addMessages: (batchId) => addSmsBatchMessages(batchId),
  send: (batchId) => sendSmsBatch(batchId),
  reconcile: (batchId) => reconcileSmsBatch(batchId),
};

export type SmsDispatchRunResult =
  | {
      skipped: true;
      batchId: string;
      /** 야간이라 미뤘다 — 스위퍼가 아침에 다시 올린다 */ deferred?: 'night';
    }
  | {
      skipped: false;
      batchId: string;
      campaignId: string;
      simulated: boolean;
      skippedRecipients: number;
      add: SmsBatchAddResult | null;
      send: SmsBatchSendResult | null;
      reconcile: SmsBatchReconcileResult | null;
    };

/** 서비스가 묶음을 받지 않아 「접수 실패」로 닫혔는가 — 넣는 단계든 발송 단계든. */
function isRejectedDispatch(
  add: SmsBatchAddResult | null,
  send: SmsBatchSendResult | null,
): boolean {
  return add?.rejected === true || send?.outcome === 'rejected';
}

/**
 * 발송 묶음 하나를 끝까지 보낸다 — 단계마다 `step.run` 으로 저장돼, 실패하면 그 단계부터 다시 돈다.
 *
 *   prepare → ensure-group → add-messages → send → (가짜 회차만) reconcile-simulated → emit-dispatched
 *
 * 야간 · 보관기한은 prepare 와 add-messages 두 곳이 본다 — add-messages 가 멈추면(`halted`) 발송하지
 * 않고 끝낸다(야간이면 「미룸」으로, 보관기한이면 묶음을 닫은 채로).
 *
 * 가짜 회차는 결과가 바로 정해지므로 발송 직후 재조정을 한 번 돌려 상태를 채운다. 실제 발송의
 * 결과는 `sms/campaign.dispatched` 를 받는 재조정 잡과 웹훅이 채운다.
 *
 * 서비스가 묶음을 받지 않으면(잔액 · 하루 한도) 단계 함수가 묶음 · 회차를 「접수 실패」로 닫고
 * 돌려준다 — 잡은 실패하지 않고 재조정 이벤트를 내지 않은 채 끝난다.
 */
export async function runSmsBatchDispatch(
  data: SmsCampaignBatchEventData,
  step: SmsDispatchStep,
  ops: SmsDispatchOps = DEFAULT_OPS,
): Promise<SmsDispatchRunResult> {
  const { batchId } = data;
  const prepared = await step.run('prepare', () => ops.prepare(batchId));
  if (!prepared) return { skipped: true, batchId };
  // 야간 — 아무것도 넣지 않은 채 끝낸다. 묶음은 「만듦」에 남아 스위퍼가 아침에 다시 큐에 올린다.
  if (prepared.deferred) return { skipped: true, batchId, deferred: prepared.deferred };

  let add: SmsBatchAddResult | null = null;
  let send: SmsBatchSendResult | null = null;
  let reconcile: SmsBatchReconcileResult | null = null;

  if (prepared.pending > 0) {
    await step.run('ensure-group', () => ops.ensureGroup(batchId));
    add = await step.run('add-messages', () => ops.addMessages(batchId));
    // 메시지를 넣는 단계가 발송 직전 문지기를 다시 선다 — prepare 의 결과는 저장돼 있어, 같은 실행이
    // 밤에 다시 돌면(앞 단계 실패 뒤 재시도) prepare 의 야간 판정을 다시 받지 않는다.
    if (add.halted === 'night') return { skipped: true, batchId, deferred: 'night' };
    // 보관기한이 지나 멈췄으면 묶음은 이미 닫혔다 — 나간 것이 없으니 발송도 재조정도 없다.
    if (!add.halted) {
      send = await step.run('send', () => ops.send(batchId));
      // 접수 실패로 닫힌 묶음은 나간 것이 없다 — 조회할 결과도, 재조정할 것도 없다.
      if (!isRejectedDispatch(add, send)) {
        if (prepared.simulated) {
          reconcile = await step.run('reconcile-simulated', () => ops.reconcile(batchId));
        }
        await step.sendEvent('emit-dispatched', {
          name: SMS_CAMPAIGN_DISPATCHED_EVENT,
          data: { campaignId: prepared.campaignId, surveyId: prepared.surveyId, batchId },
        });
      }
    }
  }

  return {
    skipped: false,
    batchId,
    campaignId: prepared.campaignId,
    simulated: prepared.simulated,
    skippedRecipients: prepared.skipped + (add?.skipped ?? 0),
    add,
    send,
    reconcile,
  };
}

/** 잡이 쓰는 로거의 얼굴 — 식별자와 건수만 넘긴다. `warn` 이 없으면 접수 실패도 `info` 로 남긴다. */
export interface SmsDispatchLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * `sms/campaign.queued` 한 건을 처리하고 한 줄을 남긴다. 로그에는 회차 · 묶음 id 와 건수만 싣는다 —
 * 수신자 번호 · 본문 · 개인 링크 · 이벤트 통짜는 싣지 않는다.
 */
export async function handleSmsCampaignQueued(
  data: SmsCampaignBatchEventData,
  step: SmsDispatchStep,
  logger: SmsDispatchLogger,
  ops: SmsDispatchOps = DEFAULT_OPS,
): Promise<SmsDispatchRunResult> {
  const result = await runSmsBatchDispatch(data, step, ops);

  if (result.skipped && result.deferred) {
    (logger.warn ?? logger.info)(
      { functionId: FUNCTION_ID, campaignId: data.campaignId, batchId: data.batchId },
      '문자 발송 미룸 — 야간(밤 9시 ~ 아침 8시)이라 보내지 않는다. 아침에 다시 올린다',
    );
    return result;
  }
  if (result.skipped) {
    logger.info(
      { functionId: FUNCTION_ID, campaignId: data.campaignId, batchId: data.batchId },
      '문자 발송 건너뜀 (없음/취소/이미 발송)',
    );
    return result;
  }
  const fields = {
    functionId: FUNCTION_ID,
    campaignId: result.campaignId,
    batchId: result.batchId,
    simulated: result.simulated,
    skippedRecipients: result.skippedRecipients,
    added: result.add?.added ?? 0,
    adopted: result.add?.adopted ?? 0,
    failedOnAdd: result.add?.failed ?? 0,
    sendOutcome: result.send?.outcome ?? null,
    sent: result.send?.sent ?? 0,
    reconciled: result.reconcile?.updated ?? null,
  };
  if (result.add?.halted === 'retention_expired') {
    (logger.warn ?? logger.info)(
      fields,
      '문자 발송 중단 — 설문의 개인정보 보관기한이 지나 수신자를 건너뛰고 묶음을 닫았다',
    );
    return result;
  }
  if (isRejectedDispatch(result.add, result.send)) {
    const rejectedRecipients =
      (result.add?.rejected ? result.add.failed : 0) + (result.send?.failed ?? 0);
    (logger.warn ?? logger.info)(
      { ...fields, rejectedRecipients },
      '문자 접수 실패 — 서비스가 묶음을 받지 않아 회차를 닫았다',
    );
    return result;
  }
  logger.info(fields, '문자 발송 처리 완료');
  return result;
}

/**
 * 문자 발송 잡.
 *
 * 트리거: `sms/campaign.queued` — 회차 만들기가 커밋된 뒤 낸다(묶음 id 포함).
 * concurrency: 묶음마다 하나 — 같은 묶음의 이벤트가 겹쳐 와도(재발행 · 재시도) 두 실행이 같은
 *   그룹을 동시에 만지지 않는다. 메일 발송 잡과 따로 돌아 서로의 장애에 묶이지 않는다.
 * retries: 2회. 단계가 전부 다시 불려도 같은 결과라(그룹 한 번 · 없는 수신자만 넣기 · 「이미
 *   발송됨」은 성공) 재시도가 중복 발송을 만들지 않는다.
 */
export const smsCampaignDispatcher = inngest.createFunction(
  {
    id: FUNCTION_ID,
    triggers: [{ event: SMS_CAMPAIGN_QUEUED_EVENT }],
    concurrency: { limit: 1, key: 'event.data.batchId' },
    retries: 2,
  },
  async (fnCtx) => {
    const { event, step } = fnCtx;
    return handleSmsCampaignQueued(
      event.data as SmsCampaignBatchEventData,
      step as SmsDispatchStep,
      ctxLogger(fnCtx),
    );
  },
);
