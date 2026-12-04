import { Inngest, Middleware, type Logger } from 'inngest';

import { flushLogs, withContext } from '@/lib/logger';

/**
 * Inngest 함수 공용 로거 — 클라이언트 logger 옵션으로 주입한다.
 *
 * inngest 내장 logger 미들웨어(inngest:logger)가 요청마다 이 로거의
 * child({ runID, eventName }) 를 만들어 ctx.logger 로 노출하고, step 재실행
 * (memoization replay) 구간에서는 로깅을 비활성화해 중복 로그를 막는다.
 * 함수 본문은 반드시 ctx.logger 를 사용할 것 (전역 logger·console 직접 사용 금지).
 *
 * allowlist 관례 동일: functionId·runId·campaignId 등 식별자와 건수만 바인딩.
 * 수신자 email·event data 통짜 로깅 금지 (campaign-dispatcher 가 email 을 다룸).
 */
const inngestLogger = withContext({ source: 'inngest' });

/** 이보다 오래 걸린 Inngest 요청만 처리 시간을 남긴다 — 평소(청크 몇 개 + 보고)는 10초 남짓이다. */
export const SLOW_INNGEST_REQUEST_MS = 20_000;

/**
 * 로그에 실을 실행 id. SDK 는 서명 검증 전에 본문의 `ctx.run_id` 를 미들웨어에 넘기므로, 서명이 거부된 요청이면
 * 아무 글자나 들어올 수 있다 — Inngest 실행 id 모양(ULID 26자)일 때만 싣는다.
 */
export function loggableRunId(runId: string): string | null {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(runId) ? runId : null;
}

/**
 * 요청 종료 시 Axiom 배치 flush 미들웨어 + 느린 요청의 처리 시간 1줄.
 *
 * 내장 미들웨어의 ProxyLogger.flush() 는 pino 스트림만 비우고 @axiomhq/js 의
 * ingest 배치는 전송하지 못한다. Inngest 핸들러는 장수 실행이라 Next after()
 * 대신 flushLogs() 를 직접 await 한다 (lib/logger/flush.ts 참조).
 *
 * 처리 시간 줄(`[inngest] 느린 요청`, 2026-11-30): 단계 코드가 끝난 뒤 요청이 30~50초 더 열려 있던 일이
 * 있었는데 남은 기록으로 원인을 못 찾았다. `handledMs` 는 SDK 처리(단계 실행 + Inngest 보고)까지의 시간이고
 * flush 전에 남긴다. Inngest trace 의 바깥 요청 시간이 길 때 이 줄이 있으면 지연은 SDK 처리 안, 없으면
 * flush·Vercel·네트워크 쪽이다. **느린 요청만 남기는 이유**: 줄이 생기면 빈 배치였던 flush 가 Axiom 전송을
 * 기다리게 되어 모든 요청이 그만큼 늦어진다(Codex 리뷰). 내장 logger 는 재실행 구간에서 꺼지므로 ctx.logger 가
 * 아니라 이 모듈의 로거로 남긴다.
 */
class LogFlushMiddleware extends Middleware.BaseMiddleware {
  override readonly id = 'app:log-flush';

  // 반환은 inngest 자체 Middleware.Response (fetch Response 아님 — d.ts 137행)
  override async wrapRequest({
    fn,
    next,
    runId,
  }: Middleware.WrapRequestArgs): Promise<Middleware.Response> {
    const startedAt = Date.now();
    let status: number | null = null;
    try {
      const response = await next();
      status = response.status;
      return response;
    } finally {
      const handledMs = Date.now() - startedAt;
      if (handledMs >= SLOW_INNGEST_REQUEST_MS) {
        inngestLogger.warn(
          { functionId: fn?.id() ?? null, runId: loggableRunId(runId), status, handledMs },
          '[inngest] 느린 요청',
        );
      }
      await flushLogs();
    }
  }
}

/**
 * ctx.logger 접근 헬퍼.
 *
 * 런타임에는 내장 inngest:logger 미들웨어가 항상 ctx.logger 를 주입하지만,
 * 4.13 의 triggers-API 컨텍스트 타입(ContextWithTriggers)에는 logger 가 노출되지
 * 않는다. 함수 본문의 개별 단언 대신 이 헬퍼 한 곳으로 좁힘을 모은다 —
 * 추후 SDK 타입이 열리면 이 헬퍼만 제거하면 된다.
 */
export function ctxLogger(ctx: object): Logger {
  return (ctx as { logger: Logger }).logger;
}

/**
 * Inngest 클라이언트.
 *
 * v4 SDK 부터 schemas 옵션이 별도 헬퍼(eventType/staticSchema)로 이동.
 * 본 프로젝트는 이벤트 가짓수가 적어 runtime payload 검증을
 * 핸들러 안에서 직접 처리 (campaign-dispatcher 의 event.data 캐스팅).
 *
 * 이벤트 카탈로그 (수동 관리):
 *   - mail/campaign.queued    — { campaignId: string; surveyId: string; lane: 'fast' | 'bulk' } (campaignQueuedEvent 로만 만든다)
 *   - mail/campaign.dispatched — { campaignId: string; surveyId: string }
 *   - sms/campaign.queued      — { campaignId: string; surveyId: string; batchId: string }
 *   - sms/campaign.dispatched  — { campaignId: string; surveyId: string; batchId: string }
 *     (payload 타입은 server/sms/domain/sms-campaign 의 SmsCampaignBatchEventData)
 */
export const inngest = new Inngest({
  id: 'survey-table-project',
  logger: inngestLogger,
  middleware: [LogFlushMiddleware],
});

/**
 * 발송 줄 — `fast` 는 `campaign-dispatcher-fast`(작은 회차 전용, 고정 초당 1건), `bulk` 는 `campaign-dispatcher`
 * (큰 회차끼리 속도를 나눠 쓴다). 두 함수의 트리거 필터가 이 값을 본다(PRD .scratch/mail-dispatch-fair-share).
 */
export type MailDispatchLane = 'fast' | 'bulk';

/** mail/campaign.queued 이벤트 payload (수동 타입 — schemas 미사용 보완) */
export interface MailCampaignQueuedData {
  campaignId: string;
  surveyId: string;
  /**
   * 옛 이벤트(배포 전 발행)에는 없다 — 그래서 읽는 쪽 타입은 선택이다. **내는 쪽은 `campaignQueuedEvent` 로만** 만들어
   * 언제나 싣는다: Inngest 문서가 필드가 없을 때의 트리거 필터 평가를 정하지 않아, 빠지면 어느 줄에도 안 잡힐 수 있다.
   * `tests/repo/campaign-queued-event-lane.test.ts` 가 다른 발행 자리를 막는다.
   */
  lane?: MailDispatchLane;
}

/** `mail/campaign.queued` 이벤트를 만드는 유일한 자리 — 줄(lane)을 빠뜨리지 못하게 인자로 강제한다. */
export function campaignQueuedEvent(data: Required<MailCampaignQueuedData>): {
  name: 'mail/campaign.queued';
  data: Required<MailCampaignQueuedData>;
} {
  return { name: 'mail/campaign.queued', data };
}

/** mail/campaign.dispatched 이벤트 payload — 발송 청크 완료 후 reconciler 트리거용 */
export interface MailCampaignDispatchedData {
  campaignId: string;
  surveyId: string;
}
