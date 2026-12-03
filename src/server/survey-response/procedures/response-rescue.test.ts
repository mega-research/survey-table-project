import { createRouterClient, ORPCError } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

import * as completion from '../services/response-completion';
import * as draft from '../services/response-draft';
import * as entry from '../services/response-entry';
import { rescueIfNeeded } from '../services/response-rescue';
import { TestResponseVersionPrunedError } from '../services/response-version-snapshot';
import { response } from './response';

// 실패 보관함 연결(응답 유실 방지 2단계 티켓 12) — 보관 판정·쓰기 자체는 services/response-rescue.test.ts 가 본다.
// 여기서는 procedure 가 무엇을 넘기고, 원래 오류를 그대로 던지는지만 본다.

vi.mock('../services/response-draft', () => ({ saveDraftResponse: vi.fn() }));
vi.mock('../services/response-entry', () => ({
  createResponseWithFirstAnswer: vi.fn(),
  createBlankResponse: vi.fn(),
}));
vi.mock('../services/response-completion', () => ({ completeResponse: vi.fn() }));
vi.mock('../services/response-rescue', () => ({ rescueIfNeeded: vi.fn() }));

function anonContext(): ORPCContext {
  return {
    db: {} as never,
    user: null,
    headers: new Headers({ 'x-real-ip': '203.0.113.7' }),
  };
}

const RESPONSE_ID = '11111111-2222-4333-8444-555555555555';
const SURVEY_ID = '22222222-3333-4444-8555-666666666666';
const QUESTION_ID = '33333333-4444-4555-8666-777777777777';
const ATTEMPT_ID = '44444444-5555-4666-8777-888888888888';
const CONTEXT = { surveyId: SURVEY_ID, sessionId: 'sess-1', versionId: null, inviteToken: 'inv' };

function client() {
  return createRouterClient({ response }, { context: anonContext() });
}

describe('실패 보관함 연결 — procedure', () => {
  beforeEach(() => vi.clearAllMocks());

  it('완료 제출 실패: 보관을 부르고 원래 오류를 그대로 던진다, 저장 서비스에는 복구 재료가 안 간다', async () => {
    const boom = new Error('db down');
    vi.mocked(completion.completeResponse).mockRejectedValue(boom);

    await expect(
      client().response.complete({
        responseId: RESPONSE_ID,
        data: { questionResponses: { [QUESTION_ID]: 'a' } },
        rescueContext: CONTEXT,
      }),
    ).rejects.toBe(boom);

    expect(vi.mocked(completion.completeResponse).mock.calls[0]?.[0]).not.toHaveProperty(
      'rescueContext',
    );
    expect(rescueIfNeeded).toHaveBeenCalledTimes(1);
    const [req, opts] = vi.mocked(rescueIfNeeded).mock.calls[0]!;
    expect(req).toMatchObject({
      kind: 'complete',
      context: CONTEXT,
      responseId: RESPONSE_ID,
      sessionId: 'sess-1',
      error: boom,
    });
    expect(req.input).not.toHaveProperty('rescueContext');
    expect(opts).toEqual({ testSession: false });
  });

  it('중간 저장 실패: seq·복구 재료를 넘기고 NOT_FOUND 를 그대로 돌려준다', async () => {
    const notFound = new ORPCError('NOT_FOUND', { message: '응답을 찾을 수 없습니다.' });
    vi.mocked(draft.saveDraftResponse).mockRejectedValue(notFound);

    await expect(
      client().response.saveDraft({
        responseId: RESPONSE_ID,
        answers: { [QUESTION_ID]: 'a' },
        seq: 4,
        rescueContext: CONTEXT,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const [req] = vi.mocked(rescueIfNeeded).mock.calls[0]!;
    expect(req).toMatchObject({ kind: 'draft', seq: 4, context: CONTEXT, error: notFound });
  });

  it('응답 시작 실패: 입력 자체를 복구 재료로 넘긴다(설문·세션 id)', async () => {
    vi.mocked(entry.createResponseWithFirstAnswer).mockRejectedValue(new Error('db down'));

    await expect(
      client().response.createWithFirstAnswer({
        surveyId: SURVEY_ID,
        sessionId: 'sess-2',
        versionId: null,
        questionId: QUESTION_ID,
        value: 'a',
        currentStepId: 'step-1',
        clientSignals: null,
      }),
    ).rejects.toBeDefined();

    const [req] = vi.mocked(rescueIfNeeded).mock.calls[0]!;
    expect(req).toMatchObject({
      kind: 'create',
      surveyId: SURVEY_ID,
      sessionId: 'sess-2',
      responseId: null,
      context: null,
    });
  });

  it('테스트 세션(시도 id·테스트 링크)이면 testSession 으로 넘긴다', async () => {
    vi.mocked(completion.completeResponse).mockRejectedValue(new Error('db down'));
    vi.mocked(entry.createBlankResponse).mockRejectedValue(new Error('db down'));

    await expect(
      client().response.complete({ responseId: RESPONSE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toBeDefined();
    await expect(
      client().response.createBlank({
        surveyId: SURVEY_ID,
        sessionId: 's',
        versionId: null,
        currentStepId: 'step-1',
        clientSignals: null,
        testToken: 'tt',
      }),
    ).rejects.toBeDefined();

    expect(vi.mocked(rescueIfNeeded).mock.calls.map(([, opts]) => opts)).toEqual([
      { testSession: true },
      { testSession: true },
    ]);
  });

  it('테스트 버전 정리는 코드 있는 거부로 바뀐 뒤 보관 판정으로 간다', async () => {
    vi.mocked(completion.completeResponse).mockRejectedValue(new TestResponseVersionPrunedError());

    await expect(client().response.complete({ responseId: RESPONSE_ID })).rejects.toMatchObject({
      code: 'TEST_VERSION_REPUBLISHED',
    });
    const [req] = vi.mocked(rescueIfNeeded).mock.calls[0]!;
    expect(req.error).toMatchObject({ code: 'TEST_VERSION_REPUBLISHED' });
  });

  it('성공하면 보관을 부르지 않는다', async () => {
    vi.mocked(draft.saveDraftResponse).mockResolvedValue({ applied: true });
    await client().response.saveDraft({ responseId: RESPONSE_ID, answers: {}, rescueContext: CONTEXT });
    expect(rescueIfNeeded).not.toHaveBeenCalled();
  });

  it('복구 재료 모양이 틀려도 저장 요청은 거부되지 않는다(옛 화면·이상한 값)', async () => {
    vi.mocked(draft.saveDraftResponse).mockResolvedValue({ applied: true });
    await expect(
      client().response.saveDraft({
        responseId: RESPONSE_ID,
        answers: {},
        rescueContext: { surveyId: 3 } as never,
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});
