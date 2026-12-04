import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extractRawSql } from './_helpers/result-code-mock';

const {
  findFirstMock,
  selectLimitMock,
  returningMock,
  updateCalledMock,
  controlFlagsMock,
  executeMock,
  setSpy,
} = vi.hoisted(() => ({
  findFirstMock: vi.fn(),
  selectLimitMock: vi.fn(),
  returningMock: vi.fn(),
  updateCalledMock: vi.fn(),
  controlFlagsMock: vi.fn(),
  executeMock: vi.fn(),
  setSpy: vi.fn(),
}));

vi.mock('@/db', () => {
  const updateChain: Record<string, unknown> = {};
  updateChain['set'] = vi.fn((arg: unknown) => {
    setSpy(arg);
    return updateChain;
  });
  updateChain['where'] = vi.fn(() => updateChain);
  updateChain['returning'] = vi.fn(() => returningMock());

  const selectChain: Record<string, unknown> = {};
  selectChain['from'] = vi.fn(() => selectChain);
  selectChain['where'] = vi.fn(() => selectChain);
  selectChain['limit'] = vi.fn(() => selectLimitMock());
  // 배치 조회는 limit 없이 await 한다 — thenable 로 만들어 두 형태를 모두 지원.
  selectChain['then'] = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(selectLimitMock()).then(resolve, reject);

  return {
    db: {
      query: { surveyResponses: { findFirst: (...a: unknown[]) => findFirstMock(...a) } },
      update: vi.fn(() => {
        updateCalledMock();
        return updateChain;
      }),
      select: vi.fn(() => selectChain),
      // claimDraftSeq 전용. seq 없는 입력은 이 mock 을 전혀 호출하지 않아야 한다.
      execute: (...a: unknown[]) => executeMock(...a),
    },
  };
});

const { syncTestVersionMock } = vi.hoisted(() => ({ syncTestVersionMock: vi.fn() }));
vi.mock('@/server/survey-response/services/response-version-snapshot', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/server/survey-response/services/response-version-snapshot')>();
  return {
    ...actual,
    syncTestVersionBeforeWrite: (...a: unknown[]) =>
      syncTestVersionMock.getMockImplementation()
        ? syncTestVersionMock(...a)
        : actual.syncTestVersionBeforeWrite(...(a as Parameters<typeof actual.syncTestVersionBeforeWrite>)),
  };
});

vi.mock('@/server/read-models/survey-control', () => ({
  getSurveyControlFlags: (...a: unknown[]) => controlFlagsMock(...a),
  isValidTestToken: vi.fn(),
}));

const INPUT = { responseId: 'r1', answers: { q1: 'a' } };

// 버전 동기화 대역은 그 테스트에서만 켠다 — 나머지는 실제 함수(실응답이면 아무것도 안 한다)를 탄다.
beforeEach(() => {
  syncTestVersionMock.mockReset();
});

/** in_progress 행 + 소속 검증 통과 + 저장 성공까지 가는 기본 경로를 깔아둔다. */
function arrangeActiveRow() {
  findFirstMock
    // saveDraftResponseIfActive 의 상태 조회
    .mockResolvedValueOnce({ id: 'r1', status: 'in_progress', deletedAt: null })
    // updateQuestionResponse 내부의 응답 행 조회 (versionId null → questions 테이블 폴백)
    .mockResolvedValueOnce({
      id: 'r1',
      surveyId: 's1',
      versionId: null,
      isTest: false,
      contactTargetId: null,
    });
  selectLimitMock.mockResolvedValue([{ id: 'q1', piiEncrypted: false }]);
  returningMock.mockResolvedValue([{ id: 'r1' }]);
  controlFlagsMock.mockResolvedValue({ isPaused: false });
}

