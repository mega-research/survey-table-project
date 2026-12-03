import { ORPCError } from '@orpc/server';
import { NextRequest, NextResponse } from 'next/server';

import { SaveDraftResponseInput } from '@/server/survey-response/domain/response';
import { saveDraftResponseIfActive } from '@/server/survey-response/services/response-draft';
import { rescueIfNeeded } from '@/server/survey-response/services/response-rescue';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import { loggableUuid } from '@/lib/logger/request-log-scope';
import { getTrustedClientIpOrNull } from '@/lib/rate-limit/client-ip';
import {
  isRateLimitedFineTier,
  isRateLimitedIpGuardTier,
  type RateLimitGroup,
} from '@/lib/rate-limit/rate-limiter';

/**
 * 한 요청에 실을 수 있는 문항 수 상한.
 * saveDraftResponse 는 문항을 순차 await 하므로, 키가 많으면 IP 당 rate limit 을 통과하면서
 * DB 왕복만 선형으로 늘어난다. 문항별 값 크기는 MAX_ANSWER_VALUE_BYTES 가 따로 본다.
 */
const MAX_DRAFT_ANSWER_KEYS = 200;

/** 미등록 그룹은 limiter 에서 fail-open 되므로 타입으로 등록 여부를 컴파일 타임에 고정한다. */
const RATE_LIMIT_GROUP: RateLimitGroup = 'response-draft';

/**
 * 이탈 시점 임시 저장 수신 엔드포인트.
 * 클라이언트가 visibilitychange:hidden / pagehide 에서 navigator.sendBeacon 으로 호출한다.
 * body: { responseId: string, answers: Record<string, unknown> } (+ 테스트 attempt 식별자)
 *
 * oRPC 는 sendBeacon 으로 호출할 수 없어(커스텀 헤더 불가, body 가 RPC 포맷) segment 와
 * 동일한 이유로 REST 를 유지한다. oRPC 미들웨어를 거치지 않으므로 진입부에서 직접 rate limit 한다.
 */
async function handleDraft(req: NextRequest, ctx: RouteLogContext) {
  // 신뢰 IP 추출 불가면 fail-closed. 단일 'unknown' 버킷 공유로 인한 상호 잠식 차단.
  const ip = getTrustedClientIpOrNull(req.headers);
  if (ip === null) {
    return NextResponse.json({ error: 'rate limited' }, { status: 429 });
  }

  // 1단계: 본문을 읽기 전에 IP 전체 가드를 먼저 소비한다 — malformed/스키마 불일치
  // 요청도 예산을 소비해야 무인증 공개 경로에서 파싱 CPU 를 공짜로 증폭시킬 수 없다.
  if (await isRateLimitedIpGuardTier(RATE_LIMIT_GROUP, ip)) {
    return NextResponse.json({ error: 'rate limited' }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  const parsed = SaveDraftResponseInput.safeParse(body);
  if (!parsed.success || parsed.data.responseId.trim() === '') {
    return NextResponse.json({ error: 'invalid payload' }, { status: 400 });
  }
  // 로그에는 응답값(answers) 자체를 싣지 않는다 — 식별자·건수만 (allowlist 관례).
  // responseId 는 길이만 검증된 문자열이라 UUID 모양일 때만 적는다(무인증 경로).
  const loggedResponseId = loggableUuid(parsed.data.responseId);
  ctx.bind({
    ...(loggedResponseId !== undefined ? { responseId: loggedResponseId } : {}),
    answerCount: Object.keys(parsed.data.answers).length,
  });

  // 2단계: 검증된 responseId 를 클라이언트 축으로 fine 버킷 판정 — 같은 NAT IP 의
  // 응답자 상호 격리. RPC saveDraft 와 같은 response-draft 버킷을 공유한다
  // (같은 성격의 쓰기이므로 예산도 함께 본다).
  if (await isRateLimitedFineTier(RATE_LIMIT_GROUP, ip, parsed.data.responseId)) {
    return NextResponse.json({ error: 'rate limited' }, { status: 429 });
  }
  if (Object.keys(parsed.data.answers).length > MAX_DRAFT_ANSWER_KEYS) {
    return NextResponse.json({ error: 'too many answers' }, { status: 400 });
  }

  // 복구 재료는 저장 서비스로 흘리지 않는다 — 실패했을 때 실패 보관함에만 쓴다(응답 유실 방지 2단계).
  const { rescueContext, ...draftInput } = parsed.data;
  const rescue = (error: unknown) =>
    rescueIfNeeded(
      {
        kind: 'draft',
        input: draftInput,
        context: rescueContext ?? null,
        surveyId: null,
        responseId: draftInput.responseId,
        sessionId: rescueContext?.sessionId ?? null,
        seq: draftInput.seq ?? null,
        error,
      },
      {
        testSession:
          draftInput.attemptId != null ||
          (rescueContext?.testToken != null && rescueContext.testToken !== ''),
      },
    );

  // 예기치 못한 저장 실패는 로깅 래퍼가 err 기록 + 500 응답으로 처리한다(그 전에 보관한다).
  const result = await saveDraftResponseIfActive(draftInput).catch(async (error: unknown) => {
    await rescue(error);
    throw error;
  });
  if (!result.saved) {
    // 행 없음·삭제는 저장할 곳이 없는 답이다 — 보관한다. 종결(concluded)·stale·테스트 버전 정리는 정상 skip.
    if (result.skipped === 'not_found') await rescue(new ORPCError('NOT_FOUND'));
    else if (result.skipped === 'deleted') await rescue(new ORPCError('CONFLICT'));
    // 제출 직후 탭 닫기 등 정상 시나리오. 에러율을 오염시키지 않도록 info 로만 남긴다.
    ctx.log.info({ skipped: result.skipped }, '임시 저장 skip');
    return NextResponse.json({ ok: true, skipped: result.skipped });
  }

  return NextResponse.json({ ok: true });
}

export const POST = withRouteLogging('/api/response/draft', handleDraft, {
  errorMessage: 'internal',
  // sendBeacon 고볼륨 익명 경로 — 기존대로 Sentry 미캡처 (pino error 로그만)
  sentry: false,
});
