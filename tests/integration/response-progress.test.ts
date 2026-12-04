import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import { describe, expect, it, vi, beforeEach } from 'vitest';

// ========================
// 모듈 모킹
// ========================
// updateQuestionResponse / saveAdminEdit 가 db.update / db.query 를 사용.
// drizzle fluent chain 흉내 + UPDATE 의 set() 인자 캡쳐.

const {
  updateSetMock,
  updateReturningMock,
  findFirstMock,
  selectLimitMock,
  selectWhereMock,
  executeMock,
  txMock,
} = vi.hoisted(() => ({
  updateSetMock: vi.fn(),
  updateReturningMock: vi.fn(),
  findFirstMock: vi.fn(),
  selectLimitMock: vi.fn(),
  // loadPiiQuestionIds(versionId=null 폴백) 의 select().from().where() 는 .limit() 없이
  // 바로 await 된다 — 기본값 빈 배열(PII 문항 없음)로 기존 시나리오를 그대로 보존한다.
  selectWhereMock: vi.fn(),
  // loadPiiQuestionIds/assertQuestionBelongsToResponse 의 versionId 분기가 사용하는
  // db.execute(sql...) — 기본값 빈 배열(PII 아님)로 기존 progress_pct 시나리오를 보존한다.
  executeMock: vi.fn(),
  txMock: vi.fn(),
}));

vi.mock('@/db', () => {
  const chainable: Record<string, unknown> = {};
  // update().set(setArg).where(...).returning() → returning resolves
  chainable['update'] = vi.fn(() => chainable);
  chainable['set'] = vi.fn((arg: unknown) => {
    updateSetMock(arg);
    return chainable;
  });
  // where() 이후 세 갈래 계속을 모두 지원한다:
  //  - .limit(n)  → update/select 의 기존 흐름(selectLimitMock)
  //  - .returning() → update().set().where().returning() 흐름(updateReturningMock)
  //  - 바로 await(then) → loadPiiQuestionIds 의 .limit() 없는 select 흐름(selectWhereMock)
  chainable['where'] = vi.fn(() => ({
    limit: vi.fn(() => selectLimitMock()),
    returning: vi.fn(() => updateReturningMock()),
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(selectWhereMock()).then(resolve, reject),
  }));
  // select().from().where().limit()
  chainable['select'] = vi.fn(() => chainable);
  chainable['from'] = vi.fn(() => chainable);
  chainable['limit'] = vi.fn(() => selectLimitMock());
  chainable['execute'] = vi.fn(async (..._args: unknown[]) => executeMock());
  // insert().values() — saveAdminEdit 의 response_edit_logs audit insert glue
  chainable['insert'] = vi.fn(() => chainable);
  chainable['values'] = vi.fn(async () => undefined);
  // transaction(cb) → cb(tx) where tx has same chain + delete + insert
  chainable['transaction'] = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    const tx = { ...chainable, delete: vi.fn(() => chainable), insert: vi.fn(() => chainable) };
    txMock(cb);
    return cb(tx);
  });
  chainable['query'] = {
    surveyResponses: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
    },
    // saveAdminEdit service 의 소유권 검증(db.query.surveys.findFirst) — 항상 존재로 통과.
    // currentVersionId: null 고정 — 이 스위트는 progress_pct 재계산이 관심사이고 버전
    // 가드/이관은 response-edit.service.test.ts 의 '버전 가드와 이관' 스위트가 전담한다.
    surveys: {
      findFirst: vi.fn(async () => ({ id: 's1', currentVersionId: null })),
    },
  };
  return { db: chainable };
});

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

// ========================
// 테스트
// ========================

