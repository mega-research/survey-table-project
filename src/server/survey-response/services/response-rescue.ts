import { createHash, randomBytes } from 'node:crypto';

import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ORPCError } from '@orpc/server';
import * as Sentry from '@sentry/nextjs';
import { eq } from 'drizzle-orm';

import { db } from '@/db';
import { surveyResponses, surveys } from '@/db/schema';
import { decryptPii, encryptPii } from '@/lib/crypto/aes';
import { logger } from '@/lib/logger';
import { getRescueBucket, type RescueBucket } from '@/lib/r2-client';
import { InternalFailure } from '@/server/internal-failure';
import { RESPONSE_RESET_ERROR_CODE } from '@/shared/contracts/survey-response';

import {
  RescueRecordSchema,
  rescueObjectKey,
  type RescueContext,
  type RescueKind,
  type RescueRecord,
} from '../domain/response-rescue';
import { SurveyNotAcceptingResponsesError } from './response-gate';
import {
  QuestionNotInResponseVersionError,
  TestResponseVersionPrunedError,
} from './response-version-snapshot';

/**
 * 실패 보관함 쓰기 — 응답 유실 방지 2단계(`.scratch/response-loss-guard/PRD-stage2.md`).
 *
 * 응답 시작·중간 저장·완료 제출이 서버에서 실패하면 procedure 가 원래 오류를 던지기 전에 여기를 부른다.
 * 답을 통째로 암호화해(`encryptPii` — 개인정보 키) 비공개 버킷에 한 파일로 남기고 Sentry 로 알린다.
 * **절대 던지지 않는다** — 보관이 실패해도 응답자에게는 원래 오류가 그대로 가야 1단계 재시도가 돈다.
 */

/** 보관 상한 — 응답자 요청을 이만큼까지만 붙잡는다(설문 확인 조회 + R2 쓰기 전부). */
export const RESCUE_WRITE_TIMEOUT_MS = 3_000;

/**
 * 세션 지문 — 응답 시작 파일의 키·Sentry 지문에 세션 id 원문 대신 쓴다. 공개 이어하기가 세션 id 로 응답을 찾으므로
 * 원문은 암호문 안에만 둔다. 같은 설문·세션이면 같은 값이라 복구 스크립트가 한 묶음으로 모은다.
 */
