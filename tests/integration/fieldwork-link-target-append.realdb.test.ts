/**
 * 외주 실사 링크의 조사 대상 추가 — 한 명 추가 · 추가 업로드 (2026-12-02, `contacts.append`) — 실 로컬 DB.
 *
 * 한 설문에 외주 링크 A·B, 둘 다 나눈 링크다. 시스템ID 1·2 는 A, 3·4 는 B 의 범위다. A 세션으로 라우터
 * 클라이언트를 직접 부른다 — 외주가 바깥에서 하는 일만 한다.
 *
 * - 추가 업로드: 들어온 대상은 A 의 범위에 들고(B 에는 없다), 넣은 링크가 대상·업로드에 남고(0178),
 *   컬럼 설정에 없는 열은 저장되지 않고 컬럼 설정도 그대로다.
 * - 교체·병합 업로드는 거부되고 명단이 그대로다.
 * - 중복 검사는 A 의 범위 안에서만 맞춘다 — B 의 대상과 같은 값은 「중복」이 아니라 새 대상이다(건너뛴 수로
 *   남의 명단이 드러나지 않게).
 * - 한 명 추가: 같은 규칙(열 거르기·넣은 링크·자기 범위).
 *
 * 실 DB 인 이유: 범위 표 INSERT·잠금·FK 는 목으로 볼 수 없다.
 *
 * 실행: RUN_REALDB=1 DATABASE_URL=<로컬 DB> pnpm exec vitest run <이 파일>. 일반 pnpm test 에서는 스킵된다.
 */
import { createRouterClient } from '@orpc/server';
import ExcelJS from 'exceljs';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import {
  contactPii,
  contactTargets,
  contactUploads,
  fieldworkLinkShares,
  surveyAccessLinks,
  surveys,
  teamMembers,
  teams,
  users,
} from '@/db/schema';
import { readFieldworkLinkSessions } from '@/lib/auth/access-link-session';
import type { ContactColumnScheme, ContactUploadMapping } from '@/shared/contracts/contacts';
import type { ORPCContext } from '@/server/context';

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const { authenticateAccessLink } = await import('@/server/access-link');
const { router } = await import('@/server/router');

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const OWNER_ID = crypto.randomUUID();
const TEAM_ID = crypto.randomUUID();

const SCHEME: ContactColumnScheme = {
  version: 1,
  headerRow: 1,
  columns: [
    { key: 'resid', label: '시스템ID', source: 'system.resid', order: 1 },
    { key: '기업명', label: '기업명', source: 'attrs.기업명', order: 2 },
    { key: '이메일', label: '이메일', source: 'pii.이메일', order: 3, piiType: 'email' },
  ],
};

const owner = createRouterClient(router, {
  context: {
    db,
    user: {
      id: OWNER_ID,
      email: `append-${OWNER_ID}@example.com`,
      name: '연구원',
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    },
  } satisfies ORPCContext,
});

interface SignedLink {
  linkId: string;
  token: string;
  cookie: { name: string; value: string };
}

function linkContext(link: SignedLink): ORPCContext {
  const headers = new Headers({
    'x-real-ip': '203.0.113.31',
    'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120.0',
    cookie: `${link.cookie.name}=${link.cookie.value}`,
  });
  return { db, user: null, headers, linkSessions: readFieldworkLinkSessions(headers) };
}

const linkClient = (link: SignedLink) => createRouterClient(router, { context: linkContext(link) });

let surveyId = '';
let A: SignedLink;
let B: SignedLink;
const T = new Map<number, string>();
const target = (resid: number) => {
  const id = T.get(resid);
  if (!id) throw new Error(`대상 ${resid} 없음`);
  return id;
};

async function issueAndSignIn(label: string): Promise<SignedLink> {
  return issueAndSignInFor(surveyId, label);
}

async function issueAndSignInFor(forSurveyId: string, label: string): Promise<SignedLink> {
  const { link, password } = await owner.workspace.accessLinks.issue({
    surveyId: forSurveyId,
    kind: 'fieldwork',
    label,
  });
  const auth = await authenticateAccessLink(link.token, password);
  if (!auth.ok) throw new Error(`접속 실패: ${auth.reason}`);
  return { linkId: link.id, token: link.token, cookie: auth.cookie };
}

async function setShare(link: SignedLink, resids: number[]) {
  await db
    .update(surveyAccessLinks)
    .set({ shareAppliedAt: new Date(), shareClauses: [] })
    .where(eq(surveyAccessLinks.id, link.linkId));
  await db
    .insert(fieldworkLinkShares)
    .values(resids.map((r) => ({ linkId: link.linkId, contactTargetId: target(r) })));
}

async function makeXlsx(headers: string[], rows: string[][]): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(headers);
  for (const r of rows) ws.addRow(r);
  const buf = await wb.xlsx.writeBuffer();
  return new File([buf], 'roster.xlsx');
}

function mapping(overrides: Partial<ContactUploadMapping> = {}): ContactUploadMapping {
  return {
    systemFields: {},
    selectedAttrsKeys: ['기업명'],
    headerRow: 1,
    sheetName: 'Sheet1',
    mode: 'append',
    ...overrides,
  };
}

