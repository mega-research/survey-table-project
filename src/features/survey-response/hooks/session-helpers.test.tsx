import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendDraftBeacon } from './session-helpers';

// 이탈 beacon 의 복구 재료(응답 유실 방지 2단계) — 복구 재료 때문에 beacon 예산(64KiB)을 넘으면 빼고 보낸다.
describe('sendDraftBeacon — 복구 재료와 beacon 예산', () => {
  let sendBeacon: ReturnType<typeof vi.fn>;
  const CONTEXT = { surveyId: 's-1', sessionId: 'sess', versionId: null, inviteToken: 'tok' };

  beforeEach(() => {
    sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })));
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'sendBeacon');
    vi.unstubAllGlobals();
  });

  async function sentBody(): Promise<Record<string, unknown>> {
    const blob = sendBeacon.mock.calls[0]?.[1] as Blob;
    return JSON.parse(await blob.text()) as Record<string, unknown>;
  }

  it('예산 안이면 복구 재료를 함께 싣는다', async () => {
    const attempt = sendDraftBeacon('r1', { q1: 'a' }, 3, null, CONTEXT);
    expect(attempt.queued).toBe(true);
    expect((await sentBody())['rescueContext']).toEqual(CONTEXT);
  });

  it('복구 재료 때문에 예산을 넘으면 빼고 beacon 으로 보낸다(탭 종료에도 살아남게)', async () => {
    // 답만으로는 예산 바로 아래 — 복구 재료를 더하면 넘는다.
    const filler = 'x'.repeat(64 * 1024 - 120);
    const attempt = sendDraftBeacon('r1', { q1: filler }, 3, null, {
      ...CONTEXT,
      inviteToken: 'y'.repeat(400),
    });
    expect(attempt.queued).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    const body = await sentBody();
    expect(body).not.toHaveProperty('rescueContext');
    expect(body['answers']).toEqual({ q1: filler });
  });
});
