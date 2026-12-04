import { ORPCError } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
const getRescueBucket = vi.fn();
vi.mock('@/lib/r2-client', () => ({ getRescueBucket: () => getRescueBucket() }));

const captureMessage = vi.fn();
vi.mock('@sentry/nextjs', () => ({ captureMessage: (...args: unknown[]) => captureMessage(...args) }));

const surveysFindFirst = vi.fn();
const responsesFindFirst = vi.fn();
vi.mock('@/db', () => ({
  db: {
    query: {
      surveys: { findFirst: (...a: unknown[]) => surveysFindFirst(...a) },
      surveyResponses: { findFirst: (...a: unknown[]) => responsesFindFirst(...a) },
    },
  },
}));

import { decryptPii } from '@/lib/crypto/aes';

import { SurveyNotAcceptingResponsesError } from './response-gate';
import {
  RESCUE_WRITE_TIMEOUT_MS,
  rescueFailedSubmission,
  rescueIfNeeded,
  sessionFingerprint,
  shouldRescue,
  type RescueRequest,
} from './response-rescue';
import { responseResetError } from './response-answer-write';
import {
  QuestionNotInResponseVersionError,
  TestResponseVersionPrunedError,
} from './response-version-snapshot';

const SURVEY = '11111111-1111-4111-8111-111111111111';
const RESPONSE = '22222222-2222-4222-8222-222222222222';
const SECRET_ANSWER = '주민번호-900101';
const INVITE = 'invite-secret-token';

function completeRequest(error: unknown, overrides: Partial<RescueRequest> = {}): RescueRequest {
  return {
    kind: 'complete',
    input: { responseId: RESPONSE, data: { questionResponses: { q1: SECRET_ANSWER } } },
    context: { surveyId: SURVEY, sessionId: 'sess', versionId: null, inviteToken: INVITE },
    surveyId: null,
    responseId: RESPONSE,
    sessionId: 'sess',
    seq: null,
    error,
    ...overrides,
  };
}

function putBodies(): string[] {
  return send.mock.calls.map(([cmd]) => (cmd as { input: { Body: string } }).input.Body);
}

beforeEach(() => {
  send.mockReset().mockResolvedValue({});
  getRescueBucket.mockReset().mockReturnValue({ client: { send }, bucket: 'rescue-test' });
  captureMessage.mockReset();
  surveysFindFirst.mockReset().mockResolvedValue({ id: SURVEY });
  responsesFindFirst.mockReset().mockResolvedValue(undefined);
});

describe('shouldRescue — 서버 오류·행 없음·삭제만 보관', () => {
  const real = { testSession: false };

  it('코드 없는 예외·500·NOT_FOUND·CONFLICT 는 보관', () => {
    expect(shouldRescue(new Error('db down'), real)).toBe(true);
    expect(shouldRescue(new ORPCError('INTERNAL_SERVER_ERROR'), real)).toBe(true);
    expect(shouldRescue(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }), real)).toBe(true);
    expect(shouldRescue(new ORPCError('NOT_FOUND'), real)).toBe(true);
    expect(shouldRescue(new ORPCError('CONFLICT'), real)).toBe(true);
  });

  it('서버가 일부러 막은 거부는 보관하지 않는다', () => {
    expect(shouldRescue(new ORPCError('BAD_REQUEST'), real)).toBe(false);
    expect(shouldRescue(new ORPCError('TOO_MANY_REQUESTS'), real)).toBe(false);
    expect(
      shouldRescue(new ORPCError('TEST_VERSION_REPUBLISHED', { status: 409 }), real),
    ).toBe(false);
    expect(shouldRescue(new SurveyNotAcceptingResponsesError('survey_paused'), real)).toBe(false);
    expect(shouldRescue(new TestResponseVersionPrunedError(), real)).toBe(false);
    // 지운 응답(휴지통 · 초기화) — 보관했다가 복원 뒤 되살리면 최신 답을 덮는다(12/04 사용자 결정).
    expect(shouldRescue(responseResetError(), real)).toBe(false);
    expect(
      shouldRescue(
        new QuestionNotInResponseVersionError({ surveyId: SURVEY, versionId: null, missingQuestionIds: ['q'] }),
        real,
      ),
    ).toBe(false);
  });

  it('테스트 세션은 무엇이든 보관하지 않는다', () => {
    expect(shouldRescue(new Error('db down'), { testSession: true })).toBe(false);
  });
});

