import {
  dispatchCampaignChunk,
  prepareCampaignDispatch,
  terminalizeUnresolvedCampaignDispatch,
  type DispatchCleanupResult,
  type DispatchCleanupScope,
  type DispatchChunkResult,
  type DispatchLane,
} from '@/server/mail/services/campaign-dispatch';

import { BULK_DISPATCH_CONCURRENCY } from '@/server/mail/services/campaign-dispatch-pace';

import { ctxLogger, inngest, type MailCampaignQueuedData } from '@/lib/inngest/client';

const CHUNK_SIZE = 50;

/**
 * 발송 줄 두 개의 Inngest 설정 (PRD .scratch/mail-dispatch-fair-share).
 *
 * - `campaign-dispatcher`(큰 회차): 동시 2개. 초당 8건을 지금 도는 큰 회차 수로 나눠 쓴다(`campaign-dispatch-pace`).
 *   Inngest 의 동시 개수는 자리만 정하고 속도는 모른다 — 속도는 묶음 안 레이트리미터가 지킨다.
 * - `campaign-dispatcher-fast`(작은 회차, 수신자 50명 이하): 동시 1개, 고정 초당 1건. 큰 회차가 자리를 다 차지해도
 *   단건·소규모 발송이 기다리지 않게 줄을 따로 둔다.
 *
 * 필터는 이벤트의 `lane` 을 본다. 큰 회차 쪽을 `!= 'fast'` 로 두는 것은 줄이 정해지지 않은 이벤트가 작은 회차 줄로
 * 새지 않게 하려는 것이다 — 내는 쪽은 `campaignQueuedEvent` 로만 만들어 `lane` 이 언제나 실린다.
 * 두 함수가 같은 회차를 겹쳐 잡아도 수신자 lease·고정 멱등 키가 중복 발송을 막는다.
 *
 * **같은 회차는 한 번에 하나만 돈다**(`campaignId` 키 동시 1). 대체 회차는 반송이 쌓일 때마다 같은 회차 id 로 이벤트가
 * 다시 나와, 키가 없으면 두 실행이 서로 다른 수신자를 맡아 각자 초당 8건을 쓴다 — 발송 중 표시가 한 행이라 둘 다
 * 혼자라고 센다(Codex 리뷰). 나중 이벤트는 버려지지 않고 앞 실행이 끝날 때까지 기다린다(새로 들어온 대체 수신자가 있다).
 */
export const DISPATCH_LANES = {
  bulk: {
    id: 'campaign-dispatcher',
    if: "event.data.lane != 'fast'",
    concurrency: BULK_DISPATCH_CONCURRENCY,
  },
  fast: {
    id: 'campaign-dispatcher-fast',
    if: "event.data.lane == 'fast'",
    concurrency: 1,
  },
} as const satisfies Record<DispatchLane, { id: string; if: string; concurrency: number }>;

interface DispatchCleanupStep {
  sendEvent: (
    id: string,
    event: {
      name: 'mail/campaign.dispatched';
      data: MailCampaignQueuedData;
    },
  ) => Promise<unknown>;
  sleep: (id: string, duration: '23h') => Promise<unknown>;
  sleepUntil: (id: string, until: Date) => Promise<unknown>;
  run: <T>(id: string, callback: () => Promise<T>) => Promise<T>;
}

type Terminalize = (
  campaignId: string,
  scope: DispatchCleanupScope,
) => Promise<DispatchCleanupResult>;

const terminalizeNow: Terminalize = (campaignId, scope) =>
  terminalizeUnresolvedCampaignDispatch(campaignId, new Date(), scope);

/**
 * 정리 범위 — 그 실행을 일으킨 이벤트의 시각까지 회차에 들어온 수신자. 그 뒤에 붙은 대체 수신자는 자기 이벤트의
 * 실행이 맡는다(`DispatchCleanupScope`). 수신자는 커밋된 뒤에 이벤트가 나가므로 이벤트 시각이 그 수신자보다 늦다.
 * 이벤트 시각이 없으면 종전처럼 회차 전부다.
 */