export function sessionFingerprint(surveyId: string, sessionId: string): string {
  return createHash('sha256').update(`${surveyId}:${sessionId}`).digest('hex').slice(0, 24);
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 이 실패를 보관하는가.
 *
 * - 보관: 서버 오류(코드 없는 예외·INTERNAL_SERVER_ERROR·5xx), NOT_FOUND · CONFLICT(저장 불가 — 지운 응답 말고 남은 것).
 * - 보관 안 함: 서버가 일부러 막은 거부 — 코드 있는 ORPCError(BAD_REQUEST·TEST_VERSION_REPUBLISHED·
 *   TOO_MANY_REQUESTS 등), 설문 접수 거부(중단·마감 — 코드는 없지만 의도된 거부), 테스트 버전 정리,
 *   **지운 응답(RESPONSE_RESET — 휴지통 · 초기화)**: 운영자가 지운 응답의 답을 보관했다가 복원 뒤 되살리면 그 사이의 최신 답을
 *   덮는다(Codex 리뷰 · 12/04 사용자 결정). 응답자는 처음 화면으로 간다.
 * - 테스트 세션(테스트 링크·테스트 대상자 시도)은 무엇이든 보관하지 않는다 — 실응답만 살린다.
 */
export function shouldRescue(err: unknown, opts: { testSession: boolean }): boolean {
  if (opts.testSession) return false;
  if (err instanceof SurveyNotAcceptingResponsesError) return false;
  if (err instanceof TestResponseVersionPrunedError) return false;
  // 보낸 문항이 그 응답 버전에 없다 — 입력 거부다(다시 보내도 같다).
  if (err instanceof QuestionNotInResponseVersionError) return false;
  if (err instanceof ORPCError) {
    if (err.code === RESPONSE_RESET_ERROR_CODE) return false;
    if (err.code === 'NOT_FOUND' || err.code === 'CONFLICT') return true;
    return err.code === 'INTERNAL_SERVER_ERROR' || err.status >= 500;
  }
  return true;
}

/** 실패를 파일에 적을 모양으로 — 메시지는 싣지 않는다(DB 오류 메시지가 입력값을 인용할 수 있다). */
export function describeFailure(err: unknown): RescueRecord['failure'] {
  if (err instanceof ORPCError) return { code: err.code, status: err.status };
  if (err instanceof Error) return { code: err.name || 'Error', status: null };
  return { code: 'unknown', status: null };
}

export interface RescueRequest {
  kind: RescueKind;
  /** 그 procedure 의 입력 그대로(답 포함). 응답 시작은 이것만으로 복구 재료가 된다. */
  input: unknown;
  /** 화면이 실어 보낸 복구 재료(중간 저장·완료 제출). 응답 시작은 null. */
  context: RescueContext | null;
  /** 응답 시작은 입력의 설문 id, 나머지는 복구 재료의 설문 id. 없으면 행에서 찾아본다. */
  surveyId: string | null;
  responseId: string | null;
  sessionId: string | null;
  seq: number | null;
  error: unknown;
}

/** procedure·beacon 이 부르는 입구 — 보관 대상이 아니면 아무것도 하지 않는다. */
export async function rescueIfNeeded(
  req: RescueRequest,
  opts: { testSession: boolean },
): Promise<void> {
  if (!shouldRescue(req.error, opts)) return;
  // 하나의 마감 — DB 가 막힌 장애에서 설문 확인 조회가 늘어져도 원래 오류는 3초 안에 돌아간다.
  // 넘기면 보관은 뒤에서 마저 하고(끝나지 못하면 그 답은 잃는다), 기다린 사실만 한 번 남긴다.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), RESCUE_WRITE_TIMEOUT_MS);
  });
  const outcome = await Promise.race([rescueFailedSubmission(req).then(() => 'done' as const), deadline]);
  clearTimeout(timer);
  if (outcome === 'timeout') {
    logger.warn({ kind: req.kind, responseId: loggable(req.responseId) }, '실패 보관이 3초를 넘김 — 원래 오류를 먼저 돌려준다');
  }
}

export async function rescueFailedSubmission(req: RescueRequest): Promise<void> {
  try {
    const target = getRescueBucket();
    if (!target) {
      logger.warn(
        { kind: req.kind, responseId: loggable(req.responseId) },
        '실패 보관함 버킷 설정 없음 — 보관 건너뜀',
      );
      return;
    }
    const failure = describeFailure(req.error);
    // 응답 id 는 UUID 여야 한다 — 아니면 행이 있을 수 없는 입력 오류다(형변환 실패 500 도 여기로 온다).
    if (req.responseId != null && !UUID_SHAPE.test(req.responseId)) return;
    const resolved = await resolveSurveyId(req);
    if (resolved === 'test') return;
    const surveyId = resolved;
    if (surveyId == null) {
      logger.warn(
        { kind: req.kind, responseId: loggable(req.responseId), code: failure.code },
        '실패 보관 — 설문을 알 수 없어 건너뜀',
      );
      return;
    }
    // 행 없음은 아무 응답 id 로나 만들 수 있다 — 실제 설문일 때만 남긴다(보관함·알림 채우기 방지).
    if (failure.code === 'NOT_FOUND' && !(await surveyExists(surveyId))) return;

    const sessionMark = req.sessionId != null ? sessionFingerprint(surveyId, req.sessionId) : null;
    const key = rescueObjectKey({
      surveyId,
      responseId: req.responseId,
      sessionId: sessionMark,
      kind: req.kind,
      seq: req.seq,
      now: new Date(),
      tail: randomBytes(4).toString('hex'),
    });
    if (key == null) {
      logger.warn({ kind: req.kind, code: failure.code }, '실패 보관 — 키를 만들 수 없는 식별자라 건너뜀');
      return;
    }

    const record: RescueRecord = {
      v: 1,
      kind: req.kind,
      savedAt: new Date().toISOString(),
      surveyId,
      responseId: req.responseId,
      sessionId: req.sessionId,
      failure,
      context: req.context,
      input: req.input,
    };
    await putRescueObject(target, key, encryptPii(JSON.stringify(record)));

    logger.info(
      { kind: req.kind, surveyId, responseId: loggable(req.responseId), code: failure.code, key },
      '실패 보관함에 남김',
    );
    // 응답마다 이슈 하나 — 잔디가 보관된 응답마다 한 번 울린다(PRD-stage2 결정 9). 답·초대 토큰은 싣지 않는다.
    Sentry.captureMessage(`response rescued: ${req.kind}`, {
      level: 'error',
      fingerprint: ['response-rescue', surveyId, req.responseId ?? `session-${sessionMark ?? 'unknown'}`],
      tags: { operation: 'response_rescue', kind: req.kind, code: failure.code, surveyId },
      extra: { responseId: req.responseId, key, status: failure.status },
    });
  } catch (error) {
    // 보관도 못 했다 — 그 답은 잃은 것이다. 원래 오류는 호출측이 그대로 던진다.
    logger.error(
      { err: error, kind: req.kind, responseId: loggable(req.responseId) },
      '실패 보관함 쓰기 실패',
    );
    Sentry.captureMessage('response rescue write failed', {
      level: 'error',
      fingerprint: ['response-rescue-write-failed'],
      tags: { operation: 'response_rescue', kind: req.kind },
      extra: {
        responseId: req.responseId,
        errorName: error instanceof Error ? error.name : 'unknown',
      },
    });
  }
}

