import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildContactsFilterSql } from '@/lib/operations/contacts-filter-sql.server';
import { encodeMultiClauseValue } from '@/lib/operations/filter-shared';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

import {
  loadContactFilterContext,
  resolveContactFilterWith,
  type ContactFilterSurface,
} from './contact-filter-resolution';

/**
 * 조사 대상 목록 「문자」 열(`system.sms_status`)의 거르기 — 해석 모듈이 이 열의 조건을 읽는 규칙.
 * 열 이름 · 값 여섯은 PRD(S3)에서 손으로 옮겼다. 상태 식 자체는 실DB 스위트가 본다.
 */

vi.mock('./contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./contacts')>()),
  getContactColumnScheme: vi.fn(async () => scheme),
  getContactResultCodes: vi.fn(async () => []),
}));
vi.mock('./contact-assignment-options', () => ({
  listAssignmentOptions: vi.fn(async () => []),
}));

const SEP = '\u001f';
const dialect = new PgDialect();

let scheme: ContactColumnScheme;

beforeEach(() => {
  scheme = {
    version: 1,
    headerRow: 1,
    columns: [
      { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
      { key: '휴대폰', label: '휴대폰', source: 'pii.휴대폰', order: 2, piiType: 'mobile' },
      {
        key: '휴대폰2',
        label: '휴대폰2',
        source: 'pii.휴대폰2',
        order: 3,
        piiType: 'mobile',
        smsOrder: 1,
      },
      { key: 'email_count', label: '메일', source: 'system.email_count', order: 4 },
      { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 5 },
    ],
  };
});

async function ctxFor(opts: { surface?: ContactFilterSurface; canViewMail?: boolean } = {}) {
  return loadContactFilterContext('s1', 'real', {
    isExternal: false,
    surface: opts.surface ?? 'contacts',
    canViewMail: opts.canViewMail ?? true,
    share: FIELDWORK_SHARE_ALL,
  });
}

function sqlOf(clauses: Parameters<typeof buildContactsFilterSql>[0]) {
  return dialect.sqlToQuery(buildContactsFilterSql(clauses));
}

describe('「문자」 열 거르기 — 해석', () => {
  it('열 머리에서 고른 값들로 거르고, 후보 번호는 그 파티션 스킴의 문자 발송 순서다', async () => {
    const ctx = await ctxFor();
    expect(ctx.columnCandidates.map((c) => c.source)).toContain('system.sms_status');

    const filter = resolveContactFilterWith(
      ctx,
      { headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: `failed${SEP}optout` }] },
      new Map(),
      'write',
    );
    expect(filter.unresolved).toEqual([]);
    expect(filter.clauses).toHaveLength(1);
    expect(filter.clauses[0]!.condition).toMatchObject({
      source: 'system.sms_status',
      mode: 'in',
      values: ['failed', 'optout'],
    });

    const q = sqlOf(filter.clauses);
    // 순서가 있으면 순위에 든 열(휴대폰2)만 후보다.
    expect(q.sql).toContain('sms_pp.column_key IN');
    expect(q.params).toContain('휴대폰2');
    expect(q.params).not.toContain('휴대폰');
    expect(q.params).toEqual(expect.arrayContaining(['failed', 'optout']));
  });

  it('순서가 없는 스킴은 휴대폰 열 전부가 후보다', async () => {
    scheme = {
      ...scheme,
      columns: scheme.columns.map(({ smsOrder: _drop, ...c }) => c),
    };
    const ctx = await ctxFor();
    const filter = resolveContactFilterWith(
      ctx,
      { headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: 'none' }] },
      new Map(),
      'write',
    );
    const q = sqlOf(filter.clauses);
    expect(q.sql).not.toContain('sms_pp.column_key IN');
    expect(q.params).toContain('none');
  });

  it('조건 줄 — 값 하나 · 여러 값 모두 받는다', async () => {
    const ctx = await ctxFor();
    const single = resolveContactFilterWith(
      ctx,
      { clauses: [{ source: 'system.sms_status', value: 'delivered', op: null }] },
      new Map(),
      'write',
    );
    expect(single.clauses[0]!.condition).toMatchObject({ source: 'system.sms_status', value: 'delivered' });
    expect(sqlOf(single.clauses).params).toContain('delivered');

    const multi = resolveContactFilterWith(
      ctx,
      {
        clauses: [
          {
            source: 'system.sms_status',
            value: encodeMultiClauseValue(['pending', 'skipped']),
            op: null,
          },
        ],
      },
      new Map(),
      'write',
    );
    expect(multi.clauses[0]!.condition).toMatchObject({ mode: 'in', values: ['pending', 'skipped'] });
  });

  it('모르는 값이 하나라도 섞이면 그 조건을 통째로 읽지 않는다 — 읽기는 알리고 쓰기는 거부한다', async () => {
    const ctx = await ctxFor();
    const input = {
      headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: `failed${SEP}bogus` }],
    };
    const read = resolveContactFilterWith(ctx, input, new Map(), 'read');
    expect(read.clauses).toEqual([]);
    expect(read.unresolved).toEqual([{ part: 'header', index: 0, reason: 'unparseable' }]);
    expect(() => resolveContactFilterWith(ctx, input, new Map(), 'write')).toThrow(
      expect.objectContaining({ code: 'BAD_REQUEST' }),
    );

    const clauseInput = {
      clauses: [{ source: 'system.sms_status', value: encodeMultiClauseValue(['failed', '받음']) }],
    };
    expect(resolveContactFilterWith(ctx, clauseInput, new Map(), 'read').unresolved).toHaveLength(1);
    expect(() => resolveContactFilterWith(ctx, { clauses: [{ source: 'system.sms_status', value: '실패' }] }, new Map(), 'write')).toThrow(
      expect.objectContaining({ code: 'BAD_REQUEST' }),
    );
  });

  it('메일을 못 보는 주체는 열 · 후보가 없고, 주소로 들어온 조건은 거부된다', async () => {
    const ctx = await ctxFor({ canViewMail: false });
    expect(ctx.scheme?.columns.map((c) => c.source)).not.toContain('system.sms_status');
    expect(ctx.columnCandidates.map((c) => c.source)).not.toContain('system.sms_status');
    expect(ctx.headerCandidates.map((c) => c.source)).not.toContain('system.sms_status');

    const input = { headerClauses: [{ source: 'system.sms_status', mode: 'in', hv: 'failed' }] };
    expect(resolveContactFilterWith(ctx, input, new Map(), 'read').clauses).toEqual([]);
    expect(() => resolveContactFilterWith(ctx, input, new Map(), 'write')).toThrow(
      expect.objectContaining({ code: 'BAD_REQUEST' }),
    );
  });

  it('컨택원 수정 화면은 「문자」 조건을 받지 않는다(열은 남는다)', async () => {
    const ctx = await ctxFor({ surface: 'assignments' });
    expect(ctx.scheme?.columns.map((c) => c.source)).toContain('system.sms_status');
    expect(ctx.columnCandidates.map((c) => c.source)).not.toContain('system.sms_status');
    expect(() =>
      resolveContactFilterWith(
        ctx,
        { clauses: [{ source: 'system.sms_status', value: 'failed' }] },
        new Map(),
        'write',
      ),
    ).toThrow(expect.objectContaining({ code: 'BAD_REQUEST' }));
  });
});
