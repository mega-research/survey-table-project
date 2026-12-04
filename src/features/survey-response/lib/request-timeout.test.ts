import { afterEach, describe, expect, it, vi } from 'vitest';

import { RequestTimeoutError, withRequestTimeout } from './request-timeout';
import { classifySaveFailure, isConnectionFailure } from './save-retry-schedule';

afterEach(() => vi.useRealTimers());

describe('withRequestTimeout', () => {
  it('제한 시간 안에 끝나면 그 결과를 돌려준다', async () => {
    await expect(withRequestTimeout(async () => 'ok', 1_000)).resolves.toBe('ok');
  });

  it('붙잡힌 요청은 제한 시간에 끊고(signal) 연결 실패로 끝낸다', async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | null = null;
    const pending = withRequestTimeout((signal) => {
      seen = signal;
      return new Promise(() => {});
    }, 10_000);
    const settled = expect(pending).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(10_001);
    await settled;
    expect(seen!.aborted).toBe(true);
  });
});

describe('연결 실패 판정', () => {
  it('서버가 답한 오류(code·status)가 아니면 연결 실패이고, 다시 보낼 대상이다', () => {
    expect(isConnectionFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectionFailure(new RequestTimeoutError())).toBe(true);
    expect(classifySaveFailure(new RequestTimeoutError())).toBe('retry');
    expect(isConnectionFailure({ code: 'INTERNAL_SERVER_ERROR', status: 500 })).toBe(false);
  });
});
