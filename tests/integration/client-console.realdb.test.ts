/**
 * 클라이언트 링크 콘솔 — 무엇이 열리고 무엇이 오지 않는가 (ADR-0029) — 실 로컬 DB.
 *
 * 본보기는 `guest-console.realdb.test.ts` 다. 화면은 한 벌이고(`app/_client-console`) 입구만
 * 둘이라, 이 스위트가 묻는 것은 **링크 입구의 관문**이다.
 *  ① **탭 관문** — 연구원이 켠 탭만 열리고, 끄면 같은 세션의 다음 요청부터 닫힌다.
 *     미리보기는 탭을 묻지 않는다.
 *  ② **거부의 두 갈래** — 접속 전·세션 끊김·닫힘은 **입구로 보내고**(거기서 비밀번호를 다시
 *     받거나 닫힘을 안내한다), 탭 밖은 **notFound** 다. 갈라 말하지 않는 것은 뒤쪽이다:
 *     주소 조작으로 탭 구성이 확인되면 안 된다.
 *  ③ **중단과 종료** — 중단 중에도 콘솔이 열리고 화면 머리가 「일시중지」를 말한다. 종료하면
 *     다음 요청에서 입구로 간다.
 *  ④ **칸막이** — 다른 링크의 쿠키, 외주 실사 링크의 토큰으로는 아무것도 열리지 않는다.
 *  ⑤ **마스킹 투영** — 조사 대상 표에 원문·암호문·초대 토큰·컨택 id·메일 열이 오지 않는다.
 *  ⑥ **응답 내역은 직원 화면과 한 벌**(ADR-0047) — 직원 컬럼 설정·검색·필터·정렬 그대로(개인정보 열 포함),
 *     다만 응답 id·조사 대상 id 는 불투명한 값으로 바뀌어 나간다. 엑셀·헤더 깔때기 값 목록도 같은 관문.
 *
 * 실 DB 인 이유: 관문의 입력이 전부 조인 결과다(링크 행 × 설문 상태 × 탭 컬럼). 목이
 * 돌려주는 행은 테스트가 정한 행이라 조건이 무엇이든 통과한다.
 */
import { createRouterClient } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import {
  contactPii as contactPiiTable,
  contactTargets as contactTargetsTable,
  surveyResponses as responsesTable,
  surveys as surveysTable,
  surveyVersions as versionsTable,
  teamMembers as teamMembersTable,
  teams as teamsTable,
  users as usersTable,
} from '@/db/schema';
import type { ORPCContext } from '@/server/context';
import { buildPiiRows } from '@/lib/crypto/contact-pii-repo';
import { FILTER_SOURCE } from '@/lib/operations/filter-shared';
import { LAST_QUESTION_HEADER } from '@/lib/operations/response-list-sheet';
import { FIELDWORK_SHARE_ALL } from '@/server/fieldwork-share-scope';
import {
  decodeClientResponseViewKey,
  encodeClientResponseViewKey,
} from '@/server/operations/services/client-responses';
import {
  type ClientLinkTabs,
  clientLinkTabValues,
  DEFAULT_CLIENT_LINK_TABS,
  NO_CLIENT_LINK_TABS,
} from '@/shared/contracts/workspace';

const requestState = vi.hoisted(() => ({ headers: new Headers() }));

// 관문은 요청 헤더에서 쿠키를 읽는다 — vitest 에는 요청 컨텍스트가 없어 그 자리만 세운다.
vi.mock('next/headers', () => ({ headers: async () => requestState.headers }));

// notFound·redirect 는 던지는 신호다. 실제 Next 런타임과 같은 방향이라 단언이 성립한다.
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

const { assertClientLinkPageAccess } = await import('@/server/page-client-link-access');
const { authenticateAccessLink, authenticateClientLink } = await import('@/server/access-link');
const { setClosed } = await import('@/server/operations/services/control');
const { listGuestContacts } = await import('@/server/read-models/guest-contacts');
const { getClientSurveyHeader } = await import('@/server/read-models/guest-surveys');
const { accessLinks } = await import('@/server/workspace/procedures/access-links');

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

const OWNER_ID = crypto.randomUUID();
const TEAM_ID = crypto.randomUUID();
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
        email: `client-console-${OWNER_ID}@example.com`,
        name: '링크발급자',
        status: 'active',
        isSuperadmin: false,
        userType: 'internal',
      },
    } satisfies ORPCContext,
  },
);

function signInAs(...cookies: Array<{ name: string; value: string }>): void {
  requestState.headers = new Headers({
    cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
  });
}

