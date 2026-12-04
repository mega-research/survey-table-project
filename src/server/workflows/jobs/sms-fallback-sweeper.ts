import { ctxLogger, inngest } from '@/lib/inngest/client';
import {
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '@/server/sms/domain/sms-campaign';
import {
  type SmsOverdueBatchSweepResult,
  type SmsPendingFallbackSweepResult,
  closeOverdueSmsBatches,
  confirmPendingSmsFallbacks,
  listStalledSendingSmsBatches,
  listStalledSmsBatches,
} from '@/server/sms/services/fallback-sweep';

const FUNCTION_ID = 'sms-fallback-sweeper';

/** 잡이 쓰는 step 의 얼굴 — 테스트가 가짜 step 으로 흐름을 돌릴 수 있게 좁혀 둔다. */
export interface SmsSweepStep {
  run: <T>(id: string, callback: () => Promise<T>) => Promise<T>;
  sendEvent: (
    id: string,
    events: { name: typeof SMS_CAMPAIGN_QUEUED_EVENT; data: SmsCampaignBatchEventData }[],
  ) => Promise<unknown>;
}

/** 단계 함수 묶음 — 테스트가 게이트웨이 · 시각을 주입한 함수로 갈아 끼운다. */
export interface SmsSweepOps {
  confirmPending: () => Promise<SmsPendingFallbackSweepResult>;
  listStalled: () => Promise<SmsCampaignBatchEventData[]>;
  listStalledSending: () => Promise<SmsCampaignBatchEventData[]>;
  closeOverdue: () => Promise<SmsOverdueBatchSweepResult>;
}

const DEFAULT_OPS: SmsSweepOps = {
  confirmPending: () => confirmPendingSmsFallbacks(),
  listStalled: () => listStalledSmsBatches(),
  listStalledSending: () => listStalledSendingSmsBatches(),
  closeOverdue: () => closeOverdueSmsBatches(),
};

export interface SmsSweepRunResult {
  /** 처리 대기 표식이 남아 다시 본 수신자 수 */
  pendingRecipients: number;
  /** 그중 발송 가능 판정이 보류라 넘어간 수 */
  held: number;
  /** 다시 큐에 올린 발송 묶음 수 — 「만듦」에 머문 것 */
  requeued: number;
  /** 다시 큐에 올린 발송 묶음 수 — 「메시지 넣음」에 멈춘 것 */
  resumed: number;
  /** 사흘이 지나 「결과 미확인」으로 닫은 수신자 수 */
  closedUnconfirmed: number;
}

/** 잡이 쓰는 로거의 얼굴 — 식별자와 건수만 넘긴다. `warn` 이 없으면 복구도 `info` 로 남긴다. */
export interface SmsSweepLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * 문자 대체 발송 정기 점검 한 번 — 네 가지를 차례로 본다(상세는 `server/sms/services/fallback-sweep`).
 *
 *   confirm-pending-fallbacks      처리 대기 표식이 남은 수신자 — 묶음을 조회해 확인하고 대체 발송 요청
 *   list-stalled-batches           큐에 오르지 못한 발송 묶음 → requeue-stalled-batches 로 다시 발행
 *   list-stalled-sending-batches   「메시지 넣음」에 멈춘 발송 묶음 → requeue-sending-batches 로 다시 발행
 *                                  (그룹 확인 · 기록 맞추기 · 이어 보내기 · 닫기는 발송 잡이 한다)
 *   close-overdue-batches          사흘이 지났는데 결과를 기다리는 묶음 — 조회하고 「결과 미확인」으로 닫음
 *
 * 표식 확인을 먼저 한다 — 거기서 만든 대체 묶음은 그 자리에서 큐에 오른다(발행이 또 실패하면 다음
 * 점검의 둘째 단계가 올린다).
 */
export async function runSmsFallbackSweep(
  step: SmsSweepStep,
  logger: SmsSweepLogger,
  ops: SmsSweepOps = DEFAULT_OPS,
): Promise<SmsSweepRunResult> {
  const pending = await step.run('confirm-pending-fallbacks', () => ops.confirmPending());

  const stalled = await step.run('list-stalled-batches', () => ops.listStalled());
  if (stalled.length > 0) {
    await step.sendEvent(
      'requeue-stalled-batches',
      stalled.map((data) => ({ name: SMS_CAMPAIGN_QUEUED_EVENT, data })),
    );
    logger.info(
      { functionId: FUNCTION_ID, batchIds: stalled.map((b) => b.batchId) },
      '큐에 오르지 못한 문자 발송 묶음을 다시 큐에 올림',
    );
  }

  const sending = await step.run('list-stalled-sending-batches', () => ops.listStalledSending());
  if (sending.length > 0) {
    await step.sendEvent(
      'requeue-sending-batches',
      sending.map((data) => ({ name: SMS_CAMPAIGN_QUEUED_EVENT, data })),
    );
    (logger.warn ?? logger.info)(
      { functionId: FUNCTION_ID, batchIds: sending.map((b) => b.batchId) },
      '「메시지 넣음」에 멈춘 문자 발송 묶음을 다시 큐에 올림 — 발송 잡이 그룹을 확인해 기록을 맞추거나 이어 보낸다',
    );
  }

  const overdue = await step.run('close-overdue-batches', () => ops.closeOverdue());

  return {
    pendingRecipients: pending.recipients,
    held: pending.held,
    requeued: stalled.length,
    resumed: sending.length,
    closedUnconfirmed: overdue.closed,
  };
}

/**
 * 문자 대체 발송 정기 점검 — 한국 시간 8~21시 매시 정각(하루 14번).
 *
 * 2026-12-04 사용자 결정 — Inngest 실행 수를 줄이려고 메일(9~18시 매시)처럼 줄였다. 문자는 밤 9시 ~ 아침 8시
 * 발송이 막혀 그 시간에 할 일이 거의 없다. 대가: 멈춘 묶음 복구 · 보류된 대체 발송이 최대 1시간 늦고, 밤사이
 * 남은 것은 8시에 처리된다.
 *
 * 메일의 `mailFallbackSweeper` 와 따로 돈다 — 문자 발송 서비스의 장애가 메일 대체 발송을 멈추지
 * 않게(ADR-0037). 단계는 전부 다시 불려도 같은 결과다 — 처리 대기 표식이 한 번만 처리되게 하고,
 * 발송 잡은 같은 묶음을 두 번 보내지 않으며(「메시지 넣음」에 멈춘 묶음은 그룹이 이미 발송됐으면 기록만
 * 맞춘다), 「결과 미확인」 닫기는 닫을 것이 없으면 아무것도 하지 않는다.
 *
 * 운영: Inngest 자동 sync 가 끊겨 있어 배포 후 대시보드 수동 Resync 필수.
 */
export const smsFallbackSweeper = inngest.createFunction(
  { id: FUNCTION_ID, triggers: [{ cron: 'TZ=Asia/Seoul 0 8-21 * * *' }], retries: 2 },
  async (fnCtx) => runSmsFallbackSweep(fnCtx.step as SmsSweepStep, ctxLogger(fnCtx)),
);
