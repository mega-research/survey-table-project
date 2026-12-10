import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FILTER_NONE_VALUE,
  FILTER_NOT_NONE_VALUE,
  clauseSnapshotValue,
  encodeMultiClauseValue,
} from '@/lib/operations/filter-shared';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

import { loadContactFilterContext, resolveContactFilterWith } from './contact-filter-resolution';

/**
 * 발송 위저드(메일 · 문자 새 회차)는 화면이 읽은 조건 줄을 스냅샷 `clauses[].value` 로 옮겨
 * 「필터 결과 전체 선택」과 발송에 다시 보낸다. 조건 줄에서 값을 여럿 고르면 해석 결과는
 * `values` 에만 담기고 `value` 는 비므로, `value` 를 그대로 옮기면 다시 읽을 때 조건이 통째로 빠져
 * 화면보다 넓은 대상을 고른다(Codex 리뷰 1회차 high). 스냅샷 값은 `clauseSnapshotValue` 로 만든다.
 */

vi.mock('./contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./contacts')>()),
  getContactColumnScheme: vi.fn(async () => scheme),
  getContactResultCodes: vi.fn(async () => []),
}));
vi.mock('./contact-assignment-options', () => ({
  listAssignmentOptions: vi.fn(async () => []),
}));

let scheme: ContactColumnScheme;

beforeEach(() => {
  scheme = {
    version: 1,
    headerRow: 1,
    columns: [
      { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
      { key: '지역', label: '지역', source: 'attrs.지역', order: 5 },
      { key: '휴대폰', label: '휴대폰', source: 'pii.휴대폰', order: 2, piiType: 'mobile' },
      { key: 'email_count', label: '메일', source: 'system.email_count', order: 3 },
      { key: 'sms_status', label: '문자', source: 'system.sms_status', order: 4 },
    ],
  };
});

async function ctx() {
  return loadContactFilterContext('s1', 'real', {
    isExternal: false,
    surface: 'contacts',
    canViewMail: true,
    share: FIELDWORK_SHARE_ALL,
  });
}

describe('발송 위저드 스냅샷 — 조건 줄 값 왕복', () => {
  it('여러 값 조건은 스냅샷 값으로 옮겨도 같은 값들로 다시 읽힌다', async () => {
    const c = await ctx();
    const read = resolveContactFilterWith(
      c,
      { clauses: [{ source: 'system.sms_status', value: encodeMultiClauseValue(['failed', 'optout']), op: null }] },
      new Map(),
      'read',
    );
    expect(read.clauses).toHaveLength(1);
    const condition = read.clauses[0]!.condition;
    expect(condition).toMatchObject({ mode: 'in', values: ['failed', 'optout'] });

    const snapshotValue = clauseSnapshotValue(condition);
    const write = resolveContactFilterWith(
      c,
      { clauses: [{ source: condition.source, value: snapshotValue, op: null }] },
      new Map(),
      'write',
    );
    expect(write.unresolved).toEqual([]);
    expect(write.clauses).toHaveLength(1);
    expect(write.clauses[0]!.condition).toMatchObject({
      source: 'system.sms_status',
      mode: 'in',
      values: ['failed', 'optout'],
    });
  });

  it('값 하나 조건은 그 값 그대로다', async () => {
    const c = await ctx();
    const read = resolveContactFilterWith(
      c,
      { clauses: [{ source: 'system.sms_status', value: 'delivered', op: null }] },
      new Map(),
      'read',
    );
    expect(clauseSnapshotValue(read.clauses[0]!.condition)).toBe('delivered');
  });

  // Codex 리뷰 2회차 high — 빈 값은 values 가 아니라 includeNull · excludeNull 로 담긴다.
  async function roundtrip(source: string, picked: string[]) {
    const c = await ctx();
    const read = resolveContactFilterWith(
      c,
      { clauses: [{ source, value: encodeMultiClauseValue(picked), op: null }] },
      new Map(),
      'read',
    );
    expect(read.clauses).toHaveLength(1);
    const condition = read.clauses[0]!.condition;
    const write = resolveContactFilterWith(
      c,
      { clauses: [{ source, value: clauseSnapshotValue(condition), op: null }] },
      new Map(),
      'write',
    );
    expect(write.unresolved).toEqual([]);
    expect(write.clauses).toHaveLength(1);
    return { read: condition, write: write.clauses[0]!.condition };
  }

  it('「빈 값 제외」는 다시 읽어도 빈 값 제외다', async () => {
    const { read, write } = await roundtrip('attrs.지역', [FILTER_NOT_NONE_VALUE]);
    expect(read).toMatchObject({ mode: 'in', values: [], excludeNull: true });
    expect(write).toMatchObject({ mode: 'in', values: [], excludeNull: true });
  });

  it('「빈 값만」은 다시 읽어도 빈 값만이다', async () => {
    const { read, write } = await roundtrip('attrs.지역', [FILTER_NONE_VALUE]);
    expect(read).toMatchObject({ mode: 'in', values: [], includeNull: true });
    expect(write).toMatchObject({ mode: 'in', values: [], includeNull: true });
  });

  it('「서울 또는 빈 값」은 다시 읽어도 둘 다다', async () => {
    const { read, write } = await roundtrip('attrs.지역', ['서울', FILTER_NONE_VALUE]);
    expect(read).toMatchObject({ mode: 'in', values: ['서울'], includeNull: true });
    expect(write).toMatchObject({ mode: 'in', values: ['서울'], includeNull: true });
  });
});
