import { beforeEach, describe, expect, it, vi } from 'vitest';

// ========================
// 응답 버전 이관 — 익명 재개 경로 (ADR-0014, .scratch/response-version-migration 티켓 02)
// ========================
// 구버전에 고정된 익명(sessionId) 미완료 응답을 재개하면:
// - 행의 versionId 를 현재 버전으로 재고정하고
// - metadata 에 이관 출처(migratedFromVersionId)를 기록하며 (jsonb_set — draftSeq 등 보존)
// - 기존 답변을 구조 생존 판정으로 걸러 저장·복원하고
// - 영향받은 질문 ID 목록을 복원 payload 에 담는다.
// 버전 일치·versionId 미연결(레거시)·현재 스냅샷 훼손 시에는 기존 동작 그대로다.

const { selectQueue, selectMock, updateSetCalls, updateReturningMock, historyValues } = vi.hoisted(
  () => ({
    selectQueue: [] as unknown[][],
    selectMock: vi.fn(),
    updateSetCalls: [] as Record<string, unknown>[],
    updateReturningMock: vi.fn(),
    // 이관 이력 INSERT — 이관 UPDATE 와 같은 트랜잭션에서 쓴다.
    historyValues: vi.fn(async (_row: Record<string, unknown>) => undefined),
  }),
);

vi.mock('@/db', () => {
  selectMock.mockImplementation(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => selectQueue.shift() ?? []),
      })),
    })),
  }));
  const update = vi.fn(() => ({
    set: vi.fn((arg: Record<string, unknown>) => {
      updateSetCalls.push(arg);
      return {
        where: vi.fn(() => ({
          returning: vi.fn(() => updateReturningMock()),
          then: (resolve: (v: unknown) => unknown) => resolve(undefined),
        })),
      };
    }),
  }));
  const insert = vi.fn(() => ({ values: historyValues }));
  return {
    db: {
      select: selectMock,
      update,
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({ select: selectMock, update, insert }),
      ),
    },
  };
});

beforeEach(() => {
  historyValues.mockClear();
});

vi.mock('@/server/read-models/survey-control', () => ({
  getSurveyControlFlags: vi.fn().mockResolvedValue({
    isPaused: false,
    pausedMessage: null,
    testModeEnabled: false,
    testToken: null,
    currentVersionId: 'v-current',
  }),
  isValidTestToken: vi.fn(() => false),
}));

vi.mock('@/server/read-models/invite-lookup', () => ({
  findContactByInviteToken: vi.fn(),
}));

// 쿼터 마감 다시 열기 판정은 실DB 테스트(quota-closed-reopen.realdb)가 맡는다 — 여기서는 자리가 없는 경우로 고정.
vi.mock('@/server/survey-response/services/quota-reopen', () => ({
  reopenQuotaClosedResponse: vi.fn().mockResolvedValue(false),
}));

import { getSurveyControlFlags } from '@/server/read-models/survey-control';
import { resumeOrCreateResponse } from '@/server/survey-response/services/lifecycle';

const ROW_BASE = {
  id: 'response-1',
  status: 'in_progress',
  isTest: false,
  versionId: 'v-old',
  questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
  currentStepId: 'page:q-text',
  metadata: { draftSeq: 5 },
};

// 신버전 스냅샷: q-radio 는 옵션이 줄었고(ghost-value 삭제), q-text 는 그대로.
const CURRENT_SNAPSHOT = {
  questions: [
    {
      id: 'q-radio',
      type: 'radio',
      title: '보기',
      required: false,
      order: 0,
      options: [{ id: 'o1', label: 'A', value: '1' }],
    },
    { id: 'q-text', type: 'text', title: '단답', required: false, order: 1 },
  ],
};

function migrationSet(): Record<string, unknown> | undefined {
  return updateSetCalls.find((s) => s['versionId'] !== undefined);
}