describe('updateQuestionResponse — progress_pct SET', () => {
  beforeEach(() => {
    updateSetMock.mockReset();
    updateReturningMock.mockReset();
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    selectWhereMock.mockReset();
    executeMock.mockReset();
    updateReturningMock.mockResolvedValue([{ id: 'r1' }]);
    // 변조 가드(#5): 응답 행 조회 → questionId 소속 검증.
    // versionId=null 이면 questions 테이블 폴백, select().limit() = selectLimitMock.
    findFirstMock.mockResolvedValue({ id: 'r1', surveyId: 's1', versionId: null });
    selectLimitMock.mockResolvedValue([{ id: 'q3' }]);
    selectWhereMock.mockResolvedValue([]);
    executeMock.mockResolvedValue([]);
  });

  it('set() 인자에 progressPct SQL 이 포함된다', async () => {
    const { updateQuestionResponse } = await import('@/server/survey-response/services/response-answer-write');
    await updateQuestionResponse({ responseId: 'r1', questionId: 'q3', value: 'value' });

    expect(updateSetMock).toHaveBeenCalledTimes(1);
    const rawCall0 = updateSetMock.mock.calls[0];
    if (!rawCall0) throw new Error('updateSetMock 호출 없음');
    const setArg = rawCall0[0] as Record<string, unknown>;
    expect(setArg).toHaveProperty('progressPct');
    // drizzle sql template tag 객체 (queryChunks 보유) — 정확한 SQL 비교 대신 SET 키 존재만 검증
    expect(setArg).toHaveProperty('questionResponses');
  });

  // 행을 읽은 뒤 쓰기 전에 지웠다 — 응답 시작의 첫 답 병합이 여기로 온다. 일반 CONFLICT 면 실패 보관함에 들어가고 화면은
  // 초기화 안내를 못 받는다(Codex 리뷰). 살아 있는 행의 상태 충돌만 CONFLICT.
  it('UPDATE 0행 + 그 사이 휴지통으로 → 응답 초기화 신호', async () => {
    updateReturningMock.mockResolvedValue([]);
    findFirstMock.mockResolvedValueOnce({ id: 'r1', surveyId: 's1', versionId: null });
    // 0행 사유 재조회(isResponseGone — select().limit()): 그 사이 휴지통으로.
    selectLimitMock.mockResolvedValueOnce([{ id: 'q3' }]).mockResolvedValueOnce([{ deletedAt: new Date() }]);
    const { updateQuestionResponse } = await import('@/server/survey-response/services/response-answer-write');
    await expect(
      updateQuestionResponse({ responseId: 'r1', questionId: 'q3', value: 'v' }),
    ).rejects.toMatchObject({ code: 'RESPONSE_RESET' });
  });

  it('UPDATE 0행 + 그 사이 초기화로 행이 사라짐 → 응답 초기화 신호', async () => {
    updateReturningMock.mockResolvedValue([]);
    findFirstMock.mockResolvedValueOnce({ id: 'r1', surveyId: 's1', versionId: null });
    selectLimitMock.mockResolvedValueOnce([{ id: 'q3' }]).mockResolvedValueOnce([]);
    const { updateQuestionResponse } = await import('@/server/survey-response/services/response-answer-write');
    await expect(
      updateQuestionResponse({ responseId: 'r1', questionId: 'q3', value: 'v' }),
    ).rejects.toMatchObject({ code: 'RESPONSE_RESET' });
  });

  it('UPDATE 0행 + 살아 있는 행(상태 충돌) → 종전대로 CONFLICT', async () => {
    updateReturningMock.mockResolvedValue([]);
    findFirstMock.mockResolvedValueOnce({ id: 'r1', surveyId: 's1', versionId: null });
    selectLimitMock.mockResolvedValueOnce([{ id: 'q3' }]).mockResolvedValueOnce([{ deletedAt: null }]);
    const { updateQuestionResponse } = await import('@/server/survey-response/services/response-answer-write');
    await expect(
      updateQuestionResponse({ responseId: 'r1', questionId: 'q3', value: 'v' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('응답 행 없음 → 응답 초기화 신호로 거부(지운 응답 — 12/04 사용자 결정)', async () => {
    // 변조 가드(#5): 응답 행 조회가 비면 곧장 거부. 응답자가 가진 id 는 서버가 준 것이라 없으면 지워진 것이다.
    findFirstMock.mockResolvedValue(undefined);
    const { updateQuestionResponse } = await import('@/server/survey-response/services/response-answer-write');
    await expect(
      updateQuestionResponse({ responseId: 'missing', questionId: 'q1', value: 'v' }),
    ).rejects.toMatchObject({ code: 'RESPONSE_RESET', status: 410 });
  });
});

describe('saveAdminEdit — progress_pct 재계산', () => {
  beforeEach(() => {
    updateSetMock.mockReset();
    updateReturningMock.mockReset();
    findFirstMock.mockReset();
    selectLimitMock.mockReset();
    selectWhereMock.mockReset();
    executeMock.mockReset();
    // 기본값: 빈 결과. audit diff 의 버전 스냅샷 조회와 progress snapshot 조회가
    // 같은 limit mock 을 공유하므로, 스냅샷이 필요한 테스트만 개별 mockResolvedValue 로 덮는다.
    selectLimitMock.mockResolvedValue([]);
    // 트랜잭션 안 UPDATE 가 isNull(deletedAt) 가드와 함께 .returning() 으로 영향 행을 검사한다.
    // 기본값은 1행(정상 경합 없음) — 삭제 경합 케이스만 개별 테스트에서 []로 덮는다.
    updateReturningMock.mockResolvedValue([{ id: 'r1' }]);
    // transaction 바깥 select().from().where().limit() 는 selectLimitMock 으로 제어
    // loadPiiQuestionIds — versionId 있으면 db.execute(executeMock), 없으면 select().where()
    // (selectWhereMock). 기본값 빈 배열 = PII 문항 없음, 기존 progress_pct 시나리오 보존.
    selectWhereMock.mockResolvedValue([]);
    executeMock.mockResolvedValue([]);
  });

  it('status=completed → progressPct=100 으로 SET', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'completed',
      versionId: 'v1',
      deletedAt: null,
    });
    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await saveAdminEdit(
      { surveyId: 's1', responseId: 'r1', questionResponses: { q1: 'v' }, versionId: null },
      { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
      false,
      FIELDWORK_SHARE_ALL,
    );

    const completedCall = updateSetMock.mock.calls[0];
    if (!completedCall) throw new Error('updateSetMock 호출 없음');
    const setArg = completedCall[0] as Record<string, unknown>;
    expect(setArg['progressPct']).toBe(100);
  });

  // 참고: drop 은 2026-08-11 부터 저장 시 completed 로 전환되어 100 고정이다
  // (response-edit.service.test.ts 의 이탈 완료 전환 스위트가 커버). 재계산 경로는
  // in_progress 픽스처로 검증한다.
  it('status=in_progress + questionResponses 비어있음 → progressPct=null', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'in_progress',
      versionId: 'v1',
      deletedAt: null,
    });
    // snapshot 로더가 호출되면 빈 questions 배열 반환
    selectLimitMock.mockResolvedValue([{ snapshot: { questions: [] } }]);
    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await saveAdminEdit(
      { surveyId: 's1', responseId: 'r1', questionResponses: {}, versionId: null },
      { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
      false,
      FIELDWORK_SHARE_ALL,
    );

    const dropEmptyCall = updateSetMock.mock.calls[0];
    if (!dropEmptyCall) throw new Error('updateSetMock 호출 없음');
    const setArg = dropEmptyCall[0] as Record<string, unknown>;
    expect(setArg['progressPct']).toBeNull();
  });

  it('status=in_progress + 답변 있음 → snapshot position 기반 % 계산', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'in_progress',
      versionId: 'v1',
      deletedAt: null,
    });
    selectLimitMock.mockResolvedValue([
      {
        snapshot: {
          questions: [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }],
        },
      },
    ]);
    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await saveAdminEdit(
      {
        surveyId: 's1',
        responseId: 'r1',
        questionResponses: { q1: 'a', q3: 'b' },
        versionId: null,
      },
      { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
      false,
      FIELDWORK_SHARE_ALL,
    );

    const dropAnsweredCall = updateSetMock.mock.calls[0];
    if (!dropAnsweredCall) throw new Error('updateSetMock 호출 없음');
    const setArg = dropAnsweredCall[0] as Record<string, unknown>;
    // max position q3 = 3, total = 4, → 75
    expect(setArg['progressPct']).toBe(75);
  });

  // 정책 정렬(A-6b 리뷰): 손상된 스냅샷(questions 가 배열이 아님)은 진척률만 비우고
  // 저장을 진행한다. 이전에는 forEach 에서 TypeError 가 나 관리자 수정이 통째로 실패했고,
  // 그건 같은 파일이 스냅샷 미확보에 대해 선언한 fail-safe 와 어긋났다.
  it('snapshot.questions 가 배열이 아니면 progressPct=null 로 저장을 진행한다', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'in_progress',
      versionId: 'v1',
      deletedAt: null,
    });
    selectLimitMock.mockResolvedValue([{ snapshot: { questions: '깨진 JSONB' } }]);

    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await expect(
      saveAdminEdit(
        { surveyId: 's1', responseId: 'r1', questionResponses: { q1: 'a' }, versionId: null },
        { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
        false,
        FIELDWORK_SHARE_ALL,
      ),
    ).resolves.toEqual({ ok: true });

    const brokenSnapshotCall = updateSetMock.mock.calls[0];
    if (!brokenSnapshotCall) throw new Error('updateSetMock 호출 없음');
    const setArg = brokenSnapshotCall[0] as Record<string, unknown>;
    expect(setArg['progressPct']).toBeNull();
  });

  it('versionId=null → progressPct=null', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'in_progress',
      versionId: null,
      deletedAt: null,
    });
    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await saveAdminEdit(
      {
        surveyId: 's1',
        responseId: 'r1',
        questionResponses: { q1: 'a' },
        versionId: null,
      },
      { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
      false,
      FIELDWORK_SHARE_ALL,
    );

    const nullVersionCall = updateSetMock.mock.calls[0];
    if (!nullVersionCall) throw new Error('updateSetMock 호출 없음');
    const setArg = nullVersionCall[0] as Record<string, unknown>;
    expect(setArg['progressPct']).toBeNull();
  });

  // 회귀(M63): 사전 deletedAt 검사 이후 동시 softDeleteResponse 가 끼어드는 TOCTOU.
  // 트랜잭션 안 UPDATE 가 isNull(deletedAt) 가드로 0행을 반환하면 throw 해
  // answers 재작성/edit log 를 하지 않고 롤백해야 한다.
  it('트랜잭션 안 UPDATE 가 0행이면(동시 soft delete) throw 하고 answers 재작성을 건너뛴다', async () => {
    findFirstMock.mockResolvedValue({
      id: 'r1',
      status: 'drop',
      versionId: null,
      // 사전 검사 시점에는 아직 활성 — 검사를 통과시킨다.
      deletedAt: null,
    });
    // 트랜잭션 진입 후 동시 삭제가 이겨 isNull(deletedAt) 가드에 걸려 0행.
    updateReturningMock.mockResolvedValue([]);

    const { saveAdminEdit } = await import('@/server/survey-response/services/response-edit');
    await expect(
      saveAdminEdit(
        { surveyId: 's1', responseId: 'r1', questionResponses: { q1: 'a' }, versionId: null },
        { attribution: { accountUserId: 'admin-1', fieldworkLinkId: null }, email: 'a@b.com' },
        false,
        FIELDWORK_SHARE_ALL,
      ),
    ).rejects.toMatchObject({ reason: 'response_deleted' });
  });
});
