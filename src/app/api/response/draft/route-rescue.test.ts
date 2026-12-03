import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 이탈 beacon 의 실패 보관함 연결(응답 유실 방지 2단계 티켓 12). 보관 판정·쓰기는 services/response-rescue.test.ts.
const { saveMock, rescueMock } = vi.hoisted(() => ({ saveMock: vi.fn(), rescueMock: vi.fn() }));

vi.mock('@/server/survey-response/services/response-draft', () => ({
  saveDraftResponseIfActive: saveMock,
}));
vi.mock('@/server/survey-response/services/response-rescue', () => ({ rescueIfNeeded: rescueMock }));
vi.mock('@/lib/rate-limit/rate-limiter', () => ({
  isRateLimitedIpGuardTier: vi.fn().mockResolvedValue(false),
  isRateLimitedFineTier: vi.fn().mockResolvedValue(false),
}));

import { POST } from '@/app/api/response/draft/route';

const RESPONSE_ID = '11111111-2222-4333-8444-555555555555';
const SURVEY_ID = '22222222-3333-4444-8555-666666666666';
const CONTEXT = { surveyId: SURVEY_ID, sessionId: 'sess', versionId: null, inviteToken: 'inv' };

function beacon(body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://example.com/api/response/draft', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7' },
    body: JSON.stringify({ responseId: RESPONSE_ID, answers: { q1: 'a' }, ...body }),
  });
}

describe('POST /api/response/draft — 실패 보관함', () => {
  beforeEach(() => {
    saveMock.mockReset();
    rescueMock.mockReset().mockResolvedValue(undefined);
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('행 없음 skip 은 NOT_FOUND 로 보관하고 응답은 지금처럼 200 skipped', async () => {
    saveMock.mockResolvedValue({ saved: false, skipped: 'not_found' });
    const res = await POST(beacon({ seq: 3, rescueContext: CONTEXT }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: 'not_found' });
    expect(rescueMock).toHaveBeenCalledTimes(1);
    const [req, opts] = rescueMock.mock.calls[0]!;
    expect(req).toMatchObject({ kind: 'draft', seq: 3, context: CONTEXT, responseId: RESPONSE_ID });
    expect(req.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(req.input).not.toHaveProperty('rescueContext');
    expect(opts).toEqual({ testSession: false });
  });

  it('삭제 skip 은 CONFLICT 로 보관한다', async () => {
    saveMock.mockResolvedValue({ saved: false, skipped: 'deleted' });
    await POST(beacon({ rescueContext: CONTEXT }));
    expect(rescueMock.mock.calls[0]?.[0].error).toMatchObject({ code: 'CONFLICT' });
  });

  it('종결·stale·테스트 버전 정리 skip 은 보관하지 않는다', async () => {
    for (const skipped of ['concluded', 'stale', 'test_version_republished']) {
      saveMock.mockResolvedValue({ saved: false, skipped });
      await POST(beacon({ rescueContext: CONTEXT }));
    }
    expect(rescueMock).not.toHaveBeenCalled();
  });

  it('예기치 못한 실패는 보관한 뒤 500', async () => {
    const boom = new Error('db down');
    saveMock.mockRejectedValue(boom);
    const res = await POST(beacon({ rescueContext: CONTEXT }));
    expect(res.status).toBe(500);
    expect(rescueMock.mock.calls[0]?.[0].error).toBe(boom);
  });

  it('저장 서비스에는 복구 재료가 가지 않는다', async () => {
    saveMock.mockResolvedValue({ saved: true });
    await POST(beacon({ rescueContext: CONTEXT }));
    expect(saveMock.mock.calls[0]?.[0]).not.toHaveProperty('rescueContext');
  });

  it('테스트 대상자 시도·테스트 링크면 testSession', async () => {
    saveMock.mockResolvedValue({ saved: false, skipped: 'not_found' });
    await POST(beacon({ attemptId: '44444444-5555-4666-8777-888888888888' }));
    await POST(beacon({ rescueContext: { ...CONTEXT, testToken: 'tt' } }));
    expect(rescueMock.mock.calls.map(([, opts]) => opts)).toEqual([
      { testSession: true },
      { testSession: true },
    ]);
  });
});