describe('resumeOrCreateResponse — 익명 재개 이관', () => {
  beforeEach(() => {
    selectQueue.length = 0;
    updateSetCalls.length = 0;
    selectMock.mockClear(); // 구현은 유지하고 호출 이력만 초기화 (테스트 간 격리)
    updateReturningMock.mockReset();
    updateReturningMock.mockResolvedValue([{ id: 'response-1' }]);
  });

  const resume = () => resumeOrCreateResponse({ surveyId: 'survey-1', sessionId: 'saved-session' });

  it('구버전 in_progress 행을 현재 버전으로 재고정하고 생존 답변과 영향 질문을 돌려준다', async () => {
    selectQueue.push([ROW_BASE], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resume();

    expect(result).toMatchObject({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { 'q-text': '유지되는 답' },
      currentStepId: 'page:q-text',
      affectedQuestionIds: ['q-radio'],
      draftSeq: 5,
    });
    expect(result?.questionResponses).not.toHaveProperty('q-radio');

    const set = migrationSet();
    expect(set).toBeDefined();
    expect(set?.['versionId']).toBe('v-current');
    expect(set?.['questionResponses']).toEqual({ 'q-text': '유지되는 답' });
    // metadata 는 통 객체 교체가 아니라 jsonb_set SQL 이어야 한다 (draftSeq 보존)
    expect(typeof set?.['metadata']).toBe('object');
    expect(set?.['metadata']).not.toEqual(expect.objectContaining({ draftSeq: expect.anything() }));
  });

  it('구버전 drop 행은 이관과 동시에 in_progress 로 되살린다', async () => {
    selectQueue.push([{ ...ROW_BASE, status: 'drop' }], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resume();

    expect(result).toMatchObject({
      status: 'in_progress',
      resumed: true,
      affectedQuestionIds: ['q-radio'],
    });
    const set = migrationSet();
    expect(set?.['status']).toBe('in_progress');
    expect(set?.['versionId']).toBe('v-current');
  });

  it('버전이 일치하면 이관하지 않는다 — 스냅샷 조회도 없다', async () => {
    selectQueue.push([{ ...ROW_BASE, versionId: 'v-current' }]);

    const result = await resume();

    expect(result).toMatchObject({
      questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
    });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()).toBeUndefined();
    expect(selectMock).toHaveBeenCalledTimes(1);
  });

  it('versionId 미연결(레거시) 행은 이관하지 않는다', async () => {
    selectQueue.push([{ ...ROW_BASE, versionId: null }]);

    const result = await resume();

    expect(result).toMatchObject({
      questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
    });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()).toBeUndefined();
  });

  it('현재 스냅샷이 훼손(questions 비배열)이면 이관을 보류하고 기존 동작을 유지한다', async () => {
    selectQueue.push([ROW_BASE], [{ snapshot: {} }]);

    const result = await resume();

    expect(result).toMatchObject({
      questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
    });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()).toBeUndefined();
  });

  it('영향 질문이 없으면 affectedQuestionIds 를 생략하되 재고정은 수행한다', async () => {
    selectQueue.push(
      [{ ...ROW_BASE, questionResponses: { 'q-text': '유지되는 답' } }],
      [{ snapshot: CURRENT_SNAPSHOT }],
    );

    const result = await resume();

    expect(result).toMatchObject({ questionResponses: { 'q-text': '유지되는 답' } });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()?.['versionId']).toBe('v-current');
  });

  it('완료·판정 종료 상태는 버전이 달라도 이관 경로를 타지 않는다', async () => {
    for (const status of ['completed', 'screened_out', 'quotaful_out', 'bad'] as const) {
      selectQueue.length = 0;
      updateSetCalls.length = 0;
      selectMock.mockClear();
      selectQueue.push([{ ...ROW_BASE, status }]);

      const result = await resume();

      expect(result).toEqual({ id: 'response-1', status, resumed: false });
      expect(result).not.toHaveProperty('questionResponses');
      expect(migrationSet()).toBeUndefined();
      // 스냅샷 조회도, 행 UPDATE 도 없다 — 확정 데이터 불간섭
      expect(selectMock).toHaveBeenCalledTimes(1);
      expect(updateSetCalls).toHaveLength(0);
    }
  });

  it('이관 UPDATE 가 경합으로 0행이면(동시 이관) 기존 동작으로 폴백한다', async () => {
    updateReturningMock.mockResolvedValue([]);
    selectQueue.push([ROW_BASE], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resume();

    expect(result).toMatchObject({
      questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
    });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    // 옮기지 못했으면 이관 이력도 남기지 않는다
    expect(historyValues).not.toHaveBeenCalled();
  });

  it('실응답을 옮기면 옮기기 전·후 답과 두 버전을 이관 이력 한 줄로 남긴다', async () => {
    selectQueue.push([ROW_BASE], [{ snapshot: CURRENT_SNAPSHOT }]);

    await resume();

    expect(historyValues).toHaveBeenCalledTimes(1);
    expect(historyValues.mock.calls[0]?.[0]).toEqual({
      responseId: 'response-1',
      surveyId: 'survey-1',
      fromVersionId: 'v-old',
      toVersionId: 'v-current',
      answersBefore: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
      answersAfter: { 'q-text': '유지되는 답' },
      actor: 'respondent',
    });
  });

  it('이관 이력에는 암호문을 담지 않고 표식만 남긴다', async () => {
    selectQueue.push(
      [{ ...ROW_BASE, questionResponses: { 'q-text': 'v1:암호문', 'q-radio': '1' } }],
      [{ snapshot: CURRENT_SNAPSHOT }],
    );

    await resume();

    const row = historyValues.mock.calls[0]?.[0];
    expect(row?.['answersBefore']).toEqual({
      'q-text': '[개인정보 — 이력에 담지 않음]',
      'q-radio': '1',
    });
    expect(row?.['answersAfter']).toEqual({
      'q-text': '[개인정보 — 이력에 담지 않음]',
      'q-radio': '1',
    });
  });

  // 제어 플래그를 못 읽으면 대상 버전을 모른다 — 이관 불능과 같은 갈래로, 세션은 옛 답을 그대로 싣는다
  // (열린 응답 이어가기 PRD 「먼저 못박을 것」 6).
  it('제어 플래그를 못 읽으면 이관하지 않고 활동 시각만 올린 채 옛 답을 그대로 돌려준다', async () => {
    vi.mocked(getSurveyControlFlags).mockResolvedValueOnce(null);
    selectQueue.push([ROW_BASE]);

    await expect(resume()).resolves.toEqual({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: ROW_BASE.questionResponses,
      currentStepId: 'page:q-text',
      draftSeq: 5,
    });
    expect(migrationSet()).toBeUndefined();
    expect(updateSetCalls).toEqual([{ lastActivityAt: expect.any(Date) }]);
  });
});