async function putRescueObject(target: RescueBucket, key: string, body: string): Promise<void> {
  await target.client.send(
    new PutObjectCommand({ Bucket: target.bucket, Key: key, Body: body, ContentType: 'text/plain' }),
    { abortSignal: AbortSignal.timeout(RESCUE_WRITE_TIMEOUT_MS) },
  );
}

/**
 * 설문 id — 응답 시작은 입력에, 나머지는 복구 재료에 있다. 둘 다 없으면(복구 재료를 싣기 전 화면) 응답 행에서
 * 찾아본다. DB 가 내려가 실패한 경우라면 이 조회도 실패하고 건너뛴다.
 */
async function resolveSurveyId(req: RescueRequest): Promise<string | null | 'test'> {
  const given = req.surveyId ?? req.context?.surveyId ?? null;
  if (given != null) return UUID_SHAPE.test(given) ? given : null;
  if (req.responseId == null) return null;
  try {
    const row = await db.query.surveyResponses.findFirst({
      where: eq(surveyResponses.id, req.responseId),
      columns: { surveyId: true, isTest: true },
    });
    // 복구 재료를 싣지 않는 옛 화면의 테스트 응답(테스트 소유권 거부 CONFLICT 등)은 여기서 거른다.
    if (row?.isTest) return 'test';
    return row?.surveyId ?? null;
  } catch {
    return null;
  }
}

async function surveyExists(surveyId: string): Promise<boolean> {
  const row = await db.query.surveys.findFirst({
    where: eq(surveys.id, surveyId),
    columns: { id: true },
  });
  return row != null;
}

/** 로그에는 UUID 모양일 때만 응답 id 를 싣는다(무인증 입력). */
function loggable(id: string | null): string | undefined {
  return id != null && UUID_SHAPE.test(id) ? id : undefined;
}

/** 복구 스크립트용 — 보관 파일 하나를 읽어 복호화·검증한다. */
export async function readRescueObject(target: RescueBucket, key: string): Promise<RescueRecord> {
  const res = await target.client.send(new GetObjectCommand({ Bucket: target.bucket, Key: key }));
  const body = await res.Body?.transformToString();
  if (body == null) throw new InternalFailure(`보관 파일 본문이 비었다: ${key}`);
  return RescueRecordSchema.parse(JSON.parse(decryptPii(body)));
}
