import { describe, expect, it } from 'vitest';

import {
  CAMPAIGN_PROVIDER_SEND_INTERVAL_MS,
  createCampaignProviderRateLimiter,
  FAST_LANE_SEND_INTERVAL_MS,
  fixedCampaignSendPace,
} from './campaign-send-rate-limit';

describe('campaign provider rate limiter', () => {
  it('동시 요청도 직렬화해 각 provider call 사이를 최소 125ms로 유지한다', async () => {
    let now = 0;
    const sendTimes: number[] = [];
    const limiter = createCampaignProviderRateLimiter({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });

    await Promise.all([1, 2, 3].map(async () => {
      await limiter.waitForTurn();
      sendTimes.push(now);
    }));

    expect(CAMPAIGN_PROVIDER_SEND_INTERVAL_MS).toBe(125);
    expect(sendTimes).toEqual([125, 250, 375]);
  });

  it('속도(pace)가 정한 간격을 쓰고, 간격이 바뀌면 다음 차례부터 새 간격으로 벌린다', async () => {
    let now = 0;
    let interval = 125;
    let refreshes = 0;
    const sendTimes: number[] = [];
    const limiter = createCampaignProviderRateLimiter(
      {
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
      {
        refresh: async () => {
          refreshes += 1;
        },
        intervalMs: () => interval,
      },
    );

    await limiter.waitForTurn();
    sendTimes.push(now);
    // 큰 회차가 하나 더 붙었다 — 이미 정한 다음 시각(250)은 그대로, 그 뒤부터 250ms 간격.
    interval = 250;
    for (let i = 0; i < 2; i += 1) {
      await limiter.waitForTurn();
      sendTimes.push(now);
    }

    expect(sendTimes).toEqual([125, 250, 500]);
    expect(refreshes).toBe(3);
  });

  it('작은 회차 줄의 고정 속도는 초당 1건이다', () => {
    expect(FAST_LANE_SEND_INTERVAL_MS).toBe(1_000);
    expect(fixedCampaignSendPace(FAST_LANE_SEND_INTERVAL_MS).intervalMs()).toBe(1_000);
  });
});
