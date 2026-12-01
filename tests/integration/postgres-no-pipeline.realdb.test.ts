/**
 * postgres-js 가 쿼리를 이어 보내지 않는다 — `patches/postgres@3.4.9.patch` 의 계약 (2026-12-01 운영 장애).
 *
 * postgres-js 는 연결이 모자라면 이미 쿼리가 돌고 있는 연결에 다음 쿼리를 덧붙여 보낸다(파이프라이닝).
 * Supabase 트랜잭션 풀러(Supavisor)는 앞 쿼리가 끝나는 순간 서버 연결을 다른 클라이언트에 넘길 수 있어,
 * 덧붙인 쿼리의 앞부분만 받은 서버 연결이 나머지를 기다리며 멈췄다(active·ClientRead → statement timeout).
 * 패치는 바쁜 연결에 덧붙이지 않고 줄을 세우며, 연결이 비면 한 번에 하나씩만 꺼낸다.
 *
 * 옵션 `max_pipeline: 0` 으로 끄면 안 된다 — 그 값이면 `sql.begin` 이 연결을 붙잡지 못해(onexecute 가 불리지
 * 않는다) 트랜잭션 안 쿼리가 흩어진다(UNSAFE_TRANSACTION). 같은 날 그렇게 올렸다가 3분간 응답 저장이 500 이었다.
 * 그래서 이 파일은 「이어 보내지 않는다」와 「트랜잭션이 깨지지 않는다」를 함께 본다.
 *
 * 로컬 DB 는 풀러가 아니라 멈춤 자체는 재현되지 않는다 — 대신 보낸 순서를 debug 훅으로 본다.
 */
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { createPostgresOptions } from '@/db/postgres-options';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

describe.skipIf(!isLocalDb)('postgres-js 연결 배정 (패치)', () => {
  it('연결이 모두 바쁘면 다음 쿼리를 덧붙여 보내지 않고 앞 쿼리가 끝난 뒤에 보낸다', async () => {
    // 보낸 시각을 debug 훅으로 잰다 — 완료 콜백(.then)은 다음 쿼리를 보낸 뒤에야 돌아 순서로는 못 가른다.
    const sentAt: Record<string, number> = {};
    const sql = postgres(dbUrl, {
      ...createPostgresOptions('production'),
      max: 1,
      debug: (_connection, query) => {
        // 연결 준비 쿼리(타입 조회·select 1)는 세지 않는다
        const key = query.includes('pg_sleep')
          ? 'A'
          : query.includes('2 as b')
            ? 'B'
            : query.includes('as c')
              ? 'C'
              : null;
        if (key) sentAt[key] ??= performance.now();
      },
    });
    try {
      await sql`select 1`; // 연결을 먼저 연다 — 아래 셋이 같은 연결 하나를 두고 다툰다
      await Promise.all([sql`select pg_sleep(0.3)`, sql`select 2 as b`, sql`select ${3}::int as c`]);
    } finally {
      await sql.end({ timeout: 1 });
    }
    // 이어 보내면 B·C 는 A 를 보낸 직후(수 ms) 나간다. 패치가 있으면 A 의 0.3초가 끝난 뒤다.
    expect(sentAt['B']! - sentAt['A']!).toBeGreaterThan(250);
    expect(sentAt['C']! - sentAt['A']!).toBeGreaterThan(250);
  });

  it('동시에 몰려도 트랜잭션은 연결 하나를 붙잡고 끝까지 간다', async () => {
    const sql = postgres(dbUrl, { ...createPostgresOptions('production'), max: 2 });
    try {
      const work = Array.from({ length: 12 }, (_, i) =>
        i % 3 === 0
          ? sql.begin(async (tx) => {
              const [first] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
              await tx`select pg_sleep(0.02)`;
              const [second] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
              return first?.pid === second?.pid ? 'tx-ok' : 'tx-split';
            })
          : sql<{ n: number }[]>`select ${i}::int as n`.then(([row]) => (row?.n === i ? 'ok' : 'bad')),
      );
      const results = await Promise.all(work);
      expect(results.filter((r) => r === 'tx-ok')).toHaveLength(4);
      expect(results.filter((r) => r === 'ok')).toHaveLength(8);
    } finally {
      await sql.end({ timeout: 1 });
    }
  });
});