export function cleanupScopeOf(eventTs: number | undefined): DispatchCleanupScope {
  return typeof eventTs === 'number' ? { createdBefore: new Date(eventTs) } : {};
}

/** 최종 retry 소진 뒤 webhook 복구 여유를 주고 남은 미확정 row를 종결한다. */
export async function cleanupAfterDispatchRetryExhaustion(
  campaignId: string,
  surveyId: string,
  step: DispatchCleanupStep,
  terminalize: Terminalize = terminalizeNow,
  scope: DispatchCleanupScope = {},
): Promise<DispatchCleanupResult> {
  await step.sendEvent('emit-dispatched-after-failure', {
    name: 'mail/campaign.dispatched',
    data: { campaignId, surveyId },
  });
  await step.sleep('wait-resend-idempotency-window', '23h');
  // 정리가 처음 도는 시각을 고정한다 — 그 뒤에 시도된 발송 중 행은 다른 실행의 것이다(`DispatchCleanupScope`).
  // 단계 결과로 남겨야 lease 대기 뒤의 재호출(함수 재실행)에서도 같은 값이다.
  const startedAt = await step.run('cleanup-started-at', async () => new Date().toISOString());
  const pinned: DispatchCleanupScope = { ...scope, attemptedBefore: new Date(startedAt) };
  let result = await step.run(
    'terminalize-unresolved-dispatch',
    () => terminalize(campaignId, pinned),
  );

  let leaseWait = 0;
  while (result.busyUntil !== null) {
    leaseWait += 1;
    const retryAt = new Date(new Date(result.busyUntil).getTime() + 1_000);
    await step.sleepUntil(`wait-active-delivery-lease-${leaseWait}`, retryAt);
    result = await step.run(
      `terminalize-after-active-lease-${leaseWait}`,
      () => terminalize(campaignId, pinned),
    );
  }
  return result;
}

export async function runCampaignChunks(
  recipientIds: string[],
  chunkSize: number,
  runChunk: (
    recipientIds: string[],
    chunkIndex: number,
    finalChunk: boolean,
  ) => Promise<DispatchChunkResult>,
): Promise<{ sent: number; failed: number; cancelled: boolean }> {
  const totals = { sent: 0, failed: 0, cancelled: false };
  for (let i = 0; i < recipientIds.length; i += chunkSize) {
    const slice = recipientIds.slice(i, i + chunkSize);
    const chunkIndex = Math.floor(i / chunkSize);
    const result = await runChunk(slice, chunkIndex, i + chunkSize >= recipientIds.length);
    totals.sent += result.sent;
    totals.failed += result.failed;
    if (result.cancelled) {
      totals.cancelled = true;
      break;
    }
  }
  return totals;
}

/**
 * chunk가 inactive campaign을 만나 성공 취소로 끝나도 ambiguous sending을 방치하지 않는다.
 * 정상 완료는 즉시 reconcile만 예약하고, 취소 완료는 provider idempotency 창 뒤 cleanup한다.
 */
export async function finishCampaignDispatch(
  campaignId: string,
  surveyId: string,
  cancelled: boolean,
  step: DispatchCleanupStep,
  terminalize: Terminalize = terminalizeNow,
  scope: DispatchCleanupScope = {},
): Promise<DispatchCleanupResult | null> {
  if (cancelled) {
    return cleanupAfterDispatchRetryExhaustion(
      campaignId,
      surveyId,
      step,
      terminalize,
      scope,
    );
  }

  await step.sendEvent('emit-dispatched', {
    name: 'mail/campaign.dispatched',
    data: { campaignId, surveyId },
  });
  return null;
}

