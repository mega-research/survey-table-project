import { ctxLogger, inngest } from '@/lib/inngest/client';
import {
  SMS_CAMPAIGN_DISPATCHED_EVENT,
  type SmsCampaignBatchEventData,
} from '@/server/sms/domain/sms-campaign';
import { SmsGatewayError, type SmsGatewayErrorKind } from '@/server/sms/domain/sms-gateway';
import {
  type SmsBatchCostResult,
  confirmSmsBatchCost,
} from '@/server/sms/services/campaign-cost';
import {
  type SmsBatchReconcileResult,
  type SmsBatchReconcileTarget,
  loadSmsBatchReconcileTarget,
  reconcileSmsBatch,
} from '@/server/sms/services/campaign-reconcile';
import {
  type SmsUnconfirmedCloseResult,
  closeUnconfirmedSmsRecipients,
} from '@/server/sms/services/recipient-transition';

const FUNCTION_ID = 'sms-campaign-reconciler';

/**
 * 재조정 일정 — 발송 뒤 5분 · 1시간 · 24시간 · 73시간(누적). `wait` 는 앞 회차에서 더 기다릴 시간이다.
 * LMS 는 이통사가 최대 72시간까지 다시 보내므로 마지막 조회를 73시간에 둔다.
 */
export const SMS_RECONCILE_SCHEDULE = [
  { id: '5m', wait: '5m' },
  { id: '1h', wait: '55m' },
  { id: '24h', wait: '23h' },
  { id: '73h', wait: '49h' },
] as const;

/** 잡이 쓰는 step 의 얼굴 — 테스트가 가짜 step 으로 흐름을 돌릴 수 있게 좁혀 둔다. */
export interface SmsReconcileStep {
  run: <T>(id: string, callback: () => Promise<T>) => Promise<T>;
  sleep: (id: string, duration: string) => Promise<unknown>;
}

/** 단계 함수 묶음 — 테스트가 게이트웨이를 주입한 함수로 갈아 끼운다. */
export interface SmsReconcileOps {
  load: (batchId: string) => Promise<SmsBatchReconcileTarget | null>;
  reconcile: (batchId: string) => Promise<SmsBatchReconcileResult>;
  closeUnconfirmed: (batchId: string) => Promise<SmsUnconfirmedCloseResult>;
  /** 묶음의 과금 합계로 회차의 실제 비용을 확정한다 — 결과가 다 정해진 뒤 한 번 */
  confirmCost: (batchId: string) => Promise<SmsBatchCostResult>;
}

const DEFAULT_OPS: SmsReconcileOps = {
  load: loadSmsBatchReconcileTarget,
  reconcile: (batchId) => reconcileSmsBatch(batchId),
  closeUnconfirmed: closeUnconfirmedSmsRecipients,
  confirmCost: (batchId) => confirmSmsBatchCost(batchId),
};

/** 한 회차의 결과 — 조회가 됐으면 건수, 서비스가 답하지 않았으면 오류 종류 */
export type SmsReconcileRound =
  | ({ round: string; ok: true } & SmsBatchReconcileResult)
  | { round: string; ok: false; error: SmsGatewayErrorKind };

export type SmsReconcileRunResult =
  | { skipped: true; batchId: string }
  | {
      skipped: false;
      batchId: string;
      campaignId: string;
      simulated: boolean;
      rounds: SmsReconcileRound[];
      /** 마지막 회차 뒤 「결과 미확인」으로 닫은 수신자 수. 그 전에 다 정해졌으면 null */
      closedUnconfirmed: number | null;
      /** 실제 비용 확정 결과. 가짜 회차는 비용이 없어 null */
      cost: SmsBatchCostResult | null;
    };

/**
 * 발송 묶음 하나의 결과를 끝까지 따라간다.
 *
 *   load → (wait → reconcile) × 최대 4 → close-unconfirmed → confirm-cost
 *
 *  - 회차마다 그룹의 메시지를 조회해 전이에 넘긴다(조회 출처 — 웹훅이 적어 둔 결과와 다르면 조회가 이긴다).
 *  - 조회가 「그룹의 모든 메시지가 종결이고 기다리는 수신자가 없다」고 하면 거기서 끝낸다 — 남은
 *    회차를 기다리지 않는다. 결과가 다 온 묶음을 사흘 동안 다시 조회하지 않는다.
 *  - 앞의 세 회차는 서비스가 답하지 않아도(타임아웃 · 5xx · 한도) 다음 회차로 넘어간다 — 한 번의
 *    장애가 73시간 닫기까지 막지 않게. **마지막 회차는 조회가 돼야 한다** — 조회하지 못한 채
 *    「결과 미확인」으로 닫지 않는다(오류를 그대로 올려 잡의 재시도에 맡긴다).
 *  - 마지막 조회 뒤에도 결과가 없는 수신자는 「결과 미확인」 실패로 닫고 회차 완료를 본다.
 *  - 가짜 회차는 기다리지 않고 바로 돈다(결과가 발송 직후 정해진다).
 *
 *  - 결과가 다 정해지면(일찍 끝났든 73시간 뒤 닫았든) 묶음의 과금 합계로 회차의 **실제 비용을
 *    확정**한다(`confirm-cost`). 그 전까지 회차의 비용은 예상 비용이고 화면은 「잠정」으로 보인다.
 *    가짜 회차는 비용이 없어 이 단계를 돌지 않는다. 서비스가 답하지 않으면 단계가 실패해 잡이
 *    다시 돈다(확정은 몇 번을 해도 같다).
 */
