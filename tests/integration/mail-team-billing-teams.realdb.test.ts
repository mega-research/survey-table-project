import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailCampaigns,
  mailRecipients,
  surveys,
} from '@/db/schema';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import {
  assignSurveysToTeam,
  createBillingTeam,
  getTeamManageOverview,
  renameBillingTeam,
  reorderBillingTeams,
  setBillingTeamArchived,
} from '@/server/mail/services/billing-teams';
import type { CycleSummary } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 「팀 관리」 창의 쓰기 (PRD §5) — 팀 이름 겹침 · 보관 팀 지정 · 지정 멱등 · 미배정으로 되돌리기.
 *
 * 정산은 전역 집계라 다른 데이터와 섞이지 않게 아무도 쓰지 않는 먼 주기(2032년, 결제일 7일)에 요금제 행을
 * 넣고 그 주기만 본다. 팀은 전역이라 이름에 무작위 꼬리를 붙이고 끝나면 지운다.
 */
run('메일 비용 팀 관리 — 팀·설문 지정 (mail team billing teams)', () => {
  serializeBillingRealdbFiles();

  const tag = randomUUID().slice(0, 8);
  const ADMIN = randomUUID();
  const PERIOD_START = '2032-02-07';
  const CYCLE = new Date('2032-02-07T00:00:00Z');
  const SENT_AT = new Date('2032-02-10T03:00:00Z');

  const surveySent = randomUUID();
  const surveyOther = randomUUID();
  const surveyDeleted = randomUUID();
  let periodId = '';
  const teamIds: string[] = [];

  beforeAll(async () => {
    await db.insert(surveys).values([
      { id: surveySent, title: `팀 지정 시험 설문 ${tag}` },
      { id: surveyOther, title: `팀 지정 시험 다른 설문 ${tag}` },
      { id: surveyDeleted, title: `팀 지정 시험 지운 설문 ${tag}`, deletedAt: new Date() },
    ]);
    const [period] = await db
      .insert(mailBillingPeriods)
      .values({
        startDate: PERIOD_START,
        billingDayOfMonth: 7,
        planLabel: '시험 요금제',
        monthlyFeeKrw: 28_000,
        includedEmails: 2,
        overagePer1kKrw: 1_300,
      })
      .returning({ id: mailBillingPeriods.id });
    periodId = period!.id;

    const campaignId = randomUUID();
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId: surveySent,
      runNumber: 1,
      kind: 'bulk',
      isTest: false,
      title: '1차 안내',
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
      startedAt: SENT_AT,
    });
    await db.insert(mailRecipients).values(
      [0, 1, 2].map(() => ({ campaignId, status: 'delivered' as const, sentAt: SENT_AT })),
    );
  });

  afterAll(async () => {
    await db.delete(surveys).where(inArray(surveys.id, [surveySent, surveyOther, surveyDeleted]));
    await db.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, periodId));
    if (teamIds.length > 0) {
      await db.delete(billingTeamSurveys).where(inArray(billingTeamSurveys.teamId, teamIds));
      await db.delete(billingTeams).where(inArray(billingTeams.id, teamIds));
    }
  });

  async function newTeam(label: string): Promise<string> {
    const { id } = await createBillingTeam({ name: `${label}-${tag}` }, ADMIN);
    teamIds.push(id);
    return id;
  }

  async function teamOf(surveyId: string): Promise<string | null> {
    const [row] = await db
      .select({ teamId: billingTeamSurveys.teamId })
      .from(billingTeamSurveys)
      .where(eq(billingTeamSurveys.surveyId, surveyId));
    return row?.teamId ?? null;
  }

  async function cycle(): Promise<CycleSummary> {
    const { cycles } = await computeCycleBreakdown();
    const found = cycles.find((c) => c.startedAt.getTime() === CYCLE.getTime());
    if (!found) throw new Error('2032 주기가 없다');
    return found;
  }

  it('같은 이름으로 두 번 만들면 두 번째는 CONFLICT 다 — 이름 바꾸기로 겹쳐도 같다', async () => {
    const first = await newTeam('겹침팀');
    await expect(createBillingTeam({ name: `겹침팀-${tag}` }, ADMIN)).rejects.toMatchObject({ code: 'CONFLICT' });

    const second = await newTeam('다른팀');
    await expect(renameBillingTeam({ id: second, name: `겹침팀-${tag}` })).rejects.toMatchObject({ code: 'CONFLICT' });

    const rows = await db.select({ id: billingTeams.id }).from(billingTeams).where(eq(billingTeams.name, `겹침팀-${tag}`));
    expect(rows.map((r) => r.id)).toEqual([first]);
  });

  it('보관된 팀과도 이름이 겹칠 수 없다', async () => {
    const archived = await newTeam('보관이름팀');
    await setBillingTeamArchived({ id: archived, archived: true });
    await expect(createBillingTeam({ name: `보관이름팀-${tag}` }, ADMIN)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('새 팀은 맨 뒤에 놓이고, 순서 바꾸기는 모든 팀 목록을 받아야 한다', async () => {
    const before = await getTeamManageOverview();
    const last = await newTeam('순서팀');
    const after = await getTeamManageOverview();
    expect(after.teams.at(-1)?.id).toBe(last);

    // 그사이 팀이 생긴 옛 목록 → 거부
    await expect(reorderBillingTeams({ ids: before.teams.map((t) => t.id) })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    const reversed = after.teams.map((t) => t.id).reverse();
    await reorderBillingTeams({ ids: reversed });
    const reordered = await getTeamManageOverview();
    expect(reordered.teams.map((t) => t.id)).toEqual(reversed);
  });

  it('같은 설문 묶음을 반대 순서로 고른 일괄 지정이 동시에 와도 둘 다 끝난다(교착 없음)', async () => {
    const left = await newTeam('순서왼팀');
    const right = await newTeam('순서오른팀');
    // 둘 다 이미 붙어 있어야 서로의 연결 행을 잡고 기다리는 모양이 된다.
    await assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: left }, ADMIN);
    for (let round = 0; round < 10; round += 1) {
      const results = await Promise.allSettled([
        assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: round % 2 ? left : right }, ADMIN),
        assignSurveysToTeam({ surveyIds: [surveyOther, surveySent], teamId: round % 2 ? right : left }, ADMIN),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      // 두 설문은 어느 한 요청의 팀으로 함께 간다(섞이지 않는다).
      const rows = await db
        .select({ teamId: billingTeamSurveys.teamId })
        .from(billingTeamSurveys)
        .where(inArray(billingTeamSurveys.surveyId, [surveySent, surveyOther]));
      expect(new Set(rows.map((r) => r.teamId)).size).toBe(1);
    }
    await assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: null }, ADMIN);
  });

  it('같은 지정을 두 번 보내도 결과가 같다', async () => {
    const team = await newTeam('멱등팀');
    await assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: team }, ADMIN);
    const [firstRow] = await db.select().from(billingTeamSurveys).where(eq(billingTeamSurveys.surveyId, surveySent));
    await assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: team }, ADMIN);
    const [secondRow] = await db.select().from(billingTeamSurveys).where(eq(billingTeamSurveys.surveyId, surveySent));

    expect(await teamOf(surveySent)).toBe(team);
    expect(await teamOf(surveyOther)).toBe(team);
    // 같은 팀으로 다시 보내면 지정 시각도 그대로다
    expect(secondRow!.assignedAt.getTime()).toBe(firstRow!.assignedAt.getTime());

    // 미배정으로 되돌리기도 두 번 보내도 같다
    await assignSurveysToTeam({ surveyIds: [surveyOther], teamId: null }, ADMIN);
    await assignSurveysToTeam({ surveyIds: [surveyOther], teamId: null }, ADMIN);
    expect(await teamOf(surveyOther)).toBeNull();
  });

  it('보관된 팀에는 새로 지정할 수 없고, 이미 붙은 설문은 그대로 남는다', async () => {
    const team = await newTeam('보관팀');
    await assignSurveysToTeam({ surveyIds: [surveySent], teamId: team }, ADMIN);
    await setBillingTeamArchived({ id: team, archived: true });

    expect(await teamOf(surveySent)).toBe(team);
    await expect(assignSurveysToTeam({ surveyIds: [surveyOther], teamId: team }, ADMIN)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    // 붙은 설문과 새 설문을 섞어 보내도 통째로 거부 — 새 설문은 붙지 않는다
    await expect(
      assignSurveysToTeam({ surveyIds: [surveySent, surveyOther], teamId: team }, ADMIN),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await teamOf(surveyOther)).toBeNull();
    expect(await teamOf(surveySent)).toBe(team);

    // 되살리면 다시 붙일 수 있다
    await setBillingTeamArchived({ id: team, archived: false });
    await assignSurveysToTeam({ surveyIds: [surveyOther], teamId: team }, ADMIN);
    expect(await teamOf(surveyOther)).toBe(team);
    await assignSurveysToTeam({ surveyIds: [surveyOther], teamId: null }, ADMIN);
  });

  it('지운 설문·없는 설문이 섞이면 아무것도 붙지 않는다', async () => {
    const team = await newTeam('없는설문팀');
    await expect(
      assignSurveysToTeam({ surveyIds: [surveyOther, surveyDeleted], teamId: team }, ADMIN),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      assignSurveysToTeam({ surveyIds: [surveyOther, randomUUID()], teamId: team }, ADMIN),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await teamOf(surveyOther)).toBeNull();
  });

  it('팀에 붙이면 정산 표에 그 팀 줄이 생기고, 미배정으로 되돌리면 다시 미배정으로 센다', async () => {
    const team = await newTeam('정산팀');
    await assignSurveysToTeam({ surveyIds: [surveySent], teamId: team }, ADMIN);

    const assigned = await cycle();
    expect(assigned.teams.find((t) => t.teamId === team)?.sent).toBe(3);
    expect(assigned.unassigned.surveys.some((s) => s.surveyId === surveySent)).toBe(false);
    expect(assigned.campaigns.find((c) => c.surveyId === surveySent)?.teamName).toBe(`정산팀-${tag}`);

    await assignSurveysToTeam({ surveyIds: [surveySent], teamId: null }, ADMIN);
    const unassigned = await cycle();
    expect(unassigned.teams.find((t) => t.teamId === team)?.sent ?? 0).toBe(0);
    expect(unassigned.unassigned.surveys.find((s) => s.surveyId === surveySent)?.count).toBe(3);
    expect(unassigned.unassigned.sent).toBeGreaterThanOrEqual(3);
  });

  it('창 데이터는 지운 설문을 빼고 지정 팀·최근 발송 시각을 싣는다', async () => {
    const team = await newTeam('개요팀');
    await assignSurveysToTeam({ surveyIds: [surveyOther], teamId: team }, ADMIN);
    const overview = await getTeamManageOverview();

    const ids = overview.surveys.map((s) => s.surveyId);
    expect(ids).not.toContain(surveyDeleted);
    const sent = overview.surveys.find((s) => s.surveyId === surveySent)!;
    const other = overview.surveys.find((s) => s.surveyId === surveyOther)!;
    expect(sent.lastSentAt?.getTime()).toBe(SENT_AT.getTime());
    expect(sent.teamId).toBeNull();
    expect(other.teamId).toBe(team);
    expect(other.lastSentAt).toBeNull();
    expect(overview.teams.find((t) => t.id === team)?.surveyCount).toBe(1);
    // 보낸 설문이 보낸 적 없는 설문보다 앞이다(최근 발송 순)
    expect(ids.indexOf(surveySent)).toBeLessThan(ids.indexOf(surveyOther));
  });
});
