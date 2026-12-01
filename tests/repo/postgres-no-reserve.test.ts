import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * postgres-js 의 `sql.reserve()` 를 쓰지 않는다 (2026-12-01 운영 장애 · Codex 리뷰).
 *
 * `patches/postgres@3.4.9.patch` 는 공용 풀이 바쁜 연결에 쿼리를 덧붙이지 않게 막지만, `reserve()` 로 잡은 연결의
 * 자동 커밋 쿼리는 여전히 이어 보낸다. 트랜잭션 풀러(Supavisor)는 BEGIN 없이 이어 보낸 두 쿼리 사이에 서버 연결을
 * 넘길 수 있어 같은 멈춤이 난다. 트랜잭션은 `sql.begin`(drizzle `db.transaction`)으로 — COMMIT 까지 서버 연결이 묶인다.
 * 꼭 써야 한다면 패치를 그 경로까지 넓히고 이 검사를 함께 고친다.
 */

const ROOTS = ['src', 'scripts'];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'private'].includes(entry.name) ? [] : walk(full);
    return entry.isFile() && /\.(ts|tsx|mts|mjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

/**
 * reserve 를 꺼내는 모양 — 직접 호출(`sql.reserve()`)뿐 아니라 메서드 대입(`const r = sql.reserve`)과
 * 구조 분해(`const { reserve: r } = sql`)도 잡는다(Codex 리뷰 12/01). 주석 줄은 세지 않는다.
 */
export const RESERVE_ACCESS = /\.reserve\b|\{[^}]*\breserve\b[^}]*\}\s*=/;

describe('postgres-js reserve 금지', () => {
  it.each([
    ['const conn = await sql.reserve()', true],
    ['const acquire = client.reserve', true],
    ['const { reserve: acquire } = sql', true],
    ['const { begin, reserve } = sql', true],
    ['await sql.begin(async (tx) => tx`select 1`)', false],
    ['const reserved = true', false],
  ])('모양 판정: %s', (code, expected) => {
    expect(RESERVE_ACCESS.test(code)).toBe(expected);
  });

  it('src·scripts 어디에도 reserve 를 꺼내는 코드가 없다', () => {
    const root = join(__dirname, '..', '..');
    const offenders = ROOTS.flatMap((r) => walk(join(root, r)))
      .filter((f) => RESERVE_ACCESS.test(readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')))
      .map((f) => relative(root, f));
    expect(offenders).toEqual([]);
  });
});
