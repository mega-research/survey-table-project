/**
 * 설문 그룹 왕복 (역할 모델 v2 티켓 12) — 실 로컬 DB.
 *
 * 관문을 모킹하지 않는다. 실제 user·team·membership·survey 를 심어 capability 엔진과 FK
 * 동작(그룹 삭제 → 미분류)까지 관통 검증한다. 여기서만 확인할 수 있는 것 셋:
 *
 * ① 그룹 삭제가 설문을 지우지 않고 미분류로 되돌린다 (ON DELETE SET NULL)
 * ② 팀 안에서 그룹 이름이 유일하고 다른 팀은 같은 이름을 쓸 수 있다 (부분 UNIQUE)
 * ③ 담기·이동이 팀 경계를 잠긴 값으로 재검증한다 (FOR UPDATE)
 * ④ 3단계 중첩의 깊이·같은 팀 부모·순환·이름 유일을 DB 가 막는다 (0166 — 복합 FK + CHECK)
 * ⑤ 그룹을 지우면 하위 그룹과 직접 담긴 설문이 한 단계 위로 올라간다 (한 트랜잭션, 팀 키 아래)
 */
import { createRouterClient, ORPCError } from '@orpc/server';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  surveyGroups as surveyGroupsTable,
  surveyParticipants as participantsTable,
  surveys as surveysTable,
  teamMembers as teamMembersTable,
  teams as teamsTable,
  users as usersTable,
} from '@/db/schema';
import { findPostgresError } from '@/lib/pg-error';
import type { ORPCContext } from '@/server/context';
import { ownership as ownershipProcedures } from '@/server/workspace/procedures/ownership';
import { surveyGroups } from '@/server/workspace/procedures/survey-groups';
import * as svc from '@/server/workspace/services/survey-groups';
import {
  SurveyGroupDepthExceededError,
  SurveyGroupNotFoundError,
  SurveyTeamMismatchError,
} from '@/server/workspace/domain/survey-groups';
import { TeamNotFoundError } from '@/server/workspace/domain/teams';

import { backendPid, waitForLockWaitersBehind } from '../helpers/lock-waiters';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

const MEMBER_ID = crypto.randomUUID();
const OUTSIDER_ID = crypto.randomUUID();
/** A팀 소유자 — `invite_only` 설문의 주인. MEMBER 가 소유하면 그 설문이 숨지 않는다. */
const A_OWNER_ID = crypto.randomUUID();
/** A팀 팀장 — invite_only 까지 보는 주체(seesInviteOnly). */
const A_LEADER_ID = crypto.randomUUID();
const TEAM_A = crypto.randomUUID();
const TEAM_B = crypto.randomUUID();
/** 관문을 건너뛰고 서비스를 바로 부를 때의 요청자 — 지우기는 겹치는 이름을 요청자에게 보이는 것만 알린다. */
const MEMBER_USER = { id: MEMBER_ID, isSuperadmin: false, userType: 'internal' } as const;

function contextFor(userId: string): ORPCContext {
  return {
    db,
    user: {
      id: userId,
      email: `survey-groups-${userId}@example.com`,
      name: '그룹테스터',
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    },
  };
}

const createdSurveyIds: string[] = [];
/** 해산 케이스가 심는 팀 — 고정 팀 둘(TEAM_A·B)을 archived 로 만들면 다른 케이스가 깨진다. */
const createdTeamIds: string[] = [];
const createdGroupIds: string[] = [];
/** 케이스가 추가로 심은 사용자 — 설문이 소유자로 참조하므로 설문을 지운 뒤에 정리한다. */
const createdUserIds: string[] = [];

async function seedUser(id: string): Promise<void> {
  await db.insert(usersTable).values({
    id,
    name: `사용자-${id.slice(0, 4)}`,
    email: `survey-groups-${id}@example.com`,
    emailVerified: true,
    status: 'active',
    isSuperadmin: false,
    userType: 'internal',
  });
}

/** 팀 A 소속 설문을 하나 심는다. 그룹은 미분류로 시작한다. */
async function seedSurvey(teamId: string, title: string, ownerUserId: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(surveysTable).values({
    id,
    title,
    teamId,
    visibility: 'team',
    assignmentStatus: 'assigned',
    ownerUserId,
    createdBy: ownerUserId,
  });
  createdSurveyIds.push(id);
  return id;
}

async function seedGroup(
  client: ReturnType<typeof clientFor>,
  teamId: string,
  name: string,
  parentGroupId: string | null = null,
) {
  const { id } = await client.surveyGroups.create({ teamId, name, parentGroupId });
  createdGroupIds.push(id);
  return id;
}

/** 그룹 행의 구조 칸 — 서비스를 거치지 않고 DB 에 남은 값을 그대로 본다. */
async function groupRow(groupId: string) {
  const [row] = await db
    .select({
      parentGroupId: surveyGroupsTable.parentGroupId,
      depth: surveyGroupsTable.depth,
      order: surveyGroupsTable.order,
    })
    .from(surveyGroupsTable)
    .where(eq(surveyGroupsTable.id, groupId));
  return row ?? null;
}

/**
 * 서비스를 거치지 않고 그룹을 직접 넣는다 — DB 제약만 남겨 두고 보려는 것이다.
 * 성공한 행은 정리 목록에 올린다.
 */
async function insertGroupDirectly(values: {
  teamId: string;
  name: string;
  parentGroupId?: string | null;
  parentDepth?: number | null;
}): Promise<string> {
  const [row] = await db
    .insert(surveyGroupsTable)
    .values({ ...values, createdBy: MEMBER_ID })
    .returning({ id: surveyGroupsTable.id });
  if (!row) throw new Error('그룹이 들어가지 않았다');
  createdGroupIds.push(row.id);
  return row.id;
}

function clientFor(userId: string) {
  return createRouterClient({ surveyGroups }, { context: contextFor(userId) });
}

