import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 자동 테스트(단위 · 실DB · e2e)는 실제 문자를 보내지 않는다(2026-12-08 사용자 — 사람이 staging 에서
 * 직접 시험할 때만 실제로 나간다). 솔라피 게이트웨이는 env 넷이 다 있어야 골라지므로, 테스트가 그 넷을
 * 진짜 값으로 보지 못하게 두 자리에서 막는다.
 */
const SOLAPI_KEYS = [
  'SOLAPI_API_KEY',
  'SOLAPI_API_SECRET',
  'SOLAPI_SENDER_NUMBER',
  'SOLAPI_WEBHOOK_SECRET',
] as const;

describe('테스트는 실제 문자를 보내지 않는다', () => {
  it('vitest 는 셸 · env 파일의 솔라피 키를 지운 채 돈다(tests/setup.ts)', () => {
    for (const key of SOLAPI_KEYS) expect(process.env[key], key).toBeUndefined();
  });

  it('e2e 의 dev 서버는 솔라피 키 넷을 빈 값으로 받는다(playwright.config.ts)', () => {
    const config = readFileSync(resolve(process.cwd(), 'playwright.config.ts'), 'utf8');
    for (const key of SOLAPI_KEYS) expect(config, key).toMatch(new RegExp(`\\b${key}: ''`));
  });
});
