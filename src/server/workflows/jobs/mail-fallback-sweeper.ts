import {
  listStalledFallbackCampaigns,
  retryPendingRecipientFallbacks,
} from '@/server/mail/services/campaign-fallback';

import { campaignQueuedEvent, ctxLogger, inngest } from '@/lib/inngest/client';

/**
 * 메일 대체 발송 정기 점검 — 한국 시간 9시~18시 매시 정각(하루 10번). 두 가지 구멍을 메운다.
 *
 * 1) 대체 발송 등록이 빠진 수신자 — 반송·거부 전이는 커밋됐는데 그 뒤 대체 회차에 넣는 트랜잭션이
 *    DB 오류·프로세스 종료로 빠지면, webhook 은 중복 제거로 다시 오지 않는다. 전이와 같은
 *    트랜잭션에 남긴 처리 대기 표식(fallback_pending_at)이 오래 남은 수신자를 다시 처리한다.
 *
 * 2) 큐에 오르지 못한 대체 회차 — 대체 수신자를 DB 에 넣은 뒤 `mail/campaign.queued` 를 따로 낸다.
 *    그 발행이 실패하면 수신자가 queued 로 영영 남는다 — 다시 깨울 사건(webhook 재전송·다음 반송)이
 *    오지 않을 수 있기 때문이다. 대기 수신자가 있는데 오래 손대지 않은 대체 회차를 다시 큐에 올린다.
 *    중복으로 올려도 발송기가 전역 직렬이고 수신자 lease 가 막아 두 번 보내지 않는다.
 *
 * 주기 (2026-11-30 사용자 결정): 10분마다 돌던 것이 Inngest 무료 한도(월 5만 실행)의 약 40%를 썼다 —
 * 일이 없어도 실행 1 + 단계 2 를 세기 때문이다. 정상 대체 발송은 반송 알림이 즉시 처리하고 이 점검은
 * 그 경로가 빠졌을 때만 줍는 안전망이라, 업무 시간에 한 시간마다로 줄였다. 18시 뒤에 빠진 것은 다음 날
 * 9시에 줍는다(15시간 공백 — 표식을 건너뛰는 3일 상한보다 짧다). 두 조회를 한 단계로 합쳐 일이 없는
 * 실행은 2회(실행 1 + 단계 1)만 센다. 월 약 600회.
 *
 * 운영: Inngest 자동 sync 가 끊겨 있어 배포 후 대시보드 수동 Resync 필수(트리거가 바뀌었다).
 */
const FUNCTION_ID = 'mail-fallback-sweeper';

export const mailFallbackSweeper = inngest.createFunction(
  { id: FUNCTION_ID, triggers: [{ cron: 'TZ=Asia/Seoul 0 9-18 * * *' }], retries: 2 },
  async (ctx) => {
    const { step } = ctx;
    const logger = ctxLogger(ctx);

    // 먼저 빠진 등록을 처리한다 — 여기서 만든 대체 회차는 그 자리에서 큐에 오르므로 멈춘 회차 조회는 그 뒤다.
    // 재시도로 이 단계가 다시 돌아도 같다 — 표식이 없는 수신자는 아무것도 하지 않는다.
    const { retried, stalled } = await step.run('sweep-fallbacks', async () => {
      const retriedRecipients = await retryPendingRecipientFallbacks();
      const stalledCampaigns = await listStalledFallbackCampaigns();
      return { retried: retriedRecipients.length, stalled: stalledCampaigns };
    });
    if (stalled.length === 0) return { retried, requeued: 0 };

    await step.sendEvent(
      'requeue-stalled-fallback-campaigns',
      stalled.map(({ campaignId, surveyId }) =>
        campaignQueuedEvent({ campaignId, surveyId, lane: 'bulk' }),
      ),
    );
    logger.info(
      { functionId: FUNCTION_ID, campaignIds: stalled.map((c) => c.campaignId) },
      '멈춘 대체 발송 회차를 다시 큐에 올림',
    );
    return { retried, requeued: stalled.length };
  },
);
