import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';

// db.query.surveyResponses.findFirst 와 findContactByInviteToken 을 mock
const { mockFindFirst, mockFindMany, mockFindContact } = vi.hoisted(() => ({
  mockFindFirst: vi.fn(),
  mockFindMany: vi.fn(),
  mockFindContact: vi.fn(),
}));

const dialect = new PgDialect();

vi.mock('@/db', () => ({
  db: { query: { surveyResponses: { findFirst: mockFindFirst, findMany: mockFindMany } } },
}));

vi.mock('@/server/read-models/invite-lookup', () => ({
  findContactByInviteToken: mockFindContact,
}));

describe('checkTrackA (invite_token)', () => {
  beforeEach(() => {
    mockFindContact.mockReset();
    mockFindMany.mockReset();
    // 표식을 남긴 살아 있는 완료 응답 — 기본은 지금처럼 「이미 응답함」.
    mockFindMany.mockResolvedValue([{ status: 'completed', deletedAt: null }]);
  });

  it('토큰 없음 → invalid_token', async () => {
    mockFindContact.mockResolvedValue({ kind: 'invalid' });
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'bad-token');
    expect(r).toEqual({ blocked: true, reason: 'invalid_token' });
  });

  it('토큰 + respondedAt 있음 → token_already_used', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c1',
      respondedAt: new Date(),
    });
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'used-token');
    expect(r).toEqual({ blocked: true, reason: 'token_already_used' });
  });

  it('대상의 완료 응답이 휴지통에 간 것뿐이면 막지 않는다 — 새 응답으로 처음부터(12/04 사용자 결정)', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c1',
      respondedAt: new Date(),
      isTest: false,
    });
    mockFindMany.mockResolvedValue([{ status: 'completed', deletedAt: new Date() }]);
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'trashed-token');
    expect(r).toEqual({ blocked: false, contactTargetId: 'c1' });
  });

  it('표식을 남긴 응답은 정방향(contact_target_id)과 역방향(contact_targets.response_id) 둘 다로 찾는다', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c1',
      respondedAt: new Date(),
      isTest: false,
    });
    const { checkTrackA } = await import('./check');
    await checkTrackA('survey-1', 'used-token');
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const where = mockFindMany.mock.calls[0]![0].where;
    const q = dialect.sqlToQuery(where);
    expect(q.sql).toContain('"contact_target_id" =');
    expect(q.sql).toContain('ct.response_id FROM contact_targets ct');
    expect(q.sql).toContain('"survey_id" =');
    expect(q.params).toContain('survey-1');
    expect(q.params).toContain('c1');
  });

  it('표식이 없으면 응답 행을 읽지 않는다', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c1',
      respondedAt: null,
    });
    const { checkTrackA } = await import('./check');
    await checkTrackA('survey-1', 'fresh-token');
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it('토큰 미사용 → 통과 + contactTargetId', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c1',
      respondedAt: null,
    });
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'fresh-token');
    expect(r).toEqual({ blocked: false, contactTargetId: 'c1' });
  });

  it('OFF인 테스트 대상자 토큰은 invalid_test_token으로 차단한다', async () => {
    mockFindContact.mockResolvedValue({ kind: 'invalid_test' });
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'stale-test-token');
    expect(r).toEqual({ blocked: true, reason: 'invalid_test_token' });
  });

  it('테스트 대상자는 respondedAt이 있어도 통과하고 종류를 반환한다', async () => {
    mockFindContact.mockResolvedValue({
      kind: 'valid',
      contactTargetId: 'c-test',
      respondedAt: new Date(),
      isTest: true,
    });
    const { checkTrackA } = await import('./check');
    const r = await checkTrackA('survey-1', 'test-target-token');
    expect(r).toEqual({
      blocked: false,
      contactTargetId: 'c-test',
      isTestTarget: true,
    });
  });
});

describe('checkTrackB (신호 기반)', () => {
  beforeEach(() => {
    mockFindFirst.mockReset();
  });

  it('매칭 row 없음 → 통과', async () => {
    mockFindFirst.mockResolvedValue(undefined);
    const { checkTrackB } = await import('./check');
    const r = await checkTrackB({
      surveyId: 's1',
      signals: { ipHash: 'iH', fpHash: 'fH', deviceId: 'dev1' },
    });
    expect(r).toEqual({ blocked: false });
  });

  it('매칭 row 있음 → device_already_responded', async () => {
    mockFindFirst.mockResolvedValue({ id: 'existing' });
    const { checkTrackB } = await import('./check');
    const r = await checkTrackB({
      surveyId: 's1',
      signals: { ipHash: 'iH', fpHash: 'fH', deviceId: 'dev1' },
    });
    expect(r).toEqual({ blocked: true, reason: 'device_already_responded' });
  });

  it('모든 신호 null → 통과 (검사할 신호 없음)', async () => {
    mockFindFirst.mockResolvedValue(undefined);
    const { checkTrackB } = await import('./check');
    const r = await checkTrackB({
      surveyId: 's1',
      signals: { ipHash: null, fpHash: null, deviceId: null },
    });
    expect(r).toEqual({ blocked: false });
  });

  it('isTest 완료 응답은 중복 매칭에서 제외한다 (where 절에 is_test=false 조건 포함)', async () => {
    mockFindFirst.mockResolvedValue(undefined);
    const { checkTrackB } = await import('./check');
    await checkTrackB({
      surveyId: 's1',
      signals: { ipHash: 'iH', fpHash: 'fH', deviceId: 'dev1' },
    });

    expect(mockFindFirst).toHaveBeenCalledTimes(1);
    // noUncheckedIndexedAccess 대응 — 직전 toHaveBeenCalledTimes(1) 단언이 존재를 보장한다.
    const { where } = mockFindFirst.mock.calls[0]![0];
    const query = dialect.sqlToQuery(where);
    // notTestResponse(eq(surveyResponses.isTest, false)) 가 where 절에 실제로
    // 포함돼야 한다 — 이 mock 은 where 를 해석하지 않고 무조건 undefined 를
    // 반환하므로, 조건 누락은 결과값 비교만으로는 잡히지 않는다.
    expect(query.sql).toContain('is_test');
    expect(query.params).toContain(false);
  });
});
