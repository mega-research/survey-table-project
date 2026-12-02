import { describe, expect, it, vi } from 'vitest';

import {
  createSharedBulkPace,
  dispatchLaneFor,
  FAST_LANE_MAX_RECIPIENTS,
  PACE_REFRESH_MS,
} from './campaign-dispatch-pace';

function fakeClock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('dispatchLaneFor', () => {
  it('수신자 50명 이하는 작은 회차 줄, 51명부터는 큰 회차 줄이다', () => {
    expect(FAST_LANE_MAX_RECIPIENTS).toBe(50);
    expect(dispatchLaneFor(1)).toBe('fast');
    expect(dispatchLaneFor(50)).toBe('fast');
    expect(dispatchLaneFor(51)).toBe('bulk');
    expect(dispatchLaneFor(40_000)).toBe('bulk');
  });
});

describe('createSharedBulkPace', () => {
  it('지금 도는 큰 회차 수로 초당 8건을 나눈다 — 혼자면 125ms, 둘이면 250ms', async () => {
    const clock = fakeClock();
    const touch = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const pace = createSharedBulkPace('c1', { touch, now: clock.now });

    await pace.refresh();
    expect(pace.intervalMs()).toBe(125);

    clock.advance(PACE_REFRESH_MS);
    await pace.refresh();
    expect(pace.intervalMs()).toBe(250);
    expect(touch).toHaveBeenCalledWith('c1');
  });

  it('2초 안의 refresh 는 표시를 다시 찍지 않는다', async () => {
    const clock = fakeClock();
    const touch = vi.fn().mockResolvedValue(1);
    const pace = createSharedBulkPace('c1', { touch, now: clock.now });

    await pace.refresh();
    clock.advance(PACE_REFRESH_MS - 1);
    await pace.refresh();
    expect(touch).toHaveBeenCalledTimes(1);

    clock.advance(1);
    await pace.refresh();
    expect(touch).toHaveBeenCalledTimes(2);
  });

  it('조회가 실패하면 직전 회차 수를 유지한다', async () => {
    const clock = fakeClock();
    const touch = vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('db down'));
    const pace = createSharedBulkPace('c1', { touch, now: clock.now });

    await pace.refresh();
    clock.advance(PACE_REFRESH_MS);
    await pace.refresh();
    expect(pace.intervalMs()).toBe(125);
  });

  it('첫 조회부터 실패하면 혼자라고 보지 않고 둘로 본다 — 느린 쪽으로', async () => {
    const touch = vi.fn().mockRejectedValue(new Error('db down'));
    const pace = createSharedBulkPace('c1', { touch, now: () => 0 });

    expect(pace.intervalMs()).toBe(250);
    await pace.refresh();
    expect(pace.intervalMs()).toBe(250);
  });
});