/** 시드(1~4) 뒤에 들어온 대상 — 이 스위트가 넣은 것. */
async function addedTargets() {
  return db
    .select({
      id: contactTargets.id,
      resid: contactTargets.resid,
      attrs: contactTargets.attrs,
      addedByLinkId: contactTargets.addedByLinkId,
      uploadId: contactTargets.uploadId,
    })
    .from(contactTargets)
    .where(and(eq(contactTargets.surveyId, surveyId), gt(contactTargets.resid, 4)))
    .orderBy(contactTargets.resid);
}

async function shareOf(linkId: string, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: fieldworkLinkShares.contactTargetId })
    .from(fieldworkLinkShares)
    .where(and(eq(fieldworkLinkShares.linkId, linkId), inArray(fieldworkLinkShares.contactTargetId, ids)));
  return rows.map((r) => r.id).sort();
}

run('외주 링크의 조사 대상 추가 (real DB)', () => {
  beforeAll(async () => {
    await db.insert(users).values({
      id: OWNER_ID,
      email: `append-${OWNER_ID}@example.com`,
      name: '연구원',
      emailVerified: true,
      status: 'active',
      userType: 'internal',
    });
    await db.insert(teams).values({ id: TEAM_ID, name: `추가팀-${TEAM_ID.slice(0, 8)}` });
    await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'leader' });
    surveyId = crypto.randomUUID();
    await db.insert(surveys).values({
      id: surveyId,
      title: '외주 추가 조사',
      teamId: TEAM_ID,
      visibility: 'team',
      assignmentStatus: 'assigned',
      ownerUserId: OWNER_ID,
      createdBy: OWNER_ID,
      status: 'published',
      isPublic: true,
      contactColumns: SCHEME,
      testContactColumns: SCHEME,
    });
    for (const resid of [1, 2, 3, 4]) {
      const [row] = await db
        .insert(contactTargets)
        .values({
          surveyId,
          resid,
          isTest: false,
          inviteCode: `ap${crypto.randomUUID().slice(0, 12)}`,
          attrs: { 기업명: `기업${resid}` },
        })
        .returning({ id: contactTargets.id });
      if (!row) throw new Error('대상 시드 실패');
      T.set(resid, row.id);
    }
    A = await issueAndSignIn('프롬');
    B = await issueAndSignIn('프라임');
    await setShare(A, [1, 2]);
    await setShare(B, [3, 4]);
  });

  beforeEach(async () => {
    const added = await addedTargets();
    const ids = added.map((t) => t.id);
    if (ids.length > 0) {
      await db.delete(fieldworkLinkShares).where(inArray(fieldworkLinkShares.contactTargetId, ids));
      await db.delete(contactTargets).where(inArray(contactTargets.id, ids));
    }
    await db.delete(contactUploads).where(eq(contactUploads.surveyId, surveyId));
  });

  afterAll(async () => {
    if (!surveyId) return;
    await db
      .delete(fieldworkLinkShares)
      .where(inArray(fieldworkLinkShares.linkId, [A.linkId, B.linkId]));
    await db.delete(contactTargets).where(eq(contactTargets.surveyId, surveyId));
    await db.delete(contactUploads).where(eq(contactUploads.surveyId, surveyId));
    await db.delete(surveys).where(eq(surveys.id, surveyId));
    await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID));
    await db.delete(teams).where(eq(teams.id, TEAM_ID));
    await db.delete(users).where(eq(users.id, OWNER_ID));
  });

  it('추가 업로드 — 들어온 대상은 A 범위에 들고, 넣은 링크가 남고, 없는 열은 저장되지 않는다', async () => {
    const file = await makeXlsx(
      ['기업명', '이메일', '심층인터뷰'],
      [
        ['새기업1', 'new1@example.com', 'O'],
        ['새기업2', 'new2@example.com', 'X'],
      ],
    );
    const result = await linkClient(A).contacts.uploads.ingest({
      surveyId,
      file,
      mapping: mapping({ piiMapping: { 심층인터뷰: 'email' }, labelOverrides: { 기업명: '바꾼 라벨' } }),
    });
    expect(result.uploadedRows).toBe(2);

    const added = await addedTargets();
    expect(added.map((t) => t.attrs)).toEqual([{ 기업명: '새기업1' }, { 기업명: '새기업2' }]);
    expect(added.every((t) => t.addedByLinkId === A.linkId)).toBe(true);
    const ids = added.map((t) => t.id);
    expect(await shareOf(A.linkId, ids)).toEqual([...ids].sort());
    expect(await shareOf(B.linkId, ids)).toEqual([]);

    const [upload] = await db
      .select({ fieldworkLinkId: contactUploads.fieldworkLinkId })
      .from(contactUploads)
      .where(eq(contactUploads.id, result.uploadId));
    expect(upload?.fieldworkLinkId).toBe(A.linkId);

    // 개인정보 열은 기존 설정대로 암호화돼 들어간다 — 없는 열(심층인터뷰)은 매핑으로도 만들지 못한다.
    const pii = await db
      .select({ columnKey: contactPii.columnKey })
      .from(contactPii)
      .where(inArray(contactPii.contactTargetId, ids));
    expect(pii.map((p) => p.columnKey)).toEqual(['이메일', '이메일']);

    // 컬럼 설정은 그대로다 — 라벨·열을 바꾸지 못한다.
    const [row] = await db
      .select({ contactColumns: surveys.contactColumns })
      .from(surveys)
      .where(eq(surveys.id, surveyId));
    expect(row?.contactColumns).toEqual(SCHEME);
  });

  it.each(['replace', 'merge'] as const)('%s 업로드는 거부되고 명단이 그대로다', async (mode) => {
    const file = await makeXlsx(['기업명'], [['기업1']]);
    await expect(
      linkClient(A).contacts.uploads.ingest({
        surveyId,
        file,
        mapping: mapping({ mode, mergeKeys: ['기업명'] }),
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const all = await db
      .select({ resid: contactTargets.resid })
      .from(contactTargets)
      .where(eq(contactTargets.surveyId, surveyId));
    expect(all.map((r) => r.resid).sort()).toEqual([1, 2, 3, 4]);
  });

  it('중복 검사는 A 범위 안에서만 — B 의 대상과 같은 값은 새 대상으로 들어온다', async () => {
    const file = await makeXlsx(['기업명'], [['기업1'], ['기업3']]);
    const dupMapping = mapping({ mergeKeys: ['기업명'], duplicatePolicy: 'skip' });

    const preview = await linkClient(A).contacts.uploads.matchPreview({ surveyId, file, mapping: dupMapping });
    expect(preview.matched).toBe(1);
    expect(preview.unmatched).toBe(1);

    const result = await linkClient(A).contacts.uploads.ingest({ surveyId, file, mapping: dupMapping });
    expect(result.uploadedRows).toBe(1);
    expect(result.skippedRows).toBe(1);
    const added = await addedTargets();
    expect(added.map((t) => t.attrs)).toEqual([{ 기업명: '기업3' }]);
  });

  it('머리줄이 명단 열과 하나도 안 맞으면 거부한다', async () => {
    const file = await makeXlsx(['회사'], [['새기업']]);
    await expect(
      linkClient(A).contacts.uploads.ingest({ surveyId, file, mapping: mapping() }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await addedTargets()).toEqual([]);
  });

  it('한 명 추가 — 없는 열은 저장되지 않고, 넣은 링크가 남고, A 범위에 든다', async () => {
    const row = await linkClient(A).contacts.targets.add({
      surveyId,
      attrs: { 기업명: '한명기업', 없는열: '버려짐' },
      piiUpdates: [
        { columnKey: '이메일', fieldType: 'email', plain: 'one@example.com' },
        { columnKey: '전화', fieldType: 'phone', plain: '010-0000-0000' },
      ],
    });
    const [added] = await addedTargets();
    expect(added?.id).toBe(row.id);
    expect(added?.attrs).toEqual({ 기업명: '한명기업' });
    expect(added?.addedByLinkId).toBe(A.linkId);
    expect(await shareOf(A.linkId, [row.id])).toEqual([row.id]);
    expect(await shareOf(B.linkId, [row.id])).toEqual([]);
    const pii = await db
      .select({ columnKey: contactPii.columnKey })
      .from(contactPii)
      .where(eq(contactPii.contactTargetId, row.id));
    expect(pii.map((p) => p.columnKey)).toEqual(['이메일']);
  });

  it('외주가 넣은 대상이 남은 설문도 통째로 지워진다 — 링크와 대상이 같은 문장에서 함께 지워진다', async () => {
    // 설문 하나를 따로 세워 하드 삭제한다(앱은 soft delete 지만 테스트·정리 스크립트는 하드 삭제한다).
    const otherId = crypto.randomUUID();
    await db.insert(surveys).values({
      id: otherId,
      title: '지울 조사',
      teamId: TEAM_ID,
      visibility: 'team',
      assignmentStatus: 'assigned',
      ownerUserId: OWNER_ID,
      createdBy: OWNER_ID,
      status: 'published',
      contactColumns: SCHEME,
    });
    const other = await issueAndSignInFor(otherId, '지울 링크');
    await linkClient(other).contacts.targets.add({ surveyId: otherId, attrs: { 기업명: 'x' } });
    await db.delete(surveys).where(eq(surveys.id, otherId));
    const left = await db
      .select({ id: contactTargets.id })
      .from(contactTargets)
      .where(eq(contactTargets.surveyId, otherId));
    expect(left).toEqual([]);
  });

  it('연구원이 넣은 대상은 넣은 링크가 비어 있다', async () => {
    const row = await owner.contacts.targets.add({ surveyId, attrs: { 기업명: '연구원기업' } });
    const [added] = await addedTargets();
    expect(added?.id).toBe(row.id);
    expect(added?.addedByLinkId).toBeNull();
    expect(await shareOf(A.linkId, [row.id])).toEqual([]);
  });
});
