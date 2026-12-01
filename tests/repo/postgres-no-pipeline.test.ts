import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { REPO_ROOT } from '@tests/helpers/app-files';

/**
 * 회귀 가드: postgres-js 연결은 **파이프라이닝을 끈다**(`max_pipeline: 0`).
 *
 * 기본값(100)은 연결이 모자라면 한 연결에 쿼리를 이어 보낸다. Supabase 트랜잭션 풀러는 앞 쿼리의 끝에서
 * 서버 연결을 다른 클라이언트에 넘길 수 있어, 이어 보낸 쿼리의 Parse/Describe 만 받은 서버 연결이 나머지를
 * 기다리며(active·ClientRead) 멈춘다. 2026-12-01 운영에서 설문 목록이 그렇게 끝나지 않았다.
 *
 * 앱은 `src/db/postgres-options.ts` 한 곳이 옵션을 쥐고(그 파일의 테스트가 값을 본다), 앱 밖에서 자기 연결을
 * 만드는 스크립트(`scripts/`, 공유하지 않는 `scripts/private` 제외)는 호출마다 같은 옵션을 직접 적는다 —
 * 운영 풀러에 동시 쿼리를 보내는 점검 스크립트(db-drift)가 같은 방식으로 멈출 수 있다.
 */
const SCRIPTS = path.join(REPO_ROOT, 'scripts');
const SRC = path.join(REPO_ROOT, 'src');

function walk(dir: string, rel: string, skip: (r: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (skip(r)) continue;
    if (statSync(abs).isDirectory()) out.push(...walk(abs, r, skip));
    else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(name) && !/\.test\.[cm]?[jt]s$/.test(name)) out.push(r);
  }
  return out;
}

/** `postgres(` 호출마다 괄호가 닫히는 데까지의 인자 글자 — 짝 맞추기만 하는 얕은 판독이다. */
export function postgresCallArgs(source: string): string[] {
  const calls: string[] = [];
  const re = /\bpostgres\(/g;
  for (let m = re.exec(source); m; m = re.exec(source)) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < source.length && depth > 0; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')') depth--;
    }
    calls.push(source.slice(m.index + m[0].length, i - 1));
  }
  return calls;
}

/** 이 호출이 파이프라이닝을 끄는가 — 옵션을 직접 적거나 앱의 옵션 함수를 쓴다. */
export function disablesPipelining(args: string): boolean {
  return /\bmax_pipeline\s*:\s*0\b/.test(args) || /\bcreatePostgresOptions\(/.test(args);
}

function offenders(root: string, files: string[]): string[] {
  const out: string[] = [];
  for (const rel of files) {
    const source = readFileSync(path.join(root, rel), 'utf8');
    const calls = postgresCallArgs(source);
    if (calls.some((args) => !disablesPipelining(args))) out.push(rel);
  }
  return out.sort();
}

describe('postgres-js 연결은 파이프라이닝을 끈다', () => {
  const scriptFiles = walk(SCRIPTS, '', (r) => r === 'private' || r.startsWith('private/'));
  const srcFiles = walk(SRC, '', () => false);

  it('열거가 죽지 않았다 — 스크립트의 연결과 앱의 연결을 실제로 찾는다', () => {
    const withCalls = (root: string, files: string[]) =>
      files.filter((rel) => postgresCallArgs(readFileSync(path.join(root, rel), 'utf8')).length > 0);
    expect(withCalls(SCRIPTS, scriptFiles)).toContain('db-drift.mjs');
    expect(withCalls(SRC, srcFiles)).toContain('db/index.ts');
  });

  it('scripts/ 의 postgres( 호출은 전부 max_pipeline: 0 을 적는다', () => {
    expect(offenders(SCRIPTS, scriptFiles)).toEqual([]);
  });

  it('src/ 의 postgres( 호출은 전부 앱 옵션 함수를 쓰거나 max_pipeline: 0 을 적는다', () => {
    expect(offenders(SRC, srcFiles)).toEqual([]);
  });

  it.each([
    ['postgres(url, { prepare: false, max: 1 })', false],
    ['postgres(url, { prepare: false, max: 1, max_pipeline: 0 })', true],
    ['postgres(url, createPostgresOptions())', true],
    ['postgres(url)', false],
  ])('판독: %s → 끈다 %s', (code, expected) => {
    const [args] = postgresCallArgs(code);
    expect(disablesPipelining(args ?? '')).toBe(expected);
  });
});
