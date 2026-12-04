/**
 * 조사 대상 열 대조 표 — 실 DB (Q9, `.scratch/list-columns/PRD.md`).
 *
 * 열 종류마다 한 줄씩: 목록 필터(조건 줄 · 열 머리)가 고르는 대상, 정렬 키가 내는 차례, 값 목록(열 머리 값 목록 ·
 * 컨택원 수정 오른쪽 값 목록)이 내는 값과 인원. 기대는 손으로 적는다 — 열 정의 표를 바꾸는 리팩터가 결과를
 * 바꾸지 않았다는 증거다.
 *
 * 실행: RUN_REALDB=1 DATABASE_URL=<전용 DB> pnpm exec vitest run <이 파일>. 일반 pnpm test 에서는 스킵된다.
 */
import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import {
  contactAssignments,
  contactAttempts,
  contactPii,
  contactTargets,
  mailCampaigns,
  mailLinkClicks,
  mailRecipients,
  surveyResponses,
  surveys,
} from '@/db/schema';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import type { ContactsSortKey } from '@/lib/operations/contacts-format';
import {
  FILTER_NONE_VALUE,
  HEADER_FILTER_VALUE_SEPARATOR as SEP,
} from '@/lib/operations/filter-shared';
import { listAssignmentFacets } from '@/server/contacts/services/contact-assignment-facets';
import { listContactAttrValues } from '@/server/contacts/services/contact-attr-values';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import {
  type ContactFilterInput,
  loadContactFilterContext,
  resolveContactFilter,
} from '@/server/read-models/contact-filter-resolution';
import { listContactsForSurvey } from '@/server/read-models/contacts';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const SCHEME: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '지역', label: '지역', source: 'attrs.지역', order: 2 },
    { key: '이메일', label: '이메일', source: 'pii.이메일', order: 3, piiType: 'email' },
    { key: 'contact_result', label: '컨택결과', source: 'system.contact_result', order: 4 },
    { key: 'email_count', label: '메일', source: 'system.email_count', order: 5 },
    { key: 'link_click', label: '링크 클릭', source: 'system.link_click', order: 6 },
    { key: 'web', label: 'web', source: 'system.web', order: 7 },
    { key: 'contact_owner', label: '컨택원', source: 'system.contact_owner', order: 8 },
  ],
};

/**
 * 대상 넷(시스템ID 1~4):
 * 1 — 서울 · 이메일 있음 · 결과코드 01 · 응답 완료 · 메일 열람 + 설문 링크 클릭 · 컨택원 A
 * 2 — 부산 · 결과코드 02 · 진행 중 · 메일 전달(클릭 없음) · 컨택원 B
 * 3 — 서울 · 결과 없음 · 응답 없음 · 발송 이력 없음 · 컨택원 A
 * 4 — 값 없음 · 결과 없음 · 응답 없음 · 발송 이력 없음 · 배정 없음
 */