describe('rescueFailedSubmission — 암호화한 파일 하나 + Sentry 하나', () => {
  it('본문은 암호문이고, 풀면 원래 입력·복구 재료·실패 코드가 나온다', async () => {
    await rescueFailedSubmission(completeRequest(new ORPCError('NOT_FOUND')));

    expect(send).toHaveBeenCalledTimes(1);
    const [cmd] = send.mock.calls[0] as [{ input: { Bucket: string; Key: string; Body: string } }];
    expect(cmd.input.Bucket).toBe('rescue-test');
    expect(cmd.input.Key).toMatch(new RegExp(`^${SURVEY}/${RESPONSE}/complete-0-.+\\.bin$`));
    expect(cmd.input.Body).not.toContain(SECRET_ANSWER);
    expect(cmd.input.Body.startsWith('v1:')).toBe(true);

    const record = JSON.parse(decryptPii(cmd.input.Body));
    expect(record).toMatchObject({
      v: 1,
      kind: 'complete',
      surveyId: SURVEY,
      responseId: RESPONSE,
      failure: { code: 'NOT_FOUND', status: 404 },
      context: { inviteToken: INVITE },
      input: { data: { questionResponses: { q1: SECRET_ANSWER } } },
    });
  });

  it('Sentry 는 응답마다 한 이슈, 답·초대 토큰을 싣지 않는다', async () => {
    await rescueFailedSubmission(completeRequest(new Error('db down')));

    expect(captureMessage).toHaveBeenCalledTimes(1);
    const [message, hint] = captureMessage.mock.calls[0] as [string, Record<string, unknown>];
    expect(message).toBe('response rescued: complete');
    expect(hint['fingerprint']).toEqual(['response-rescue', SURVEY, RESPONSE]);
    const serialized = JSON.stringify(captureMessage.mock.calls);
    expect(serialized).not.toContain(SECRET_ANSWER);
    expect(serialized).not.toContain(INVITE);
  });

  it('응답 시작은 응답 id 가 없어 세션 지문으로 묶는다 — 세션 id 원문은 키·Sentry 에 없다', async () => {
    await rescueFailedSubmission(
      completeRequest(new Error('db down'), {
        kind: 'create',
        context: null,
        surveyId: SURVEY,
        responseId: null,
        sessionId: 'sess-9',
      }),
    );
    const mark = sessionFingerprint(SURVEY, 'sess-9');
    const [cmd] = send.mock.calls[0] as [{ input: { Key: string; Body: string } }];
    expect(cmd.input.Key).toMatch(new RegExp(`^${SURVEY}/session-${mark}/create-`));
    expect(cmd.input.Key).not.toContain('sess-9');
    const [, hint] = captureMessage.mock.calls[0] as [string, Record<string, unknown>];
    expect(hint['fingerprint']).toEqual(['response-rescue', SURVEY, `session-${mark}`]);
    expect(JSON.stringify(captureMessage.mock.calls)).not.toContain('sess-9');
    // 원문은 암호문 안에 남는다 — 복구가 그 세션으로 행을 만든다.
    expect(JSON.parse(decryptPii(cmd.input.Body)).sessionId).toBe('sess-9');
  });

  it('쓰기가 실패해도 던지지 않고 「보관 실패」 Sentry 를 남긴다', async () => {
    send.mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));

    await expect(rescueFailedSubmission(completeRequest(new Error('db down')))).resolves.toBe(
      undefined,
    );
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(captureMessage.mock.calls[0]?.[0]).toBe('response rescue write failed');
    expect(JSON.stringify(captureMessage.mock.calls)).not.toContain(SECRET_ANSWER);
  });

  it('쓰기에 3초 상한을 건다', async () => {
    await rescueFailedSubmission(completeRequest(new Error('db down')));
    const [, options] = send.mock.calls[0] as [unknown, { abortSignal?: AbortSignal }];
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('버킷 설정이 없으면 건너뛴다(로컬·테스트)', async () => {
    getRescueBucket.mockReturnValue(null);
    await rescueFailedSubmission(completeRequest(new Error('db down')));
    expect(send).not.toHaveBeenCalled();
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('행 없음인데 설문이 실제로 없으면 남기지 않는다(아무 id 로 채우기 방지)', async () => {
    surveysFindFirst.mockResolvedValue(undefined);
    await rescueFailedSubmission(completeRequest(new ORPCError('NOT_FOUND')));
    expect(send).not.toHaveBeenCalled();
  });

  it('복구 재료가 없으면(옛 화면) 응답 행에서 설문을 찾는다', async () => {
    responsesFindFirst.mockResolvedValue({ surveyId: SURVEY });
    await rescueFailedSubmission(completeRequest(new Error('db down'), { context: null }));
    expect(putBodies()).toHaveLength(1);
  });

  it('설문을 알 수 없으면 건너뛴다', async () => {
    await rescueFailedSubmission(completeRequest(new Error('db down'), { context: null }));
    expect(send).not.toHaveBeenCalled();
  });
});

describe('rescueIfNeeded', () => {
  it('보관 대상이 아니면 버킷을 건드리지 않는다', async () => {
    await rescueIfNeeded(completeRequest(new ORPCError('BAD_REQUEST')), { testSession: false });
    await rescueIfNeeded(completeRequest(new Error('db down')), { testSession: true });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('공개 경로 남용·지연 막기', () => {
  it('UUID 가 아닌 응답 id(형변환 실패 500 등)는 남기지 않는다', async () => {
    await rescueFailedSubmission(completeRequest(new Error('22P02'), { responseId: 'not-a-uuid' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('복구 재료 없는 옛 화면의 테스트 응답은 행에서 보고 거른다', async () => {
    responsesFindFirst.mockResolvedValue({ surveyId: SURVEY, isTest: true });
    await rescueFailedSubmission(completeRequest(new ORPCError('CONFLICT'), { context: null }));
    expect(send).not.toHaveBeenCalled();
  });

  it('설문 확인 조회가 막혀도 3초 안에 돌아온다(원래 오류를 붙잡지 않는다)', async () => {
    vi.useFakeTimers();
    try {
      surveysFindFirst.mockReturnValue(new Promise(() => {}));
      let settled = false;
      const pending = rescueIfNeeded(completeRequest(new ORPCError('NOT_FOUND')), {
        testSession: false,
      }).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(RESCUE_WRITE_TIMEOUT_MS + 1);
      await pending;
      expect(settled).toBe(true);
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