export async function runSmsBatchReconcile(
  data: SmsCampaignBatchEventData,
  step: SmsReconcileStep,
  ops: SmsReconcileOps = DEFAULT_OPS,
): Promise<SmsReconcileRunResult> {
  const { batchId } = data;
  const target = await step.run('load', () => ops.load(batchId));
  if (!target) return { skipped: true, batchId };

  const rounds: SmsReconcileRound[] = [];
  let settled = false;
  for (const [index, slot] of SMS_RECONCILE_SCHEDULE.entries()) {
    const isLast = index === SMS_RECONCILE_SCHEDULE.length - 1;
    if (!target.simulated) await step.sleep(`wait-${slot.id}`, slot.wait);
    const round = await step.run(`reconcile-${slot.id}`, async (): Promise<SmsReconcileRound> => {
      try {
        return { round: slot.id, ok: true, ...(await ops.reconcile(batchId)) };
      } catch (error) {
        if (!isLast && error instanceof SmsGatewayError) {
          return { round: slot.id, ok: false, error: error.kind };
        }
        throw error;
      }
    });
    rounds.push(round);
    if (round.ok && round.pending === 0 && round.remaining === 0) {
      settled = true;
      break;
    }
  }

  let closedUnconfirmed: number | null = null;
  if (!settled) {
    const closed = await step.run('close-unconfirmed', () => ops.closeUnconfirmed(batchId));
    closedUnconfirmed = closed.closed;
  }

  const cost = target.simulated
    ? null
    : await step.run('confirm-cost', () => ops.confirmCost(batchId));

  return {
    skipped: false,
    batchId,
    campaignId: target.campaignId,
    simulated: target.simulated,
    rounds,
    closedUnconfirmed,
    cost,
  };
}

/** 잡이 쓰는 로거의 얼굴 — 식별자와 건수만 넘긴다. */
export interface SmsReconcileLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * `sms/campaign.dispatched` 한 건을 처리하고 한 줄을 남긴다. 로그에는 회차 · 묶음 id 와 건수만 싣는다.
 */
export async function handleSmsCampaignDispatched(
  data: SmsCampaignBatchEventData,
  step: SmsReconcileStep,
  logger: SmsReconcileLogger,
  ops: SmsReconcileOps = DEFAULT_OPS,
): Promise<SmsReconcileRunResult> {
  const result = await runSmsBatchReconcile(data, step, ops);

  if (result.skipped) {
    logger.info(
      { functionId: FUNCTION_ID, campaignId: data.campaignId, batchId: data.batchId },
      '문자 재조정 건너뜀 (없음/발송 전)',
    );
    return result;
  }
  const fields = {
    functionId: FUNCTION_ID,
    campaignId: result.campaignId,
    batchId: result.batchId,
    simulated: result.simulated,
    rounds: result.rounds,
    closedUnconfirmed: result.closedUnconfirmed,
    costConfirmed: result.cost?.confirmed ?? null,
    chargedAmount: result.cost?.chargedAmount ?? null,
  };
  if ((result.closedUnconfirmed ?? 0) > 0) {
    logger.warn(fields, '문자 재조정 완료 — 결과 미확인으로 닫은 수신자가 있다');
  } else {
    logger.info(fields, '문자 재조정 완료');
  }
  return result;
}

/**
 * 문자 결과 재조정 잡.
 *
 * 트리거: `sms/campaign.dispatched` — 발송 잡이 묶음을 발송한 뒤 낸다(묶음 id 포함).
 * 발송 잡과 따로인 이유: 73시간 동안 잠들어 있는 실행이 발송 잡의 묶음별 동시 1 자리를 차지하지 않게.
 * idempotency: 같은 묶음의 이벤트가 겹쳐 와도(재발행) 재조정은 한 번만 돈다.
 * retries: 3회. 단계가 다시 불려도 같은 결과다 — 전이는 이미 끝난 수신자를 건드리지 않는다.
 */
export const smsCampaignReconciler = inngest.createFunction(
  {
    id: FUNCTION_ID,
    triggers: [{ event: SMS_CAMPAIGN_DISPATCHED_EVENT }],
    idempotency: 'event.data.batchId',
    retries: 3,
  },
  async (fnCtx) => {
    const { event, step } = fnCtx;
    return handleSmsCampaignDispatched(
      event.data as SmsCampaignBatchEventData,
      step as SmsReconcileStep,
      ctxLogger(fnCtx),
    );
  },
);
