import { eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { mailCampaigns, surveys } from '@/db/schema';
import {
  BULK_DISPATCH_CONCURRENCY,
  clearDispatchHeartbeat,
  HEARTBEAT_TTL_SECONDS,
  touchHeartbeatAndCountActive,
} from '@/server/mail/services/campaign-dispatch-pace';

/**
 * 큰 회차끼리 발송 속도 나눠 쓰기의 「지금 발송 중인 큰 회차 수」(PRD .scratch/mail-dispatch-fair-share).
 * CTE 의 UPDATE 결과가 같은 문장의 SELECT 에 보이지 않는 성질에 기대므로 실 DB 로만 확인된다.
 */

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

run('발송 중 표시(dispatch_heartbeat_at)', () => {
  const surveyId = randomUUID();
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    await db.insert(surveys).values({ id: surveyId, title: '발송 속도 나눠 쓰기 실DB 테스트' });
    await db.insert(mailCampaigns).values(
      [a, b, c].map((id, i) => ({
        id,
        surveyId,
        runNumber: i + 1,
        title: `회차 ${i + 1}`,
        subjectSnapshot: '제목',
        bodyHtmlSnapshot: '<p>본문</p>',
        fromLocalSnapshot: 'survey',
        fromNameSnapshot: '조사',
        status: 'sending' as const,
      })),
    );
  });

  beforeEach(async () => {
    // 다른 스위트가 남긴 표시가 숫자를 흔들지 않게 — 이 DB 는 테스트 전용이다.
    await db.update(mailCampaigns).set({ dispatchHeartbeatAt: null });
  });

  afterAll(async () => {
    await db.delete(mailCampaigns).where(inArray(mailCampaigns.id, [a, b, c]));
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  async function heartbeatOf(id: string) {
    const [row] = await db
      .select({ at: mailCampaigns.dispatchHeartbeatAt })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, id));
    return row?.at ?? null;
  }

  it('혼자면 1이고 자기 회차에 표시를 찍는다 — 같은 문장의 UPDATE 를 놓치지 않는다', async () => {
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(1);
    expect(await heartbeatOf(a)).toBeInstanceOf(Date);
    // 두 번째 찍기도 자기를 두 번 세지 않는다.
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(1);
  });

  it('다른 큰 회차가 최근에 찍었으면 둘로 센다', async () => {
    await touchHeartbeatAndCountActive(b);
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(2);
    await expect(touchHeartbeatAndCountActive(b)).resolves.toBe(2);
  });

  it('표시가 셋이어도 큰 회차 줄의 동시 개수(2)로 자른다 — 단계 재시도를 기다리는 회차의 표시가 남아도 처리량이 떨어지지 않게', async () => {
    await touchHeartbeatAndCountActive(b);
    await touchHeartbeatAndCountActive(c);
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(BULK_DISPATCH_CONCURRENCY);
  });

  it(`${HEARTBEAT_TTL_SECONDS}초가 지난 표시는 세지 않는다`, async () => {
    await db
      .update(mailCampaigns)
      .set({ dispatchHeartbeatAt: sql`now() - make_interval(secs => ${HEARTBEAT_TTL_SECONDS + 1})` })
      .where(eq(mailCampaigns.id, b));
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(1);
  });

  it('끝난 회차의 표시를 지우면 남은 회차가 곧바로 혼자로 센다', async () => {
    await touchHeartbeatAndCountActive(b);
    await clearDispatchHeartbeat(b);
    expect(await heartbeatOf(b)).toBeNull();
    await expect(touchHeartbeatAndCountActive(a)).resolves.toBe(1);
  });

  it('없는 회차 id 로 불러도 최소 1이다', async () => {
    await expect(touchHeartbeatAndCountActive(randomUUID())).resolves.toBe(1);
  });
});