run('조사 대상 열 대조 표 (실 DB)', () => {
  const surveyId = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const ids: string[] = [];

  beforeAll(async () => {
    await db.insert(surveys).values({
      id: surveyId,
      title: '열 대조 표 실DB',
      contactColumns: SCHEME,
      contactResultCodes: [
        { code: '01', label: '01.응답 완료', status: 'positive' },
        { code: '02', label: '02.부재', status: 'neutral' },
      ],
    } as never);
    await db.insert(contactAssignments).values([
      { id: ownerA, surveyId, name: 'A팀', order: 1 },
      { id: ownerB, surveyId, name: 'B팀', order: 2 },
    ]);
    const attrs = [{ 지역: '서울' }, { 지역: '부산' }, { 지역: '서울' }, {}];
    const owners = [ownerA, ownerB, ownerA, null];
    for (let i = 0; i < 4; i++) {
      const id = randomUUID();
      ids.push(id);
      await db.insert(contactTargets).values({
        id,
        surveyId,
        resid: i + 1,
        inviteCode: `cfc-${id}`,
        attrs: attrs[i]!,
        assignmentId: owners[i],
      });
    }
    const email = 'a@example.com';
    await db.insert(contactPii).values({
      contactTargetId: ids[0]!,
      fieldType: 'email',
      columnKey: '이메일',
      cipher: encryptPii(email),
      blindIndex: blindIndex('email', email),
    });
    await db.insert(contactAttempts).values([
      { contactTargetId: ids[0]!, attemptNo: 1, resultCode: '01' },
      { contactTargetId: ids[1]!, attemptNo: 1, resultCode: '02' },
    ]);
    await db.insert(surveyResponses).values([
      {
        surveyId,
        contactTargetId: ids[0]!,
        questionResponses: {},
        status: 'completed',
        isCompleted: true,
        lastActivityAt: new Date('2026-12-01T00:00:00Z'),
      },
      {
        surveyId,
        contactTargetId: ids[1]!,
        questionResponses: {},
        status: 'in_progress',
        lastActivityAt: new Date('2026-12-02T00:00:00Z'),
      },
    ]);
    const campaignId = randomUUID();
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId,
      runNumber: 1,
      title: '1차 안내',
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
    });
    const r1 = randomUUID();
    await db.insert(mailRecipients).values([
      { id: r1, campaignId, contactTargetId: ids[0]!, emailSnapshot: 'a@x.com', status: 'opened' },
      { campaignId, contactTargetId: ids[1]!, emailSnapshot: 'b@x.com', status: 'delivered' },
    ]);
    await db.insert(mailLinkClicks).values({
      recipientId: r1,
      linkKind: 'survey',
      clickedAt: new Date('2026-12-01T01:00:00Z'),
    });
  });

  afterAll(async () => {
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  async function residsFor(
    input: ContactFilterInput,
    sort: ContactsSortKey = 'resid',
    dir: 'asc' | 'desc' = 'asc',
  ): Promise<number[]> {
    const ctx = await loadContactFilterContext(surveyId, 'real', {
      isExternal: false,
      surface: 'contacts',
      share: FIELDWORK_SHARE_ALL,
    });
    const filter = await resolveContactFilter(ctx, input, { mode: 'read' });
    expect(filter.unresolved).toEqual([]);
    const result = await listContactsForSurvey({
      surveyId,
      scope: 'real',
      page: 1,
      pageSize: 50,
      filter,
      sort,
      dir,
    });
    return result.rows.map((r) => r.resid);
  }

  const clause = (source: string, value: string): ContactFilterInput => ({
    clauses: [{ source, value, op: null }],
  });
  const header = (source: string, mode: string, values: string[]): ContactFilterInput => ({
    headerClauses: [{ source, mode, hv: values.join(SEP) }],
  });

  it.each<[string, ContactFilterInput, number[]]>([
    ['시스템ID 범위', clause('system.resid', '2-3'), [2, 3]],
    ['시스템ID 짝수', clause('system.resid', '짝수'), [2, 4]],
    ['명단 열 글자', clause('attrs.지역', '서'), [1, 3]],
    ['명단 열 값 · 없음', header('attrs.지역', 'in', ['부산', FILTER_NONE_VALUE]), [2, 4]],
    ['개인정보 전문 일치', clause('pii.이메일', 'a@example.com'), [1]],
    ['개인정보 없음', header('pii.이메일', 'in', [FILTER_NONE_VALUE]), [2, 3, 4]],
    ['결과코드', clause('system.contact_result', '02'), [2]],
    ['결과코드 · 없음', header('system.contact_result', 'in', ['01', FILTER_NONE_VALUE]), [1, 3, 4]],
    ['응답 상태', clause('system.web', 'in_progress'), [2]],
    ['응답 상태 · 미응답', header('system.web', 'in', ['completed', 'none']), [1, 3, 4]],
    ['메일', clause('system.email_count', 'opened'), [1]],
    ['메일 · 발송 이력 없음', header('system.email_count', 'in', ['delivered', 'none']), [2, 3, 4]],
    ['링크 클릭 있음', clause('system.link_click', 'clicked'), [1]],
    ['링크 클릭 없음', clause('system.link_click', 'not_clicked'), [2]],
    ['링크 클릭 발송 이력 없음', header('system.link_click', 'in', ['none']), [3, 4]],
    ['컨택원', clause('system.contact_owner', ownerA), [1, 3]],
    ['컨택원 · 배정 없음', header('system.contact_owner', 'in', [ownerB, FILTER_NONE_VALUE]), [2, 4]],
  ])('필터 — %s', async (_name, input, expected) => {
    expect(await residsFor(input)).toEqual(expected);
  });

  it.each<[ContactsSortKey, 'asc' | 'desc', number[]]>([
    ['resid', 'desc', [4, 3, 2, 1]],
    ['attrs.지역' as ContactsSortKey, 'asc', [2, 1, 3, 4]],
    ['webActivity', 'desc', [2, 1, 3, 4]],
    ['mailStatus', 'asc', [1, 2, 3, 4]],
    ['owner', 'desc', [2, 1, 3, 4]],
  ])('정렬 — %s %s', async (sort, dir, expected) => {
    expect(await residsFor({}, sort, dir)).toEqual(expected);
  });

  it('열 머리 값 목록 — 명단 열', async () => {
    expect(
      await listContactAttrValues({ surveyId, attrsKey: '지역', scope: 'real', share: FIELDWORK_SHARE_ALL }),
    ).toEqual({ values: ['부산', '서울'], truncated: false, hasEmpty: true });
  });

  it.each<[string, unknown]>([
    [
      'attrs.지역',
      {
        kind: 'values',
        values: [
          { value: '부산', label: '부산', count: 1 },
          { value: '서울', label: '서울', count: 2 },
          { value: FILTER_NONE_VALUE, label: '— (없음)', count: 1 },
        ],
        total: 4,
      },
    ],
    [
      'system.contact_result',
      {
        kind: 'values',
        values: [
          { value: '01', label: '01.응답 완료', count: 1 },
          { value: '02', label: '02.부재', count: 1 },
          { value: FILTER_NONE_VALUE, label: '— (없음)', count: 2 },
        ],
        total: 4,
      },
    ],
    ['system.resid', { kind: 'many' }],
    ['pii.이메일', { kind: 'many' }],
  ])('컨택원 수정 값 목록 — %s', async (source, expected) => {
    expect(await listAssignmentFacets(surveyId, 'real', source)).toEqual(expected);
  });

  it('컨택원 수정 값 목록 — 고정 선택지 열의 인원', async () => {
    const counts = async (source: string): Promise<Record<string, number>> => {
      const out = await listAssignmentFacets(surveyId, 'real', source);
      if (out.kind !== 'values') throw new Error(`${source} 값 목록이 아니다`);
      return Object.fromEntries(out.values.map((v) => [v.value, v.count]));
    };
    expect(await counts('system.web')).toEqual({
      completed: 1,
      in_progress: 1,
      drop: 0,
      screened_out: 0,
      quotaful_out: 0,
      bad: 0,
      none: 2,
    });
    expect(await counts('system.email_count')).toMatchObject({ opened: 1, delivered: 1, none: 2 });
    expect(await counts('system.contact_owner')).toEqual({
      [ownerA]: 2,
      [ownerB]: 1,
      [FILTER_NONE_VALUE]: 1,
    });
  });

  it('컨택원 수정 값 목록 — 링크 클릭은 받지 않는다', async () => {
    await expect(listAssignmentFacets(surveyId, 'real', 'system.link_click')).rejects.toBeInstanceOf(
      ORPCError,
    );
  });
});