describe('saveDraftResponseIfActive', () => {
  beforeEach(() => {
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    returningMock.mockReset();
    updateCalledMock.mockReset();
    controlFlagsMock.mockReset();
    executeMock.mockReset();
  });

  it('응답 행이 없으면 not_found 로 skip 하고 저장을 시도하지 않는다', async () => {
    findFirstMock.mockResolvedValueOnce(undefined);
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'not_found',
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('삭제된 행이면 deleted 로 skip 한다', async () => {
    findFirstMock.mockResolvedValueOnce({
      id: 'r1',
      status: 'in_progress',
      deletedAt: new Date('2026-07-30T00:00:00Z'),
    });
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'deleted',
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('종결 상태면 concluded 로 skip 한다', async () => {
    findFirstMock.mockResolvedValueOnce({ id: 'r1', status: 'completed', deletedAt: null });
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'concluded',
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('재발행으로 테스트 버전 스냅샷이 비워졌으면 test_version_republished 로 skip 한다', async () => {
    // 테스트 중 빌더가 저장하면 옛 테스트 버전 위의 이탈 beacon 은 저장될 수 없다. 정상 시나리오라
    // 500 으로 올리지 않는다.
    arrangeActiveRow();
    const { TestResponseVersionPrunedError } = await import(
      '@/server/survey-response/services/response-version-snapshot'
    );
    syncTestVersionMock.mockImplementation(async () => {
      throw new TestResponseVersionPrunedError();
    });
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'test_version_republished',
    });
  });

  it('중단된 설문이면 survey_paused 로 skip 한다', async () => {
    arrangeActiveRow();
    controlFlagsMock.mockResolvedValue({ isPaused: true });
    // 중단 거절 직전에 행 삭제 여부를 다시 본다 — 살아 있는 행
    executeMock.mockResolvedValueOnce([{ deleted: false }]);
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'survey_paused',
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('in_progress 행이면 저장하고 saved 를 반환한다', async () => {
    arrangeActiveRow();
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({ saved: true });
    expect(updateCalledMock).toHaveBeenCalledTimes(1);
  });

  it('게이트 통과 후 저장 직전 종결되면(0행 매치) 재조회로 concluded skip 을 반환한다', async () => {
    arrangeActiveRow();
    // applyQuestionResponseUpdate 의 WHERE status='in_progress' 가 0행 매치 → 평범한 Error throw.
    returningMock.mockResolvedValueOnce([]);
    // 저장 실패 후 재조회: 그 사이 응답이 종결됐다.
    findFirstMock.mockResolvedValueOnce({ id: 'r1', status: 'completed', deletedAt: null });
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({
      saved: false,
      skipped: 'concluded',
    });
  });

  it('재조회에서도 여전히 in_progress 면 원래 에러를 그대로 재throw 한다', async () => {
    arrangeActiveRow();
    returningMock.mockResolvedValueOnce([]);
    // 0행 사유 판별(judgeDraftZeroRow)의 행 재조회 — in_progress 그대로면 stale/concluded
    // 어느 쪽도 아니므로 원래 에러를 던진다.
    executeMock.mockResolvedValueOnce([{ draft_seq: null, status: 'in_progress', deleted: false }]);
    // 재조회해도 여전히 in_progress → 진짜 예외이므로 삼키지 않는다.
    findFirstMock.mockResolvedValueOnce({ id: 'r1', status: 'in_progress', deletedAt: null });
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(saveDraftResponseIfActive(INPUT)).rejects.toThrow(
      '응답을 수정할 수 없습니다.',
    );
  });
});

describe('saveDraftResponse — seq 가드(배치 claim)', () => {
  beforeEach(() => {
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    returningMock.mockReset();
    updateCalledMock.mockReset();
    controlFlagsMock.mockReset();
    executeMock.mockReset();
  });

  it('seq 없는 요청은 claim 을 건너뛰고 기존대로 저장한다', async () => {
    arrangeActiveRow();
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive(INPUT)).toEqual({ saved: true });
    expect(executeMock).not.toHaveBeenCalled();
  });

  it('더 새로운 seq 는 claim 을 통과하고 답변 쓰기가 일어난다', async () => {
    arrangeActiveRow();
    // claim UPDATE 가 1행을 반환 — 통과.
    executeMock.mockResolvedValueOnce([{ id: 'r1' }]);
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive({ ...INPUT, seq: 5 })).toEqual({ saved: true });
    expect(updateCalledMock).toHaveBeenCalledTimes(1);

    const claimSql = executeMock.mock.calls[0]?.[0];
    const raw = extractRawSql(claimSql);
    expect(raw).toContain('draftSeq');
    expect(raw).toContain('<');
  });

  it('오래된 seq 는 stale 로 skip 되고 답변 쓰기가 일어나지 않는다', async () => {
    // 게이트 통과용 활성 행만 준비 — claim 이 stale 이면 updateQuestionResponse 에 도달하지 않는다.
    findFirstMock.mockResolvedValueOnce({ id: 'r1', status: 'in_progress', deletedAt: null });
    // claim UPDATE 0행 → 존재 확인 SELECT 1행(지우지 않은 행) → stale.
    executeMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: false, is_test: false, draft_seq: '9' }]);
    const { saveDraftResponseIfActive } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponseIfActive({ ...INPUT, seq: 1 })).toEqual({
      saved: false,
      skipped: 'stale',
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  // 아키텍처 리뷰 D4 — 순번이 앞선 뒤 지운 실응답이 stale 로 오면 RPC 가 정상 반환해 저장 불가 안내·실패 보관을 건너뛰고,
  // 화면의 다시 보내기 채널은 그 재시도를 조용히 닫는다. 선점 0행에서도 삭제된 실응답은 저장 불가다.
  it('claim 0행 + 삭제된 실응답은 stale 이 아니라 CONFLICT(저장 불가) — 답변 쓰기는 없다', async () => {
    arrangeDeletedRealRow([{ id: 'q1', piiEncrypted: false }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(
      saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 1 }),
    ).rejects.toMatchObject({ code: 'CONFLICT', message: '응답을 수정할 수 없습니다.' });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  // 지운 실응답의 저장 불가(CONFLICT)는 실패 보관으로 간다 — 살아 있는 행이면 거절됐을 답(상한 초과 · 버전 밖 문항)은
  // 그 전에 같은 검사로 거절해 보관하지 않는다. 설문 중단은 보지 않는다 — 중단 거절은 보관 대상이 아니다(Codex 리뷰).
  function arrangeDeletedRealRow(flags: Array<{ id: string; piiEncrypted: boolean }>) {
    executeMock.mockResolvedValueOnce([]).mockResolvedValueOnce([{ deleted: true, is_test: false }]);
    findFirstMock.mockResolvedValue({
      id: 'r1',
      surveyId: 's1',
      versionId: null,
      isTest: false,
      contactTargetId: null,
    });
    selectLimitMock.mockResolvedValue(flags);
    controlFlagsMock.mockResolvedValue({ isPaused: true });
  }

  it('claim 0행 + 삭제된 실응답이어도 상한을 넘긴 답은 크기 거절이 먼저다 — 저장 불가로 보관하지 않는다', async () => {
    arrangeDeletedRealRow([{ id: 'q1', piiEncrypted: false }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    const err = await saveDraftResponse({
      responseId: 'r1',
      answers: { q1: 'x'.repeat(300 * 1024) },
      seq: 1,
    }).catch((e: unknown) => e);
    expect(err).toMatchObject({ reason: 'answer_value_too_large' });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('claim 0행 + 삭제된 실응답이어도 버전 밖 문항은 소속 거절이 먼저다', async () => {
    arrangeDeletedRealRow([]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(
      saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 1 }),
    ).rejects.toThrow('해당 설문에 존재하지 않는 질문입니다.');
  });

  it('claim 0행 + 삭제된 실응답의 유효한 답은 설문이 중단돼 있어도 CONFLICT(보관 경로)다', async () => {
    arrangeDeletedRealRow([{ id: 'q1', piiEncrypted: false }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(
      saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 1 }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('claim 0행 뒤 다시 읽은 행이 살아 있고 순번이 요청보다 작으면(그 사이 복원) 한 번 더 선점한다', async () => {
    executeMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: false, is_test: false, draft_seq: '3' }])
      .mockResolvedValueOnce([{ id: 'r1' }]);
    findFirstMock.mockResolvedValue({
      id: 'r1',
      surveyId: 's1',
      versionId: null,
      isTest: false,
      contactTargetId: null,
    });
    selectLimitMock.mockResolvedValue([{ id: 'q1', piiEncrypted: false }]);
    returningMock.mockResolvedValue([{ id: 'r1' }]);
    controlFlagsMock.mockResolvedValue({ isPaused: false });
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 5 })).toEqual({
      applied: true,
    });
    expect(updateCalledMock).toHaveBeenCalled();
  });

  it('선점 UPDATE 는 지운 실응답을 잡지 않는다 — 큰 순번이어도 선점이 0행이 되어 저장 불가로 간다', async () => {
    executeMock.mockResolvedValueOnce([]).mockResolvedValueOnce([{ deleted: true, is_test: false }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 99 }).catch(() => {});
    const raw = extractRawSql(executeMock.mock.calls[0]?.[0]);
    expect(raw).toContain('deleted_at IS NULL OR is_test');
  });

  it('claim 0행 + 삭제된 테스트 행은 종전대로 stale — 시도 소유권을 보기 전이다', async () => {
    executeMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ deleted: true, is_test: true, draft_seq: '9' }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 1 })).toEqual({
      applied: false,
    });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  it('claim 0행 + 존재 확인 0행이면 not_found 로 판단해 기존 에러 경로를 탄다', async () => {
    // 게이트가 먼저 not_found 를 잡으므로 saveDraftResponse 를 직접 호출해 claim 내부 판단을 검증한다.
    executeMock.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    // updateQuestionResponse 내부 응답 행 조회 — 행 없음 → 기존 에러 경로.
    findFirstMock.mockResolvedValueOnce(undefined);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(
      saveDraftResponse({ responseId: 'r1', answers: { q1: 'a' }, seq: 1 }),
    ).rejects.toThrow('응답을 찾을 수 없습니다.');
  });
});

// 페이지 이동 체크포인트는 답변 수만큼 서버 왕복을 반복하면 안 된다.
// 문항 10개 페이지에서 왕복 60회 → 2.3초가 관측되어 배치로 전환했다(2026-08-04).
describe('saveDraftResponse — 배치 저장', () => {
  beforeEach(() => {
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    returningMock.mockReset();
    updateCalledMock.mockReset();
    controlFlagsMock.mockReset();
    executeMock.mockReset();
    setSpy.mockReset();
  });

  /** 답변 3개짜리 배치가 통과하는 기본 경로. */
  function arrangeBatch() {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      surveyId: 's1',
      versionId: null,
      isTest: false,
      contactTargetId: null,
    });
    selectLimitMock.mockResolvedValue([
      { id: 'q1', piiEncrypted: false },
      { id: 'q2', piiEncrypted: false },
      { id: 'q3', piiEncrypted: false },
    ]);
    returningMock.mockResolvedValue([{ id: 'r1' }]);
    controlFlagsMock.mockResolvedValue({ isPaused: false });
  }

  const THREE = { responseId: 'r1', answers: { q1: 'a', q2: 'b', q3: 'c' } };

  it('답변이 여러 개여도 응답 행 조회는 1회다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await saveDraftResponse(THREE);
    expect(findFirstMock).toHaveBeenCalledTimes(1);
  });

  it('답변이 여러 개여도 UPDATE 는 1회다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await saveDraftResponse(THREE);
    expect(updateCalledMock).toHaveBeenCalledTimes(1);
  });

  it('답변이 여러 개여도 중단 플래그 조회는 1회다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await saveDraftResponse(THREE);
    expect(controlFlagsMock).toHaveBeenCalledTimes(1);
  });

  it('배치의 모든 답변이 하나의 UPDATE 에 담긴다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(await saveDraftResponse(THREE)).toEqual({ applied: true });
    const setArg = setSpy.mock.calls.at(-1)?.[0] as { questionResponses?: unknown };
    const raw = extractRawSql(setArg?.questionResponses);
    // 세 답이 모두 같은 payload 에 들어가야 한다 — 문항별 UPDATE 였다면 하나씩만 보인다.
    expect(raw).toContain('q1');
    expect(raw).toContain('q2');
    expect(raw).toContain('q3');
  });

  it('소속되지 않은 questionId 가 섞이면 거부하고 아무것도 쓰지 않는다', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      surveyId: 's1',
      versionId: null,
      isTest: false,
      contactTargetId: null,
    });
    // q2 만 실재 — q1/q3 는 이 설문 소속이 아니다.
    selectLimitMock.mockResolvedValue([{ id: 'q2', piiEncrypted: false }]);
    controlFlagsMock.mockResolvedValue({ isPaused: false });
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(saveDraftResponse(THREE)).rejects.toThrow(
      '해당 설문에 존재하지 않는 질문입니다.',
    );
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  describe('버전 스냅샷이 재발행 정리로 비워진 경우', () => {
    function arrangePrunedVersion(isTest: boolean, snapshot: unknown) {
      findFirstMock.mockResolvedValue({
        id: 'r1',
        surveyId: 's1',
        versionId: 'v1',
        isTest,
        contactTargetId: null,
      });
      // 스냅샷 소속 검증은 execute — 비워진 스냅샷이라 어느 문항도 매치되지 않는다.
      executeMock.mockResolvedValue([]);
      // 스냅샷 상태 조회(select … limit)
      selectLimitMock.mockResolvedValue([{ id: 'v1', snapshot }]);
      controlFlagsMock.mockResolvedValue({ isPaused: false });
    }

    it('테스트 응답이면 재발행 안내용 에러로 접는다', async () => {
      arrangePrunedVersion(true, null);
      const { saveDraftResponse } = await import(
        '@/server/survey-response/services/response-draft'
      );
      const { TestResponseVersionPrunedError } = await import(
        '@/server/survey-response/services/response-version-snapshot'
      );
      await expect(saveDraftResponse(THREE)).rejects.toBeInstanceOf(TestResponseVersionPrunedError);
      expect(updateCalledMock).not.toHaveBeenCalled();
    });

    it('실응답이면 원래 거부를 유지하고 Sentry 용 진단 정보를 싣는다', async () => {
      arrangePrunedVersion(false, null);
      const { saveDraftResponse } = await import(
        '@/server/survey-response/services/response-draft'
      );
      const err = await saveDraftResponse(THREE).catch((e: unknown) => e);
      expect((err as Error).message).toBe('해당 설문에 존재하지 않는 질문입니다.');
      expect((err as { sentryContext: unknown }).sentryContext).toEqual({
        surveyId: 's1',
        versionId: 'v1',
        missingCount: 3,
        missingQuestionIds: ['q1', 'q2', 'q3'],
        responseId: 'r1',
        isTest: false,
        versionSnapshotPruned: true,
      });
    });

    it('스냅샷이 살아 있으면 테스트 응답이어도 원래 거부 그대로다', async () => {
      arrangePrunedVersion(true, { questions: [] });
      const { saveDraftResponse } = await import(
        '@/server/survey-response/services/response-draft'
      );
      const err = await saveDraftResponse(THREE).catch((e: unknown) => e);
      expect((err as Error).name).toBe('QuestionNotInResponseVersionError');
      const ctx = (err as { sentryContext: Record<string, unknown> }).sentryContext;
      expect(ctx['versionSnapshotPruned']).toBe(false);
    });
  });

  it('변동 확인 사이드카는 소속 검증에서 분리되어 함께 저장된다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    // 사이드카는 질문 id 가 아니라 예약 키다 — 소속 검증에 넣으면 저장 자체가 500 이 된다.
    expect(
      await saveDraftResponse({
        responseId: 'r1',
        answers: { q1: 'a', __changeConfirm__: { q1: 'same' } },
      }),
    ).toEqual({ applied: true });
    const setArg = setSpy.mock.calls.at(-1)?.[0] as { questionResponses?: unknown };
    const raw = extractRawSql(setArg?.questionResponses);
    expect(raw).toContain('__changeConfirm__');
    expect(raw).toContain('same');
  });

  it('변동 확인 사이드카의 알 수 없는 값은 저장 전에 걸러진다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await saveDraftResponse({
      responseId: 'r1',
      answers: { q1: 'a', __changeConfirm__: { q1: 'same', q2: 'maybe' } },
    });
    const setArg = setSpy.mock.calls.at(-1)?.[0] as { questionResponses?: unknown };
    const raw = extractRawSql(setArg?.questionResponses);
    expect(raw).not.toContain('maybe');
  });

  it('사이드카만 실려 와도 소속 검증 없이 저장된다', async () => {
    arrangeBatch();
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(
      await saveDraftResponse({
        responseId: 'r1',
        answers: { __changeConfirm__: { q1: 'changed' } },
      }),
    ).toEqual({ applied: true });
    expect(updateCalledMock).toHaveBeenCalledTimes(1);
  });

  it('중단된 설문이면 거부하고 아무것도 쓰지 않는다', async () => {
    arrangeBatch();
    controlFlagsMock.mockResolvedValue({ isPaused: true });
    // 중단 거절 직전에 행 삭제 여부를 다시 본다 — 살아 있는 행
    executeMock.mockResolvedValueOnce([{ deleted: false }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(saveDraftResponse(THREE)).rejects.toThrow('응답을 받을 수 없는 설문입니다.');
    expect(updateCalledMock).not.toHaveBeenCalled();
  });

  // Codex 리뷰 — 선점(또는 순번 없는 요청의 앞단) 뒤에 운영자가 응답을 지웠는데 설문도 중단돼 있으면, 중단 거절이 삭제 판정보다
  // 먼저 와 실패 보관에서 빠졌다. 중단으로 거절하기 전에 행 삭제를 다시 보고, 지웠으면 저장 불가(보관 경로)다.
  it('중단 거절 직전에 다시 본 행이 지워져 있으면 중단이 아니라 CONFLICT 다', async () => {
    arrangeBatch();
    controlFlagsMock.mockResolvedValue({ isPaused: true });
    executeMock.mockResolvedValueOnce([{ deleted: true }]);
    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    await expect(saveDraftResponse(THREE)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(updateCalledMock).not.toHaveBeenCalled();
  });
});

describe('초안 저장은 부분 패치를 걸러내지 않는다', () => {
  beforeEach(() => {
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    returningMock.mockReset();
    updateCalledMock.mockReset();
    controlFlagsMock.mockReset();
    executeMock.mockReset();
    setSpy.mockReset();
  });

  /**
   * 초안 answers 는 더티 키만 담은 부분 패치이고 서버는 jsonb 합집합으로 병합한다.
   * 여기에 숨은 문항 strip 을 걸면 조건이 참조하는 상류 문항이 패치에 없어 조건이 거짓이
   * 되고, 지금 저장하려던 멀쩡한 답이 지워진다. 숨은 문항 정리는 클라이언트 즉시 삭제와
   * 제출·자격미달 재판정·관리자 편집 경계가 맡는다 (스펙 2026-09-07).
   *
   * 이 계약을 실제로 위협할 수 있는 모양으로 세운다 — versionId 를 채워 제출 경로가
   * 스냅샷을 로드하는 것과 같은 조건을 만들고, q2 문항에 q1 을 참조하는 실제
   * displayCondition 을 달아 stripHiddenQuestionValues 가 판정할 재료를 준다. q1 은
   * 패치에 없으므로, strip 이 걸렸다면 q2 는 반드시 사라진다.
   */
  it('조건의 상류 문항이 패치에 없어도 패치의 답을 그대로 저장한다', async () => {
    findFirstMock.mockResolvedValueOnce({
      id: 'r1',
      surveyId: 's1',
      versionId: 'v1',
      isTest: false,
      contactTargetId: null,
    });
    // loadQuestionPiiFlags 의 versionId 분기(db.execute) — 패치에 담긴 q2 만 조회 대상이다.
    executeMock.mockResolvedValueOnce([{ id: 'q2', pii: false, cells: null }]);
    // 미래에 draft 저장이 제출 경로처럼 스냅샷을 로드하게 되더라도 이 한 번의 select-limit
    // 호출로 받아갈 수 있게 준비해 둔다 — 현재 프로덕션 코드는 이 값을 소비하지 않는다
    // (draft 경로에 select-limit 호출이 전혀 없다). call 순서로 sequence 하는 이유는 리뷰
    // 지적대로 selectLimitMock 이 파일 전체가 공유하는 단일 mock 이기 때문이다.
    selectLimitMock.mockResolvedValueOnce([
      {
        snapshot: {
          questions: [
            { id: 'q1', type: 'radio', title: 'q1', required: false, order: 0 },
            {
              id: 'q2',
              type: 'text',
              title: 'q2',
              required: false,
              order: 1,
              displayCondition: {
                logicType: 'AND',
                conditions: [
                  {
                    id: 'q2-c1',
                    enabled: true,
                    logicType: 'AND',
                    conditionType: 'value-match',
                    sourceQuestionId: 'q1',
                    requiredValues: ['yes'],
                  },
                ],
              },
            },
          ],
          groups: [],
        },
      },
    ]);
    returningMock.mockResolvedValueOnce([{ id: 'r1' }]);
    controlFlagsMock.mockResolvedValue({ isPaused: false });

    const { saveDraftResponse } = await import(
      '@/server/survey-response/services/response-draft'
    );
    expect(
      await saveDraftResponse({ responseId: 'r1', answers: { q2: 'downstream-answer' } }),
    ).toEqual({ applied: true });

    const setArg = setSpy.mock.calls.at(-1)?.[0] as { questionResponses?: unknown };
    const raw = extractRawSql(setArg?.questionResponses);
    // strip 이 걸렸다면 상류 문항(q1) 부재로 조건이 거짓이 되어 q2 가 병합 payload 에서
    // 빠졌을 것이다 — 남아 있어야 이 계약이 지켜지고 있는 것이다.
    expect(raw).toContain('q2');
    expect(raw).toContain('downstream-answer');
  });
});
