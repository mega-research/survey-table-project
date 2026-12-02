import { reconcileCampaignRecipients } from '@/server/mail/services/campaign-reconcile';

import { ctxLogger, inngest, type MailCampaignDispatchedData } from '@/lib/inngest/client';

/**
 * 발송 직후 recipient 상태 reconcile.
 *
 * 트리거: `mail/campaign.dispatched` (campaign-dispatcher 가 청크 완료 후 emit)
 * 목적: race window(message_id 커밋 전 도착)로 유실된 webhook 을 Resend API 로 보강.
 * 추적 범위: 발송 5분 뒤 1회. 이후는 '알 수 없음'으로 남김.
 *
 * 1회로 줄인 이유 (2026-11-30): 1·5·30분 3회일 때 Inngest 가 실행 1 + 기다리기 3 + 확인 3 = 7회를 세어,
 * 회차가 대부분 1명짜리 단건인 운영에서 무료 한도(월 5만)의 큰 몫을 썼다. 11/2~11/30 1,215회차의 실측은
 * 1분 확인이 45명·5분이 1명·30분이 0명을 고쳤다 — 고친 46명은 모두 5분 뒤 한 번이면 잡힌다(그때도
 * Resend 에 마지막 상태가 남아 있다). 달라지는 것은 그 사람들의 화면 상태가 최대 4분 늦게 바뀌는 것뿐이다.
 *
 * dispatcher 와 분리한 이유: step.sleep 이 dispatcher 의 function-global concurrency=1
 * 슬롯을 기다리는 동안 점유해 모든 캠페인의 다음 발송을 막는 것을 회피.
 */
const FUNCTION_ID = 'campaign-reconciler';

export const campaignReconciler = inngest.createFunction(
  { id: FUNCTION_ID, triggers: [{ event: 'mail/campaign.dispatched' }], retries: 2 },
  async (ctx) => {
    const { event, step } = ctx;
    // ctx.logger — 클라이언트 logger 옵션(pino child, source:'inngest')을 내장
    // 미들웨어가 runID·eventName child 로 감싼 것 (client.ts 주석 참조).
    const logger = ctxLogger(ctx);
    const { campaignId } = event.data as MailCampaignDispatchedData;

    await step.sleep('wait-5m', '5m');
    const r1 = await step.run('reconcile', () => reconcileCampaignRecipients(campaignId));

    // 로그 필드 이름(r1)은 그대로 둔다 — 지난 실측 질의(r1.checked·r1.updated)와 이어서 볼 수 있게.
    logger.info(
      { functionId: FUNCTION_ID, campaignId, r1 },
      '캠페인 reconcile 완료',
    );
    return { campaignId, rounds: [r1] };
  },
);
