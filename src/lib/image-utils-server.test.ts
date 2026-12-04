import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * copyR2Objects — 설문 저장·메일·조사표가 tmp 를 영구 prefix 로 옮길 때 지나는 묶음 복사.
 * 순차였을 때는 파일 수만큼 왕복이 쌓였다. 몇 개씩 겹쳐 보내되 결과 모양(입력 순서·성공/실패
 * 분리)은 그대로여야 호출자(promote 의 재시도·복구 분기)가 바뀌지 않는다.
 */

type Pending = { key: string; resolve: () => void; reject: (e: Error) => void };
const pending: Pending[] = [];
let inFlight = 0;
let maxInFlight = 0;

vi.mock('@/lib/r2-client', () => ({
  r2Client: {
    send: (cmd: { input: { Key: string } }) =>
      new Promise<void>((resolve, reject) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const done = () => {
          inFlight -= 1;
        };
        pending.push({
          key: cmd.input.Key,
          resolve: () => {
            done();
            resolve();
          },
          reject: (e) => {
            done();
            reject(e);
          },
        });
      }),
  },
}));

vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));

import { copyR2Objects, R2_COPY_CONCURRENCY } from './image-utils-server';

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 대기 중인 요청을 하나씩 끝까지 풀어 준다 — failKeys 에 든 dst 는 실패시킨다. */
async function drain(failKeys: Set<string> = new Set()) {
  for (;;) {
    await flush();
    const p = pending.shift();
    if (!p) return;
    if (failKeys.has(p.key)) p.reject(new Error('copy failed'));
    else p.resolve();
  }
}

function pairs(n: number) {
  return Array.from({ length: n }, (_, i) => ({ srcKey: `tmp/survey/${i}`, dstKey: `survey/${i}` }));
}

beforeEach(() => {
  process.env['CLOUDFLARE_R2_BUCKET'] = 'bucket';
  pending.length = 0;
  inFlight = 0;
  maxInFlight = 0;
});

describe('copyR2Objects', () => {
  it('여러 개를 겹쳐 보내되 상한을 넘지 않는다', async () => {
    const run = copyR2Objects(pairs(R2_COPY_CONCURRENCY * 2 + 1));
    await flush();
    // 첫 응답이 오기 전에 상한만큼 이미 나가 있다 — 순차였다면 1 이다.
    expect(inFlight).toBe(R2_COPY_CONCURRENCY);
    await drain();
    await run;
    expect(maxInFlight).toBe(R2_COPY_CONCURRENCY);
  });

  it('결과는 입력 순서를 지키고, 실패한 src 만 failed 로 나눈다', async () => {
    const input = pairs(9);
    const run = copyR2Objects(input);
    await drain(new Set(['survey/2', 'survey/7']));
    const { movedKeys, failed } = await run;

    expect(failed).toEqual(['tmp/survey/2', 'tmp/survey/7']);
    expect(movedKeys).toEqual(input.filter((_, i) => i !== 2 && i !== 7));
  });

  it('빈 목록이면 요청을 보내지 않는다', async () => {
    await expect(copyR2Objects([])).resolves.toEqual({ movedKeys: [], failed: [] });
    expect(maxInFlight).toBe(0);
  });
});

describe('copyR2Objects — 응답이 뒤섞여 와도', () => {
  it('늦게 시작한 것이 먼저 끝나도 결과는 입력 순서이고, 각 쌍은 한 번만 보낸다', async () => {
    const input = pairs(R2_COPY_CONCURRENCY + 4);
    const sent: string[] = [];
    const run = copyR2Objects(input);
    for (;;) {
      await flush();
      if (pending.length === 0) break;
      // 지금 나가 있는 것 중 가장 늦게 보낸 것부터 끝낸다 — 시작 순서의 역순.
      const p = pending.pop()!;
      sent.push(p.key);
      if (p.key === 'survey/1' || p.key === 'survey/8') p.reject(new Error('copy failed'));
      else p.resolve();
    }
    const { movedKeys, failed } = await run;

    expect([...sent].sort()).toEqual(input.map((p) => p.dstKey).sort());
    expect(failed).toEqual(['tmp/survey/1', 'tmp/survey/8']);
    expect(movedKeys).toEqual(input.filter((_, i) => i !== 1 && i !== 8));
    expect(maxInFlight).toBeLessThanOrEqual(R2_COPY_CONCURRENCY);
  });
});
