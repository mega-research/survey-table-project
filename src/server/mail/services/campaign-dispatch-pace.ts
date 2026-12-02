import { eq, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { mailCampaigns } from '@/db/schema/mail';
import type { MailDispatchLane } from '@/lib/inngest/client';
import { logger } from '@/lib/logger';

import {
  CAMPAIGN_PROVIDER_SEND_INTERVAL_MS,
  type CampaignSendPace,
} from './campaign-send-rate-limit';

/**
 * 큰 회차끼리 발송 속도 나눠 쓰기 (PRD .scratch/mail-dispatch-fair-share).
 *
 * 큰 회차 발송 작업(`campaign-dispatcher`, 동시 2개)은 묶음을 보내는 동안 자기 회차의
 * `dispatch_heartbeat_at` 을 찍고, 최근 `HEARTBEAT_TTL_SECONDS` 안에 찍힌 회차 수로 초당 8건을 나눈다.
 * 표시는 힌트다 — 틀려도 속도만 잠깐 어긋나고(그 순간의 Resend 429 는 묶음 안에서 기다렸다 다시 보낸다),
 * 중복 발송은 수신자 lease·멱등 키가 막는다.
 *
 * 수신자 lease 를 세지 않는 이유: lease 는 한 통을 보내는 순간에만 잡혀 묶음 사이 공백에 0이 된다.
 * `updated_at` 을 쓰지 않는 이유: webhook 이 끝난 회차의 행도 계속 건드린다.
 */

/**
 * 이 수 이하의 수신자를 큐에 올린 회차는 작은 회차 줄(`campaign-dispatcher-fast`)로 보낸다 — 묶음(50건) 하나 크기.
 * 단건 발송·소규모 단체 발송이 큰 회차가 끝나기를 기다리지 않게 한다. 키우면 그만큼 작은 회차 줄이 오래 막힌다.
 */
export const FAST_LANE_MAX_RECIPIENTS = 50;

export function dispatchLaneFor(queuedCount: number): MailDispatchLane {
  return queuedCount <= FAST_LANE_MAX_RECIPIENTS ? 'fast' : 'bulk';
}

/**
 * 큰 회차 줄의 Inngest 동시 개수(`campaign-dispatcher` 의 concurrency). 회차 수를 이 값으로 자른다 —
 * Inngest 는 **실행 중인 단계**만 자리로 세서, 단계 재시도를 기다리는 회차의 표시가 남은 사이 다른 회차가 들어올 수
 * 있다(표시는 4개, 실제로 보내는 묶음은 2개). 자르지 않으면 실제 처리량이 필요 이상으로 떨어진다(Codex 리뷰).
 */
export const BULK_DISPATCH_CONCURRENCY = 2;

/** 묶음 사이 공백(Inngest 단계 전환)보다 넉넉해야 한다 — 짧으면 상대가 잠깐 혼자라고 보고 속도를 올린다. */
export const HEARTBEAT_TTL_SECONDS = 60;

/** 표시를 다시 찍고 회차 수를 다시 세는 간격. 회차가 붙거나 빠진 뒤 이 시간 안에 속도가 맞춰진다. */
export const PACE_REFRESH_MS = 2_000;

/** 첫 조회가 실패했을 때 가정하는 회차 수 — 혼자라고 보면 상대와 합쳐 한도를 넘으므로 느린 쪽으로 둔다. */
const ASSUMED_ACTIVE_ON_FAILURE = 2;

/**
 * 자기 회차의 표시를 찍고, 지금 발송 중인 큰 회차 수(자기 포함, 1 ~ `BULK_DISPATCH_CONCURRENCY`)를 센다 — 한 문장 한 왕복.
 *
 * CTE 의 UPDATE 결과는 같은 문장의 SELECT 스냅샷에 보이지 않아 자기 회차를 `touched` 로 따로 더한다.
 * 트랜잭션 밖 단독 문장이라 다른 잠금을 쥐지 않는다 — claim·settle 의 짧은 회차 행 잠금 뒤에 잠깐 줄 설 뿐이다.
 */
export async function touchHeartbeatAndCountActive(campaignId: string): Promise<number> {
  const rows = await db.execute<{ active: number }>(sql`
    WITH touched AS (
      UPDATE mail_campaigns SET dispatch_heartbeat_at = now()
      WHERE id = ${campaignId}
      RETURNING id
    )
    SELECT count(*)::int AS active
    FROM mail_campaigns
    WHERE id IN (SELECT id FROM touched)
       OR (
         dispatch_heartbeat_at > now() - make_interval(secs => ${HEARTBEAT_TTL_SECONDS})
         AND id <> ${campaignId}
       )
  `);
  const active = Number(rows[0]?.active ?? 0);
  return Math.min(BULK_DISPATCH_CONCURRENCY, Math.max(1, active));
}

/** 회차 발송이 끝나면 표시를 지운다 — 남은 회차가 TTL 을 기다리지 않고 곧바로 제 속도로 돌아간다. */
export async function clearDispatchHeartbeat(campaignId: string): Promise<void> {
  await db
    .update(mailCampaigns)
    .set({ dispatchHeartbeatAt: null })
    .where(eq(mailCampaigns.id, campaignId));
}

export interface SharedBulkPaceDeps {
  touch: (campaignId: string) => Promise<number>;
  now: () => number;
}

const defaultDeps: SharedBulkPaceDeps = {
  touch: touchHeartbeatAndCountActive,
  now: Date.now,
};

/**
 * 큰 회차 하나의 묶음이 쓰는 속도. 레이트리미터가 차례마다 `refresh` 를 부르면 `PACE_REFRESH_MS` 에
 * 한 번만 실제로 표시를 찍고 센다. 조회가 실패하면 직전 값을 유지하고, 첫 조회부터 실패하면 2로 본다.
 */
export function createSharedBulkPace(
  campaignId: string,
  deps: SharedBulkPaceDeps = defaultDeps,
): CampaignSendPace & { activeCount: () => number } {
  let activeCount: number | null = null;
  let lastRefreshAt = Number.NEGATIVE_INFINITY;

  const current = () => activeCount ?? ASSUMED_ACTIVE_ON_FAILURE;

  return {
    async refresh() {
      const now = deps.now();
      if (now - lastRefreshAt < PACE_REFRESH_MS) return;
      lastRefreshAt = now;
      try {
        const next = await deps.touch(campaignId);
        if (next !== activeCount && (activeCount !== null || next > 1)) {
          logger.info(
            {
              campaignId,
              activeCount: next,
              intervalMs: CAMPAIGN_PROVIDER_SEND_INTERVAL_MS * next,
            },
            '[mail-dispatch] 발송 속도 조정',
          );
        }
        activeCount = next;
      } catch (err) {
        logger.warn(
          { err, campaignId, activeCount: current() },
          '[mail-dispatch] 발송 중 회차 수 조회 실패 — 직전 값 유지',
        );
        activeCount = current();
      }
    },
    intervalMs: () => CAMPAIGN_PROVIDER_SEND_INTERVAL_MS * current(),
    activeCount: current,
  };
}
