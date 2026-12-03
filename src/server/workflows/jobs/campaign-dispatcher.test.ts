import { describe, expect, it, vi } from 'vitest';

import type { DispatchCleanupScope } from '@/server/mail/services/campaign-dispatch';

import {
  campaignDispatcher,
  campaignDispatcherFast,
  cleanupAfterDispatchRetryExhaustion,
  cleanupScopeOf,
  DISPATCH_LANES,
  finishCampaignDispatch,
  runCampaignChunks,
} from './campaign-dispatcher';

describe('campaign dispatcher chunk loop', () => {
  it('cancelled chunk 이후 예약된 chunk를 실행하지 않는다', async () => {
    const runChunk = vi
      .fn()
      .mockResolvedValueOnce({ sent: 1, failed: 0 })
      .mockResolvedValueOnce({ sent: 0, failed: 0, cancelled: true })
      .mockResolvedValueOnce({ sent: 1, failed: 0 });

    const result = await runCampaignChunks(
      ['r1', 'r2', 'r3'],
      1,
      runChunk,
    );

    expect(runChunk).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ sent: 1, failed: 0, cancelled: true });
  });

  it('최종 retry 소진 시 reconcile을 먼저 예약하고 23시간 안전창 뒤 durable cleanup한다', async () => {
    const order: string[] = [];
    const sendEvent = vi.fn(async () => {
      order.push('reconcile');
      return undefined;
    });
    const sleep = vi.fn(async () => {
      order.push('sleep');
      return undefined;
    });
    const sleepUntil = vi.fn(async () => undefined);
    const run = async <T>(_id: string, callback: () => Promise<T>): Promise<T> => callback();
    const terminalize = vi
      .fn()
      .mockResolvedValueOnce({ terminalized: 1, busyUntil: '2026-07-23T00:00:30.000Z' })
      .mockResolvedValueOnce({ terminalized: 0, busyUntil: '2026-07-23T00:00:31.000Z' })
      .mockResolvedValueOnce({ terminalized: 1, busyUntil: null });

    await expect(cleanupAfterDispatchRetryExhaustion(
      'campaign-1',
      'survey-1',
      { sendEvent, sleep, sleepUntil, run },
      terminalize,
    )).resolves.toEqual({ terminalized: 1, busyUntil: null });

    expect(sendEvent).toHaveBeenCalledWith('emit-dispatched-after-failure', {
      name: 'mail/campaign.dispatched',
      data: { campaignId: 'campaign-1', surveyId: 'survey-1' },
    });
    expect(order.slice(0, 2)).toEqual(['reconcile', 'sleep']);
    expect(sleep).toHaveBeenCalledWith('wait-resend-idempotency-window', '23h');
    expect(sleepUntil).toHaveBeenCalledWith(
      'wait-active-delivery-lease-1',
      new Date('2026-07-23T00:00:31.000Z'),
    );
    expect(sleepUntil).toHaveBeenCalledWith(
      'wait-active-delivery-lease-2',
      new Date('2026-07-23T00:00:32.000Z'),
    );
    expect(terminalize).toHaveBeenCalledTimes(3);
  });

  it('inactive retry가 cancelled 성공으로 끝나도 23시간 뒤 ambiguous row를 cleanup한다', async () => {
    const order: string[] = [];
    const step = {
      sendEvent: vi.fn(async () => {
        order.push('reconcile');
        return undefined;
      }),
      sleep: vi.fn(async () => {
        order.push('sleep');
        return undefined;
      }),
      sleepUntil: vi.fn(async () => undefined),
      run: async <T>(_id: string, callback: () => Promise<T>): Promise<T> => callback(),
    };
    const terminalize = vi.fn(async () => {
      order.push('terminalize');
      return { terminalized: 1, busyUntil: null };
    });

    await expect(finishCampaignDispatch(
      'campaign-1',
      'survey-1',
      true,
      step,
      terminalize,
    )).resolves.toEqual({ terminalized: 1, busyUntil: null });

    expect(order).toEqual(['reconcile', 'sleep', 'terminalize']);
  });

  // 23시간 뒤의 정리는 그 실행을 일으킨 이벤트 시각까지 들어온 수신자만 맡는다 — 그 사이 같은 대체 회차에 붙은
  // 수신자를 새 실행이 보내기도 전에 실패로 끝내지 않게(2026-12-03 아키텍처 리뷰 D5 Codex). 행 단위 동작은
  // tests/integration/mail-provider-auth-error.realdb.test.ts 가 본다.
  it('정리는 이벤트 시각으로 정한 범위를 lease 대기 뒤의 재호출까지 그대로 넘긴다', async () => {
    const step = {
      sendEvent: vi.fn(async () => undefined),
      sleep: vi.fn(async () => undefined),
      sleepUntil: vi.fn(async () => undefined),
      run: async <T>(_id: string, callback: () => Promise<T>): Promise<T> => callback(),
    };
    const terminalize = vi
      .fn()
      .mockResolvedValueOnce({ terminalized: 0, busyUntil: '2026-07-23T00:00:30.000Z' })
      .mockResolvedValueOnce({ terminalized: 1, busyUntil: null });
    const scope = cleanupScopeOf(Date.parse('2026-07-22T00:00:00.000Z'));

    await finishCampaignDispatch('campaign-1', 'survey-1', true, step, terminalize, scope);

    expect(scope).toEqual({ createdBefore: new Date('2026-07-22T00:00:00.000Z') });
    // 정리가 처음 돈 시각을 고정해 재호출에도 같은 값을 넘긴다 — 그 뒤에 시도된 발송 중 행은 다른 실행의 것이다.
    const [[, first], [, second]] = terminalize.mock.calls as [[string, DispatchCleanupScope], [string, DispatchCleanupScope]];
    expect(first).toMatchObject(scope);
    expect(first.attemptedBefore).toBeInstanceOf(Date);
    expect(second).toEqual(first);
  });

  it('이벤트 시각이 없으면 종전처럼 회차 전부를 정리한다', () => {
    expect(cleanupScopeOf(undefined)).toEqual({});
  });
});

