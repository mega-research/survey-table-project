/**
 * 클라이언트 링크의 세션 — 접속부터 닫힘까지 (ADR-0029·0030) — 실 로컬 DB.
 *
 * 형제 `fieldwork-link.realdb.test.ts` 가 링크 행의 수명(발급·종류별 공존·탭 저장)을 지고,
 * 이 파일은 **클라이언트 링크로 들어온 사람에게 무엇이 보이는가**를 진다. 실 DB 인 이유는
 * 같다 — 종류 칸막이는 WHERE 이고, 닫힘은 설문 상태 조인이고, 세션 폐기는 컬럼 값의
 * 대조다. 목은 테스트가 정한 행을 돌려주므로 셋 다 무엇이든 통과한다.
 *
 * 축 여섯.
 *  ① 접속 — 맞는 비밀번호가 클라이언트 주체를 세우고, 쿠키가 **자기 콘솔 경로**에만 실린다.
 *  ② 입구 화면 — 조사 이름이 어떤 상태에서도 실리지 않는다.
 *  ③ 종류 칸막이 — 외주 링크의 토큰은 클라이언트 입구에서 없는 토큰이고, 클라이언트 쿠키의
 *     값을 외주 이름으로 바꿔 보내도 scoped 표면이 열리지 않는다.
 *  ④ 닫힘 — **중단에는 열려 있고** 종료·삭제·배치 대기·링크 종료에 닫힌다. 종료 취소와
 *     재발행은 같은 주소·같은 쿠키로 다시 연다.
 *  ⑤ 세션 폐기 — 비밀번호를 바꾸면 선 세션이 끊긴다.
 *  ⑥ 탭 — 연구원이 바꾸면 **같은 쿠키의 다음 요청**부터 반영된다.
 *  ⑦ 공존과 파티션 — 한 브라우저의 여러 세션이 섞이지 않고, 테스트 모드와 무관하게 real 이다.
 *  ⑧ 칩 셋 — 칩 하나씩 저장되고 0144 가 옛 행을 채운다.
 *  ⑨ 응답 내역 열 설정 — 저장 왕복 · 허용 밖 거부 · 낡은 version 은 CONFLICT · 외주 링크엔 없음.
 */
import { createRouterClient } from '@orpc/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import {
  surveyAccessLinks as surveyAccessLinksTable,
  surveys as surveysTable,
  teamMembers as teamMembersTable,
  teams as teamsTable,
  users as usersTable,
} from '@/db/schema';
import { readFieldworkLinkSessions } from '@/lib/auth/access-link-session';
import {
  authenticateAccessLink,
  authenticateClientLink,
  resolveClientLinkActor,
  resolveClientLinkEntry,
  resolveLinkActor,
} from '@/server/access-link';
import type { ORPCContext } from '@/server/context';
import { loadOperationsDataScope } from '@/server/data-scope';
import { setClosed } from '@/server/operations/services/control';
import { router } from '@/server/router';
import { loadSurveyAccess } from '@/server/survey-access';
import { accessLinks } from '@/server/workspace/procedures/access-links';
import {
  type ClientLinkTabs,
  clientLinkTabValues,
  DEFAULT_CLIENT_LINK_TABS,
  NO_CLIENT_LINK_TABS,
  normalizeClientLinkTabs,
} from '@/shared/contracts/workspace';
import { SCOPED_INPUTS, SCOPED_PATHS } from '@tests/helpers/scoped-surface-inputs';

// 이 브라우저가 「테스트 데이터 보기」를 켠 상태 — 담당 연구원은 테스트 모드가 켜진 설문에서 테스트 파티션을
// 본다(쿠키가 없으면 전역 플래그가 켜져 있어도 실데이터다 — server/data-scope). 링크 세션 쿠키는 이 목이 아니라
// 테스트가 만든 Headers(cookieHeaders)로 넘기므로 영향이 없다 — 쿠키가 켜져 있어도 링크 주체는 real 이어야 한다.
vi.mock('next/headers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/headers')>()),
  cookies: async () => ({
    get: (name: string) => (name.startsWith('ops-test-view-') ? { name, value: '1' } : undefined),
  }),
}));

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

const OWNER_ID = crypto.randomUUID();
const TEAM_ID = crypto.randomUUID();
const SURVEY_TITLE = '고객사 비공개 조사';
const PASSWORD = 'ClientPw2026';