describe('resumeOrCreateResponse — 초대(컨택) 재개 이관 (티켓 03)', () => {
  beforeEach(async () => {
    selectQueue.length = 0;
    updateSetCalls.length = 0;
    selectMock.mockClear();
    updateReturningMock.mockReset();
    updateReturningMock.mockResolvedValue([{ id: 'response-1' }]);
    const { findContactByInviteToken } = await import('@/server/read-models/invite-lookup');
    vi.mocked(findContactByInviteToken).mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'contact-1',
      isTest: false,
    } as Awaited<ReturnType<typeof findContactByInviteToken>>);
  });

  const CONTACT_ROW = {
    ...ROW_BASE,
    sessionId: 'saved-session',
  };

  const resumeInvite = (sessionId = 'saved-session') =>
    resumeOrCreateResponse({ surveyId: 'survey-1', sessionId, inviteToken: 'invite-1' });

  it('세션 일치 + 버전 불일치면 조용히 빈 폼 대신 이관 후 답변·진행 위치를 복원한다', async () => {
    selectQueue.push([CONTACT_ROW], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resumeInvite();

    expect(result).toMatchObject({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { 'q-text': '유지되는 답' },
      currentStepId: 'page:q-text',
      affectedQuestionIds: ['q-radio'],
    });
    expect(migrationSet()?.['versionId']).toBe('v-current');
  });

  it('컨택 drop(이탈) 행은 이관과 동시에 되살려 복원한다', async () => {
    selectQueue.push([{ ...CONTACT_ROW, status: 'drop' }], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resumeInvite();

    expect(result).toMatchObject({
      status: 'in_progress',
      resumed: true,
      questionResponses: { 'q-text': '유지되는 답' },
      affectedQuestionIds: ['q-radio'],
    });
    expect(migrationSet()?.['status']).toBe('in_progress');
  });

  it('세션이 달라도 이관·복원한다 — invite 소지 = 이어가기 권한 (2026-08-12 제품 결정)', async () => {
    selectQueue.push([CONTACT_ROW], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resumeInvite('other-device-session');

    expect(result).toMatchObject({
      id: 'response-1',
      status: 'in_progress',
      questionResponses: { 'q-text': '유지되는 답' },
      currentStepId: 'page:q-text',
      affectedQuestionIds: ['q-radio'],
    });
    expect(migrationSet()?.['versionId']).toBe('v-current');
  });

  it('이관 실패(현재 스냅샷 훼손) 시 기존 동작 유지 — 답변을 복원하지 않는다', async () => {
    selectQueue.push([CONTACT_ROW], [{ snapshot: {} }]);

    const result = await resumeInvite();

    expect(result).toMatchObject({ id: 'response-1', status: 'in_progress' });
    expect(result).not.toHaveProperty('questionResponses');
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()).toBeUndefined();
  });

  it('제어 플래그를 못 읽으면 행은 활동 시각을 올리되 답 · 스텝을 싣지 않는다 — 이관 불능과 같은 갈래', async () => {
    vi.mocked(getSurveyControlFlags).mockResolvedValueOnce(null);
    selectQueue.push([CONTACT_ROW]);

    await expect(resumeInvite()).resolves.toEqual({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      draftSeq: 5,
    });
    expect(migrationSet()).toBeUndefined();
    expect(updateSetCalls).toEqual([{ lastActivityAt: expect.any(Date) }]);
  });

  it('세션 일치 + 버전 일치는 기존대로 이관 없이 복원한다', async () => {
    selectQueue.push([{ ...CONTACT_ROW, versionId: 'v-current' }]);

    const result = await resumeInvite();

    expect(result).toMatchObject({
      questionResponses: { 'q-radio': 'ghost-value', 'q-text': '유지되는 답' },
      currentStepId: 'page:q-text',
    });
    expect(result).not.toHaveProperty('affectedQuestionIds');
    expect(migrationSet()).toBeUndefined();
  });
});