describe('발송 줄 설정', () => {
  // 필터·동시 개수·id 는 배포 뒤 Inngest Resync 로 대시보드에 올라간다 — 바꾸면 이 표부터 고치고 Resync 를 잊지 않는다.
  it('큰 회차 줄은 기존 함수 id 로 동시 2개, 작은 회차 줄은 새 함수로 동시 1개다', () => {
    expect(DISPATCH_LANES).toEqual({
      bulk: { id: 'campaign-dispatcher', if: "event.data.lane != 'fast'", concurrency: 2 },
      fast: { id: 'campaign-dispatcher-fast', if: "event.data.lane == 'fast'", concurrency: 1 },
    });
  });

  it('같은 회차는 줄마다 한 번에 하나만 돈다 — 대체 회차 이벤트가 겹쳐도 초당 8건을 두 번 쓰지 않는다', () => {
    for (const fn of [campaignDispatcher, campaignDispatcherFast]) {
      expect(fn.opts.concurrency).toContainEqual({ key: 'event.data.campaignId', limit: 1 });
    }
    expect(campaignDispatcher.opts.concurrency).toContainEqual({ limit: 2 });
    expect(campaignDispatcherFast.opts.concurrency).toContainEqual({ limit: 1 });
  });

  it('마지막 묶음에만 finalChunk 를 붙인다', async () => {
    const runChunk = vi.fn().mockResolvedValue({ sent: 1, failed: 0 });
    await runCampaignChunks(['r1', 'r2', 'r3', 'r4', 'r5'], 2, runChunk);
    expect(runChunk.mock.calls.map(([, index, finalChunk]) => [index, finalChunk])).toEqual([
      [0, false],
      [1, false],
      [2, true],
    ]);
  });
});
