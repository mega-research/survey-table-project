import 'server-only';

import * as Sentry from '@sentry/nextjs';
import { NextResponse, after, type NextRequest } from 'next/server';

import { flushLogs, withRouteLogging, type RouteLogContext } from '@/lib/logger';
import {
  SOLAPI_SINGLE_REPORT_EVENT,
  SOLAPI_WEBHOOK_EVENT_HEADER,
  SOLAPI_WEBHOOK_SECRET_HEADER,
  type SolapiWebhookReport,
  parseSolapiSingleReports,
  processSolapiSingleReports,
  verifySolapiWebhookSecret,
} from '@/server/sms/services/solapi-webhook';

/**
 * 솔라피 웹훅 — 문자 수신자의 결과(`SINGLE-REPORT`)를 받는다.
 *
 *   1. secret 헤더 검증 — 안 맞으면(또는 secret 이 설정되지 않았으면) 401
 *   2. 본문에서 결과 줄만 꺼낸다(번호는 읽지 않는다)
 *   3. **바로 200 을 돌려주고** 반영은 응답 뒤에 한다
 *
 * 먼저 답하는 이유: 솔라피는 5초 안에 2xx 를 받지 못하면 실패로 치고, 8번 실패하면 웹훅을 꺼 버린다.
 * 한 요청에 수백 줄이 묶여 올 수 있고 줄마다 트랜잭션이라 다 반영하고 답하면 5초를 넘길 수 있다.
 * 그래서 secret 만 맞으면 모양이 틀린 본문 · 짝이 안 맞는 결과 · 다른 이벤트에도 200 으로 받는다.
 * 응답 뒤 반영이 실패하면(DB 순단 등) 그 결과는 재조정 잡이 조회 API 로 메운다.
 *
 * 반영 규칙은 `server/sms/services/solapi-webhook` · `recipient-transition` 이 정본이다.
 */

/** 응답을 보낸 뒤 돌린다. 요청 스코프 밖(스크립트 · 테스트)이면 그 자리에서 띄운다. */
function runAfterResponse(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    void task();
  }
}

async function applyReports(
  reports: readonly SolapiWebhookReport[],
  ctx: RouteLogContext,
): Promise<void> {
  const log = ctx.log;
  try {
    const result = await processSolapiSingleReports(reports);
    const counts = {
      received: result.received,
      applied: result.applied,
      unmatched: result.unmatched,
      pending: result.pending,
      settled: result.settled,
      failed: result.failed,
    };
    if (result.failed > 0) {
      log.error({ err: result.firstError, ...counts }, '솔라피 웹훅 반영 중 오류 — 재조정이 메운다');
      Sentry.captureException(result.firstError, {
        tags: { operation: 'solapi_webhook' },
        extra: counts,
      });
    } else {
      log.info(counts, '솔라피 웹훅 반영');
    }
  } catch (err) {
    log.error({ err, received: reports.length }, '솔라피 웹훅 반영 실패 — 재조정이 메운다');
    Sentry.captureException(err, { tags: { operation: 'solapi_webhook' } });
  } finally {
    await flushLogs();
  }
}

const POST_HANDLER = async (req: NextRequest, ctx: RouteLogContext): Promise<NextResponse> => {
  const secret = process.env['SOLAPI_WEBHOOK_SECRET'];
  if (!verifySolapiWebhookSecret(req.headers.get(SOLAPI_WEBHOOK_SECRET_HEADER), secret)) {
    return NextResponse.json({ error: 'invalid secret' }, { status: 401 });
  }

  // 이벤트 이름이 없으면 결과 줄로 읽어 본다(모양이 다르면 파싱이 버린다). 다른 이벤트는 받기만 한다.
  const eventName = req.headers.get(SOLAPI_WEBHOOK_EVENT_HEADER);
  if (eventName !== null) ctx.bind({ eventName: eventName.slice(0, 40) });
  if (eventName !== null && eventName.toUpperCase() !== SOLAPI_SINGLE_REPORT_EVENT) {
    return NextResponse.json({ ok: true, ignored: 'unsupported event' });
  }

  let body: unknown;
  try {
    body = JSON.parse(await req.text());
  } catch {
    ctx.log.warn('솔라피 웹훅 본문을 읽지 못함');
    return NextResponse.json({ ok: true, ignored: 'invalid body' });
  }

  // 로그에는 건수만 싣는다 — 본문 통짜(받는 번호 포함) 금지.
  const { reports, invalid } = parseSolapiSingleReports(body);
  ctx.bind({ reportCount: reports.length, invalidCount: invalid });
  if (reports.length > 0) runAfterResponse(() => applyReports(reports, ctx));

  return NextResponse.json({ ok: true, received: reports.length });
};

export const POST = withRouteLogging('/api/webhooks/solapi', POST_HANDLER, {
  source: 'solapi-webhook',
});
