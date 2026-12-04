import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamShares,
  mailBillingPeriods,
  mailBillingSettlementTeams,
  mailBillingSettlements,
  mailCampaigns,
  mailRecipients,
  surveys,
} from '@/db/schema';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import { confirmSettlement } from '@/server/mail/services/billing-settlements';
import type { CycleSummary } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';
import {
  deleteBillingTestTeams,
  insertBillingTestTeams,
  setSurveyTeam,
  surveyTeamColumns,
} from '../helpers/billing-realdb-teams';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 정산 지문이 무엇을 보고 무엇을 안 보는가 (Codex 리뷰 2026-12-02).
 *
 * - 본다: 설문별 귀속 — 팀별 숫자가 그대로여도 통수가 같은 두 설문의 팀이 맞바뀌면 굳을 명세가 다르다.
 * - 안 본다: 몫·발송·부담이 모두 0 인 팀 — 팀 관리에서 빈 팀이 생겨도 확정이 막히지 않고, 스냅샷이 그 팀을 붙잡지 않는다.
 *
 * 아무도 안 쓰는 2039년 주기에서 본다. 요금제 2039-02-07(매달 7일) → 주기 02-07~03-07.
 */
run('메일 비용 팀별 정산 — 정산 지문 (mail team billing fingerprint)', () => {
  serializeBillingRealdbFiles();

  const C1 = new Date('2039-02-07T00:00:00Z');
  const AFTER = new Date('2039-04-01T00:00:00Z');
  const admin = { id: randomUUID(), email: 'billing-fingerprint@example.com' };

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  const teamOne = randomUUID();
  const teamThree = randomUUID();
  const emptyTeam = randomUUID();
  let periodId = '';
  let runNumber = 0;

  beforeAll(async () => {
    await insertBillingTestTeams([
      { id: teamOne, name: `지문1팀-${teamOne.slice(0, 6)}` },
      { id: teamThree, name: `지문3팀-${teamThree.slice(0, 6)}` },
    ]);
    await db.insert(surveys).values([
      { id: surveyA, title: '지문 A 설문', ...surveyTeamColumns(teamOne) },
      { id: surveyB, title: '지문 B 설문', ...surveyTeamColumns(teamThree) },
    ]);
    const [period] = await db
      .insert(mailBillingPeriods)
      .values({
        startDate: '2039-02-07',
        billingDayOfMonth: 7,
        planLabel: '지문 P1',
        monthlyFeeKrw: 28_000,
        includedEmails: 4,
        overagePer1kKrw: 1_300,
      })
      .returning({ id: mailBillingPeriods.id });
    periodId = period!.id;
    await db.insert(billingTeamShares).values([
      { periodId, teamId: teamOne, shareEmails: 2 },
      { periodId, teamId: teamThree, shareEmails: 2 },
    ]);
    // 두 설문이 같은 통수(3통)를 보냈다 — 팀을 맞바꿔도 팀별 숫자는 같다.
    await seedSends(surveyA, 3, new Date('2039-02-10T00:00:00Z'));
    await seedSends(surveyB, 3, new Date('2039-02-11T00:00:00Z'));
  });

  afterAll(async () => {
    await db.delete(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB]));
    await db.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, periodId));
    await deleteBillingTestTeams([teamOne, teamThree, emptyTeam]);
  });

  async function seedSends(surveyId: string, count: number, at: Date): Promise<void> {
    const id = randomUUID();
    runNumber += 1;
    await db.insert(mailCampaigns).values({
      id,
      surveyId,
      runNumber,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
      startedAt: at,
    });
    await db
      .insert(mailRecipients)
      .values(Array.from({ length: count }, () => ({ campaignId: id, status: 'delivered' as const, sentAt: at })));
  }

  async function cycleAt(start: Date): Promise<CycleSummary> {
    const { cycles } = await computeCycleBreakdown({ now: AFTER });
    const cycle = cycles.find((c) => c.startedAt.getTime() === start.getTime());
    if (!cycle) throw new Error(`주기 ${start.toISOString()} 가 없다`);
    return cycle;
  }

  const myTeams = (cycle: CycleSummary) =>
    cycle.teams.filter((t) => t.teamId === teamOne || t.teamId === teamThree).map((t) => [t.teamId, t.sent, t.costKrw]);

  it('통수가 같은 두 설문의 팀이 맞바뀌면 팀별 숫자는 같아도 화면이 본 지문으로는 확정되지 않는다', async () => {
    const seen = await cycleAt(C1);
    await setSurveyTeam(surveyA, teamThree);
    await setSurveyTeam(surveyB, teamOne);
    try {
      const now = await cycleAt(C1);
      expect(myTeams(now)).toEqual(myTeams(seen));
      expect(now.settlementFingerprint).not.toBe(seen.settlementFingerprint);
      await expect(
        confirmSettlement({ cycleKey: now.cycleKey, expectedFingerprint: seen.settlementFingerprint }, admin, {
          now: AFTER,
        }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    } finally {
      await setSurveyTeam(surveyA, teamOne);
      await setSurveyTeam(surveyB, teamThree);
    }
  });

  it('화면을 연 뒤 빈 팀이 생겨도 지문이 같아 확정되고, 확정 스냅샷은 그 빈 팀을 붙잡지 않는다', async () => {
    const seen = await cycleAt(C1);
    await insertBillingTestTeams([{ id: emptyTeam, name: `지문 빈 팀-${emptyTeam.slice(0, 6)}` }]);

    const now = await cycleAt(C1);
    expect(now.teams.some((t) => t.teamId === emptyTeam)).toBe(true);
    expect(now.settlementFingerprint).toBe(seen.settlementFingerprint);

    const { settlementId } = await confirmSettlement(
      { cycleKey: seen.cycleKey, expectedFingerprint: seen.settlementFingerprint },
      admin,
      { now: AFTER },
    );
    const snapTeams = await db
      .select({ teamId: mailBillingSettlementTeams.teamId })
      .from(mailBillingSettlementTeams)
      .where(eq(mailBillingSettlementTeams.settlementId, settlementId));
    expect(snapTeams.map((t) => t.teamId)).not.toContain(emptyTeam);
    expect(snapTeams.map((t) => t.teamId)).toEqual(expect.arrayContaining([teamOne, teamThree]));
  });
});