describe('resumeOrCreateResponse — 대상자 테스트 재개 이관 (2026-10-20)', () => {
  // 재발행 뒤 테스트 대상자 링크로 다시 들어오면 초기화하지 않고 실응답처럼 이관해 이어 간다.
  beforeEach(async () => {
    selectQueue.length = 0;
    updateSetCalls.length = 0;
    selectMock.mockClear();
    updateReturningMock.mockReset();
    updateReturningMock.mockResolvedValue([{ id: 'response-1' }]);
    const { findContactByInviteToken } = await import('@/server/read-models/invite-lookup');
    vi.mocked(findContactByInviteToken).mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'contact-1',
      isTest: true,
    } as Awaited<ReturnType<typeof findContactByInviteToken>>);
  });

  const TEST_ROW = { ...ROW_BASE, isTest: true, sessionId: 'row-session' };

  // 대상자 테스트는 매 진입 새 sessionId 다
  const resumeTestTarget = () =>
    resumeOrCreateResponse({ surveyId: 'survey-1', sessionId: 'new-session', inviteToken: 'invite-1' });

  it('버전이 다르면 현재 버전으로 이관하고 생존 답변·진행 위치를 복원한다', async () => {
    selectQueue.push([TEST_ROW], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resumeTestTarget();

    expect(result).toMatchObject({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { 'q-text': '유지되는 답' },
      currentStepId: 'page:q-text',
      affectedQuestionIds: ['q-radio'],
      draftSeq: 5,
    });
    expect(migrationSet()?.['versionId']).toBe('v-current');
  });

  it('구버전 drop 행은 이관과 동시에 되살려 이어 간다', async () => {
    selectQueue.push([{ ...TEST_ROW, status: 'drop' }], [{ snapshot: CURRENT_SNAPSHOT }]);

    const result = await resumeTestTarget();

    expect(result).toMatchObject({
      status: 'in_progress',
      resumed: true,
      questionResponses: { 'q-text': '유지되는 답' },
    });
    expect(migrationSet()?.['status']).toBe('in_progress');
  });

  it('이관할 수 없으면(현재 스냅샷 훼손) 복원하지 않는다 — 첫 입력이 초기화한다', async () => {
    selectQueue.push([TEST_ROW], [{ snapshot: {} }]);

    await expect(resumeTestTarget()).resolves.toBeNull();
    expect(migrationSet()).toBeUndefined();
  });

  it('테스트 응답을 옮길 때는 이관 이력을 남기지 않는다', async () => {
    selectQueue.push([TEST_ROW], [{ snapshot: CURRENT_SNAPSHOT }]);

    await resumeTestTarget();

    expect(migrationSet()?.['versionId']).toBe('v-current');
    expect(historyValues).not.toHaveBeenCalled();
  });

  it('제어 플래그를 못 읽으면 재개하지 않고 행을 쓰지 않는다 — 첫 입력이 제자리 초기화한다', async () => {
    vi.mocked(getSurveyControlFlags).mockResolvedValueOnce(null);
    selectQueue.push([TEST_ROW]);

    await expect(resumeTestTarget()).resolves.toBeNull();
    expect(updateSetCalls).toEqual([]);
  });

  it('종결 상태는 버전이 달라도 이관하지 않는다', async () => {
    selectQueue.push([{ ...TEST_ROW, status: 'completed' }]);

    await expect(resumeTestTarget()).resolves.toBeNull();
    expect(migrationSet()).toBeUndefined();
  });
});
