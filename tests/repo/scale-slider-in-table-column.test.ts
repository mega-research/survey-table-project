import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { questions } from '@/db/schema/surveys';

/**
 * 표 안 슬라이더(`questions.scale_slider_in_table`, 0176) — 스키마와 마이그레이션의 대조.
 *
 * 스키마 파일의 컬럼 정의와 마이그레이션은 손으로 따로 쓴 두 벌이다. 한쪽만 NOT NULL 이거나 기본값이 빠지면
 * tsc 는 통과하는데 옛 앱의 INSERT 가 깨지거나(기본값 없는 NOT NULL) 꺼진 문항이 NULL 로 읽힌다. 어휘가 없는
 * 불리언이라 CHECK 는 없다 — 여기서는 컬럼 이름 · 타입 · NOT NULL · 기본값만 맞춘다.
 */

const COLUMN = 'scale_slider_in_table';
const MIGRATION_TAG = '0176_question_scale_slider_in_table';
const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');

function registeredMigrations(): string[] {
  const manifest = JSON.parse(
    readFileSync(join(MIGRATIONS_DIR, 'manual-migrations.json'), 'utf8'),
  ) as { migrations: string[] };
  return manifest.migrations;
}

/** 주석 줄을 뺀 SQL 본문 — 머리 주석의 설명 글자가 문장으로 읽히지 않게 */
function sqlBody(tag: string): string {
  return readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

describe('표 안 슬라이더 컬럼 — 스키마와 마이그레이션', () => {
  it('스키마: DB 기본값 false 인 NOT NULL boolean 이다 — 옛 앱의 INSERT 가 깨지지 않는다', () => {
    const column = getTableConfig(questions).columns.find((c) => c.name === COLUMN);
    expect(column, `${COLUMN} 가 스키마에 없다`).toBeDefined();
    expect(column!.getSQLType()).toBe('boolean');
    expect(column!.notNull).toBe(true);
    expect(column!.hasDefault).toBe(true);
    expect(column!.default).toBe(false);
  });

  it('마이그레이션: 같은 이름 · 같은 타입 · NOT NULL · 기본값 false 로 컬럼을 더한다', () => {
    expect(sqlBody(MIGRATION_TAG)).toMatch(
      new RegExp(
        `ALTER\\s+TABLE\\s+questions\\s+ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+"?${COLUMN}"?\\s+boolean\\s+NOT\\s+NULL\\s+DEFAULT\\s+false`,
        'i',
      ),
    );
  });

  it('마이그레이션은 빈 DB 에서도, 이미 적용된 DB 에서도 다시 돌 수 있고 잠금을 오래 기다리지 않는다', () => {
    const body = sqlBody(MIGRATION_TAG);
    expect(body).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'3s'/i);
    // 기존 행을 전제하거나 고쳐 쓰는 문장이 없다 — 기본값 있는 컬럼 추가는 행을 다시 쓰지 않는다
    expect(body).not.toMatch(/\b(UPDATE|DELETE|TRUNCATE)\b/i);
  });

  it('재생 목록에 등재돼 있다 — 등재하지 않은 파일은 빈 DB 재생에서 빠진다', () => {
    expect(registeredMigrations()).toContain(MIGRATION_TAG);
  });
});