describe.skipIf(!isLocalDb)('설문 그룹 왕복 (real local DB)', () => {
  const member = clientFor(MEMBER_ID);
  const outsider = clientFor(OUTSIDER_ID);

  beforeAll(async () => {
    if (!isLocalDb) return;
    await seedUser(MEMBER_ID);
    await seedUser(OUTSIDER_ID);
    await seedUser(A_OWNER_ID);
    await seedUser(A_LEADER_ID);
    await db.insert(teamsTable).values([
      { id: TEAM_A, name: `그룹팀A-${TEAM_A.slice(0, 8)}` },
      { id: TEAM_B, name: `그룹팀B-${TEAM_B.slice(0, 8)}` },
    ]);
    // MEMBER 는 팀 A 의 **팀원**(팀장 아님) — 그룹 구조는 팀 공용이라 이걸로 충분해야 한다.
    await db.insert(teamMembersTable).values([
      { teamId: TEAM_A, userId: MEMBER_ID, role: 'member' },
      { teamId: TEAM_A, userId: A_OWNER_ID, role: 'member' },
      { teamId: TEAM_A, userId: A_LEADER_ID, role: 'leader' },
    ]);
    // OUTSIDER 는 팀 B 소속이라 팀 A 의 그룹을 볼 수도 만질 수도 없어야 한다.
    await db
      .insert(teamMembersTable)
      .values({ teamId: TEAM_B, userId: OUTSIDER_ID, role: 'leader' });
  });

  beforeEach(async () => {
    if (!isLocalDb) return;
    // 각 케이스가 자기 그룹·설문을 새로 심는다 — 이전 케이스가 남긴 상태를 지운다.
    if (createdSurveyIds.length > 0) {
      await db.delete(surveysTable).where(inArray(surveysTable.id, createdSurveyIds));
      createdSurveyIds.length = 0;
    }
    if (createdGroupIds.length > 0) {
      await db.delete(surveyGroupsTable).where(inArray(surveyGroupsTable.id, createdGroupIds));
      createdGroupIds.length = 0;
    }
  });

  afterAll(async () => {
    if (!isLocalDb) return;
    if (createdSurveyIds.length > 0) {
      await db.delete(surveysTable).where(inArray(surveysTable.id, createdSurveyIds));
    }
    if (createdGroupIds.length > 0) {
      await db.delete(surveyGroupsTable).where(inArray(surveyGroupsTable.id, createdGroupIds));
    }
    if (createdTeamIds.length > 0) {
      await db.delete(surveyGroupsTable).where(inArray(surveyGroupsTable.teamId, createdTeamIds));
    }
    await db
      .delete(teamMembersTable)
      .where(
        inArray(teamMembersTable.userId, [
          MEMBER_ID,
          OUTSIDER_ID,
          A_OWNER_ID,
          A_LEADER_ID,
          ...createdUserIds,
        ]),
      );
    await db
      .delete(teamsTable)
      .where(inArray(teamsTable.id, [TEAM_A, TEAM_B, ...createdTeamIds]));
    await db
      .delete(usersTable)
      .where(
        inArray(usersTable.id, [
          MEMBER_ID,
          OUTSIDER_ID,
          A_OWNER_ID,
          A_LEADER_ID,
          ...createdUserIds,
        ]),
      );
  });

  it('팀원이 그룹을 만들고 미분류 설문을 담고 케밥으로 옮기는 전 과정', async () => {
    const groupId = await seedGroup(member, TEAM_A, '2025');
    const other = await seedGroup(member, TEAM_A, '2026 상반기');
    const s1 = await seedSurvey(TEAM_A, '고객 만족도 조사', MEMBER_ID);
    const s2 = await seedSurvey(TEAM_A, '신제품 컨셉 테스트', MEMBER_ID);

    // 담기 후보는 미분류 설문 둘 — 팀원이라 둘 다 옮길 수 있다.
    const candidates = await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' });
    expect(candidates.map((c) => c.id).sort()).toEqual([s1, s2].sort());
    expect(candidates.every((c) => c.canMove)).toBe(true);

    await member.surveyGroups.collect({ groupId, surveyIds: [s1, s2] });

    // 담긴 뒤에는 후보에서 사라지고 그룹 카운트가 오른다.
    expect(await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).toEqual([]);
    const listed = await member.surveyGroups.list({ teamId: TEAM_A });
    expect(listed.find((g) => g.id === groupId)?.surveyCount).toBe(2);

    // 케밥 단건 이동 — 다른 그룹으로.
    await member.surveyGroups.move({ surveyId: s1, groupId: other });
    expect((await member.surveyGroups.list({ teamId: TEAM_A })).map((g) => g.surveyCount)).toEqual([
      1, 1,
    ]);

    // 미분류로 빼기.
    await member.surveyGroups.move({ surveyId: s1, groupId: null });
    expect(
      (await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).map((c) => c.id),
    ).toEqual([s1]);
  });

  it('그룹 삭제는 설문을 지우지 않고 미분류로 되돌린다', async () => {
    const groupId = await seedGroup(member, TEAM_A, '삭제될 그룹');
    const surveyId = await seedSurvey(TEAM_A, '삭제 대상 아님', MEMBER_ID);
    await member.surveyGroups.collect({ groupId, surveyIds: [surveyId] });

    await member.surveyGroups.remove({ groupId });

    const [row] = await db
      .select({ id: surveysTable.id, surveyGroupId: surveysTable.surveyGroupId })
      .from(surveysTable)
      .where(eq(surveysTable.id, surveyId));
    expect(row).toBeDefined();
    expect(row?.surveyGroupId).toBeNull();
  });

  it('그룹 이름은 팀 안에서만 유일하다', async () => {
    await seedGroup(member, TEAM_A, '중복이름');

    await expect(
      member.surveyGroups.create({ teamId: TEAM_A, name: '중복이름' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // 다른 팀은 같은 이름을 쓸 수 있다.
    const { id } = await outsider.surveyGroups.create({ teamId: TEAM_B, name: '중복이름' });
    createdGroupIds.push(id);
    expect(id).toBeTruthy();
  });

  it('타 팀 사람은 그룹을 보지도 만지지도 못한다', async () => {
    const groupId = await seedGroup(member, TEAM_A, '팀A 전용');

    /**
     * 목록은 **관문이 아니라 조회 조건**이 좁힌다 — 아무 설문에도 초대되지 않았으므로 빈
     * 배열이다. 거부가 아니라 「보이는 것이 없다」인 것이 요점이다: 협업 그룹은 팀 멤버십
     * 없이도 보여야 하고(아래 협업 블록), 그 문을 관문으로 닫으면 참여자가 자기 폴더에
     * 도달하지 못한다. 타 팀 그룹의 **이름이 새지 않는 것**이 여기서 지켜지는 계약이다.
     */
    await expect(outsider.surveyGroups.list({ teamId: TEAM_A })).resolves.toEqual([]);
    // 그룹 id 를 알아도 존재를 확인할 수 없다 — 사유는 NOT_FOUND 로 접힌다.
    await expect(
      outsider.surveyGroups.rename({ groupId, name: '가로채기' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(outsider.surveyGroups.remove({ groupId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('타 팀 설문은 담을 수도 옮길 수도 없다', async () => {
    const groupA = await seedGroup(member, TEAM_A, '팀A 그룹');
    const groupB = await seedGroup(outsider, TEAM_B, '팀B 그룹');
    const surveyB = await seedSurvey(TEAM_B, '팀B 설문', OUTSIDER_ID);

    // 관문이 먼저 막는다 — 볼 수 없는 설문이라 NOT_FOUND(존재 은닉).
    await expect(
      member.surveyGroups.collect({ groupId: groupA, surveyIds: [surveyB] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      member.surveyGroups.move({ surveyId: surveyB, groupId: groupB }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('이미 다른 그룹에 있는 설문은 담기로 빼올 수 없다', async () => {
    const first = await seedGroup(member, TEAM_A, '첫 그룹');
    const second = await seedGroup(member, TEAM_A, '두 번째 그룹');
    const surveyId = await seedSurvey(TEAM_A, '이미 담긴 설문', MEMBER_ID);
    await member.surveyGroups.collect({ groupId: first, surveyIds: [surveyId] });

    await expect(
      member.surveyGroups.collect({ groupId: second, surveyIds: [surveyId] }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('배치 대기 설문은 그룹에 담기지 않는다', async () => {
    const groupId = await seedGroup(member, TEAM_A, '배치 대기 시험');
    const pendingId = crypto.randomUUID();
    await db.insert(surveysTable).values({
      id: pendingId,
      title: '배치 대기 설문',
      teamId: null,
      assignmentStatus: 'assignment_pending',
      ownerUserId: MEMBER_ID,
      createdBy: MEMBER_ID,
    });
    createdSurveyIds.push(pendingId);

    await expect(
      member.surveyGroups.collect({ groupId, surveyIds: [pendingId] }),
    ).rejects.toBeInstanceOf(ORPCError);
    expect(
      (await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).map((c) => c.id),
    ).not.toContain(pendingId);
  });

  it('팀원에게 숨긴 invite_only 설문은 담기 후보에 제목조차 나오지 않는다', async () => {
    const mine = await seedSurvey(TEAM_A, '내가 만든 초대 전용', MEMBER_ID);
    await db
      .update(surveysTable)
      .set({ visibility: 'invite_only' })
      .where(eq(surveysTable.id, mine));

    // 같은 팀의 다른 사람이 소유한 invite_only — 팀원에게는 존재 자체가 숨겨진다(스펙 §3).
    const leaderId = crypto.randomUUID();
    await seedUser(leaderId);
    createdUserIds.push(leaderId);
    const hidden = await seedSurvey(TEAM_A, '남의 초대 전용 설문', leaderId);
    await db
      .update(surveysTable)
      .set({ visibility: 'invite_only' })
      .where(eq(surveysTable.id, hidden));

    const candidates = await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' });

    // 소유자인 나는 내 것을 본다. 남의 invite_only 는 목록에서 아예 빠진다.
    expect(candidates.map((c) => c.id)).toEqual([mine]);
  });

  it('그룹 카운트도 팀원에게 숨긴 invite_only 를 세지 않는다', async () => {
    const groupId = await seedGroup(member, TEAM_A, '카운트 시험');
    const visible = await seedSurvey(TEAM_A, '팀 공개 설문', MEMBER_ID);
    await member.surveyGroups.collect({ groupId, surveyIds: [visible] });

    const leaderId = crypto.randomUUID();
    await seedUser(leaderId);
    createdUserIds.push(leaderId);
    const hidden = await seedSurvey(TEAM_A, '숨은 설문', leaderId);
    await db
      .update(surveysTable)
      .set({ visibility: 'invite_only', surveyGroupId: groupId })
      .where(eq(surveysTable.id, hidden));

    // 팀원에게는 1건 — 사이드바 숫자와 그룹 화면 카드 수가 같아야 한다.
    const asMember = await member.surveyGroups.list({ teamId: TEAM_A });
    expect(asMember.find((g) => g.id === groupId)?.surveyCount).toBe(1);
  });

  it('담기 후보 검색은 제목 부분 일치로 좁힌다', async () => {
    await seedSurvey(TEAM_A, '2026 브랜드 인지도 조사', MEMBER_ID);
    const target = await seedSurvey(TEAM_A, '고객 만족도 조사', MEMBER_ID);

    const found = await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '만족도' });

    expect(found.map((c) => c.id)).toEqual([target]);
  });

  it('정렬은 화면이 준 순서를 0..n-1 로 다시 매긴다', async () => {
    const first = await seedGroup(member, TEAM_A, '가');
    const second = await seedGroup(member, TEAM_A, '나');
    const third = await seedGroup(member, TEAM_A, '다');

    await member.surveyGroups.reorder({
      teamId: TEAM_A,
      orderedGroupIds: [third, first, second],
    });

    expect((await member.surveyGroups.list({ teamId: TEAM_A })).map((g) => g.id)).toEqual([
      third,
      first,
      second,
    ]);
  });

  /**
   * 관문(procedure)이 아니라 **서비스가** 해산을 막는가 (Codex 2차 리뷰).
   *
   * 관문의 active 팀 확인은 별도 왕복이라, 확인과 쓰기 사이에 해산이 커밋되면 archived 팀의
   * 그룹 행이 그대로 수정·삭제된다. 티켓 13 이 그 행을 감사 계보로 남기기로 한 이상 그 창을
   * 닫아야 한다. 관문을 **건너뛰고 서비스를 직접** 불러 그 재검증만 본다 — 관문을 태우면
   * 관문이 먼저 막아 서비스 쪽 구멍이 그대로 있어도 초록이다.
   */
  describe('해산된 팀의 그룹은 서비스 단계에서도 막힌다', () => {
    async function seedArchivedTeamGroup() {
      const teamId = crypto.randomUUID();
      await db
        .insert(teamsTable)
        .values({ id: teamId, name: `해산예정팀-${teamId.slice(0, 8)}` });
      createdTeamIds.push(teamId);
      await db.insert(teamMembersTable).values({ teamId, userId: MEMBER_ID, role: 'leader' });
      const groupId = await seedGroup(clientFor(MEMBER_ID), teamId, '해산 전 그룹');
      // 해산을 흉내낸다 — 티켓 13 의 dissolveTeam 이 하는 것과 같은 상태.
      await db
        .update(teamsTable)
        .set({ status: 'archived', archivedAt: new Date() })
        .where(eq(teamsTable.id, teamId));
      return { teamId, groupId };
    }

    /**
     * 목록에서도 사라져야 한다 — 관문이 목록에서 빠졌으므로(조회 조건이 좁힌다) 이 계약을
     * 지는 것은 서비스의 팀 조인이다. **슈퍼어드민이 아니라 팀장으로** 확인하는 것이 요점은
     * 아니다: 이 사람은 그 팀의 leader 였는데 팀이 archived 가 되는 순간 유효 소속이
     * 사라진다(`getActiveTeamMemberships` 가 active 팀만 조인한다). 조인이 없으면 그래도
     * 슈퍼어드민에게는 폴더가 계속 보인다.
     */
    it('목록 — 해산된 팀의 그룹은 행 자체가 나오지 않는다', async () => {
      const { teamId, groupId } = await seedArchivedTeamGroup();

      const asMember = await svc.listSurveyGroups(
        { id: MEMBER_ID, isSuperadmin: false, userType: 'internal' },
        teamId,
      );
      expect(asMember.map((g) => g.id)).not.toContain(groupId);

      // 슈퍼어드민은 소속 검사를 지나지 않으므로 이 축이 조인으로만 닫힌다.
      const asSuperadmin = await svc.listSurveyGroups(
        { id: MEMBER_ID, isSuperadmin: true, userType: 'internal' },
        teamId,
      );
      expect(asSuperadmin.map((g) => g.id)).not.toContain(groupId);
    });

    it('삭제 — 감사 계보로 남겨야 할 행이 사라지지 않는다', async () => {
      const { groupId } = await seedArchivedTeamGroup();

      await expect(svc.removeSurveyGroup(MEMBER_USER, groupId)).rejects.toBeInstanceOf(TeamNotFoundError);

      const [row] = await db
        .select({ id: surveyGroupsTable.id })
        .from(surveyGroupsTable)
        .where(eq(surveyGroupsTable.id, groupId));
      expect(row).toBeDefined();
    });

    it('삭제 — 하위 그룹이 있어도 올리지 않고 막는다', async () => {
      const teamId = crypto.randomUUID();
      await db
        .insert(teamsTable)
        .values({ id: teamId, name: `해산예정팀-${teamId.slice(0, 8)}` });
      createdTeamIds.push(teamId);
      await db.insert(teamMembersTable).values({ teamId, userId: MEMBER_ID, role: 'leader' });
      const top = await seedGroup(clientFor(MEMBER_ID), teamId, '해산 전 상위 그룹');
      const child = await seedGroup(clientFor(MEMBER_ID), teamId, '해산 전 하위 그룹', top);
      await db
        .update(teamsTable)
        .set({ status: 'archived', archivedAt: new Date() })
        .where(eq(teamsTable.id, teamId));

      await expect(svc.removeSurveyGroup(MEMBER_USER, top)).rejects.toBeInstanceOf(TeamNotFoundError);

      expect(await groupRow(top)).toMatchObject({ parentGroupId: null, depth: 1 });
      expect(await groupRow(child)).toMatchObject({ parentGroupId: top, depth: 2 });
    });

    it('이름 변경 — 해산 시점 이름이 보존된다', async () => {
      const { groupId } = await seedArchivedTeamGroup();

      await expect(
        svc.renameSurveyGroup({ groupId, name: '되살리기' }),
      ).rejects.toBeInstanceOf(TeamNotFoundError);

      const [row] = await db
        .select({ name: surveyGroupsTable.name })
        .from(surveyGroupsTable)
        .where(eq(surveyGroupsTable.id, groupId));
      expect(row?.name).toBe('해산 전 그룹');
    });

    it('생성 — 죽은 팀에 새 폴더가 붙지 않는다', async () => {
      const { teamId } = await seedArchivedTeamGroup();

      await expect(
        svc.createSurveyGroup(MEMBER_ID, { teamId, name: '사후 그룹' }),
      ).rejects.toBeInstanceOf(TeamNotFoundError);
    });

    it('하위 그룹 만들기 — 죽은 팀의 그룹 밑에도 붙지 않는다', async () => {
      const { teamId, groupId } = await seedArchivedTeamGroup();

      await expect(
        svc.createSurveyGroup(MEMBER_ID, { teamId, name: '사후 하위 그룹', parentGroupId: groupId }),
      ).rejects.toBeInstanceOf(TeamNotFoundError);
    });

    it('정렬 — 죽은 팀의 순서도 고칠 수 없다', async () => {
      const { teamId, groupId } = await seedArchivedTeamGroup();

      await expect(
        svc.reorderSurveyGroups({ teamId, orderedGroupIds: [groupId] }),
      ).rejects.toBeInstanceOf(TeamNotFoundError);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 협업 그룹 — 초대·전파가 타 팀 폴더를 보이게 한다
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 규칙은 하나다 — **내가 볼 수 있는 설문이 담긴 그룹은 내게도 보인다.**
   *
   * 그래서 「협업 그룹」 플래그가 없다. 담기가 곧 공유 여부를 정하고, 설문을 빼면 폴더도
   * 사라진다. 조회 조건(inner join)이 그 규칙을 강제하므로 목으로는 무엇이든 통과한다.
   *
   * 가장 중요한 단언은 **보이지 않는 그룹의 이름이 새지 않는가**다. 카운트 0 으로 보여주면
   * 뺄셈 한 번에 「내게 숨겨진 설문이 있다」가 드러난다(listSurveyGroups 주석의 계약).
   */
  describe('협업 그룹은 접근 가능한 설문이 담겼을 때만 보인다', () => {
    it('초대받은 설문이 담긴 타 팀 그룹이 내 목록에 붙는다', async () => {
      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId, groupId: shared });

      // 초대 전 — 그 그룹은 존재조차 보이지 않는다.
      expect(await outsider.surveyGroups.list({ teamId: TEAM_B })).toEqual([]);

      await db.insert(participantsTable).values({
        surveyId,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: MEMBER_ID,
      });

      const visible = await outsider.surveyGroups.list({ teamId: TEAM_B });
      expect(visible).toHaveLength(1);
      expect(visible[0]).toMatchObject({ id: shared, name: '협업 폴더', surveyCount: 1 });
      // 남의 팀 폴더임을 밝힌다 — 내 팀 그룹과 구별되지 않으면 못 고치는 폴더가 내 것처럼 보인다.
      expect(visible[0]?.foreignTeamName).toContain('그룹팀A');
    });

    it('슈퍼어드민이 B팀을 고르면 B팀 팀원이 참여한 타 팀 그룹이 선다 — 팀장 화면과 같다', async () => {
      // 실사팀처럼 소유 설문 없이 참여로만 일하는 팀을 슈퍼어드민이 열면 비어 있던 자리다.
      const superadminId = crypto.randomUUID();
      await seedUser(superadminId);
      createdUserIds.push(superadminId);
      const superadmin = createRouterClient(
        { surveyGroups },
        {
          context: {
            ...contextFor(superadminId),
            user: { ...contextFor(superadminId).user!, isSuperadmin: true },
          },
        },
      );

      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId, groupId: shared });

      // B팀 팀원이 참여하기 전 — B팀 범위에 붙을 이유가 없다.
      expect(await superadmin.surveyGroups.list({ teamId: TEAM_B })).toEqual([]);

      await db.insert(participantsTable).values({
        surveyId,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: MEMBER_ID,
      });

      const visible = await superadmin.surveyGroups.list({ teamId: TEAM_B });
      expect(visible).toEqual(await outsider.surveyGroups.list({ teamId: TEAM_B }));
      expect(visible[0]).toMatchObject({ id: shared, surveyCount: 1 });
    });

    it('초대받지 않은 설문만 담긴 그룹은 이름조차 보이지 않는다', async () => {
      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const secret = await seedGroup(member, TEAM_A, '비공개 폴더');
      const sharedSurvey = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      const secretSurvey = await seedSurvey(TEAM_A, '남의 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId: sharedSurvey, groupId: shared });
      await member.surveyGroups.move({ surveyId: secretSurvey, groupId: secret });
      await db.insert(participantsTable).values({
        surveyId: sharedSurvey,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: MEMBER_ID,
      });

      const visible = await outsider.surveyGroups.list({ teamId: TEAM_B });

      expect(visible.map((g) => g.id)).toEqual([shared]);
      expect(visible.map((g) => g.name)).not.toContain('비공개 폴더');
    });

    it('설문을 그룹에서 빼면 협업 그룹도 사라진다', async () => {
      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId, groupId: shared });
      await db.insert(participantsTable).values({
        surveyId,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: MEMBER_ID,
      });
      expect(await outsider.surveyGroups.list({ teamId: TEAM_B })).toHaveLength(1);

      await member.surveyGroups.move({ surveyId, groupId: null });

      expect(await outsider.surveyGroups.list({ teamId: TEAM_B })).toEqual([]);
    });

    it('보이는 것과 만질 수 있는 것은 다르다', async () => {
      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId, groupId: shared });
      await db.insert(participantsTable).values({
        surveyId,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: MEMBER_ID,
      });

      // 목록에는 있지만 쓰기 표면은 그대로 막힌다 — 그룹은 팀 소유물이다.
      expect(await outsider.surveyGroups.list({ teamId: TEAM_B })).toHaveLength(1);
      await expect(
        outsider.surveyGroups.rename({ groupId: shared, name: '내가 고친 이름' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(outsider.surveyGroups.remove({ groupId: shared })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    /**
     * **팀 미배치는 초대 설문을 포함해 전부 차단이다**(코어의 3번 분기). 이 표면은 관문을
     * 걷어내고 조회 조건으로 좁히므로, 그 차단도 조회가 져야 한다 — 참여 행은 팀에서
     * 빠져도 남기 때문에 마지막 팀에서 제외된 사람이 협업 폴더 이름·소유 팀·설문 수를
     * 계속 읽을 수 있었다. 설문 목록은 work-scope 가 'none' 으로 접어 이미 닫혀 있다.
     */
    it('마지막 팀에서 빠지면 참여 행이 남아 있어도 아무것도 보이지 않는다', async () => {
      const shared = await seedGroup(member, TEAM_A, '협업 폴더');
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.move({ surveyId, groupId: shared });

      const exMemberId = crypto.randomUUID();
      await seedUser(exMemberId);
      createdUserIds.push(exMemberId);
      await db.insert(participantsTable).values({
        surveyId,
        userId: exMemberId,
        kind: 'member',
        addedBy: MEMBER_ID,
      });

      // 소속이 있는 동안에는 협업 폴더가 보인다.
      await db.insert(teamMembersTable).values({
        teamId: TEAM_B,
        userId: exMemberId,
        role: 'member',
      });
      expect(
        (await clientFor(exMemberId).surveyGroups.list({ teamId: TEAM_B })).map((g) => g.id),
      ).toEqual([shared]);

      // 팀에서 빠지는 순간 닫힌다 — 참여 행은 그대로다.
      await db.delete(teamMembersTable).where(eq(teamMembersTable.userId, exMemberId));

      expect(await clientFor(exMemberId).surveyGroups.list({ teamId: TEAM_B })).toEqual([]);
      expect(await clientFor(exMemberId).surveyGroups.list({ teamId: TEAM_A })).toEqual([]);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 「초대된 멤버만」 설문이 담긴 그룹 — 폴더 이름도 새지 않는다
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 카운트를 0 으로 만드는 것으로는 부족하다. 폴더가 목록에 서 있으면 **이름 자체가 정보**이고
   * (「임원 조사」), 「0건인데 왜 있지」로 숨겨진 설문의 존재가 드러난다. 그래서 담긴 설문을
   * 하나도 볼 수 없는 그룹은 **행이 나오지 않는다**.
   *
   * 빈 그룹은 예외다 — 감출 설문이 없고, 「그룹 관리」에서 폴더를 먼저 만들고 나중에 담는
   * 동선이라 안 보이면 방금 만든 폴더가 즉시 사라진다.
   */
  describe('볼 수 없는 설문만 담긴 그룹은 이름도 보이지 않는다', () => {
    async function seedHiddenGroup() {
      const groupId = await seedGroup(clientFor(A_OWNER_ID), TEAM_A, '임원 조사');
      const surveyId = crypto.randomUUID();
      await db.insert(surveysTable).values({
        id: surveyId,
        title: '초대된 멤버만 조사',
        teamId: TEAM_A,
        visibility: 'invite_only',
        assignmentStatus: 'assigned',
        ownerUserId: A_OWNER_ID,
        createdBy: A_OWNER_ID,
        surveyGroupId: groupId,
      });
      createdSurveyIds.push(surveyId);
      return { groupId, surveyId };
    }

    it('초대 안 된 같은 팀 팀원에게는 그룹이 보이지 않는다', async () => {
      const { groupId } = await seedHiddenGroup();

      const rows = await member.surveyGroups.list({ teamId: TEAM_A });

      expect(rows.map((g) => g.id)).not.toContain(groupId);
      expect(rows.map((g) => g.name)).not.toContain('임원 조사');
    });

    it('빈 그룹은 그 팀 사람에게 보인다', async () => {
      const emptyId = await seedGroup(clientFor(A_OWNER_ID), TEAM_A, '빈 폴더');

      const rows = await member.surveyGroups.list({ teamId: TEAM_A });

      expect(rows.map((g) => g.id)).toContain(emptyId);
      expect(rows.find((g) => g.id === emptyId)?.surveyCount).toBe(0);
    });

    it('소유자와 팀장에게는 보인다', async () => {
      const { groupId } = await seedHiddenGroup();

      // 소유자 — invite_only 는 소유 팀 팀원에게만 숨기고 자기 설문은 남는다(스펙 §3).
      const asOwner = await clientFor(A_OWNER_ID).surveyGroups.list({ teamId: TEAM_A });
      expect(asOwner.find((g) => g.id === groupId)?.surveyCount).toBe(1);

      // 팀장 — seesInviteOnly 라 팀의 숨은 설문까지 센다.
      const asLeader = await clientFor(A_LEADER_ID).surveyGroups.list({ teamId: TEAM_A });
      expect(asLeader.find((g) => g.id === groupId)?.surveyCount).toBe(1);
    });

    it('초대받으면 그 사람과 그 팀장에게 보인다', async () => {
      const { groupId, surveyId } = await seedHiddenGroup();
      await db.insert(participantsTable).values({
        surveyId,
        userId: OUTSIDER_ID,
        kind: 'member',
        addedBy: A_OWNER_ID,
      });

      // 초대받은 타 팀 사람 — 협업 그룹으로 붙는다.
      const asParticipant = await outsider.surveyGroups.list({ teamId: TEAM_B });
      expect(asParticipant.map((g) => g.id)).toContain(groupId);

      // 같은 팀의 초대 안 된 팀원에게는 여전히 보이지 않는다.
      expect((await member.surveyGroups.list({ teamId: TEAM_A })).map((g) => g.id)).not.toContain(
        groupId,
      );
    });

    /**
     * **같은 팀 사람을 초대한 경우가 사각지대였다.** 협업 조회는 내 범위 팀을 빼므로 이
     * 그룹을 복구해 주지 못하고, 내 팀 그룹 조회가 「팀 공개거나 내 소유」만 세면 그 설문은
     * 세어지지 않는다 — 목록에는 설문이 보이는데 폴더만 사라진다. 규칙은 하나여야 한다:
     * 내가 볼 수 있는 설문이 담긴 그룹은 내게도 보인다.
     */
    it('같은 팀 사람이 초대받으면 그 그룹이 자기 팀 목록에 선다', async () => {
      const { groupId, surveyId } = await seedHiddenGroup();
      await db.insert(participantsTable).values({
        surveyId,
        userId: MEMBER_ID,
        kind: 'member',
        addedBy: A_OWNER_ID,
      });

      const rows = await member.surveyGroups.list({ teamId: TEAM_A });

      const row = rows.find((g) => g.id === groupId);
      expect(row?.surveyCount).toBe(1);
      // 내 팀 폴더다 — 협업 그룹으로 붙은 것이 아니므로 소유 팀 표기가 없다.
      expect(row?.foreignTeamName).toBeNull();
    });

    /**
     * 팀장 전파도 같은 축이다. 협업 조회가 아니라 **내 팀 그룹 조회**가 이것을 봐야 하는
     * 경우가 있다 — A팀 팀원이면서 C팀 팀장인 겸직자다. A팀 팀장이 아니라 `seesInviteOnly`
     * 가 거짓이고, 그룹은 A팀 것이라 협업 조회(`ne(teamId, scope)`)에서도 빠진다. 그
     * 사이에 낀 이 한 칸이 비어 있으면 「내 팀원이 초대된 설문」이 목록에는 있는데 폴더가
     * 없는 상태가 된다.
     */
    it('겸직 팀장 — 내 C팀 팀원이 초대되면 A팀 폴더가 내 A팀 목록에 선다', async () => {
      const { groupId, surveyId } = await seedHiddenGroup();

      const teamC = crypto.randomUUID();
      await db.insert(teamsTable).values({ id: teamC, name: `겸직팀C-${teamC.slice(0, 8)}` });
      createdTeamIds.push(teamC);

      // 겸직자 — A팀 **팀원**(팀장 아님) + C팀 팀장.
      const dualId = crypto.randomUUID();
      await seedUser(dualId);
      createdUserIds.push(dualId);
      await db.insert(teamMembersTable).values([
        { teamId: TEAM_A, userId: dualId, role: 'member' },
        { teamId: teamC, userId: dualId, role: 'leader' },
      ]);

      // 초대 전 — A팀 팀원일 뿐이라 숨은 설문의 폴더가 보이지 않는다.
      expect(
        (await clientFor(dualId).surveyGroups.list({ teamId: TEAM_A })).map((g) => g.id),
      ).not.toContain(groupId);

      const workerId = crypto.randomUUID();
      await seedUser(workerId);
      createdUserIds.push(workerId);
      await db.insert(teamMembersTable).values({ teamId: teamC, userId: workerId, role: 'member' });
      await db.insert(participantsTable).values({
        surveyId,
        userId: workerId,
        kind: 'member',
        addedBy: A_OWNER_ID,
      });

      const rows = await clientFor(dualId).surveyGroups.list({ teamId: TEAM_A });

      const row = rows.find((g) => g.id === groupId);
      expect(row?.surveyCount).toBe(1);
      // 내 팀(A) 폴더로 선다 — 협업 그룹이 아니다.
      expect(row?.foreignTeamName).toBeNull();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 보이는 범위와 건수는 하위 그룹까지 본다 (설문 그룹 중첩 티켓 02)
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 내 팀 그룹의 규칙은 셋이다.
   *
   * ① 그 그룹이나 **그 아래 어디든** 내가 볼 수 있는 설문이 있으면 보인다 — 위쪽 그룹까지 함께.
   * ② 아래에 설문이 있는데 내가 볼 수 있는 것이 하나도 없으면 이름조차 나오지 않는다.
   *    아래 **전체**가 비어 있을 때만 빈 그룹으로 보인다.
   * ③ 위쪽 그룹이 전부 보일 때만 보인다 — 숨은 그룹 밑의 빈 가지가 뿌리처럼 떠오르지 않는다.
   *
   * 건수는 하위 그룹까지 합친, 내가 볼 수 있는 설문 수다. 협업 그룹(타 팀)은 전과 같다 —
   * 직접 담긴 그룹만, 상위 없이, 직접 담긴 건수로.
   *
   * 보는 사람은 MEMBER(A팀 **팀원** — `invite_only` 가 숨는다)와 A_LEADER(전부 본다)다. 둘을
   * 나란히 재야 「숨겼다」와 「원래 없다」가 갈린다.
   */
  describe('보이는 범위와 건수는 하위 그룹까지 본다', () => {
    const leader = clientFor(A_LEADER_ID);

    /** 그 그룹에 직접 담긴 설문 — `hidden` 이면 MEMBER 에게 보이지 않는다(남의 invite_only). */
    async function seedSurveyIn(groupId: string, kind: 'visible' | 'hidden'): Promise<string> {
      const id = crypto.randomUUID();
      await db.insert(surveysTable).values({
        id,
        title: kind === 'hidden' ? '초대된 멤버만 조사' : '팀 공개 조사',
        teamId: TEAM_A,
        visibility: kind === 'hidden' ? 'invite_only' : 'team',
        assignmentStatus: 'assigned',
        ownerUserId: A_OWNER_ID,
        createdBy: A_OWNER_ID,
        surveyGroupId: groupId,
      });
      createdSurveyIds.push(id);
      return id;
    }

    /** 이정운 › 2026 › 상반기 — 3단계 한 가지. */
    async function seedBranch() {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const second = await seedGroup(member, TEAM_A, '2026', top);
      const third = await seedGroup(member, TEAM_A, '상반기', second);
      return { top, second, third };
    }

    /** 내 팀 줄만 id → 줄 로. */
    async function ownRows(client: ReturnType<typeof clientFor>) {
      const rows = await client.surveyGroups.list({ teamId: TEAM_A });
      return new Map(rows.filter((g) => g.foreignTeamName === null).map((g) => [g.id, g]));
    }

    it('3단계 그룹에만 볼 수 있는 설문이 있어도 1·2단계 그룹이 함께 보인다', async () => {
      const { top, second, third } = await seedBranch();
      const surveyId = await seedSurveyIn(third, 'hidden');
      // 초대 전 — MEMBER 에게는 가지 전체가 없다.
      expect([...(await ownRows(member)).keys()]).toEqual([]);

      await db
        .insert(participantsTable)
        .values({ surveyId, userId: MEMBER_ID, kind: 'member', addedBy: A_OWNER_ID });

      const rows = await ownRows(member);
      expect([...rows.keys()].sort()).toEqual([top, second, third].sort());
      expect(rows.get(top)).toMatchObject({ parentGroupId: null, surveyCount: 1 });
      expect(rows.get(second)).toMatchObject({ parentGroupId: top, surveyCount: 1 });
      expect(rows.get(third)).toMatchObject({ parentGroupId: second, surveyCount: 1 });
    });

    it('아래에 설문이 있지만 볼 수 있는 것이 하나도 없는 그룹은 행이 나오지 않는다 — 같은 팀 안에서도', async () => {
      const { top, second, third } = await seedBranch();
      await seedSurveyIn(third, 'hidden');

      const asMember = await member.surveyGroups.list({ teamId: TEAM_A });
      expect(asMember.map((g) => g.id)).toEqual([]);
      expect(asMember.map((g) => g.name)).not.toContain('이정운');

      // 팀장에게는 가지 전체가 보인다 — 숨긴 것이지 없는 것이 아니다.
      expect([...(await ownRows(leader)).keys()].sort()).toEqual([top, second, third].sort());
    });

    it('볼 수 있는 설문이 다른 가지에만 있으면 그 가지와 위쪽만 보이고 숨은 가지는 빠진다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const open = await seedGroup(member, TEAM_A, '2026', top);
      const secret = await seedGroup(member, TEAM_A, '임원 조사', top);
      await seedSurveyIn(open, 'visible');
      await seedSurveyIn(secret, 'hidden');

      const rows = await ownRows(member);

      expect([...rows.keys()].sort()).toEqual([top, open].sort());
      expect(rows.get(top)?.surveyCount).toBe(1);
    });

    it('아래 전체가 빈 그룹은 보인다 — 방금 만든 빈 하위 그룹까지', async () => {
      const { top, second, third } = await seedBranch();

      const rows = await ownRows(member);

      expect([...rows.keys()].sort()).toEqual([top, second, third].sort());
      expect([top, second, third].map((id) => rows.get(id)?.surveyCount)).toEqual([0, 0, 0]);
    });

    it('지워진 설문만 든 그룹은 빈 그룹이다', async () => {
      const { top, second, third } = await seedBranch();
      const deleted = await seedSurveyIn(third, 'hidden');
      await db
        .update(surveysTable)
        .set({ deletedAt: new Date() })
        .where(eq(surveysTable.id, deleted));

      const rows = await ownRows(member);

      expect([...rows.keys()].sort()).toEqual([top, second, third].sort());
      expect(rows.get(top)?.surveyCount).toBe(0);
    });

    it('내가 볼 수 없는 설문만 든 그룹 밑의 빈 하위 그룹은 행이 나오지 않는다', async () => {
      const { top, second, third } = await seedBranch();
      // 숨은 설문은 **맨 위 그룹에 직접** 담겼다 — 그 밑의 두 그룹은 비어 있다.
      await seedSurveyIn(top, 'hidden');

      expect([...(await ownRows(member)).keys()]).toEqual([]);

      const asLeader = await ownRows(leader);
      expect([...asLeader.keys()].sort()).toEqual([top, second, third].sort());
      expect(asLeader.get(top)?.surveyCount).toBe(1);
      expect(asLeader.get(third)?.surveyCount).toBe(0);
    });

    it('가운데 그룹이 숨으면 그 밑의 빈 그룹도 숨고, 위쪽은 자기 설문으로 남는다', async () => {
      const { top, second, third } = await seedBranch();
      await seedSurveyIn(top, 'visible');
      await seedSurveyIn(second, 'hidden');

      const rows = await ownRows(member);

      expect([...rows.keys()]).toEqual([top]);
      expect(rows.get(top)?.surveyCount).toBe(1);
      expect([...(await ownRows(leader)).keys()].sort()).toEqual([top, second, third].sort());
    });

    it('내 팀 줄의 상위 그룹 id 는 언제나 목록 안의 줄을 가리킨다', async () => {
      // 보이는 가지 · 통째로 숨는 가지 · 가운데가 숨는 가지 · 빈 가지를 한 팀에 섞는다.
      const shown = await seedBranch();
      await seedSurveyIn(shown.third, 'visible');
      const hiddenTop = await seedGroup(member, TEAM_A, '임원 조사');
      const underHidden = await seedGroup(member, TEAM_A, '빈 하위', hiddenTop);
      await seedSurveyIn(hiddenTop, 'hidden');
      const mixedTop = await seedGroup(member, TEAM_A, '부서 공통');
      const mixedSecond = await seedGroup(member, TEAM_A, '비공개', mixedTop);
      const mixedThird = await seedGroup(member, TEAM_A, '빈 3단계', mixedSecond);
      await seedSurveyIn(mixedTop, 'visible');
      await seedSurveyIn(mixedSecond, 'hidden');
      const emptyTop = await seedGroup(member, TEAM_A, '기타');
      const emptyChild = await seedGroup(member, TEAM_A, '새 폴더', emptyTop);

      const rows = await ownRows(member);

      const ids = new Set(rows.keys());
      for (const row of rows.values()) {
        if (row.parentGroupId !== null) expect(ids.has(row.parentGroupId)).toBe(true);
      }
      expect([...ids].sort()).toEqual(
        [shown.top, shown.second, shown.third, mixedTop, emptyTop, emptyChild].sort(),
      );
      for (const gone of [hiddenTop, underHidden, mixedSecond, mixedThird]) {
        expect(ids.has(gone)).toBe(false);
      }
    });

    it('건수는 하위 그룹까지 합치고, 내가 볼 수 없는 설문은 세지 않는다', async () => {
      const { top, second, third } = await seedBranch();
      const sibling = await seedGroup(member, TEAM_A, '2025', top);
      await seedSurveyIn(top, 'visible');
      await seedSurveyIn(second, 'visible');
      await seedSurveyIn(second, 'hidden');
      await seedSurveyIn(third, 'visible');
      await seedSurveyIn(third, 'visible');
      await seedSurveyIn(sibling, 'hidden');

      // 팀원 — 숨은 둘을 빼고 센다. 숨은 설문만 든 「2025」는 줄도 없다.
      const asMember = await ownRows(member);
      expect(asMember.get(top)?.surveyCount).toBe(4);
      expect(asMember.get(second)?.surveyCount).toBe(3);
      expect(asMember.get(third)?.surveyCount).toBe(2);
      expect(asMember.has(sibling)).toBe(false);

      // 팀장 — 전부 센다.
      const asLeader = await ownRows(leader);
      expect(asLeader.get(top)?.surveyCount).toBe(6);
      expect(asLeader.get(second)?.surveyCount).toBe(4);
      expect(asLeader.get(third)?.surveyCount).toBe(2);
      expect(asLeader.get(sibling)?.surveyCount).toBe(1);
    });

    it('슈퍼어드민에게는 팀장과 같은 줄·같은 건수가 나온다', async () => {
      const superadminId = crypto.randomUUID();
      await seedUser(superadminId);
      createdUserIds.push(superadminId);
      const superadmin = createRouterClient(
        { surveyGroups },
        {
          context: {
            ...contextFor(superadminId),
            user: { ...contextFor(superadminId).user!, isSuperadmin: true },
          },
        },
      );
      const { top, third } = await seedBranch();
      await seedSurveyIn(top, 'hidden');
      await seedSurveyIn(third, 'visible');

      expect(await superadmin.surveyGroups.list({ teamId: TEAM_A })).toEqual(
        await leader.surveyGroups.list({ teamId: TEAM_A }),
      );
    });

    it('순서는 전과 같다 — 같은 부모 안에서는 순서 값대로', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const first = await seedGroup(member, TEAM_A, '다', top);
      const second = await seedGroup(member, TEAM_A, '가', top);
      await seedSurveyIn(second, 'visible');

      const children = (await member.surveyGroups.list({ teamId: TEAM_A }))
        .filter((g) => g.parentGroupId === top)
        .map((g) => g.id);

      expect(children).toEqual([first, second]);
    });

    it('타 팀 사람에게는 볼 수 있는 설문이 직접 담긴 그룹만, 상위 없이, 직접 담긴 건수로 나온다', async () => {
      const { top, second, third } = await seedBranch();
      await seedSurveyIn(top, 'visible');
      const invited = await seedSurveyIn(second, 'visible');
      await seedSurveyIn(second, 'visible');
      await seedSurveyIn(third, 'visible');
      await db
        .insert(participantsTable)
        .values({ surveyId: invited, userId: OUTSIDER_ID, kind: 'member', addedBy: A_OWNER_ID });

      const listed = await outsider.surveyGroups.list({ teamId: TEAM_B });

      // 초대받은 설문이 **직접** 담긴 그룹 하나 — 위쪽(이정운)도 아래쪽(상반기)도 나오지 않는다.
      expect(listed.map((g) => g.id)).toEqual([second]);
      expect(listed[0]).toMatchObject({ parentGroupId: null, surveyCount: 1 });
      expect(listed[0]?.foreignTeamName).toContain('그룹팀A');
      expect(listed.map((g) => g.name)).not.toContain('이정운');
      expect(listed.map((g) => g.name)).not.toContain('상반기');

      // 같은 가지를 그 팀 사람이 보면 하위까지 합친 수다 — 두 숫자가 다른 것은 의도다.
      expect((await ownRows(member)).get(second)?.surveyCount).toBe(3);
    });

    it('타 팀 사람이 3단계 그룹의 설문에만 초대됐으면 그 위쪽 그룹은 행이 나오지 않는다', async () => {
      const { top, second, third } = await seedBranch();
      const invited = await seedSurveyIn(third, 'hidden');
      await db
        .insert(participantsTable)
        .values({ surveyId: invited, userId: OUTSIDER_ID, kind: 'member', addedBy: A_OWNER_ID });

      const listed = await outsider.surveyGroups.list({ teamId: TEAM_B });

      expect(listed.map((g) => g.id)).toEqual([third]);
      expect(listed[0]?.parentGroupId).toBeNull();
      expect(listed.map((g) => g.id)).not.toContain(top);
      expect(listed.map((g) => g.id)).not.toContain(second);
    });
  });

  it('타 팀 그룹 id 가 정렬 배열에 섞여도 그 행에는 닿지 않는다', async () => {
    const mine = await seedGroup(member, TEAM_A, '내 그룹');
    const theirs = await seedGroup(outsider, TEAM_B, '남의 그룹');
    await outsider.surveyGroups.reorder({ teamId: TEAM_B, orderedGroupIds: [theirs] });

    await member.surveyGroups.reorder({ teamId: TEAM_A, orderedGroupIds: [theirs, mine] });

    // 남의 그룹은 order 가 그대로여야 한다(위 reorder 로 0).
    const [row] = await db
      .select({ order: surveyGroupsTable.order })
      .from(surveyGroupsTable)
      .where(eq(surveyGroupsTable.id, theirs));
    expect(row?.order).toBe(0);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 어느 단계의 그룹에든 설문을 넣고 뺀다 (설문 그룹 중첩 티켓 04)
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 담기·이동의 규칙은 중첩 전과 같다 — 새 규칙이 없다는 것을 못 박는 묶음이다. 대상 그룹이
   * 2·3단계여도 팀 일치·「미분류만 담긴다」·설문별 권한이 그대로 성립하고, 구조가 바뀌어도
   * (하위 그룹 만들기) 설문의 소속은 따라 움직이지 않는다.
   */
  describe('어느 단계의 그룹에든 설문을 넣고 뺀다', () => {
    async function groupOf(surveyId: string): Promise<string | null | undefined> {
      const [row] = await db
        .select({ surveyGroupId: surveysTable.surveyGroupId })
        .from(surveysTable)
        .where(eq(surveysTable.id, surveyId));
      return row?.surveyGroupId;
    }

    /** 「이정운 › 2026 › 상반기」 — 1·2·3단계 한 가지. */
    async function seedBranch(client: ReturnType<typeof clientFor>, teamId: string) {
      const top = await seedGroup(client, teamId, '이정운');
      const second = await seedGroup(client, teamId, '2026', top);
      const third = await seedGroup(client, teamId, '상반기', second);
      return { top, second, third };
    }

    it('단건 이동과 일괄 담기가 2·3단계 그룹을 대상으로 성공한다', async () => {
      const { top, second, third } = await seedBranch(member, TEAM_A);
      const s1 = await seedSurvey(TEAM_A, '고객 만족도 조사', MEMBER_ID);
      const s2 = await seedSurvey(TEAM_A, '신제품 컨셉 테스트', MEMBER_ID);
      const s3 = await seedSurvey(TEAM_A, '브랜드 인지도 조사', MEMBER_ID);
      const s4 = await seedSurvey(TEAM_A, '직원 만족도 조사', MEMBER_ID);

      // 일괄 담기 — 3단계와 2단계.
      await member.surveyGroups.collect({ groupId: third, surveyIds: [s1, s2] });
      await member.surveyGroups.collect({ groupId: second, surveyIds: [s3] });
      expect(await groupOf(s1)).toBe(third);
      expect(await groupOf(s2)).toBe(third);
      expect(await groupOf(s3)).toBe(second);

      // 단건 이동 — 미분류에서 3단계로, 3단계에서 2단계로, 2단계에서 1단계로.
      await member.surveyGroups.move({ surveyId: s4, groupId: third });
      expect(await groupOf(s4)).toBe(third);
      await member.surveyGroups.move({ surveyId: s1, groupId: second });
      expect(await groupOf(s1)).toBe(second);
      await member.surveyGroups.move({ surveyId: s3, groupId: top });
      expect(await groupOf(s3)).toBe(top);

      // 어느 단계에 담겼든 담기 후보(미분류)에서는 빠진다.
      expect(await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).toEqual([]);

      // 3단계에서 미분류로 빼기 — 한 단계 위가 아니라 미분류다.
      await member.surveyGroups.move({ surveyId: s2, groupId: null });
      expect(await groupOf(s2)).toBeNull();
      expect(
        (await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).map((c) => c.id),
      ).toEqual([s2]);
    });

    it('하위 그룹에 이미 담긴 설문은 다른 단계의 그룹으로도 담기로 빼올 수 없다', async () => {
      const { top, third } = await seedBranch(member, TEAM_A);
      const surveyId = await seedSurvey(TEAM_A, '이미 담긴 설문', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: third, surveyIds: [surveyId] });

      // 「미분류만 담긴다」는 위아래 사이에서도 같다 — 위 그룹으로 끌어올리는 것도 단건 이동이다.
      await expect(
        member.surveyGroups.collect({ groupId: top, surveyIds: [surveyId] }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await groupOf(surveyId)).toBe(third);
    });

    it('설문이 직접 담긴 그룹 밑에 하위 그룹을 만들어도 그 설문의 소속은 그대로다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const surveyId = await seedSurvey(TEAM_A, '먼저 담긴 설문', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: top, surveyIds: [surveyId] });

      const second = await seedGroup(member, TEAM_A, '2026', top);
      await seedGroup(member, TEAM_A, '상반기', second);

      expect(await groupOf(surveyId)).toBe(top);
      // 하위 그룹이 생긴 뒤에도 상위 그룹에 직접 담긴다.
      const later = await seedSurvey(TEAM_A, '나중에 담는 설문', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: top, surveyIds: [later] });
      expect(await groupOf(later)).toBe(top);
    });

    it('편집 권한이 없는 설문은 하위 그룹으로도 옮길 수 없다', async () => {
      const { second, third } = await seedBranch(member, TEAM_A);
      // 같은 팀의 다른 사람이 소유한 invite_only — 팀원에게는 편집은커녕 존재가 숨는다.
      const hidden = await seedSurvey(TEAM_A, '남의 초대 전용 설문', A_OWNER_ID);
      await db
        .update(surveysTable)
        .set({ visibility: 'invite_only' })
        .where(eq(surveysTable.id, hidden));
      const mine = await seedSurvey(TEAM_A, '내 설문', MEMBER_ID);

      await expect(
        member.surveyGroups.move({ surveyId: hidden, groupId: third }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      // 일괄 담기는 한 건만 막혀도 전부 거부다 — 옮길 수 있는 설문도 함께 남는다.
      await expect(
        member.surveyGroups.collect({ groupId: second, surveyIds: [mine, hidden] }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      expect(await groupOf(hidden)).toBeNull();
      expect(await groupOf(mine)).toBeNull();
    });

    it('편집권만 있는 타 팀 참여자는 하위 그룹에 넣지도 빼지도 못한다', async () => {
      const { third } = await seedBranch(member, TEAM_A);
      const theirs = await seedBranch(outsider, TEAM_B);
      const surveyId = await seedSurvey(TEAM_A, '협업 조사', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: third, surveyIds: [surveyId] });
      await db
        .insert(participantsTable)
        .values({ surveyId, userId: OUTSIDER_ID, kind: 'member', addedBy: MEMBER_ID });

      // 소유 팀의 다른 하위 그룹으로 — 그 팀 사람이 아니라 그룹부터 없는 것으로 접힌다.
      await expect(outsider.surveyGroups.move({ surveyId, groupId: third })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      // 자기 팀의 하위 그룹으로 끌어오기, 미분류로 빼기 — `surveyGroup.manage` 가 없다.
      await expect(
        outsider.surveyGroups.move({ surveyId, groupId: theirs.third }),
      ).rejects.toBeInstanceOf(ORPCError);
      await expect(outsider.surveyGroups.move({ surveyId, groupId: null })).rejects.toBeInstanceOf(
        ORPCError,
      );

      expect(await groupOf(surveyId)).toBe(third);
    });

    it('다른 팀의 하위 그룹으로는 거부된다', async () => {
      const theirs = await seedBranch(outsider, TEAM_B);
      const surveyId = await seedSurvey(TEAM_A, '팀A 설문', MEMBER_ID);

      for (const groupId of [theirs.second, theirs.third]) {
        // 관문 — 남의 팀 그룹은 없는 그룹과 같은 NOT_FOUND 다.
        await expect(member.surveyGroups.move({ surveyId, groupId })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
        await expect(
          member.surveyGroups.collect({ groupId, surveyIds: [surveyId] }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        // 관문을 건너뛴 서비스 — 잠긴 값으로 팀 일치를 다시 본다.
        await expect(svc.moveSurveyToGroup({ surveyId, groupId })).rejects.toBeInstanceOf(
          SurveyTeamMismatchError,
        );
        await expect(
          svc.collectSurveysIntoGroup({ groupId, surveyIds: [surveyId] }),
        ).rejects.toBeInstanceOf(SurveyTeamMismatchError);
      }

      expect(await groupOf(surveyId)).toBeNull();
    });

    it('하위 그룹에 담긴 설문이 다른 팀으로 옮겨 가면 미분류가 된다', async () => {
      const { third } = await seedBranch(member, TEAM_A);
      const surveyId = await seedSurvey(TEAM_A, '따라가는 설문', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: third, surveyIds: [surveyId] });
      await db
        .insert(participantsTable)
        .values({ surveyId, userId: OUTSIDER_ID, kind: 'member', addedBy: MEMBER_ID });

      // 타 팀 참여자에게 소유권을 넘기면 설문이 그 사람의 팀으로 따라간다.
      await createRouterClient(
        { ownership: ownershipProcedures },
        { context: contextFor(MEMBER_ID) },
      ).ownership.transfer({
        surveyId,
        newOwnerUserId: OUTSIDER_ID,
        expectedOwnerUserId: MEMBER_ID,
      });

      const [row] = await db
        .select({ teamId: surveysTable.teamId, surveyGroupId: surveysTable.surveyGroupId })
        .from(surveysTable)
        .where(eq(surveysTable.id, surveyId));
      expect(row?.teamId).toBe(TEAM_B);
      // 한 단계 위(「2026」)가 아니라 새 팀의 미분류다 — 그룹은 팀 소유물이라 함께 가지 못한다.
      expect(row?.surveyGroupId).toBeNull();
      expect(
        (await outsider.surveyGroups.listUngrouped({ teamId: TEAM_B, query: '' })).map((c) => c.id),
      ).toEqual([surveyId]);
      // 옛 팀의 가지는 그대로 남는다 — 그룹 구조는 설문이 떠나도 바뀌지 않는다.
      expect(await groupRow(third)).toMatchObject({ depth: 3 });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3단계 중첩 — 폴더 안의 폴더 (설문 그룹 중첩 티켓 01, 마이그레이션 0166)
  // ───────────────────────────────────────────────────────────────────────────

  /**
   * 깊이·같은 팀 부모·순환·이름 유일은 **DB 가** 막는다(복합 FK + CHECK). 서비스의 판정은 그 앞에서
   * 알맞은 문구로 답하는 일이고, 서비스가 틀려도 4단계나 타 팀 부모는 생기지 않는다 — 그래서
   * 서비스를 거치는 케이스와 직접 쓰는 케이스를 따로 둔다.
   */
  describe('3단계 중첩', () => {
    it('1→2→3단계까지 만들어지고 4단계 만들기는 거부된다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const second = await seedGroup(member, TEAM_A, '2026', top);
      const third = await seedGroup(member, TEAM_A, '상반기', second);

      expect(await groupRow(top)).toMatchObject({ parentGroupId: null, depth: 1 });
      expect(await groupRow(second)).toMatchObject({ parentGroupId: top, depth: 2 });
      expect(await groupRow(third)).toMatchObject({ parentGroupId: second, depth: 3 });

      await expect(
        member.surveyGroups.create({ teamId: TEAM_A, name: '1분기', parentGroupId: third }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
      // 관문을 건너뛰어도 서비스가 같은 답을 한다.
      await expect(
        svc.createSurveyGroup(MEMBER_ID, { teamId: TEAM_A, name: '1분기', parentGroupId: third }),
      ).rejects.toBeInstanceOf(SurveyGroupDepthExceededError);
    });

    it('내 팀 그룹은 상위 그룹 id 를 함께 낸다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const second = await seedGroup(member, TEAM_A, '2026', top);

      const listed = await member.surveyGroups.list({ teamId: TEAM_A });

      expect(listed.find((g) => g.id === top)?.parentGroupId).toBeNull();
      expect(listed.find((g) => g.id === second)?.parentGroupId).toBe(top);
    });

    it('타 팀 사람에게 보이는 협업 그룹 행에는 상위 그룹 id 가 없다', async () => {
      const top = await seedGroup(member, TEAM_A, 'A고객사');
      const second = await seedGroup(member, TEAM_A, '2026', top);
      const surveyId = await seedSurvey(TEAM_A, '초대 설문', MEMBER_ID);
      await member.surveyGroups.collect({ groupId: second, surveyIds: [surveyId] });
      await db
        .insert(participantsTable)
        .values({ surveyId, userId: OUTSIDER_ID, kind: 'member', addedBy: MEMBER_ID });

      const listed = await outsider.surveyGroups.list({ teamId: TEAM_B });

      const row = listed.find((g) => g.id === second);
      expect(row?.foreignTeamName).toBeTruthy();
      // 위쪽 그룹의 id 도 이름도 나가지 않는다 — 설문 하나에 초대했을 뿐이다.
      expect(row?.parentGroupId).toBeNull();
      expect(row?.foreignAncestors).toBeUndefined();
      expect(listed.map((g) => g.id)).not.toContain(top);
    });

    // 2026-11-30 사용자 결정 — 실사팀 사이드바가 「2026 › 김은철」을 갈라 보이려면 소유 팀의 위쪽
    // 그룹 이름이 필요하다. 실사팀 범위의 멤버에게만 예외로 싣는다.
    describe('실사팀 범위에서는 협업 그룹의 위쪽 그룹 이름이 실린다', () => {
      beforeEach(async () => {
        await db.update(teamsTable).set({ kind: 'fieldwork' }).where(eq(teamsTable.id, TEAM_B));
      });
      afterAll(async () => {
        await db.update(teamsTable).set({ kind: 'standard' }).where(eq(teamsTable.id, TEAM_B));
      });

      async function seedInvitedSurveyIn(groupId: string, userIds: string[]): Promise<string> {
        const surveyId = await seedSurvey(TEAM_A, '초대 설문', MEMBER_ID);
        await member.surveyGroups.collect({ groupId, surveyIds: [surveyId] });
        await db
          .insert(participantsTable)
          .values(userIds.map((userId) => ({ surveyId, userId, kind: 'member' as const, addedBy: MEMBER_ID })));
        return surveyId;
      }

      it('뿌리부터 바로 위까지 — 줄은 늘지 않고 상위 그룹 id 도 여전히 비어 있다', async () => {
        const top = await seedGroup(member, TEAM_A, '2026');
        const second = await seedGroup(member, TEAM_A, '김은철', top);
        const third = await seedGroup(member, TEAM_A, '상반기', second);
        await seedInvitedSurveyIn(third, [OUTSIDER_ID]);

        const listed = await outsider.surveyGroups.list({ teamId: TEAM_B });

        expect(listed.map((g) => g.id)).toEqual([third]);
        const row = listed[0]!;
        expect(row.parentGroupId).toBeNull();
        expect(row.foreignAncestors).toEqual([
          { id: top, name: '2026', order: expect.any(Number) },
          { id: second, name: '김은철', order: expect.any(Number) },
        ]);
      });

      it('최상위 협업 그룹은 빈 배열이다', async () => {
        const top = await seedGroup(member, TEAM_A, '기타');
        await seedInvitedSurveyIn(top, [OUTSIDER_ID]);

        const listed = await outsider.surveyGroups.list({ teamId: TEAM_B });

        expect(listed.find((g) => g.id === top)?.foreignAncestors).toEqual([]);
      });

      it('실사팀 멤버가 아닌 사람이 실사팀 id 를 넣어도 위쪽 구조는 나가지 않는다', async () => {
        const top = await seedGroup(member, TEAM_A, '2026');
        const second = await seedGroup(member, TEAM_A, '김은철', top);
        // MEMBER 는 A팀 사람이라 B팀(실사팀) 범위로 부르면 A팀 그룹이 협업 줄로 나온다.
        await seedInvitedSurveyIn(second, [MEMBER_ID]);

        const listed = await member.surveyGroups.list({ teamId: TEAM_B });

        const row = listed.find((g) => g.id === second);
        expect(row).toBeDefined();
        expect(row?.foreignAncestors).toBeUndefined();
      });
    });

    it('없는 그룹과 다른 팀의 그룹은 상위 그룹이 될 수 없다', async () => {
      const theirs = await seedGroup(outsider, TEAM_B, '남의 그룹');

      for (const parentGroupId of [theirs, crypto.randomUUID()]) {
        // 관문 — 둘을 같은 NOT_FOUND 로 접는다(갈리면 id 로 타 팀 그룹의 존재가 확인된다).
        await expect(
          member.surveyGroups.create({ teamId: TEAM_A, name: '하위', parentGroupId }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        // 관문을 건너뛴 서비스 — 잠긴 값으로 같은 판정을 다시 한다.
        await expect(
          svc.createSurveyGroup(MEMBER_ID, { teamId: TEAM_A, name: '하위', parentGroupId }),
        ).rejects.toBeInstanceOf(SurveyGroupNotFoundError);
      }

      const rows = await db
        .select({ id: surveyGroupsTable.id })
        .from(surveyGroupsTable)
        .where(eq(surveyGroupsTable.teamId, TEAM_A));
      expect(rows).toEqual([]);
    });

    it('새 하위 그룹은 그 부모의 맨 뒤에 붙는다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      // 최상위가 여럿이어도 하위 그룹의 순서는 그 부모 안에서 0 부터 센다.
      await seedGroup(member, TEAM_A, '김서연');
      await seedGroup(member, TEAM_A, '부서 공통');
      const first = await seedGroup(member, TEAM_A, '2026', top);
      const second = await seedGroup(member, TEAM_A, '2025', top);

      expect((await groupRow(first))?.order).toBe(0);
      expect((await groupRow(second))?.order).toBe(1);
    });

    describe('이름은 같은 상위 그룹 안에서만 유일하다', () => {
      it('다른 부모 밑의 같은 이름은 만들어진다', async () => {
        const a = await seedGroup(member, TEAM_A, '이정운');
        const b = await seedGroup(member, TEAM_A, '김서연');

        const underA = await seedGroup(member, TEAM_A, '2025', a);
        const underB = await seedGroup(member, TEAM_A, '2025', b);
        // 최상위와 하위 사이도 서로 다른 자리다.
        const topLevel = await seedGroup(member, TEAM_A, '2025');

        expect(new Set([underA, underB, topLevel]).size).toBe(3);
      });

      it('같은 부모 안의 같은 이름은 「이미 있는 이름」으로 거부된다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        await seedGroup(member, TEAM_A, '2025', top);

        await expect(
          member.surveyGroups.create({ teamId: TEAM_A, name: '2025', parentGroupId: top }),
        ).rejects.toMatchObject({ code: 'CONFLICT', message: '같은 이름의 그룹이 이미 있습니다.' });
      });

      it('최상위끼리는 지금처럼 팀 안에서 거부된다', async () => {
        await seedGroup(member, TEAM_A, '2025');

        await expect(
          member.surveyGroups.create({ teamId: TEAM_A, name: '2025' }),
        ).rejects.toMatchObject({ code: 'CONFLICT', message: '같은 이름의 그룹이 이미 있습니다.' });
      });

      it('이름 바꾸기도 같은 부모 안에서만 겹침을 본다', async () => {
        const a = await seedGroup(member, TEAM_A, '이정운');
        const b = await seedGroup(member, TEAM_A, '김서연');
        await seedGroup(member, TEAM_A, '2025', a);
        const sibling = await seedGroup(member, TEAM_A, '2024', a);
        const cousin = await seedGroup(member, TEAM_A, '2024', b);

        await expect(
          member.surveyGroups.rename({ groupId: sibling, name: '2025' }),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        // 다른 부모 밑이라 같은 이름이 된다.
        await member.surveyGroups.rename({ groupId: cousin, name: '2025' });
      });
    });

    describe('순서 바꾸기는 한 부모의 형제만 다시 매긴다', () => {
      it('하위 그룹의 순서를 바꾸고 다른 부모의 그룹은 그대로 둔다', async () => {
        const a = await seedGroup(member, TEAM_A, '이정운');
        const b = await seedGroup(member, TEAM_A, '김서연');
        const a1 = await seedGroup(member, TEAM_A, '2026', a);
        const a2 = await seedGroup(member, TEAM_A, '2025', a);
        const a3 = await seedGroup(member, TEAM_A, '2024', a);
        const b1 = await seedGroup(member, TEAM_A, '2026', b);
        const b2 = await seedGroup(member, TEAM_A, '2025', b);

        // 다른 부모(b)의 그룹과 최상위 그룹 id 가 섞여 와도 닿지 않는다.
        await member.surveyGroups.reorder({
          teamId: TEAM_A,
          parentGroupId: a,
          orderedGroupIds: [b2, a3, b, a1, a2],
        });

        expect((await groupRow(a3))?.order).toBe(1);
        expect((await groupRow(a1))?.order).toBe(3);
        expect((await groupRow(a2))?.order).toBe(4);
        // 순서로 읽으면 a3 → a1 → a2.
        const listed = await member.surveyGroups.list({ teamId: TEAM_A });
        expect(listed.filter((g) => g.parentGroupId === a).map((g) => g.id)).toEqual([a3, a1, a2]);
        // 다른 부모의 형제와 최상위는 만든 순서 그대로다.
        expect((await groupRow(b1))?.order).toBe(0);
        expect((await groupRow(b2))?.order).toBe(1);
        expect((await groupRow(a))?.order).toBe(0);
        expect((await groupRow(b))?.order).toBe(1);
      });

      it('상위 그룹을 적지 않으면 최상위끼리만 다시 매긴다', async () => {
        const a = await seedGroup(member, TEAM_A, '이정운');
        const b = await seedGroup(member, TEAM_A, '김서연');
        const a1 = await seedGroup(member, TEAM_A, '2026', a);
        const a2 = await seedGroup(member, TEAM_A, '2025', a);

        await member.surveyGroups.reorder({ teamId: TEAM_A, orderedGroupIds: [a2, b, a1, a] });

        expect((await groupRow(b))?.order).toBe(1);
        expect((await groupRow(a))?.order).toBe(3);
        expect((await groupRow(a1))?.order).toBe(0);
        expect((await groupRow(a2))?.order).toBe(1);
      });
    });

    /**
     * 지우기는 그룹만 없앤다 — 안에 있던 하위 그룹과 직접 담긴 설문은 **한 단계 위로** 올라간다.
     * 클릭 한 번에 정리해 둔 가지가 통째로 풀리지 않게 하려는 것이다.
     */
    describe('그룹을 지우면 내용물이 한 단계 위로 올라간다', () => {
      /** 설문 행에서 「폴더 정리」가 건드리면 안 되는 칸까지 함께 읽는다. */
      async function surveyRow(surveyId: string) {
        const [row] = await db
          .select({
            surveyGroupId: surveysTable.surveyGroupId,
            teamId: surveysTable.teamId,
            ownerUserId: surveysTable.ownerUserId,
            visibility: surveysTable.visibility,
            assignmentStatus: surveysTable.assignmentStatus,
            updatedAt: surveysTable.updatedAt,
            deletedAt: surveysTable.deletedAt,
          })
          .from(surveysTable)
          .where(eq(surveysTable.id, surveyId));
        return row ?? null;
      }

      /**
       * 잠금 하나를 쥔 트랜잭션을 열어 둔다 — 경쟁자들이 그 뒤에 줄 선 것을 확인한 뒤 놓는다.
       * `pid` 는 줄 선 요청을 세는 데 쓴다(`waitForLockWaitersBehind`).
       */
      async function holdLock(
        acquire: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>,
      ) {
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        let holderReady!: (pid: number) => void;
        const ready = new Promise<number>((resolve) => (holderReady = resolve));
        const holder = db.transaction(async (tx) => {
          await acquire(tx);
          holderReady(await backendPid(tx));
          await released;
        });
        return {
          pid: await ready,
          release: async () => {
            release();
            await holder;
          },
        };
      }

      /** 내 팀 목록에서 그 부모 바로 밑의 그룹 이름 — 화면이 그리는 순서 그대로. */
      async function childNames(parentGroupId: string | null): Promise<string[]> {
        const listed = await member.surveyGroups.list({ teamId: TEAM_A });
        return listed.filter((g) => g.parentGroupId === parentGroupId).map((g) => g.name);
      }

      it('2단계 그룹을 지우면 하위 그룹과 직접 담긴 설문이 1단계 그룹 밑으로 올라간다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const second = await seedGroup(member, TEAM_A, '2026', top);
        const third = await seedGroup(member, TEAM_A, '상반기', second);
        const direct = await seedSurvey(TEAM_A, '2026 에 직접 담긴 설문', MEMBER_ID);
        const deeper = await seedSurvey(TEAM_A, '상반기에 담긴 설문', MEMBER_ID);
        await member.surveyGroups.collect({ groupId: second, surveyIds: [direct] });
        await member.surveyGroups.collect({ groupId: third, surveyIds: [deeper] });

        await expect(member.surveyGroups.remove({ groupId: second })).resolves.toEqual({
          success: true,
        });

        expect(await groupRow(second)).toBeNull();
        expect(await groupRow(top)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect(await groupRow(third)).toMatchObject({ parentGroupId: top, depth: 2 });
        expect((await surveyRow(direct))?.surveyGroupId).toBe(top);
        // 하위 그룹 안의 설문은 그 그룹에 담긴 채 함께 올라간다.
        expect((await surveyRow(deeper))?.surveyGroupId).toBe(third);
      });

      it('최상위 그룹을 지우면 하위 그룹은 최상위가 되고 직접 담긴 설문은 미분류가 된다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const second = await seedGroup(member, TEAM_A, '2026', top);
        const direct = await seedSurvey(TEAM_A, '이정운에 직접 담긴 설문', MEMBER_ID);
        const deeper = await seedSurvey(TEAM_A, '2026 에 담긴 설문', MEMBER_ID);
        await member.surveyGroups.collect({ groupId: top, surveyIds: [direct] });
        await member.surveyGroups.collect({ groupId: second, surveyIds: [deeper] });

        await member.surveyGroups.remove({ groupId: top });

        expect(await groupRow(top)).toBeNull();
        expect(await groupRow(second)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect((await surveyRow(direct))?.surveyGroupId).toBeNull();
        expect((await surveyRow(deeper))?.surveyGroupId).toBe(second);
        expect(
          (await member.surveyGroups.listUngrouped({ teamId: TEAM_A, query: '' })).map((c) => c.id),
        ).toEqual([direct]);
      });

      it('올라간 하위 그룹은 그 자리의 맨 뒤에 붙고, 손자 그룹은 부모를 따라간다', async () => {
        const doomed = await seedGroup(member, TEAM_A, '지울 그룹');
        const stays = await seedGroup(member, TEAM_A, '김서연');
        // 하위 그룹은 자기들끼리의 순서를 지킨 채 올라간다 — 이름순이 아니라 표시 순서다.
        const later = await seedGroup(member, TEAM_A, '2026', doomed);
        const earlier = await seedGroup(member, TEAM_A, '2025', doomed);
        const grandchild = await seedGroup(member, TEAM_A, '상반기', later);
        expect(await groupRow(grandchild)).toMatchObject({ depth: 3 });

        await member.surveyGroups.remove({ groupId: doomed });

        expect(await childNames(null)).toEqual(['김서연', '2026', '2025']);
        expect((await groupRow(stays))?.order).toBeLessThan((await groupRow(later))?.order ?? -1);
        expect(await groupRow(later)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect(await groupRow(earlier)).toMatchObject({ parentGroupId: null, depth: 1 });
        // 손자는 옮기지 않는다 — 부모에 매달린 채 깊이만 따라 바뀐다.
        expect(await groupRow(grandchild)).toMatchObject({ parentGroupId: later, depth: 2 });
      });

      it('올라갈 자리에 같은 이름의 그룹이 있으면 아무것도 바뀌지 않고 겹치는 이름이 응답에 담긴다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const taken = await seedGroup(member, TEAM_A, '상반기', top);
        const doomed = await seedGroup(member, TEAM_A, '2026', top);
        const clashing = await seedGroup(member, TEAM_A, '상반기', doomed);
        const free = await seedGroup(member, TEAM_A, '하반기', doomed);
        const direct = await seedSurvey(TEAM_A, '2026 에 직접 담긴 설문', MEMBER_ID);
        await member.surveyGroups.collect({ groupId: doomed, surveyIds: [direct] });
        const before = await Promise.all([taken, doomed, clashing, free].map(groupRow));

        const rejection = await member.surveyGroups.remove({ groupId: doomed }).catch((e) => e);

        expect(rejection).toBeInstanceOf(ORPCError);
        expect(rejection).toMatchObject({
          code: 'CONFLICT',
          data: { conflictingNames: ['상반기'] },
        });
        // 겹치지 않는 하위 그룹(하반기)도, 설문도 움직이지 않았다.
        expect(await Promise.all([taken, doomed, clashing, free].map(groupRow))).toEqual(before);
        expect((await surveyRow(direct))?.surveyGroupId).toBe(doomed);

        // 한쪽 이름을 바꾸면 지워진다.
        await member.surveyGroups.rename({ groupId: clashing, name: '2026 상반기' });
        await member.surveyGroups.remove({ groupId: doomed });
        expect(await childNames(top)).toEqual(['상반기', '2026 상반기', '하반기']);
      });

      it('최상위 그룹의 하위 그룹이 다른 최상위 그룹과 이름이 같아도 막힌다', async () => {
        await seedGroup(member, TEAM_A, '2026');
        const doomed = await seedGroup(member, TEAM_A, '이정운');
        const clashing = await seedGroup(member, TEAM_A, '2026', doomed);

        await expect(member.surveyGroups.remove({ groupId: doomed })).rejects.toMatchObject({
          code: 'CONFLICT',
          data: { conflictingNames: ['2026'] },
        });
        expect(await groupRow(clashing)).toMatchObject({ parentGroupId: doomed, depth: 2 });
      });

      /**
       * 겹치는 이름은 **요청자에게 보이는 것만** 알린다 (티켓 10). 겹치는 두 그룹(올라갈 하위 그룹 ·
       * 그 자리에 이미 있는 그룹) 중 하나라도 요청자의 그룹 목록에 있으면 그 이름을 싣고, 둘 다 안
       * 보이면 싣지 않는다 — 그 이름은 요청자가 볼 수 없는 설문만 든 폴더의 이름이다.
       */
      describe('이름 겹침으로 막힐 때 알리는 이름', () => {
        /** 그 그룹을 MEMBER 에게 숨긴다 — 팀원에게 숨긴 설문만 담는다(담는 것은 소유자다). */
        async function hideFromMember(groupId: string, title: string) {
          const hidden = await seedSurvey(TEAM_A, title, A_OWNER_ID);
          await db
            .update(surveysTable)
            .set({ visibility: 'invite_only' })
            .where(eq(surveysTable.id, hidden));
          await clientFor(A_OWNER_ID).surveyGroups.collect({ groupId, surveyIds: [hidden] });
        }

        /** 「이정운 › 2026」 — 2026 을 지우면 그 하위 그룹이 이정운 밑으로 올라간다. 둘 다 MEMBER 에게 보인다. */
        async function seedVisibleBranch() {
          const top = await seedGroup(member, TEAM_A, '이정운');
          const doomed = await seedGroup(member, TEAM_A, '2026', top);
          const visible = await seedSurvey(TEAM_A, '2026 에 직접 담긴 설문', MEMBER_ID);
          await member.surveyGroups.collect({ groupId: doomed, surveyIds: [visible] });
          return { top, doomed };
        }

        async function visibleNames(client: ReturnType<typeof clientFor>): Promise<string[]> {
          return (await client.surveyGroups.list({ teamId: TEAM_A })).map((g) => g.name).sort();
        }

        it('겹치는 두 그룹이 다 안 보이면 이름 없이 거부한다 — 메시지에도 이름이 없다', async () => {
          const { top, doomed } = await seedVisibleBranch();
          const occupant = await seedGroup(member, TEAM_A, '임원 조사', top);
          const lifted = await seedGroup(member, TEAM_A, '임원 조사', doomed);
          await hideFromMember(occupant, '임원 만족도 1차');
          await hideFromMember(lifted, '임원 만족도 2차');
          expect(await visibleNames(member)).toEqual(['2026', '이정운']);
          const before = await Promise.all([occupant, doomed, lifted].map(groupRow));

          const rejection = await member.surveyGroups.remove({ groupId: doomed }).catch((e) => e);

          expect(rejection).toBeInstanceOf(ORPCError);
          expect(rejection.code).toBe('CONFLICT');
          expect(rejection.data).toEqual({ conflictingNames: [], hasHiddenConflicts: true });
          expect(rejection.message).not.toContain('임원');
          // 거부할 때 아무것도 바뀌지 않는 것은 그대로다.
          expect(await Promise.all([occupant, doomed, lifted].map(groupRow))).toEqual(before);

          // 같은 삭제를 팀장이 하면(둘 다 보인다) 이름이 실린다 — 메시지에는 여전히 없다.
          const forLeader = await clientFor(A_LEADER_ID)
            .surveyGroups.remove({ groupId: doomed })
            .catch((e) => e);
          expect(forLeader.data).toEqual({
            conflictingNames: ['임원 조사'],
            hasHiddenConflicts: false,
          });
          expect(forLeader.message).not.toContain('임원');
        });

        it('둘 중 하나라도 보이면 그 이름을 싣는다', async () => {
          const { top, doomed } = await seedVisibleBranch();
          const occupant = await seedGroup(member, TEAM_A, '상반기', top);
          // 올라갈 하위 그룹은 빈 그룹이라 보인다. 그 자리에 이미 있는 그룹만 숨는다.
          await seedGroup(member, TEAM_A, '상반기', doomed);
          await hideFromMember(occupant, '임원 만족도');
          expect(await visibleNames(member)).toEqual(['2026', '상반기', '이정운']);

          const rejection = await member.surveyGroups.remove({ groupId: doomed }).catch((e) => e);

          expect(rejection.code).toBe('CONFLICT');
          expect(rejection.data).toEqual({
            conflictingNames: ['상반기'],
            hasHiddenConflicts: false,
          });
          expect(rejection.message).not.toContain('상반기');
        });

        it('일부만 보이면 보이는 이름만 싣고, 보이지 않는 겹침이 더 있다고 알린다', async () => {
          const { top, doomed } = await seedVisibleBranch();
          await seedGroup(member, TEAM_A, '상반기', top);
          await seedGroup(member, TEAM_A, '상반기', doomed);
          const occupant = await seedGroup(member, TEAM_A, '임원 조사', top);
          const lifted = await seedGroup(member, TEAM_A, '임원 조사', doomed);
          await hideFromMember(occupant, '임원 만족도 1차');
          await hideFromMember(lifted, '임원 만족도 2차');

          const rejection = await member.surveyGroups.remove({ groupId: doomed }).catch((e) => e);

          expect(rejection.code).toBe('CONFLICT');
          expect(rejection.data).toEqual({
            conflictingNames: ['상반기'],
            hasHiddenConflicts: true,
          });
          expect(rejection.message).not.toMatch(/상반기|임원/);
        });
      });

      it('지우는 그룹과 이름이 같은 하위 그룹은 겹침이 아니다 — 그 자리를 물려받는다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const doomed = await seedGroup(member, TEAM_A, '2026', top);
        const sameName = await seedGroup(member, TEAM_A, '2026', doomed);

        await member.surveyGroups.remove({ groupId: doomed });

        expect(await groupRow(doomed)).toBeNull();
        expect(await groupRow(sameName)).toMatchObject({ parentGroupId: top, depth: 2 });
        expect(await childNames(top)).toEqual(['2026']);
      });

      it('설문과 공유 설정은 그대로이고, 편집 권한이 없는 설문이 담긴 그룹도 지워진다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const doomed = await seedGroup(member, TEAM_A, '임원 조사', top);
        // 팀원에게 숨긴 설문 — MEMBER 는 볼 수도 옮길 수도 없다. 담은 것은 소유자다.
        const hidden = await seedSurvey(TEAM_A, '임원 만족도', A_OWNER_ID);
        await db
          .update(surveysTable)
          .set({ visibility: 'invite_only' })
          .where(eq(surveysTable.id, hidden));
        await clientFor(A_OWNER_ID).surveyGroups.collect({ groupId: doomed, surveyIds: [hidden] });
        await expect(
          member.surveyGroups.move({ surveyId: hidden, groupId: null }),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        const before = await surveyRow(hidden);

        // 구조는 팀 공용이다 — 내가 못 고치는 설문이 담겨 있어도 그룹은 지운다.
        await member.surveyGroups.remove({ groupId: doomed });

        expect(await groupRow(doomed)).toBeNull();
        expect(await surveyRow(hidden)).toEqual({ ...before, surveyGroupId: top });
      });

      it('두 번째 삭제는 「없는 그룹」이다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const doomed = await seedGroup(member, TEAM_A, '2026', top);
        const child = await seedGroup(member, TEAM_A, '상반기', doomed);

        await member.surveyGroups.remove({ groupId: doomed });

        await expect(member.surveyGroups.remove({ groupId: doomed })).rejects.toMatchObject({
          code: 'NOT_FOUND',
        });
        // 관문을 건너뛰고 서비스에 바로 닿아도 같은 답이다.
        await expect(svc.removeSurveyGroup(MEMBER_USER, doomed)).rejects.toBeInstanceOf(
          SurveyGroupNotFoundError,
        );
        expect(await groupRow(child)).toMatchObject({ parentGroupId: top, depth: 2 });
      });

      /**
       * 지우기와 「그 밑에 만들기」는 같은 팀 키 뒤에 한 줄로 선다. 줄을 세우지 않으면 만들기가
       * 읽은 부모가 그 사이 지워져 FK 오류(500)가 나거나, 지우기가 못 본 하위 그룹 때문에 삭제가
       * FK 로 깨진다.
       *
       * 팀 행을 먼저 쥐고 두 요청이 **정한 순서로** 줄 선 것을 확인한 뒤 놓는다 — 구조 쓰기는
       * 팀 키를 잡은 다음 팀 행을 읽으므로 먼저 보낸 쪽이 팀 키를 쥐고 팀 행에서, 나중 쪽이
       * 팀 키에서 기다린다.
       */
      describe('지우기와 그 밑에 하위 그룹 만들기가 겹쳐도 고아 그룹이 생기지 않는다', () => {
        const holdTeamRow = (teamId: string) =>
          holdLock((tx) =>
            tx
              .select({ id: teamsTable.id })
              .from(teamsTable)
              .where(eq(teamsTable.id, teamId))
              .for('update'),
          );

        /** 부모가 없는 그룹(가리키는 상위 그룹 행이 없는 줄)의 수 — 0 이어야 한다. */
        async function orphanCount(): Promise<number> {
          const rows = await db
            .select({
              id: surveyGroupsTable.id,
              parentGroupId: surveyGroupsTable.parentGroupId,
            })
            .from(surveyGroupsTable)
            .where(eq(surveyGroupsTable.teamId, TEAM_A));
          const ids = new Set(rows.map((r) => r.id));
          return rows.filter((r) => r.parentGroupId !== null && !ids.has(r.parentGroupId)).length;
        }

        it('지우기가 먼저면 만들기는 「없는 그룹」으로 끝난다', async () => {
          const top = await seedGroup(member, TEAM_A, '이정운');
          const doomed = await seedGroup(member, TEAM_A, '2026', top);

          const lock = await holdTeamRow(TEAM_A);
          const removing = member.surveyGroups.remove({ groupId: doomed });
          await waitForLockWaitersBehind(lock.pid, 1, '지우기가 팀 잠금 뒤에 줄 서지 않았습니다');
          const creating = member.surveyGroups.create({
            teamId: TEAM_A,
            name: '상반기',
            parentGroupId: doomed,
          });
          await waitForLockWaitersBehind(lock.pid, 2, '만들기가 지우기 뒤에 줄 서지 않았습니다');
          await lock.release();

          await expect(removing).resolves.toEqual({ success: true });
          await expect(creating).rejects.toMatchObject({ code: 'NOT_FOUND' });
          expect(await groupRow(doomed)).toBeNull();
          expect(await childNames(top)).toEqual([]);
          expect(await orphanCount()).toBe(0);
        });

        it('만들기가 먼저면 방금 만든 하위 그룹까지 함께 올라간다', async () => {
          const top = await seedGroup(member, TEAM_A, '이정운');
          const doomed = await seedGroup(member, TEAM_A, '2026', top);

          const lock = await holdTeamRow(TEAM_A);
          const creating = member.surveyGroups.create({
            teamId: TEAM_A,
            name: '상반기',
            parentGroupId: doomed,
          });
          await waitForLockWaitersBehind(lock.pid, 1, '만들기가 팀 잠금 뒤에 줄 서지 않았습니다');
          const removing = member.surveyGroups.remove({ groupId: doomed });
          await waitForLockWaitersBehind(lock.pid, 2, '지우기가 만들기 뒤에 줄 서지 않았습니다');
          await lock.release();

          const created = await creating;
          createdGroupIds.push(created.id);
          await expect(removing).resolves.toEqual({ success: true });
          expect(await groupRow(doomed)).toBeNull();
          expect(await groupRow(created.id)).toMatchObject({ parentGroupId: top, depth: 2 });
          expect(await orphanCount()).toBe(0);
        });
      });

      /**
       * 잠금 순서는 「그룹 행 → 설문 행」 하나다. 지우기는 설문을 **위 그룹**에 다시 매달므로 그 위
       * 그룹 행에도 닿는다(FK 가 키 공유 잠금을 건다) — 설문 행을 쥔 뒤에 닿으면, 같은 설문을 그 위
       * 그룹으로 옮기는 요청(위 그룹 행 → 설문 행)과 서로를 기다린다.
       *
       * 그 엇갈림을 그대로 만든다: 뒤 설문 행을 먼저 쥐어 지우기를 「앞 설문은 잠갔고 뒤 설문을
       * 기다리는」 자리에 세우고, 그 사이 앞 설문을 위 그룹으로 옮기는 요청을 보낸 뒤 놓는다.
       * 순서가 어긋나 있으면 옮기기가 교착(40P01)으로 끝난다 — 옮기기는 재시도하지 않아 오류 화면이다.
       */
      it('지우기와 그 설문을 위 그룹으로 옮기기가 겹쳐도 서로를 기다리다 멈추지 않는다', async () => {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const doomed = await seedGroup(member, TEAM_A, '2026', top);
        const [first, second] = [
          await seedSurvey(TEAM_A, '2026 에 직접 담긴 설문 가', MEMBER_ID),
          await seedSurvey(TEAM_A, '2026 에 직접 담긴 설문 나', MEMBER_ID),
        ].sort() as [string, string];
        await member.surveyGroups.collect({ groupId: doomed, surveyIds: [first, second] });

        // 지우기는 설문을 id 오름차순으로 잠근다 — 뒤 설문을 쥐고 있으면 앞 설문만 잠근 채 기다린다.
        const lock = await holdLock((tx) =>
          tx
            .select({ id: surveysTable.id })
            .from(surveysTable)
            .where(eq(surveysTable.id, second))
            .for('update'),
        );
        const removing = member.surveyGroups.remove({ groupId: doomed });
        await waitForLockWaitersBehind(lock.pid, 1, '지우기가 설문 행 뒤에 줄 서지 않았습니다');
        const moving = member.surveyGroups.move({ surveyId: first, groupId: top });
        await waitForLockWaitersBehind(lock.pid, 2, '옮기기가 지우기 뒤에 줄 서지 않았습니다');
        await lock.release();

        await expect(removing).resolves.toEqual({ success: true });
        await expect(moving).resolves.toEqual({ success: true });
        expect(await groupRow(doomed)).toBeNull();
        expect((await surveyRow(first))?.surveyGroupId).toBe(top);
        expect((await surveyRow(second))?.surveyGroupId).toBe(top);
      });
    });

    describe('서비스를 거치지 않고 직접 써도 DB 가 막는다', () => {
      /** 거부된 문장이 어느 제약에 걸렸는지 — 오류 사슬 어디에든 그 이름이 있으면 된다. */
      async function violatedConstraint(run: Promise<unknown>): Promise<string> {
        try {
          await run;
        } catch (err) {
          const pg = findPostgresError(err);
          return String(pg?.['constraint_name'] ?? pg?.['message'] ?? err);
        }
        return '(거부되지 않았다)';
      }

      async function seedChain() {
        const top = await seedGroup(member, TEAM_A, '이정운');
        const second = await seedGroup(member, TEAM_A, '2026', top);
        const third = await seedGroup(member, TEAM_A, '상반기', second);
        return { top, second, third };
      }

      it('4단계 — 부모의 깊이를 바르게 적어도, 속여 적어도 거부된다', async () => {
        const { third } = await seedChain();

        expect(
          await violatedConstraint(
            insertGroupDirectly({ teamId: TEAM_A, name: '1분기', parentGroupId: third, parentDepth: 3 }),
          ),
        ).toBe('survey_groups_parent_depth_check');
        // 3단계 그룹을 「깊이 2」라고 속이면 가리킬 (그룹, 깊이) 짝이 없다.
        expect(
          await violatedConstraint(
            insertGroupDirectly({ teamId: TEAM_A, name: '1분기', parentGroupId: third, parentDepth: 2 }),
          ),
        ).toBe('survey_groups_parent_fk');
        // 깊이 칸을 비워 검사를 건너뛰려 해도 막힌다.
        expect(
          await violatedConstraint(
            insertGroupDirectly({ teamId: TEAM_A, name: '1분기', parentGroupId: third }),
          ),
        ).toBe('survey_groups_parent_pair_check');
      });

      it('다른 팀의 그룹을 부모로 둘 수 없다', async () => {
        const theirs = await seedGroup(outsider, TEAM_B, '남의 그룹');

        expect(
          await violatedConstraint(
            insertGroupDirectly({ teamId: TEAM_A, name: '하위', parentGroupId: theirs, parentDepth: 1 }),
          ),
        ).toBe('survey_groups_parent_fk');
      });

      it('자기 자신을 부모로 둘 수 없다', async () => {
        const { top } = await seedChain();

        expect(
          await violatedConstraint(
            db
              .update(surveyGroupsTable)
              .set({ parentGroupId: top, parentDepth: 1 })
              .where(eq(surveyGroupsTable.id, top)),
          ),
        ).toBe('survey_groups_not_own_parent_check');
      });

      it('자기 하위 그룹 밑으로 들어가는 순환도 깊이 제약이 막는다', async () => {
        const { top, second, third } = await seedChain();

        // 이정운 → 2026 밑으로: 2026 의 깊이가 4 가 되어야 해서 거부된다.
        expect(
          await violatedConstraint(
            db
              .update(surveyGroupsTable)
              .set({ parentGroupId: second, parentDepth: 2 })
              .where(eq(surveyGroupsTable.id, top)),
          ),
        ).toBe('survey_groups_parent_depth_check');
        expect(await groupRow(top)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect(await groupRow(second)).toMatchObject({ parentGroupId: top, depth: 2 });
        expect(await groupRow(third)).toMatchObject({ parentGroupId: second, depth: 3 });
      });

      it('부모가 옮겨지면 하위 그룹의 깊이가 따라오고, 넘치면 통째로 거부된다', async () => {
        const { top, second, third } = await seedChain();

        // 2026 을 최상위로 — 상반기는 2026 밑에 남은 채 깊이 2 가 된다.
        await db
          .update(surveyGroupsTable)
          .set({ parentGroupId: null, parentDepth: null })
          .where(eq(surveyGroupsTable.id, second));
        expect(await groupRow(second)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect(await groupRow(third)).toMatchObject({ parentGroupId: second, depth: 2 });

        // 다시 이정운 밑으로 — 상반기가 깊이 3 으로 돌아온다.
        await db
          .update(surveyGroupsTable)
          .set({ parentGroupId: top, parentDepth: 1 })
          .where(eq(surveyGroupsTable.id, second));
        expect(await groupRow(third)).toMatchObject({ parentGroupId: second, depth: 3 });

        // 이정운(아래로 두 단)을 다른 최상위 밑으로 — 상반기가 4단계가 되므로 아무것도 바뀌지 않는다.
        const other = await seedGroup(member, TEAM_A, '김서연');
        expect(
          await violatedConstraint(
            db
              .update(surveyGroupsTable)
              .set({ parentGroupId: other, parentDepth: 1 })
              .where(eq(surveyGroupsTable.id, top)),
          ),
        ).toBe('survey_groups_parent_depth_check');
        expect(await groupRow(top)).toMatchObject({ parentGroupId: null, depth: 1 });
        expect(await groupRow(third)).toMatchObject({ parentGroupId: second, depth: 3 });
      });

      it('하위 그룹이 있는 그룹은 지워지지 않는다', async () => {
        const { top, second } = await seedChain();

        expect(
          await violatedConstraint(
            db.delete(surveyGroupsTable).where(eq(surveyGroupsTable.id, top)),
          ),
        ).toBe('survey_groups_parent_fk');
        expect(await groupRow(second)).toMatchObject({ parentGroupId: top });
      });

      it('같은 부모 안의 같은 이름은 유일 인덱스가 막는다', async () => {
        const { top } = await seedChain();

        expect(
          await violatedConstraint(
            insertGroupDirectly({ teamId: TEAM_A, name: '2026', parentGroupId: top, parentDepth: 1 }),
          ),
        ).toBe('survey_groups_parent_name_uq');
        expect(
          await violatedConstraint(insertGroupDirectly({ teamId: TEAM_A, name: '이정운' })),
        ).toBe('survey_groups_root_name_uq');
      });
    });

    it('동시에 한 단계씩 늘려도 4단계는 생기지 않는다', async () => {
      const top = await seedGroup(member, TEAM_A, '이정운');
      const second = await seedGroup(member, TEAM_A, '2026', top);
      const third = await seedGroup(member, TEAM_A, '상반기', second);

      const results = await Promise.allSettled(
        Array.from({ length: 6 }, (_, index) =>
          member.surveyGroups.create({
            teamId: TEAM_A,
            name: `동시-${index}`,
            parentGroupId: index % 2 === 0 ? second : third,
          }),
        ),
      );
      for (const result of results) {
        if (result.status === 'fulfilled') createdGroupIds.push(result.value.id);
      }

      // 2026 밑(3단계)은 전부 되고 상반기 밑(4단계)은 전부 거부된다 — 오류 화면(500)은 없다.
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CONFLICT' });
      }
      const rows = await db
        .select({ depth: surveyGroupsTable.depth })
        .from(surveyGroupsTable)
        .where(eq(surveyGroupsTable.teamId, TEAM_A));
      expect(Math.max(...rows.map((r) => r.depth))).toBe(3);
    });
  });
});