/**
 * 메일 회차 발송 dispatcher — 줄(lane)마다 설정만 다른 함수 둘을 만든다.
 *
 * 트리거: `mail/campaign.queued` (campaigns.ts 의 createCampaign 트랜잭션 끝·대체 발송·정기 점검이 emit)
 * concurrency: 줄마다 `DISPATCH_LANES` 의 값. 같은 회차의 카운터는 회차 행 `FOR UPDATE` 로 줄을 선다.
 * retries: 2회. 일시 오류 (네트워크/Resend 5xx) 복구. recipient lease, 고정 payload
 * snapshot, recipient 기반 idempotency key로 재시도 중 중복 발송을 억제. Resend 429 는 묶음 안에서 먼저 기다린다.
 *
 * Finalize 판정 (status='sending' → 'completed'/'partial')은 webhook handler 가 즉시 처리.
 * webhook 누락 시 pg_cron (0020 migration 가이드 주석) 이 일 1회 보강.
 */
function createCampaignDispatcher(lane: DispatchLane) {
  const config = DISPATCH_LANES[lane];
  const FUNCTION_ID = config.id;
  return inngest.createFunction(
    {
      id: FUNCTION_ID,
      triggers: [{ event: 'mail/campaign.queued', if: config.if }],
      concurrency: [
        { limit: config.concurrency },
        { key: 'event.data.campaignId', limit: 1 },
      ],
      retries: 2,
      onFailure: async ({ event, step }) => {
        const data = event.data.event.data as MailCampaignQueuedData;
        await cleanupAfterDispatchRetryExhaustion(
          data.campaignId,
          data.surveyId,
          step as DispatchCleanupStep,
          undefined,
          cleanupScopeOf(event.data.event.ts),
        );
      },
    },
    async (fnCtx) => {
      const { event, step } = fnCtx;
      // ctx.logger — 클라이언트 logger 옵션(pino child, source:'inngest')을 내장
      // 미들웨어가 runID·eventName child 로 감싼 것. campaignId 등 식별자만 바인딩한다
      // (수신자 email·event data 통짜 금지 — client.ts 주석 참조).
      const logger = ctxLogger(fnCtx);
      const data = event.data as MailCampaignQueuedData;
      const { campaignId, surveyId } = data;
      const scope = cleanupScopeOf(event.ts);

      const ctx = await step.run('prepare', () => prepareCampaignDispatch(campaignId));
      if (!ctx) {
        logger.info(
          { functionId: FUNCTION_ID, campaignId },
          '캠페인 발송 건너뜀 (없음/취소/완료)',
        );
        return { skipped: true, campaignId };
      }
      if (ctx.requiresCleanup) {
        const cleanup = await finishCampaignDispatch(
          campaignId,
          surveyId,
          true,
          step as DispatchCleanupStep,
          undefined,
          scope,
        );
        logger.info(
          { functionId: FUNCTION_ID, campaignId, cleanup },
          '비활성 캠페인 ambiguous 발송 정리 완료',
        );
        return { skipped: true, campaignId, cleanup };
      }
      if (ctx.recipientIds.length === 0) {
        logger.info({ functionId: FUNCTION_ID, campaignId }, '대기 수신자 없음');
        return { ok: true, total: 0 };
      }

      const totals = await runCampaignChunks(
        ctx.recipientIds,
        CHUNK_SIZE,
        (slice, chunkIndex, finalChunk) => step.run(
          `send-chunk-${chunkIndex}`,
          () => dispatchCampaignChunk(campaignId, slice, { lane, finalChunk }),
        ),
      );

      const cleanup = await finishCampaignDispatch(
        campaignId,
        surveyId,
        totals.cancelled,
        step as DispatchCleanupStep,
        undefined,
        scope,
      );

      logger.info(
        {
          functionId: FUNCTION_ID,
          lane,
          campaignId,
          surveyId,
          total: ctx.recipientIds.length,
          sent: totals.sent,
          failed: totals.failed,
          cancelled: totals.cancelled,
        },
        '캠페인 발송 처리 완료',
      );

      return {
        ok: true,
        total: ctx.recipientIds.length,
        ...totals,
        ...(cleanup !== null ? { cleanup } : {}),
      };
    },
  );
}

export const campaignDispatcher = createCampaignDispatcher('bulk');
export const campaignDispatcherFast = createCampaignDispatcher('fast');
