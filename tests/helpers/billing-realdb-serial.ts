import postgres from 'postgres';
import { afterAll, beforeAll } from 'vitest';

/**
 * 메일 비용 팀별 정산 실DB 파일들을 차례대로 돌린다 — 파일 하나가 끝날 때까지 다른 파일은 기다린다.
 *
 * 정산이 쓰는 팀(역할 v2 `teams`)과 요금제 시계열(`mail_billing_periods`)·정산 확정 줄은 설문에 딸리지 않은
 * 전역 목록이라, 병렬로 도는 두 파일이 서로의 것을 본다(2026-11-27 병렬 구현 중 실측): 몫을 정하지 않은 주기의
 * 균등 분할에 남의 팀이 들고, 정산 확정 줄이 그때의 활성 팀 전부를 RESTRICT 로 잡아 다른 파일의 팀 삭제가 막히며,
 * 요금제 등록·삭제가 남의 확정 주기에 걸려 거부된다. 운영에서는 팀을 지우지 않으므로 고칠 것은 테스트 쪽이다.
 *
 * 이 잠금은 정산 파일끼리만 줄을 세운다 — 정산 밖의 실DB 파일도 `teams` 에 팀을 만들고 지운다. 그래서 정산 파일은
 * 팀 목록이 비어 있다고 가정하지 않고 내 팀 id 로만 단언하며(`billing-realdb-teams`), 확정 줄은 필요한 동안만 둔다.
 *
 * 잠금은 세션 advisory 잠금이고 전용 연결(풀 밖) 하나가 쥔다 — 앱 풀의 연결로 쥐면 그 연결이 다른
 * 쿼리에 다시 쓰여 풀어 줄 수 없다. 잠금 대기는 테스트 안의 경합 측정(`lock-waiters` 의 pid 사슬)에
 * 걸리지 않는다 — 이 연결은 행·표 잠금을 쥐지 않는다.
 *
 * 쓰는 법: 파일의 실DB `describe` 안 **맨 앞**에서 한 번 부른다. 앞에 등록한 afterAll 이 가장 늦게 돈다.
 */
const LOCK_KEY = 'mail-team-billing-realdb';
/** 앞 파일이 끝나기를 기다리는 시간 — 여섯 파일이 한 줄로 서도 넉넉하게. */
const WAIT_TIMEOUT_MS = 10 * 60 * 1000;

export function serializeBillingRealdbFiles(): void {
  let conn: ReturnType<typeof postgres> | null = null;

  beforeAll(async () => {
    conn = postgres(process.env['DATABASE_URL'] ?? '', { max: 1, prepare: false, onnotice: () => {} });
    await conn`SELECT pg_advisory_lock(hashtext(${LOCK_KEY}))`;
  }, WAIT_TIMEOUT_MS);

  afterAll(async () => {
    if (!conn) return;
    try {
      await conn`SELECT pg_advisory_unlock(hashtext(${LOCK_KEY}))`;
    } finally {
      await conn.end({ timeout: 5 });
    }
  });
}
