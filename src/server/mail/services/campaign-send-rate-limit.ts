/** 큰 회차 전체의 발송 간격 — 초당 8건(Resend 팀 한도 초당 10건, 11/30 확인). 큰 회차가 여럿이면 이 값에 회차 수를 곱한다. */
export const CAMPAIGN_PROVIDER_SEND_INTERVAL_MS = 125;

/**
 * 작은 회차 줄(`campaign-dispatcher-fast`)의 발송 간격 — 초당 1건.
 * 큰 회차 8 + 작은 회차 1 = 9건이고, 남는 1건은 테스트 발송·회신 전달 몫이다(같은 Resend 키).
 */
export const FAST_LANE_SEND_INTERVAL_MS = 1_000;

export interface CampaignSendClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const systemClock: CampaignSendClock = {
  now: Date.now,
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/**
 * 발송 간격을 정하는 쪽. 레이트리미터가 차례마다 `refresh` 를 부르고 `intervalMs` 를 읽는다.
 * `refresh` 는 스스로 빈도를 조절하고 오류를 삼켜야 한다 — 레이트리미터는 이 값만 믿고 기다린다.
 */
export interface CampaignSendPace {
  refresh: () => Promise<void>;
  intervalMs: () => number;
}

export function fixedCampaignSendPace(intervalMs: number): CampaignSendPace {
  return { refresh: async () => {}, intervalMs: () => intervalMs };
}

/**
 * 호출이 겹쳐도 provider send 시작을 직렬화하고 차례 사이를 `pace.intervalMs()` 이상 벌린다.
 * dispatchCampaignChunk가 청크마다 limiter를 만들며 첫 호출도 안전 간격 뒤 시작한다.
 *
 * 간격이 바뀌면(큰 회차가 하나 더 붙거나 빠지면) **다음 차례부터** 새 간격이다 — 이미 정한 다음 시각은
 * 그대로 두고, 그 차례가 끝난 뒤 다음 시각을 새 간격으로 정한다.
 */
export function createCampaignProviderRateLimiter(
  clock: CampaignSendClock = systemClock,
  pace: CampaignSendPace = fixedCampaignSendPace(CAMPAIGN_PROVIDER_SEND_INTERVAL_MS),
): { waitForTurn: () => Promise<void> } {
  let nextSendAt = clock.now() + pace.intervalMs();
  let tail = Promise.resolve();

  return {
    waitForTurn() {
      const turn = tail.then(async () => {
        await pace.refresh();
        const waitMs = Math.max(0, nextSendAt - clock.now());
        if (waitMs > 0) await clock.sleep(waitMs);
        nextSendAt = clock.now() + pace.intervalMs();
      });
      tail = turn.catch(() => undefined);
      return turn;
    },
  };
}