/** 새 링크의 칩 — 응답 현황 · 상세 통계 · 설문 보기. */
const NEW_LINK_TABS: ClientLinkTabs = DEFAULT_CLIENT_LINK_TABS;

let surveyId = '';

const admin = createRouterClient(
  { accessLinks },
  {
    context: {
      db,
      user: {
        id: OWNER_ID,
        email: `client-link-${OWNER_ID}@example.com`,
        name: '링크발급자',
        status: 'active',
        isSuperadmin: false,
        userType: 'internal',
      },
    } satisfies ORPCContext,
  },
);

function cookieHeaders(...cookies: Array<{ name: string; value: string }>): Headers {
  return new Headers({ cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') });
}

/**
 * 탭 구성을 통째로 맞춘다 — 테스트 편의다.
 *
 * 저장 표면은 칩 하나씩만 받는다(낡은 화면의 저장이 남의 변경을 되돌리지 않게). 여기서는
 * 「이 구성일 때 무엇이 열리는가」를 묻는 것이 목적이라 네 칩을 차례로 맞춘다.
 */
async function setTabs(target: ClientLinkTabs): Promise<void> {
  for (const tab of clientLinkTabValues) {
    await admin.accessLinks.setClientTab({ surveyId, tab, enabled: target[tab] });
  }
}

/** 클라이언트 링크를 발급하고 접속까지 마친 세션 하나. */
async function issueAndSignIn() {
  const { link } = await admin.accessLinks.issue({ surveyId, kind: 'client', password: PASSWORD });
  const auth = await authenticateClientLink(link.token, PASSWORD);
  if (!auth.ok) throw new Error(`접속 실패: ${auth.reason}`);
  return { token: link.token, linkId: link.id, cookie: auth.cookie };
}

describe.skipIf(!isLocalDb)('클라이언트 링크 세션 (real local DB)', () => {
  beforeAll(async () => {
    if (!isLocalDb) return;
    await db.insert(usersTable).values({
      id: OWNER_ID,
      name: '링크발급자',
      email: `client-link-${OWNER_ID}@example.com`,
      emailVerified: true,
      status: 'active',
      userType: 'internal',
    });
    await db.insert(teamsTable).values({ id: TEAM_ID, name: `클라링크팀-${TEAM_ID.slice(0, 8)}` });
    await db
      .insert(teamMembersTable)
      .values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'leader' });
  });

  beforeEach(async () => {
    if (!isLocalDb) return;
    // 설문을 지우면 링크는 CASCADE 로 함께 사라진다 — 매 테스트가 빈 상태에서 시작한다.
    if (surveyId) await db.delete(surveysTable).where(eq(surveysTable.id, surveyId));
    surveyId = crypto.randomUUID();
    await db.insert(surveysTable).values({
      id: surveyId,
      title: SURVEY_TITLE,
      status: 'published',
      teamId: TEAM_ID,
      visibility: 'team',
      assignmentStatus: 'assigned',
      ownerUserId: OWNER_ID,
      createdBy: OWNER_ID,
    });
  });

  afterAll(async () => {
    if (!isLocalDb) return;
    if (surveyId) await db.delete(surveysTable).where(eq(surveysTable.id, surveyId));
    await db.delete(teamMembersTable).where(eq(teamMembersTable.teamId, TEAM_ID));
    await db.delete(teamsTable).where(eq(teamsTable.id, TEAM_ID));
    await db.delete(usersTable).where(eq(usersTable.id, OWNER_ID));
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ① 접속
  // ───────────────────────────────────────────────────────────────────────────

  it('맞는 비밀번호가 그 설문의 클라이언트 주체를 세운다 — 탭은 링크 행의 것이다', async () => {
    const { token, linkId, cookie } = await issueAndSignIn();
    expect(await resolveClientLinkActor(token, cookieHeaders(cookie))).toEqual({
      ok: true,
      actor: {
        kind: 'link',
        linkId,
        surveyId,
        linkKind: 'client',
        clientTabs: NEW_LINK_TABS,
      },
    });
  });

  it('쿠키가 자기 콘솔 경로에만 실린다 — RPC 주소에는 따라가지 않는다', async () => {
    const { token, cookie } = await issueAndSignIn();
    expect(cookie.name).toBe(`cl_${token}`);
    expect(cookie.path).toBe(`/client/${token}`);
  });

  it('없는 토큰과 틀린 비밀번호가 같은 답이다', async () => {
    const { token } = await issueAndSignIn();
    const wrong = await authenticateClientLink(token, 'WrongPw2026');
    const missing = await authenticateClientLink('noSuchToken_0123456789', PASSWORD);
    expect(wrong).toEqual({ ok: false, reason: 'denied' });
    expect(missing).toEqual(wrong);
  });

  it('세션이 설문의 현황 열람 둘만 연다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const resolved = await resolveClientLinkActor(token, cookieHeaders(cookie));
    if (!resolved.ok) throw new Error('세션이 서지 않았다');

    const access = await loadSurveyAccess(resolved.actor, surveyId);
    expect([...access.capabilities].sort()).toEqual(['operations.view', 'survey.view']);
    expect(access.guestTabs).toEqual(NEW_LINK_TABS);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ② 입구 화면 — 조사 이름이 없다
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 처음에는 외주 입구와 일부러 달라 이름을 싣지 않았다. 2026-12-02 외주처럼 이름을 보이게 했다
   * (ADR-0029 덧붙임) — 어느 설문 링크인지 고객사가 몰랐다. 설문 id 는 입구 RSC 가 직원 바로가기를
   * 정하는 재료다(`loadStaffConsoleShortcut`).
   */
  it('비밀번호 화면에 조사 이름과 설문 id 가 실린다', async () => {
    const { token } = await issueAndSignIn();
    expect(await resolveClientLinkEntry(token, new Headers())).toEqual({
      kind: 'password',
      surveyTitle: SURVEY_TITLE,
      surveyId,
    });
  });

  it('없는 토큰도 같은 비밀번호 화면이다 — 이름도 설문 id 도 없다', async () => {
    expect(await resolveClientLinkEntry('noSuchToken_0123456789', new Headers())).toEqual({
      kind: 'password',
      surveyTitle: null,
      surveyId: null,
    });
  });

  it('접속된 세션은 허용된 탭과 함께 나온다 — 입구가 첫 화면을 고르는 재료다', async () => {
    const { token, cookie } = await issueAndSignIn();
    expect(await resolveClientLinkEntry(token, cookieHeaders(cookie))).toEqual({
      kind: 'authenticated',
      tabs: NEW_LINK_TABS,
    });
  });

  it('닫힘 화면에도 조사 이름과 설문 id 가 실린다', async () => {
    const { token } = await issueAndSignIn();
    await setClosed({ surveyId, isClosed: true });
    expect(await resolveClientLinkEntry(token, new Headers())).toEqual({
      kind: 'closed',
      surveyTitle: SURVEY_TITLE,
      surveyId,
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ③ 종류 칸막이
  // ───────────────────────────────────────────────────────────────────────────

  it('외주 실사 링크의 토큰과 비밀번호로는 클라이언트 입구가 열리지 않는다', async () => {
    const { link, password } = await admin.accessLinks.issue({ surveyId, kind: 'fieldwork' });
    // 대조군 — 자기 입구에서는 열린다.
    expect((await authenticateAccessLink(link.token, password)).ok).toBe(true);

    expect(await authenticateClientLink(link.token, password)).toEqual({
      ok: false,
      reason: 'denied',
    });
    expect(await resolveClientLinkActor(link.token, new Headers())).toEqual({
      ok: false,
      reason: 'unknown',
    });
    // 종류가 어긋난 토큰은 없는 링크다 — 이름도 설문 id 도 새지 않는다.
    expect(await resolveClientLinkEntry(link.token, new Headers())).toEqual({
      kind: 'password',
      surveyTitle: null,
      surveyId: null,
    });
  });

  it('클라이언트 쿠키를 외주 세션 자리에 들고 와도 외주 콘솔이 열리지 않는다', async () => {
    const { token, cookie } = await issueAndSignIn();
    // 이름을 그대로 둔 것, 그리고 값만 외주 이름으로 옮긴 것 — 둘 다.
    for (const forged of [cookie, { name: `fw_${token}`, value: cookie.value }]) {
      expect(await resolveLinkActor(token, cookieHeaders(forged))).toEqual({
        ok: false,
        reason: 'unknown',
      });
    }
  });

  /**
   * 클라이언트 세션이 scoped 표면에 닿지 못하는 이유는 둘이다 — 쿠키가 RPC 주소에 실리지
   * 않고(경로), 실려도 세션 목록에 서지 않는다(접두). 여기서는 **둘 다 뚫렸다고 치고**
   * 세 번째 자물쇠를 본다: 값을 외주 이름으로 바꿔 세션 목록에 세워도, 그 토큰의 행이 외주
   * 종류가 아니라 세션이 무효다. 「열린 표면 0」이 구성이 아니라 판정으로도 참이다.
   */
  it.each(SCOPED_PATHS)('%s 는 클라이언트 세션으로 열리지 않는다', async (path) => {
    const { token, cookie } = await issueAndSignIn();
    const forged = cookieHeaders({ name: `fw_${token}`, value: cookie.value });
    const sessions = readFieldworkLinkSessions(forged);
    // 위조가 실제로 세션 목록까지 올라갔다 — 그렇지 않으면 아래 거부가 다른 이유로 난다.
    expect(sessions.map((s) => s.claim.surveyId)).toEqual([surveyId]);

    const client = createRouterClient(router, {
      context: { db, user: null, headers: forged, linkSessions: sessions } satisfies ORPCContext,
    });
    const call = path
      .split('.')
      .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], client) as (
      input: unknown,
    ) => Promise<unknown>;

    await expect(call({ surveyId, ...SCOPED_INPUTS[path] })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ④ 닫힘 — 중단에는 열려 있고 종료에 닫힌다
  // ───────────────────────────────────────────────────────────────────────────

  it('설문을 중단해도 열려 있다 — 같은 설문의 외주 링크는 닫힌다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const fieldwork = await admin.accessLinks.issue({ surveyId, kind: 'fieldwork' });
    const fieldworkAuth = await authenticateAccessLink(fieldwork.link.token, fieldwork.password);
    if (!fieldworkAuth.ok) throw new Error('외주 링크 접속 실패');

    await db.update(surveysTable).set({ isPaused: true }).where(eq(surveysTable.id, surveyId));

    // 클라이언트 — 선 세션도, 새 접속도, 판정도 그대로다.
    const resolved = await resolveClientLinkActor(token, cookieHeaders(cookie));
    expect(resolved).toMatchObject({ ok: true });
    expect((await authenticateClientLink(token, PASSWORD)).ok).toBe(true);
    if (!resolved.ok) throw new Error('세션이 서지 않았다');
    expect((await loadSurveyAccess(resolved.actor, surveyId)).capabilities.has('operations.view')).toBe(
      true,
    );
    // 외주 — 같은 순간 닫혀 있다. 이 대비가 「중단은 실사만 멈춘다」의 관찰 가능한 형태다.
    expect(
      await resolveLinkActor(fieldwork.link.token, cookieHeaders(fieldworkAuth.cookie)),
    ).toEqual({ ok: false, reason: 'closed' });
  });

  it('설문 종료가 닫고, 종료를 취소하면 같은 주소·같은 쿠키로 다시 열린다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const headers = cookieHeaders(cookie);

    await setClosed({ surveyId, isClosed: true });
    expect(await resolveClientLinkActor(token, headers)).toEqual({ ok: false, reason: 'closed' });
    expect(await authenticateClientLink(token, PASSWORD)).toEqual({ ok: false, reason: 'closed' });

    await setClosed({ surveyId, isClosed: false });
    expect(await resolveClientLinkActor(token, headers)).toMatchObject({ ok: true });
  });

  it('종료한 설문을 다시 발행하면 같은 주소·같은 쿠키로 다시 열린다', async () => {
    const { token, cookie } = await issueAndSignIn();
    await setClosed({ surveyId, isClosed: true });
    // 재발행이 하는 일은 상태를 published 로 되돌리는 것이다(발행 서비스의 계약).
    await db.update(surveysTable).set({ status: 'published' }).where(eq(surveysTable.id, surveyId));
    expect(await resolveClientLinkActor(token, cookieHeaders(cookie))).toMatchObject({ ok: true });
  });

  it('종료된 설문에서는 선 세션의 판정도 비어 있다 — 세션과 capability 가 함께 닫힌다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const resolved = await resolveClientLinkActor(token, cookieHeaders(cookie));
    if (!resolved.ok) throw new Error('세션이 서지 않았다');

    await setClosed({ surveyId, isClosed: true });
    // 세션 판정을 건너뛰고 주체를 그대로 들고 와도 판정 코어가 닫는다.
    const access = await loadSurveyAccess(resolved.actor, surveyId);
    expect([...access.capabilities]).toEqual([]);
  });

  it('soft delete 된 설문의 링크는 닫힌다', async () => {
    const { token, cookie } = await issueAndSignIn();
    await db
      .update(surveysTable)
      .set({ deletedAt: new Date() })
      .where(eq(surveysTable.id, surveyId));
    expect(await resolveClientLinkActor(token, cookieHeaders(cookie))).toEqual({
      ok: false,
      reason: 'closed',
    });
    expect(await resolveClientLinkEntry(token, new Headers())).toEqual({
      kind: 'closed',
      surveyTitle: SURVEY_TITLE,
      surveyId,
    });
  });

  it('배치 대기 설문의 링크는 닫힌다', async () => {
    const { token, cookie } = await issueAndSignIn();
    await db
      .update(surveysTable)
      .set({ teamId: null, assignmentStatus: 'assignment_pending' })
      .where(eq(surveysTable.id, surveyId));
    expect(await resolveClientLinkActor(token, cookieHeaders(cookie))).toEqual({
      ok: false,
      reason: 'closed',
    });
  });

  it('링크를 종료하면 닫히고, 같은 설문의 외주 링크는 살아 있다', async () => {
    const { token, cookie, linkId } = await issueAndSignIn();
    const fieldwork = await admin.accessLinks.issue({ surveyId, kind: 'fieldwork' });

    await admin.accessLinks.close({ surveyId, linkId });
    expect(await resolveClientLinkActor(token, cookieHeaders(cookie))).toEqual({
      ok: false,
      reason: 'closed',
    });
    expect((await authenticateAccessLink(fieldwork.link.token, fieldwork.password)).ok).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑤ 세션 폐기
  // ───────────────────────────────────────────────────────────────────────────

  it('비밀번호를 바꾸면 이미 들어와 있던 세션이 그 순간 끊긴다', async () => {
    const { token, cookie, linkId } = await issueAndSignIn();
    const headers = cookieHeaders(cookie);
    expect(await resolveClientLinkActor(token, headers)).toMatchObject({ ok: true });

    await admin.accessLinks.resetPassword({ surveyId, linkId, password: 'NextPw2026' });
    expect(await resolveClientLinkActor(token, headers)).toEqual({
      ok: false,
      reason: 'unauthenticated',
    });
    // 닫힌 것이 아니다 — 새 비밀번호로 다시 들어온다.
    expect(await resolveClientLinkEntry(token, headers)).toEqual({
      kind: 'password',
      surveyTitle: SURVEY_TITLE,
      surveyId,
    });
    expect((await authenticateClientLink(token, 'NextPw2026')).ok).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑥ 탭
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 탭이 쿠키에 실려 있었다면 이 테스트가 빨개진다 — 같은 쿠키로 다시 물었는데 답이
   * 바뀌어야 한다. 연구원이 화면을 닫았는데 클라이언트가 12시간 동안 계속 보는 일을 막는다.
   */
  it('연구원이 탭을 바꾸면 같은 쿠키의 다음 요청부터 반영된다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const headers = cookieHeaders(cookie);
    const widened = { ...NEW_LINK_TABS, progressReport: true, quota: true };

    await setTabs(widened);
    const afterWiden = await resolveClientLinkActor(token, headers);
    if (!afterWiden.ok) throw new Error('세션이 서지 않았다');
    expect((await loadSurveyAccess(afterWiden.actor, surveyId)).guestTabs).toEqual(widened);

    const narrowed = NO_CLIENT_LINK_TABS;
    await setTabs(narrowed);
    const afterNarrow = await resolveClientLinkActor(token, headers);
    if (!afterNarrow.ok) throw new Error('세션이 서지 않았다');
    const access = await loadSurveyAccess(afterNarrow.actor, surveyId);
    expect(access.guestTabs).toEqual(narrowed);
    // 칩을 전부 꺼도 capability 는 그대로다 — 칩은 capability 가 아니라 별도 축이다.
    expect([...access.capabilities].sort()).toEqual(['operations.view', 'survey.view']);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑦ 공존과 파티션
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 한 설문에 두 종류의 링크가 함께 서므로 한 브라우저가 같은 설문의 두 쿠키를 들 수 있다
   * (연구원이 둘 다 눌러 본 브라우저가 실제 상황이다). scoped 베이스는 설문 id 로 세션을
   * 고르는데, 두 쿠키가 한 목록에 서면 판정이 쿠키 순서에 달린다 — 순서를 양쪽으로 두드린다.
   */
  it('같은 설문의 외주 세션과 함께 있어도 외주의 scoped 표면이 종전대로 열린다', async () => {
    const mine = await issueAndSignIn();
    const fieldwork = await admin.accessLinks.issue({ surveyId, kind: 'fieldwork' });
    const fieldworkAuth = await authenticateAccessLink(fieldwork.link.token, fieldwork.password);
    if (!fieldworkAuth.ok) throw new Error('외주 링크 접속 실패');

    for (const order of [
      [mine.cookie, fieldworkAuth.cookie],
      [fieldworkAuth.cookie, mine.cookie],
    ]) {
      const headers = cookieHeaders(...order);
      const both = createRouterClient(router, {
        context: {
          db,
          user: null,
          headers,
          linkSessions: readFieldworkLinkSessions(headers),
        } satisfies ORPCContext,
      });
      await expect(
        both.contacts.idLists.create({ surveyId, ...SCOPED_INPUTS['contacts.idLists.create'] } as never),
      ).resolves.toBeDefined();
      // 클라이언트 세션도 자기 입구에서 그대로 선다.
      expect(await resolveClientLinkActor(mine.token, headers)).toMatchObject({ ok: true });
    }
  });

  it('여러 설문의 클라이언트 링크를 한 브라우저에서 열어도 섞이지 않는다', async () => {
    const mine = await issueAndSignIn();
    const neighbourId = crypto.randomUUID();
    await db.insert(surveysTable).values({
      id: neighbourId,
      title: '이웃 조사',
      status: 'published',
      teamId: TEAM_ID,
      visibility: 'team',
      assignmentStatus: 'assigned',
      ownerUserId: OWNER_ID,
      createdBy: OWNER_ID,
    });
    try {
      const { link } = await admin.accessLinks.issue({
        surveyId: neighbourId,
        kind: 'client',
        password: PASSWORD,
      });
      const neighbourAuth = await authenticateClientLink(link.token, PASSWORD);
      if (!neighbourAuth.ok) throw new Error('이웃 링크 접속 실패');

      const headers = cookieHeaders(mine.cookie, neighbourAuth.cookie);
      expect(await resolveClientLinkActor(mine.token, headers)).toMatchObject({
        ok: true,
        actor: { surveyId },
      });
      expect(await resolveClientLinkActor(link.token, headers)).toMatchObject({
        ok: true,
        actor: { surveyId: neighbourId },
      });
      // 이웃 쿠키만 들고 내 주소를 열면 접속 전이다 — 값을 내 이름으로 옮겨도 링크 id 가 다르다.
      const swapped = cookieHeaders({ name: mine.cookie.name, value: neighbourAuth.cookie.value });
      expect(await resolveClientLinkActor(mine.token, swapped)).toEqual({
        ok: false,
        reason: 'unauthenticated',
      });
    } finally {
      await db.delete(surveysTable).where(eq(surveysTable.id, neighbourId));
    }
  });

  it('테스트 모드를 켠 설문에서도 실 파티션을 본다', async () => {
    await db
      .update(surveysTable)
      .set({ testModeEnabled: true })
      .where(eq(surveysTable.id, surveyId));
    const { token, cookie } = await issueAndSignIn();
    const resolved = await resolveClientLinkActor(token, cookieHeaders(cookie));
    if (!resolved.ok) throw new Error('세션이 서지 않았다');

    // 담당 연구원은 test 를 보는 설문이다 — 그 상태에서 클라이언트가 test 를 보면 고객사가
    // 연습용 숫자를 실적으로 읽는다.
    expect(await loadOperationsDataScope(surveyId, resolved.actor)).toBe('real');
    expect(
      await loadOperationsDataScope(surveyId, {
        id: OWNER_ID,
        isSuperadmin: false,
        userType: 'internal',
      }),
    ).toBe('test');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑧ 칩 셋 (.scratch/client-link-response-list 티켓 01)
  // ───────────────────────────────────────────────────────────────────────────

  it('설문 보기 칩 하나를 끄면 그 칩만 바뀌고 선 세션은 끊기지 않는다', async () => {
    const { token, cookie } = await issueAndSignIn();
    const view = await admin.accessLinks.setClientTab({ surveyId, tab: 'preview', enabled: false });
    expect(view.clientTabs).toEqual({ ...NEW_LINK_TABS, preview: false });

    const resolved = await resolveClientLinkActor(token, cookieHeaders(cookie));
    if (!resolved.ok) throw new Error('세션이 끊겼다');
    expect(resolved.actor).toMatchObject({ clientTabs: { ...NEW_LINK_TABS, preview: false } });
  });

  /**
   * 칩이 생기기 전에 저장된 행은 네 키뿐이다. 정규화가 「키 없음 = false」라 그대로 두면 설문
   * 보기·상세 통계가 조용히 꺼진다 — 0144 가 두 키를 켜 둔다. 이미 끈 값은 덮지 않는다.
   */
  it('0144 가 칩 이전의 행에 설문 보기·상세 통계를 켜 두고, 끈 값은 덮지 않는다', async () => {
    const { linkId } = await issueAndSignIn();
    const legacy = { overview: true, progressReport: false, contactsMasked: true, quota: false };
    await db
      .update(surveyAccessLinksTable)
      .set({ clientTabs: legacy as never })
      .where(eq(surveyAccessLinksTable.id, linkId));

    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0144_client_link_tabs_backfill.sql'),
      'utf8',
    );
    await db.execute(sql.raw(migration));
    const [after] = await db
      .select({ clientTabs: surveyAccessLinksTable.clientTabs })
      .from(surveyAccessLinksTable)
      .where(eq(surveyAccessLinksTable.id, linkId));
    expect(normalizeClientLinkTabs(after?.clientTabs)).toEqual({
      ...legacy,
      preview: true,
      overviewDetail: true,
      responses: false,
      // 0144 뒤에 생긴 딸린 칩 — 옛 행에는 키가 없어 꺼진 채다(0144 가 채우지 않는다).
      responsesExport: false,
      responseView: false,
    });

    // 연구원이 끈 설문 보기는 다시 돌려도 꺼진 채다(재적용 안전).
    await admin.accessLinks.setClientTab({ surveyId, tab: 'preview', enabled: false });
    await db.execute(sql.raw(migration));
    const [again] = await db
      .select({ clientTabs: surveyAccessLinksTable.clientTabs })
      .from(surveyAccessLinksTable)
      .where(eq(surveyAccessLinksTable.id, linkId));
    expect(normalizeClientLinkTabs(again?.clientTabs).preview).toBe(false);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑨ 응답 내역 열 설정 (.scratch/client-link-response-list 티켓 04)
  // ───────────────────────────────────────────────────────────────────────────

  it('새 링크는 기본 열과 version 0 이고, 저장하면 순서 그대로 version 1 로 돌아온다', async () => {
    await issueAndSignIn();
    const initial = await admin.accessLinks.clientResponseColumns({ surveyId });
    expect(initial.keys).toEqual([
      'sys.idx',
      'sys.status',
      'sys.startedAt',
      'sys.completedAt',
      'sys.totalSeconds',
    ]);
    expect(initial.version).toBe(0);
    // IP 해시는 후보에서부터 없다.
    expect(initial.candidates.map((c) => c.key)).not.toContain('sys.ipHash');

    // 순번을 빼고 보내도 맨 앞에 선다.
    const saved = await admin.accessLinks.setClientResponseColumns({
      surveyId,
      keys: ['sys.completedAt', 'sys.status'],
      expectedVersion: 0,
    });
    expect(saved).toMatchObject({
      keys: ['sys.idx', 'sys.completedAt', 'sys.status'],
      version: 1,
    });
    expect(await admin.accessLinks.clientResponseColumns({ surveyId })).toMatchObject({
      keys: ['sys.idx', 'sys.completedAt', 'sys.status'],
      version: 1,
    });
  });

  it('보일 수 없는 열이 하나라도 있으면 저장하지 않고 거부한다 — 조용히 빼지 않는다', async () => {
    await issueAndSignIn();
    for (const bad of ['sys.ipHash', 'pii.담당자', 'answer.00000000-0000-4000-8000-000000000000']) {
      await expect(
        admin.accessLinks.setClientResponseColumns({
          surveyId,
          keys: ['sys.status', bad],
          expectedVersion: 0,
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(await admin.accessLinks.clientResponseColumns({ surveyId })).toMatchObject({
      version: 0,
    });
  });

  it('두 연구원이 같은 설정을 불러와 저장하면 뒤에 저장한 쪽이 CONFLICT 다 — 남이 뺀 열이 되살아나지 않는다', async () => {
    await issueAndSignIn();
    const a = await admin.accessLinks.clientResponseColumns({ surveyId });
    const b = await admin.accessLinks.clientResponseColumns({ surveyId });

    // A 가 소요시간을 뺐다.
    await admin.accessLinks.setClientResponseColumns({
      surveyId,
      keys: a.keys.filter((key) => key !== 'sys.totalSeconds'),
      expectedVersion: a.version,
    });
    // B 의 화면은 아직 소요시간이 있는 낡은 설정이다 — 그대로 저장하면 A 가 뺀 열이 되살아난다.
    await expect(
      admin.accessLinks.setClientResponseColumns({
        surveyId,
        keys: [...b.keys, 'sys.platform'],
        expectedVersion: b.version,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const now = await admin.accessLinks.clientResponseColumns({ surveyId });
    expect(now.version).toBe(1);
    expect(now.keys).not.toContain('sys.totalSeconds');
    expect(now.keys).not.toContain('sys.platform');
  });

  it('같은 version 의 저장이 동시에 와도 하나만 이긴다 — 행 잠금 아래에서 version 을 다시 본다', async () => {
    await issueAndSignIn();
    const results = await Promise.allSettled([
      admin.accessLinks.setClientResponseColumns({
        surveyId,
        keys: ['sys.status'],
        expectedVersion: 0,
      }),
      admin.accessLinks.setClientResponseColumns({
        surveyId,
        keys: ['sys.platform'],
        expectedVersion: 0,
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT' });
    expect((await admin.accessLinks.clientResponseColumns({ surveyId })).version).toBe(1);
  });

  it('외주 링크만 있는 설문에서는 열 설정이 없다(NotFound) — 외주 행에 쓰지 않는다', async () => {
    await admin.accessLinks.issue({ surveyId, kind: 'fieldwork', password: PASSWORD });
    await expect(admin.accessLinks.clientResponseColumns({ surveyId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      admin.accessLinks.setClientResponseColumns({ surveyId, keys: [], expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const rows = await db
      .select({ columns: surveyAccessLinksTable.clientResponseColumns })
      .from(surveyAccessLinksTable)
      .where(eq(surveyAccessLinksTable.surveyId, surveyId));
    expect(rows.map((r) => r.columns)).toEqual([null]);
  });

  it('열을 저장해도 선 세션은 끊기지 않고, 칩 저장이 열 설정을 건드리지 않는다', async () => {
    const { token, cookie } = await issueAndSignIn();
    await admin.accessLinks.setClientResponseColumns({
      surveyId,
      keys: ['sys.status'],
      expectedVersion: 0,
    });
    expect((await resolveClientLinkActor(token, cookieHeaders(cookie))).ok).toBe(true);

    await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
    expect(await admin.accessLinks.clientResponseColumns({ surveyId })).toMatchObject({
      keys: ['sys.idx', 'sys.status'],
      version: 1,
    });
  });

  it('외주 링크 행에는 열 설정을 담을 수 없다 — 0148 CHECK', async () => {
    await admin.accessLinks.issue({ surveyId, kind: 'fieldwork', password: PASSWORD });
    await expect(
      db
        .update(surveyAccessLinksTable)
        .set({ clientResponseColumns: { version: 1, keys: ['sys.idx'] } })
        .where(eq(surveyAccessLinksTable.surveyId, surveyId)),
    ).rejects.toThrow();
  });
});
