import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `mail/campaign.queued` 이벤트는 `campaignQueuedEvent`(src/lib/inngest/client.ts)로만 만든다.
 *
 * 발송 줄 두 함수(`campaign-dispatcher` · `campaign-dispatcher-fast`)가 이벤트의 `lane` 으로 나뉜다. Inngest 문서는
 * 필드가 없을 때 트리거 필터가 어떻게 평가되는지 정하지 않아(2026-12-02 확인), `lane` 이 빠진 이벤트는 어느 줄에도
 * 안 잡혀 회차가 queued 로 멈출 수 있다. 도우미는 `lane` 을 필수 인자로 받는다 — 그 밖의 자리에서 이벤트 객체를
 * 손으로 만들면 이 검사가 잡는다(PRD .scratch/mail-dispatch-fair-share).
 */

const ROOT = process.cwd();
const HELPER = 'src/lib/inngest/client.ts';
const EVENT_LITERAL = /name:\s*['"`]mail\/campaign\.queued['"`]/;

function walkSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walkSources(full);
    if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) return [];
    return /\.test\.(ts|tsx)$/.test(entry.name) ? [] : [full];
  });
}

describe('mail/campaign.queued 발행 자리', () => {
  it('이벤트 이름을 직접 적어 만드는 자리는 도우미 하나뿐이다', () => {
    const offenders = walkSources(join(ROOT, 'src'))
      .map((file) => relative(ROOT, file))
      .filter((file) => file !== HELPER)
      .filter((file) => EVENT_LITERAL.test(readFileSync(join(ROOT, file), 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('도우미가 그 이름을 실제로 만든다 — 검사 정규식이 낡지 않았는지', () => {
    expect(EVENT_LITERAL.test(readFileSync(join(ROOT, HELPER), 'utf8'))).toBe(true);
  });
});