async function seedSurvey(title: string): Promise<string> {
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await db.insert(surveysTable).values({
    id,
    title,
    status: 'published',
    teamId: TEAM_ID,
    visibility: 'team',
    assignmentStatus: 'assigned',
    ownerUserId: OWNER_ID,
    createdBy: OWNER_ID,
  });
  // 발행된 설문이어야 진행 상태가 「미발행」으로 접히지 않는다 — 판정이 배포 버전을 본다.
  await db.insert(versionsTable).values({
    id: versionId,
    surveyId: id,
    versionNumber: 1,
    status: 'published',
    snapshot: {} as never,
  });
  await db.update(surveysTable).set({ currentVersionId: versionId }).where(eq(surveysTable.id, id));
  return id;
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

/** 클라이언트 링크를 발급하고, 그 세션의 쿠키를 요청에 실은 상태로 만든다. */
async function issueAndEnter(target = surveyId) {
  const { link } = await admin.accessLinks.issue({
    surveyId: target,
    kind: 'client',
    password: PASSWORD,
  });
  const auth = await authenticateClientLink(link.token, PASSWORD);
  if (!auth.ok) throw new Error(`접속 실패: ${auth.reason}`);
  signInAs(auth.cookie);
  return { token: link.token, linkId: link.id, cookie: auth.cookie };
}

describe.skipIf(!isLocalDb)('클라이언트 링크 콘솔 (real local DB)', () => {
  beforeAll(async () => {
    if (!isLocalDb) return;
    await db.insert(usersTable).values({
      id: OWNER_ID,
      name: '링크발급자',
      email: `client-console-${OWNER_ID}@example.com`,
      emailVerified: true,
      status: 'active',
      userType: 'internal',
    });
    await db.insert(teamsTable).values({ id: TEAM_ID, name: `클라콘솔팀-${TEAM_ID.slice(0, 8)}` });
    await db
      .insert(teamMembersTable)
      .values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'leader' });
  });

  beforeEach(async () => {
    if (!isLocalDb) return;
    if (surveyId) await db.delete(surveysTable).where(eq(surveysTable.id, surveyId));
    surveyId = await seedSurvey('고객사 열람 조사');
    requestState.headers = new Headers();
  });

  afterAll(async () => {
    if (!isLocalDb) return;
    if (surveyId) await db.delete(surveysTable).where(eq(surveysTable.id, surveyId));
    await db.delete(teamMembersTable).where(eq(teamMembersTable.teamId, TEAM_ID));
    await db.delete(teamsTable).where(eq(teamsTable.id, TEAM_ID));
    await db.delete(usersTable).where(eq(usersTable.id, OWNER_ID));
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ① 탭 관문
  // ───────────────────────────────────────────────────────────────────────────

  describe('탭 관문', () => {
    it('허용된 탭은 통과하고, 관문이 설문 id 와 탭 구성을 돌려준다', async () => {
      const { token, linkId } = await issueAndEnter();
      // 설문 id 는 주소가 아니라 링크 행에서 나온다 — 화면이 다른 설문을 지목할 길이 없다.
      // 승인한 링크 id 도 돌려준다 — 열 설정·조회 키를 그 링크로 묶는다.
      await expect(assertClientLinkPageAccess(token, 'overview')).resolves.toEqual({
        surveyId,
        linkId,
        tabs: NEW_LINK_TABS,
      });
    });

    it.each(['progressReport', 'contactsMasked', 'quota'] as const)(
      '켜지 않은 탭 %s 는 notFound 다',
      async (tab) => {
        const { token } = await issueAndEnter();
        await expect(assertClientLinkPageAccess(token, tab)).rejects.toThrow('NEXT_NOT_FOUND');
      },
    );

    it('설문 보기는 새 링크에서 켜져 있다 — 현황 탭을 전부 꺼도', async () => {
      const { token } = await issueAndEnter();
      await setTabs({ ...NO_CLIENT_LINK_TABS, preview: true });
      await expect(assertClientLinkPageAccess(token, 'preview')).resolves.toMatchObject({
        surveyId,
      });
      await expect(assertClientLinkPageAccess(token, 'overview')).rejects.toThrow(
        'NEXT_NOT_FOUND',
      );
    });

    it('설문 보기 칩을 끄면 미리보기 주소가 notFound 다 — 버튼만 감추지 않는다', async () => {
      const { token } = await issueAndEnter();
      await admin.accessLinks.setClientTab({ surveyId, tab: 'preview', enabled: false });
      await expect(assertClientLinkPageAccess(token, 'preview')).rejects.toThrow(
        'NEXT_NOT_FOUND',
      );
      // 다른 칩은 그대로다 — 칩 하나만 바뀐다.
      await expect(assertClientLinkPageAccess(token, 'overview')).resolves.toMatchObject({
        tabs: { ...NEW_LINK_TABS, preview: false },
      });
    });

    it('칩이 전부 꺼져도 셸(탭 없는 관문)은 열린다 — 빈 안내를 그릴 자리다', async () => {
      const { token, linkId } = await issueAndEnter();
      await setTabs(NO_CLIENT_LINK_TABS);
      await expect(assertClientLinkPageAccess(token)).resolves.toEqual({
        surveyId,
        linkId,
        tabs: NO_CLIENT_LINK_TABS,
      });
    });

    /**
     * 「화면이 탭을 안 그린다」와 「주소를 직접 쳐도 막힌다」는 다른 문제다. 같은 쿠키로 다시
     * 물었는데 답이 바뀌어야 한다 — 탭이 쿠키에 실려 있었다면 여기서 빨개진다.
     */
    it('연구원이 탭을 켜고 끄면 같은 세션의 다음 요청부터 반영된다', async () => {
      const { token } = await issueAndEnter();
      await expect(assertClientLinkPageAccess(token, 'quota')).rejects.toThrow('NEXT_NOT_FOUND');

      await admin.accessLinks.setClientTab({ surveyId, tab: 'quota', enabled: true });
      await expect(assertClientLinkPageAccess(token, 'quota')).resolves.toMatchObject({
        tabs: { quota: true },
      });

      await admin.accessLinks.setClientTab({ surveyId, tab: 'quota', enabled: false });
      await expect(assertClientLinkPageAccess(token, 'quota')).rejects.toThrow('NEXT_NOT_FOUND');
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ② 거부의 두 갈래 — 입구로 보내기
  // ───────────────────────────────────────────────────────────────────────────

  describe('접속 전·세션 끊김은 입구로 보낸다', () => {
    it('쿠키가 없으면 입구다 — notFound 로 접으면 「링크가 죽었다」로 읽힌다', async () => {
      const { token } = await issueAndEnter();
      requestState.headers = new Headers();
      await expect(assertClientLinkPageAccess(token, 'overview')).rejects.toThrow(
        `REDIRECT:/client/${token}`,
      );
    });

    it('없는 토큰도 입구다 — 존재를 갈라 말하지 않는다', async () => {
      await expect(
        assertClientLinkPageAccess('noSuchToken_0123456789', 'overview'),
      ).rejects.toThrow('REDIRECT:/client/noSuchToken_0123456789');
    });

    it('비밀번호가 바뀌면 선 세션이 입구로 돌아간다', async () => {
      const { token, linkId } = await issueAndEnter();
      await admin.accessLinks.resetPassword({ surveyId, linkId, password: 'NextPw2026' });
      await expect(assertClientLinkPageAccess(token, 'overview')).rejects.toThrow(
        `REDIRECT:/client/${token}`,
      );
    });

    it('링크를 종료하면 입구로 돌아간다', async () => {
      const { token, linkId } = await issueAndEnter();
      await admin.accessLinks.close({ surveyId, linkId });
      await expect(assertClientLinkPageAccess(token)).rejects.toThrow(`REDIRECT:/client/${token}`);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ③ 중단과 종료
  // ───────────────────────────────────────────────────────────────────────────

  describe('중단에는 열려 있고 종료에 닫힌다', () => {
    it('중단 중에도 콘솔이 열리고 화면 머리가 일시중지를 말한다', async () => {
      const { token } = await issueAndEnter();
      await db.update(surveysTable).set({ isPaused: true }).where(eq(surveysTable.id, surveyId));

      await expect(assertClientLinkPageAccess(token, 'overview')).resolves.toMatchObject({
        surveyId,
      });
      expect(await getClientSurveyHeader(surveyId)).toMatchObject({
        title: '고객사 열람 조사',
        lifecycle: 'paused',
      });
    });

    it('종료하면 다음 요청에서 입구로 가고, 종료를 취소하면 같은 쿠키로 다시 열린다', async () => {
      const { token } = await issueAndEnter();
      await setClosed({ surveyId, isClosed: true });
      for (const tab of ['overview', undefined] as const) {
        await expect(assertClientLinkPageAccess(token, tab)).rejects.toThrow(
          `REDIRECT:/client/${token}`,
        );
      }

      await setClosed({ surveyId, isClosed: false });
      await expect(assertClientLinkPageAccess(token, 'overview')).resolves.toMatchObject({
        surveyId,
      });
    });

    it('삭제된 설문의 콘솔은 입구로 간다', async () => {
      const { token } = await issueAndEnter();
      await db
        .update(surveysTable)
        .set({ deletedAt: new Date() })
        .where(eq(surveysTable.id, surveyId));
      await expect(assertClientLinkPageAccess(token, 'overview')).rejects.toThrow(
        `REDIRECT:/client/${token}`,
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ④ 칸막이
  // ───────────────────────────────────────────────────────────────────────────

  describe('다른 링크로는 열리지 않는다', () => {
    it('이웃 설문 링크의 쿠키로 이 주소를 열면 입구다 — 이름을 바꿔 실어도 같다', async () => {
      const mine = await issueAndEnter();
      const neighbourId = await seedSurvey('이웃 조사');
      try {
        const neighbour = await issueAndEnter(neighbourId);

        // 이웃 쿠키만 든 브라우저.
        signInAs(neighbour.cookie);
        await expect(assertClientLinkPageAccess(mine.token, 'overview')).rejects.toThrow(
          `REDIRECT:/client/${mine.token}`,
        );
        // 이웃 쿠키의 값을 내 링크의 이름으로 옮겨 실은 요청.
        signInAs({ name: mine.cookie.name, value: neighbour.cookie.value });
        await expect(assertClientLinkPageAccess(mine.token, 'overview')).rejects.toThrow(
          `REDIRECT:/client/${mine.token}`,
        );
        // 대조군 — 각자의 주소에서는 각자의 설문이 열린다.
        signInAs(mine.cookie, neighbour.cookie);
        await expect(assertClientLinkPageAccess(mine.token, 'overview')).resolves.toMatchObject({
          surveyId,
        });
        await expect(
          assertClientLinkPageAccess(neighbour.token, 'overview'),
        ).resolves.toMatchObject({ surveyId: neighbourId });
      } finally {
        await db.delete(surveysTable).where(eq(surveysTable.id, neighbourId));
      }
    });

    it('외주 실사 링크의 토큰과 세션으로는 클라이언트 콘솔이 열리지 않는다', async () => {
      const fieldwork = await admin.accessLinks.issue({ surveyId, kind: 'fieldwork' });
      const auth = await authenticateAccessLink(fieldwork.link.token, fieldwork.password);
      if (!auth.ok) throw new Error('외주 링크 접속 실패');

      signInAs(auth.cookie, { name: `cl_${fieldwork.link.token}`, value: auth.cookie.value });
      await expect(
        assertClientLinkPageAccess(fieldwork.link.token, 'overview'),
      ).rejects.toThrow(`REDIRECT:/client/${fieldwork.link.token}`);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑤ 마스킹 투영 — 무엇이 도착하지 않는가
  // ───────────────────────────────────────────────────────────────────────────

  describe('조사 대상 마스킹본', () => {
    let targetId = '';

    beforeEach(async () => {
      if (!isLocalDb) return;
      await db
        .update(surveysTable)
        .set({
          // 테스트 모드를 켠 설문이다 — 그래도 클라이언트가 보는 것은 실 파티션이어야 한다.
          testModeEnabled: true,
          contactColumns: {
            version: 1,
            headerRow: 1,
            columns: [
              { key: 'resid', label: '시스템ID', source: 'system.resid', order: 0 },
              { key: '기관명', label: '기관명', source: 'attrs.기관명', order: 1 },
              { key: '연락처', label: '연락처', source: 'pii.연락처', order: 2, piiType: 'phone' },
              { key: 'mail', label: '메일', source: 'system.email_count', order: 3 },
            ],
          },
        })
        .where(eq(surveysTable.id, surveyId));

      targetId = crypto.randomUUID();
      await db.insert(contactTargetsTable).values({
        id: targetId,
        surveyId,
        resid: 1,
        isTest: false,
        inviteCode: targetId.slice(0, 8),
        attrs: { 기관명: '한국물류협회' },
      });
      await db.insert(contactPiiTable).values({
        contactTargetId: targetId,
        fieldType: 'phone',
        columnKey: '연락처',
        cipher: 'ciphertext-not-read-by-list',
        blindIndex: 'blind-index',
        maskHint: '010-****-5678',
      });
    });

    it('관문을 지난 화면이 읽는 표에 원문·암호문·초대 토큰·컨택 id·메일 열이 없다', async () => {
      const { token } = await issueAndEnter();
      await admin.accessLinks.setClientTab({ surveyId, tab: 'contactsMasked', enabled: true });
      const viewer = await assertClientLinkPageAccess(token, 'contactsMasked');
      const [stored] = await db
        .select({ inviteToken: contactTargetsTable.inviteToken })
        .from(contactTargetsTable)
        .where(eq(contactTargetsTable.id, targetId));

      // 화면이 하는 것과 같은 호출이다 — 관문이 돌려준 설문 id 로 읽는다.
      const page = await listGuestContacts(viewer.surveyId, 1);
      const serialized = JSON.stringify(page);

      expect(page.columns).toEqual(['시스템ID', '기관명', '연락처']);
      // 실 파티션의 행이 보인다(테스트 모드와 무관) — 마스킹 힌트와 일반 attrs 만.
      expect(page.rows[0]?.cells).toEqual(expect.arrayContaining(['한국물류협회', '010-****-5678']));
      expect(serialized).not.toContain('ciphertext-not-read-by-list');
      expect(serialized).not.toContain(stored?.inviteToken ?? 'no-token');
      expect(serialized).not.toContain(targetId);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // ⑥ 응답 내역 — 보기 전용 투영 (.scratch/client-link-response-list 티켓 03)
  // ───────────────────────────────────────────────────────────────────────────

  describe('응답 내역', () => {
    // 클라이언트에게 가면 안 되는 값 — 직렬화 결과에 문자열로도 없어야 한다.
    const SECRET_IP = 'iphash-not-for-client';
    const SECRET_EUID = 'euid-not-chosen-column';
    const SECRET_ATTR = '고르지않은기관명';
    let targetId = '';
    let responseIds: string[] = [];

    beforeEach(async () => {
      if (!isLocalDb) return;
      targetId = crypto.randomUUID();
      await db.insert(contactTargetsTable).values({
        id: targetId,
        surveyId,
        resid: 1,
        isTest: false,
        inviteCode: targetId.slice(0, 8),
        attrs: { 기관명: SECRET_ATTR },
      });
      const completed = crypto.randomUUID();
      const dropped = crypto.randomUUID();
      const deleted = crypto.randomUUID();
      const test = crypto.randomUUID();
      responseIds = [completed, dropped, deleted, test];
      const base = { surveyId, questionResponses: {} };
      await db.insert(responsesTable).values([
        {
          ...base,
          id: completed,
          sessionId: crypto.randomUUID(),
          status: 'completed',
          isCompleted: true,
          contactTargetId: targetId,
          ipHash: SECRET_IP,
          metadata: { entryParams: { euid: SECRET_EUID } },
          startedAt: new Date('2026-10-26T12:00:00Z'),
          completedAt: new Date('2026-10-26T12:47:00Z'),
          totalSeconds: 2820,
        },
        {
          ...base,
          id: dropped,
          sessionId: crypto.randomUUID(),
          status: 'drop',
          visibleStepIndex: 3,
          visibleStepTotal: 33,
          startedAt: new Date('2026-10-26T13:00:00Z'),
        },
        {
          ...base,
          id: deleted,
          sessionId: crypto.randomUUID(),
          status: 'completed',
          isCompleted: true,
          deletedAt: new Date(),
        },
        { ...base, id: test, sessionId: crypto.randomUUID(), status: 'completed', isTest: true },
      ]);
    });

    // ── ADR-0047: 직원 응답 내역과 같은 본문 ────────────────────────────────────
    // 연구원의 직원 컬럼 설정 — 명단 일반 열·개인정보 열·브라우저 ID 가 켜져 있다.
    const PHONE = '010-2468-1357';
    async function seedStaffColumns(): Promise<void> {
      await db
        .update(surveysTable)
        .set({
          contactColumns: {
            version: 1,
            headerRow: 1,
            columns: [
              { key: 'resid', label: '시스템ID', source: 'system.resid', order: 0 },
              { key: '기관명', label: '기관명', source: 'attrs.기관명', order: 1 },
              { key: '연락처', label: '연락처', source: 'pii.연락처', order: 2, piiType: 'phone' },
            ],
          },
          profileColumns: {
            version: 1,
            columns: [
              { key: 'sys.idx', label: '순번', order: 0 },
              { key: 'attrs.기관명', label: '업소명', order: 1 },
              { key: 'pii.연락처', label: '연락처', order: 2 },
              { key: 'sys.deviceId', label: '브라우저 ID', order: 3 },
              { key: 'sys.status', label: '상태', order: 4 },
            ],
          },
        })
        .where(eq(surveysTable.id, surveyId));
      await db.insert(contactPiiTable).values(
        buildPiiRows(targetId, [{ columnKey: '연락처', fieldType: 'phone', plain: PHONE }]),
      );
      await db
        .update(responsesTable)
        .set({ deviceId: 'device-abcdef-1234' })
        .where(eq(responsesTable.id, responseIds[0]!));
    }

    type Node = { type?: unknown; props?: Record<string, unknown> } | null | undefined;
    /** 서버 컴포넌트가 돌려준 트리에서 조건에 맞는 요소를 모두 찾는다(실행하지 않은 하위 컴포넌트는 그대로 둔다). */
    function findAll(node: unknown, pred: (n: Node) => boolean, out: Node[] = []): Node[] {
      if (Array.isArray(node)) {
        for (const child of node) findAll(child, pred, out);
        return out;
      }
      if (node === null || typeof node !== 'object') return out;
      const n = node as Node;
      if (pred(n)) out.push(n);
      findAll(n?.props?.['children'], pred, out);
      return out;
    }

    /** 클라이언트 응답 내역 페이지를 그리고, 브라우저로 가는 표 props 와 내려받기 링크를 꺼낸다. */
    async function openClientResponses(token: string, searchParams: Record<string, string> = {}) {
      const { default: Page } = await import('@/app/client/[token]/(console)/responses/page');
      const { ProfilesScreen } = await import('@/app/_operations/profiles-screen');
      const { ProfilesTable } = await import('@/features/operations/profiles/profiles-table');
      const page = await Page({
        params: Promise.resolve({ token }),
        searchParams: Promise.resolve(searchParams),
      });
      const [screen] = findAll(page, (n) => n?.type === ProfilesScreen);
      if (!screen) throw new Error('ProfilesScreen 없음');
      const tree = await ProfilesScreen(screen.props as unknown as Parameters<typeof ProfilesScreen>[0]);
      const [table] = findAll(tree, (n) => n?.type === ProfilesTable);
      const exportLinks = findAll(tree, (n) => n?.type === 'a' && n.props?.['download'] === true);
      return {
        table: (table?.props ?? null) as Parameters<typeof ProfilesTable>[0] | null,
        exportHref: (exportLinks[0]?.props?.['href'] as string | undefined) ?? null,
        tree,
      };
    }

    /** 같은 주소 조건으로 직원 화면(내부 콘솔)이 표에 넘기는 행 — 대조 기준. */
    async function staffRows(searchParams: Record<string, string> = {}) {
      const { ProfilesScreen } = await import('@/app/_operations/profiles-screen');
      const { ProfilesTable } = await import('@/features/operations/profiles/profiles-table');
      const tree = await ProfilesScreen({
        surveyId,
        basePath: `/surveys/${surveyId}/operations`,
        viewer: { kind: 'console', capabilities: new Set(['responses.view']) },
        scope: 'real',
        share: FIELDWORK_SHARE_ALL,
        searchParams,
      });
      const [table] = findAll(tree, (n) => n?.type === ProfilesTable);
      return (table?.props ?? null) as Parameters<typeof ProfilesTable>[0] | null;
    }

    async function enterWithResponses(extra: Array<'responseView' | 'responsesExport'> = []) {
      const entered = await issueAndEnter();
      await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
      for (const tab of extra) await admin.accessLinks.setClientTab({ surveyId, tab, enabled: true });
      return entered;
    }

    it('칩이 꺼져 있으면 응답 내역 주소는 notFound 다 — 새 링크는 꺼진 채 시작한다', async () => {
      const { token } = await issueAndEnter();
      await expect(assertClientLinkPageAccess(token, 'responses')).rejects.toThrow(
        'NEXT_NOT_FOUND',
      );
      await expect(openClientResponses(token)).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('직원 컬럼 설정 그대로 — 명단 열·개인정보 열·브라우저 ID 가 보인다', async () => {
      await seedStaffColumns();
      const { token } = await enterWithResponses();
      const { table } = await openClientResponses(token);
      const staff = await staffRows();

      expect(table!.columnScheme.map((c) => c.key)).toEqual(
        staff!.columnScheme.map((c) => c.key),
      );
      expect(table!.columnScheme.map((c) => c.label)).toEqual(
        expect.arrayContaining(['순번', '업소명', '연락처', '브라우저 ID', '상태']),
      );
      const serialized = JSON.stringify(table);
      expect(serialized).toContain(SECRET_ATTR);
      expect(serialized).toContain(PHONE);
      expect(serialized).toContain('device-a');
      // 삭제·테스트 응답은 없다 — 실 파티션의 살아 있는 응답 둘.
      expect(table!.total).toBe(2);
      // 관리 칸이 없다 — 칩이 꺼졌으니 행 끝도 없다.
      expect(table!.rowAction).toEqual({ kind: 'none' });
    });

    it('응답 id·조사 대상 id 는 브라우저로 가지 않는다 — 조회 칩이 꺼져도 켜져도', async () => {
      await seedStaffColumns();
      const { token } = await enterWithResponses();
      const off = JSON.stringify((await openClientResponses(token)).table);
      for (const id of responseIds) expect(off).not.toContain(id);
      expect(off).not.toContain(targetId);

      await admin.accessLinks.setClientTab({ surveyId, tab: 'responseView', enabled: true });
      const on = (await openClientResponses(token)).table!;
      const serialized = JSON.stringify(on);
      for (const id of responseIds) expect(serialized).not.toContain(id);
      expect(serialized).not.toContain(targetId);
      // 그래도 개인정보 칸은 그 행에 붙어 있다 — 키를 함께 바꿔 끼웠다.
      const completedRow = on.rows.find((r) => r.status === 'completed')!;
      expect(on.piiByTarget[completedRow.contactTargetId!]).toEqual({ 연락처: PHONE });
    });

    it('응답 조회 칩이 켜지면 행 끝이 「조회」이고 행 id 는 그 링크에서만 풀리는 조회 키다', async () => {
      const [completed, dropped] = responseIds;
      const { token, linkId } = await enterWithResponses(['responseView']);
      const { table } = await openClientResponses(token);
      expect(table!.rowAction).toEqual({ kind: 'view' });
      expect(table!.basePath).toBe(`/client/${token}/responses`);
      const keys = table!.rows.map((r) => r.id);
      expect(keys.every((k) => /^[A-Za-z0-9._-]+$/.test(k))).toBe(true);
      expect(keys.map((k) => decodeClientResponseViewKey(linkId, k)).sort()).toEqual(
        [completed, dropped].sort(),
      );
      expect(decodeClientResponseViewKey(crypto.randomUUID(), keys[0]!)).toBeNull();
      expect(decodeClientResponseViewKey(linkId, `${keys[0]!.slice(0, -2)}AA`)).toBeNull();
      expect(decodeClientResponseViewKey(linkId, completed!)).toBeNull();
    });

    it('검색·조건·헤더 필터·상태·정렬이 직원 화면과 같은 행을 돌려준다', async () => {
      await seedStaffColumns();
      const { token } = await enterWithResponses();
      const cases: Array<{ sp: Record<string, string>; total: number }> = [
        { sp: {}, total: 2 },
        { sp: { status: 'completed' }, total: 1 },
        { sp: { col: FILTER_SOURCE.ALL, q: SECRET_ATTR.slice(0, 3) }, total: 1 },
        { sp: { hcol: 'status', hm: 'in', hv: 'drop' }, total: 1 },
        { sp: { sort: 'idx', dir: 'asc' }, total: 2 },
      ];
      for (const { sp, total } of cases) {
        const client = (await openClientResponses(token, sp)).table!;
        const staff = (await staffRows(sp))!;
        expect({ sp, total: client.total }).toEqual({ sp, total });
        expect(client.rows.map((r) => r.idx)).toEqual(staff.rows.map((r) => r.idx));
        expect(client.sort).toBe(staff.sort);
        expect(client.dir).toBe(staff.dir);
      }
    });

    it('휴지통 보기는 없다 — status=deleted 는 전체로 접는다', async () => {
      const { token } = await enterWithResponses();
      const { table } = await openClientResponses(token, { status: 'deleted' });
      expect(table!.view).toBe('active');
      expect(table!.total).toBe(2);
      // 같은 이름이 두 번 온 주소도 화면이 깨지지 않는다(첫 값).
      const dup = await openClientResponses(token, {
        sort: ['idx', 'resid'],
        dir: ['asc', 'desc'],
      } as never);
      expect(dup.table!.sort).toBe('idx');
      expect(dup.table!.dir).toBe('asc');
    });

    it('엑셀 칩이 켜져야 내려받기 링크가 서고, 지금 조건(쪽 번호 제외)을 싣는다', async () => {
      const { token } = await enterWithResponses();
      expect((await openClientResponses(token)).exportHref).toBeNull();
      await admin.accessLinks.setClientTab({ surveyId, tab: 'responsesExport', enabled: true });
      expect((await openClientResponses(token)).exportHref).toBe(
        `/client/${token}/responses/export`,
      );
      const { exportHref } = await openClientResponses(token, {
        status: 'completed',
        sort: 'idx',
        dir: 'asc',
        page: '2',
      });
      expect(exportHref).toBe(
        `/client/${token}/responses/export?status=completed&sort=idx&dir=asc`,
      );
    });

    // ── 딸린 칩 둘 (.scratch/client-link-response-extras) ──────────────────────
    it('엑셀 다운로드·응답 조회는 새 링크에서 꺼져 있고, 응답 내역이 꺼지면 값과 무관하게 닫힌다', async () => {
      const { token } = await issueAndEnter();
      await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
      for (const tab of ['responsesExport', 'responseView'] as const) {
        await expect(assertClientLinkPageAccess(token, tab)).rejects.toThrow('NEXT_NOT_FOUND');
        await admin.accessLinks.setClientTab({ surveyId, tab, enabled: true });
        await expect(assertClientLinkPageAccess(token, tab)).resolves.toMatchObject({ surveyId });
      }
      // 부모를 끈다 — 딸린 칩 값은 남아 있지만 닫힌다.
      await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: false });
      for (const tab of ['responsesExport', 'responseView'] as const) {
        await expect(assertClientLinkPageAccess(token, tab)).rejects.toThrow('NEXT_NOT_FOUND');
      }
    });

    describe('헤더 깔때기 값 목록', () => {
      async function attrValues(token: string, key: string) {
        const { GET } = await import(
          '@/app/client/[token]/(console)/responses/attr-values/route'
        );
        const { NextRequest } = await import('next/server');
        const req = new NextRequest(
          `http://localhost:3000/client/${token}/responses/attr-values?key=${encodeURIComponent(key)}`,
          { headers: requestState.headers },
        );
        return GET(req, { params: Promise.resolve({ token }) });
      }

      it('응답 내역 칩이 꺼져 있으면 404, 세션이 없으면 401 이다', async () => {
        await seedStaffColumns();
        const { token } = await issueAndEnter();
        expect((await attrValues(token, '기관명')).status).toBe(404);
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
        requestState.headers = new Headers();
        expect((await attrValues(token, '기관명')).status).toBe(401);
      });

      it('응답이 있는 대상의 값만 주고, 응답 내역에 보이지 않는 열은 403 이다 · 캐시에 남기지 않는다', async () => {
        await seedStaffColumns();
        // 미응답 대상 — 응답 내역 칩만 연 링크가 이 값을 훑으면 안 된다.
        await db.insert(contactTargetsTable).values({
          id: crypto.randomUUID(),
          surveyId,
          resid: 2,
          isTest: false,
          inviteCode: crypto.randomUUID().slice(0, 8),
          attrs: { 기관명: '미응답업체', 메일용: '메일에만' },
        });
        // 조사 대상 목록에서는 숨기고 메일 표에만 보이는 열 — 직원 RPC 는 받지만 이 문은 받지 않는다.
        const [row] = await db
          .select({ scheme: surveysTable.contactColumns })
          .from(surveysTable)
          .where(eq(surveysTable.id, surveyId));
        const scheme = row!.scheme as unknown as { columns: Array<Record<string, unknown>> };
        await db
          .update(surveysTable)
          .set({
            contactColumns: {
              ...scheme,
              columns: [
                ...scheme.columns,
                { key: '메일용', label: '메일용', source: 'attrs.메일용', order: 9, hidden: true, showInMail: true },
              ],
            } as never,
          })
          .where(eq(surveysTable.id, surveyId));
        // 응답했지만 수신거부해 응답 내역 모집단에서 빠진 대상 — 깔때기에도 서지 않는다.
        const unsubscribed = crypto.randomUUID();
        await db.insert(contactTargetsTable).values({
          id: unsubscribed,
          surveyId,
          resid: 3,
          isTest: false,
          inviteCode: unsubscribed.slice(0, 8),
          attrs: { 기관명: '수신거부업체' },
          unsubscribedAt: new Date(),
        });
        await db.insert(responsesTable).values({
          surveyId,
          questionResponses: {},
          sessionId: crypto.randomUUID(),
          status: 'completed',
          isCompleted: true,
          contactTargetId: unsubscribed,
        });
        const { token } = await enterWithResponses();
        expect((await openClientResponses(token)).table!.total).toBe(2);
        const res = await attrValues(token, '기관명');
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toEqual({ values: [SECRET_ATTR], truncated: false, hasEmpty: false });
        expect((await attrValues(token, '메일용')).status).toBe(403);
        expect((await attrValues(token, '스킴에없는열')).status).toBe(403);
      });
    });

    describe('엑셀 다운로드', () => {
      const exportUrl = (token: string, qs = '') =>
        `http://localhost:3000/client/${token}/responses/export${qs}`;
      async function download(token: string, qs = '') {
        const { GET } = await import('@/app/client/[token]/(console)/responses/export/route');
        const { NextRequest } = await import('next/server');
        const req = new NextRequest(exportUrl(token, qs), { headers: requestState.headers });
        return GET(req, { params: Promise.resolve({ token }) });
      }
      async function sheetRows(res: Response): Promise<string[][]> {
        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(await res.arrayBuffer());
        const rows: string[][] = [];
        wb.worksheets[0]!.eachRow((row) => {
          rows.push((row.values as unknown[]).slice(1).map((v) => String(v ?? '')));
        });
        return rows;
      }

      it('칩이 꺼져 있으면 404, 세션이 없으면 입구로 보낸다', async () => {
        const { token } = await issueAndEnter();
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
        expect((await download(token)).status).toBe(404);
        // 딸린 칩만 켜고 부모를 끄면 역시 닫힌다.
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responsesExport', enabled: true });
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: false });
        expect((await download(token)).status).toBe(404);

        requestState.headers = new Headers();
        const res = await download(token);
        expect(res.status).toBe(307);
        expect(res.headers.get('location')).toContain(`/client/${token}`);
      });

      it('화면의 열 그대로(개인정보 포함) · 실 파티션의 살아 있는 응답만 · 조건을 싣는다 · 캐시에 남기지 않는다', async () => {
        await seedStaffColumns();
        const { token } = await enterWithResponses(['responsesExport']);

        const res = await download(token);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('content-disposition')).toContain('attachment');
        const rows = await sheetRows(res);
        const screen = (await openClientResponses(token)).table!;
        // 직원 목록 엑셀과 같은 조립이다 — 상태 열 뒤에 「멈춘 문항」 열이 하나 더 선다.
        expect(rows[0]!.filter((h) => h !== LAST_QUESTION_HEADER)).toEqual(
          screen.columnScheme.map((c) => c.label),
        );
        expect(rows).toHaveLength(1 + 2);
        const flat = JSON.stringify(rows);
        expect(flat).toContain(PHONE);
        expect(flat).toContain(SECRET_ATTR);
        for (const id of responseIds) expect(flat).not.toContain(id);
        expect(flat).not.toContain(targetId);

        expect(await sheetRows(await download(token, '?status=completed'))).toHaveLength(1 + 1);
        const searched = await sheetRows(
          await download(
            token,
            `?col=${FILTER_SOURCE.ALL}&q=${encodeURIComponent(SECRET_ATTR.slice(0, 3))}`,
          ),
        );
        expect(searched).toHaveLength(1 + 1);
        // 정렬도 화면과 같다 — 순번 오름차순이면 첫 행이 1번.
        const asc = await sheetRows(await download(token, '?sort=idx&dir=asc'));
        expect(asc.slice(1).map((r) => r[0])).toEqual(['1', '2']);
        // 같은 이름을 두 번 실은 주소도 첫 값으로 접는다 — 500 이 아니다.
        const dup = await download(token, '?sort=idx&sort=resid&dir=asc&dir=desc&status=all&status=completed');
        expect(dup.status).toBe(200);
        expect((await sheetRows(dup)).slice(1).map((r) => r[0])).toEqual(['1', '2']);
      });
    });

    describe('응답 조회', () => {
      async function openView(token: string, key: string) {
        const { default: Page } = await import(
          '@/app/client/[token]/(console)/responses/[responseId]/page'
        );
        return Page({
          params: Promise.resolve({ token, responseId: key }),
          searchParams: Promise.resolve({ idx: '1' }),
        });
      }

      it('칩이 꺼져 있으면 notFound · 응답 id 를 직접 넣어도 · 다른 링크의 키도 notFound', async () => {
        const { token, linkId } = await issueAndEnter();
        const key = encodeClientResponseViewKey(linkId, responseIds[0]!);
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
        await expect(openView(token, key)).rejects.toThrow('NEXT_NOT_FOUND');
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responseView', enabled: true });
        await expect(openView(token, responseIds[0]!)).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(
          openView(token, encodeClientResponseViewKey(crypto.randomUUID(), responseIds[0]!)),
        ).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(openView(token, 'not-a-key')).rejects.toThrow('NEXT_NOT_FOUND');
      });

      it('키를 풀어 잠근 조회 화면을 외부 열람 모드로 그리고, 닫으면 클라이언트 응답 내역으로 간다', async () => {
        const { token, linkId } = await issueAndEnter();
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responses', enabled: true });
        await admin.accessLinks.setClientTab({ surveyId, tab: 'responseView', enabled: true });
        const key = encodeClientResponseViewKey(linkId, responseIds[0]!);
        const element = (await openView(token, key)) as { props: Record<string, unknown> };
        expect(element.props).toMatchObject({
          surveyId,
          responseId: responseIds[0],
          scope: 'real',
          readOnly: true,
          externalViewer: { responseRef: key },
          closeHref: `/client/${token}/responses`,
          idx: 1,
        });
      });

      async function renderExternal(sid: string, responseId: string) {
        const { ResponseEditScreen } = await import('@/app/_operations/response-edit-screen');
        const { FIELDWORK_SHARE_ALL } = await import('@/server/fieldwork-share-scope');
        return ResponseEditScreen({
          surveyId: sid,
          responseId,
          basePath: '/client/x',
          scope: 'real',
          share: FIELDWORK_SHARE_ALL,
          idx: null,
          readOnly: true,
          externalViewer: { responseRef: 'view-key' },
        });
      }
      /** 본문 트리에서 편집기 props 를 꺼낸다 — 조각(<>…</>) 안의 마지막 자식이 편집기다. */
      function editorProps(tree: unknown): Record<string, unknown> {
        const children = (tree as { props: { children: unknown[] } }).props.children;
        const editor = [children].flat(2).filter(Boolean).at(-1) as { props: Record<string, unknown> };
        return editor.props;
      }

      it('본문은 삭제된 응답·테스트 응답·남의 설문 응답을 없는 응답으로 접는다', async () => {
        const [, , deleted, test] = responseIds;
        await expect(renderExternal(surveyId, deleted!)).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(renderExternal(surveyId, test!)).rejects.toThrow('NEXT_NOT_FOUND');
        const other = await seedSurvey('남의 조사');
        try {
          await expect(renderExternal(other, responseIds[0]!)).rejects.toThrow('NEXT_NOT_FOUND');
        } finally {
          await db.delete(surveysTable).where(eq(surveysTable.id, other));
        }
      });

      it('외부 열람은 설문이 읽지 않는 명단 열·이월 응답·조사표를 싣지 않는다', async () => {
        const props = editorProps(await renderExternal(surveyId, responseIds[0]!));
        // 스냅샷({})이 아무 명단 열도 읽지 않는다 — 일반 열 「기관명」도 실리지 않는다.
        expect(props['initialContactAttrs']).toEqual({});
        expect(JSON.stringify(props)).not.toContain(SECRET_ATTR);
        expect(props['initialPriorAnswers']).toBeNull();
        expect(props['documentView']).toBeNull();
        expect(props['readOnly']).toBe(true);
        // 브라우저로 가는 트리 어디에도 응답 id 가 없다 — 흐름은 조회 키를 정체성으로 쓴다.
        expect(props['responseId']).toBe('view-key');
        expect(JSON.stringify(props)).not.toContain(responseIds[0]!);
      });

      it('배포 스냅샷이 없으면 흐름을 그리지 않고 안내만 — 브라우저 RPC 폴백을 열지 않는다', async () => {
        await db
          .update(versionsTable)
          .set({ snapshot: null as never })
          .where(eq(versionsTable.surveyId, surveyId));
        const tree = await renderExternal(surveyId, responseIds[0]!);
        expect(JSON.stringify(tree)).toContain('응답을 보여 드릴 수 없습니다');
      });
    });
  });
});
