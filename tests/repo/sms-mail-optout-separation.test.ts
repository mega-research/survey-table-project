import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * 메일 수신거부와 문자 수신거부는 섞지 않는다 (CONTEXT.md 「문자 수신거부 번호」, ADR-0037).
 *
 * - 메일 수신거부는 설문의 조사 대상 단위다(`contact_targets.unsubscribed_at`). 문자 발송을 막지 않는다.
 * - 문자 수신거부는 번호 단위 · 전사 공통이다(`sms_optout_numbers`). 메일 발송을 막지 않는다.
 *
 * 동작은 실DB 스위트(`sms-optout-numbers.realdb`)가 한 번 보지만 일반 `pnpm test` 에서는 돌지 않는다.
 * 여기서는 두 채널의 코드가 서로의 수신거부를 **읽지 않는다**는 것을 소스로 고정한다 — 누가 한쪽
 * 발송 대상 조건에 다른 쪽 표를 끼워 넣으면 여기서 걸린다.
 */

const ROOT = process.cwd();

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.isFile() ? [full] : [];
  });
}

/** 테스트를 뺀 소스 파일 */
function sources(...roots: string[]): string[] {
  return roots
    .flatMap((root) => {
      const full = join(ROOT, root);
      return /\.[jt]sx?$/.test(root) ? [full] : walk(full);
    })
    .filter((p) => /\.[jt]sx?$/.test(p) && !/\.test\.[jt]sx?$/.test(p));
}

function offenders(files: string[], pattern: RegExp): string[] {
  return files
    .filter((file) => pattern.test(readFileSync(file, 'utf8')))
    .map((file) => file.slice(ROOT.length + 1));
}

describe('메일 수신거부 ↔ 문자 수신거부는 서로를 읽지 않는다', () => {
  it('문자 쪽 코드는 메일 수신거부(unsubscribed_at)를 읽지 않는다', () => {
    const smsFiles = [
      ...sources('src/server/sms', 'src/lib/sms', 'src/server/read-models/sms-send-number.ts'),
      ...sources('src/server/workflows/jobs').filter((p) => /\/sms-[^/]+$/.test(p)),
    ];
    expect(smsFiles.length).toBeGreaterThan(10);
    expect(offenders(smsFiles, /unsubscribedAt|unsubscribed_at/)).toEqual([]);
  });

  it('메일 쪽 코드는 문자 수신거부 번호 표를 읽지 않는다', () => {
    const mailFiles = [
      ...sources('src/server/mail', 'src/lib/mail'),
      ...sources('src/server/workflows/jobs').filter((p) => /\/(campaign|mail)-[^/]+$/.test(p)),
    ];
    expect(mailFiles.length).toBeGreaterThan(10);
    expect(offenders(mailFiles, /smsOptoutNumbers|sms_optout_numbers|optout-numbers/)).toEqual([]);
  });
});
