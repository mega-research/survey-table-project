import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamShares,
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailBillingSettlements,
  mailCampaigns,
  mailRecipients,
  surveys,
} from '@/db/schema';
import { createBillingPeriod, deleteLatestBillingPeriod } from '@/server/mail/services/billing';
import { computeCycleBreakdown, computeCycleSummary } from '@/server/mail/services/billing-cycle-summary';
import { confirmSettlement } from '@/server/mail/services/billing-settlements';
import type { CycleSummary } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 정산 확정을 지키는 장치 (Codex 리뷰 2026-11-27, 티켓 07) — 화면이 본 팀별 숫자와 굳는 숫자가 같은가,
 * 요금제 등록·삭제가 확정한 주기의 경계를 바꾸지 못하는가. 아무도 안 쓰는 2037년 주기에서 본다.
 *
 * 요금제: P1 2037-03-05(매달 5일) · P2 2037-04-15(매달 15일) → 주기 03-05~04-05 · 04-05~04-15 · 04-15~05-15 …
 */
run('메일 비용 팀별 정산 — 확정을 지키는 장치 (mail team billing guards)', () => {
  serializeBillingRealdbFiles();

  const C1 = new Date('2037-03-05T00:00:00Z');
  const C2 = new Date('2037-04-05T00:00:00Z'); // P2 시작(04-15)에서 끝나는 짧은 주기
  const AFTER = new Date('2037-06-01T00:00:00Z');
  const admin = { id: randomUUID(), email: 'billing-guard@example.com' };

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  const teamOne = randomUUID();
  const teamThree = randomUUID();
  const periodIds: string[] = [];
  let p1 = '';
  let p2 = '';
  let runNumber = 0;

  beforeAll(async () => {
    await db.insert(surveys).values([
      { id: surveyA, title: '지킴 A 설문' },
      { id: surveyB, title: '지킴 B 설문' },
    ]);
    const periods = await db
      .insert(mailBillingPeriods)
      .values([
        { startDate: '2037-03-05', billingDayOfMonth: 5, planLabel: '지킴 P1', monthlyFeeKrw: 28_000, includedEmails: 4, overagePer1kKrw: 1_300 },
        { startDate: '2037-04-15', billingDayOfMonth: 15, planLabel: '지킴 P2', monthlyFeeKrw: 28_000, includedEmails: 4, overagePer1kKrw: 1_300 },
      ])
      .returning({ id: mailBillingPeriods.id, startDate: mailBillingPeriods.startDate });
    p1 = periods.find((p) => p.startDate === '2037-03-05')!.id;
    p2 = periods.find((p) => p.startDate === '2037-04-15')!.id;
    periodIds.push(p1, p2);
    await db.insert(billingTeams).values([
      { id: teamOne, name: `지킴1팀-${teamOne.slice(0, 6)}`, sortOrder: 0 },
      { id: teamThree, name: `지킴3팀-${teamThree.slice(0, 6)}`, sortOrder: 1 },
    ]);
    await db.insert(billingTeamSurveys).values([
      { surveyId: surveyA, teamId: teamOne },
      { surveyId: surveyB, teamId: teamThree },
    ]);
    await db.insert(billingTeamShares).values([
      { periodId: p1, teamId: teamOne, shareEmails: 2 },
      { periodId: p1, teamId: teamThree, shareEmails: 2 },
    ]);
    // C1: A 5통 · B 1통 → 총 6, 1팀만 몫을 넘김. C2: A 1통.
    await seedSends(surveyA, 5, new Date('2037-03-10T00:00:00Z'));
    await seedSends(surveyB, 1, new Date('2037-03-11T00:00:00Z'));
    await seedSends(surveyA, 1, new Date('2037-04-08T00:00:00Z'));
  });

  afterAll(async () => {
    await db.delete(mailBillingSettlements).where(inArray(mailBillingSettlements.cycleStart, [C1, C2]));
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB]));
    await db.delete(mailBillingPeriods).where(inArray(mailBillingPeriods.id, periodIds));
    await db.delete(billingTeams).where(inArray(billingTeams.id, [teamOne, teamThree]));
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

  const confirm = (cycle: CycleSummary, fingerprint = cycle.settlementFingerprint) =>
    confirmSettlement({ cycleKey: cycle.cycleKey, expectedFingerprint: fingerprint }, admin, { now: AFTER });

  it('총 통수가 같아도 설문이 다른 팀으로 옮겨 팀별 숫자가 바뀌었으면 화면이 본 지문으로는 확정되지 않는다', async () => {
    const seen = await cycleAt(C1);
    expect(seen.totalBillable).toBe(6);

    // 다른 관리자가 그사이 A 설문을 3팀으로 옮겼다 — 총 통수는 그대로, 몫을 넘긴 팀이 바뀐다.
    await db.update(billingTeamSurveys).set({ teamId: teamThree }).where(eq(billingTeamSurveys.surveyId, surveyA));
    try {
      const now = await cycleAt(C1);
      expect(now.totalBillable).toBe(seen.totalBillable);
      expect(now.settlementFingerprint).not.toBe(seen.settlementFingerprint);
      await expect(confirm(now, seen.settlementFingerprint)).rejects.toMatchObject({ code: 'CONFLICT' });
      const rows = await db.select().from(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
      expect(rows).toHaveLength(0);
    } finally {
      await db.update(billingTeamSurveys).set({ teamId: teamOne }).where(eq(billingTeamSurveys.surveyId, surveyA));
    }

    // 지문이 같으면 확정된다.
    await expect(confirm(await cycleAt(C1))).resolves.toBeDefined();

    // 확정한 주기 하나를 구하면 굳힌 숫자다 — 목록의 그 주기와 같고, 그 뒤 팀을 옮겨도 그대로다.
    const settled = await computeCycleSummary(C1.toISOString(), { now: AFTER });
    expect(settled?.settlement).not.toBeNull();
    expect(settled).toEqual(await cycleAt(C1));
    await db.update(billingTeamSurveys).set({ teamId: teamThree }).where(eq(billingTeamSurveys.surveyId, surveyA));
    try {
      expect((await computeCycleSummary(C1.toISOString(), { now: AFTER }))?.teams).toEqual(settled?.teams);
    } finally {
      await db.update(billingTeamSurveys).set({ teamId: teamOne }).where(eq(billingTeamSurveys.surveyId, surveyA));
    }
  });

  it('확정한 주기의 끝을 만든 요금제 행은 지울 수 없다 — 지우면 그 주기가 늘어나 뒤 발송이 스냅샷에 가려진다', async () => {
    const short = await cycleAt(C2);
    expect(short.endsAt.toISOString()).toBe('2037-04-15T00:00:00.000Z');
    await confirm(short);

    await expect(deleteLatestBillingPeriod(p2)).rejects.toMatchObject({ code: 'CONFLICT' });
    const left = await db.select({ id: mailBillingPeriods.id }).from(mailBillingPeriods).where(eq(mailBillingPeriods.id, p2));
    expect(left).toHaveLength(1);
  });

  it('확정한 주기 안에서 시작하는 요금제는 등록할 수 없고, 확정 끝 이후는 된다', async () => {
    const base = { planLabel: '지킴 소급', monthlyFeeKrw: 28_000, includedEmails: 4, overagePer1kKrw: 1_300 };
    // C2(04-05~04-15) 를 확정해 두었다 — 그 안(04-10)이나 앞 확정 주기 안(03-20)에 새 기간을 넣으면 확정 주기가 쪼개진다.
    await expect(createBillingPeriod({ ...base, startDate: '2037-04-10' }, admin.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(createBillingPeriod({ ...base, startDate: '2037-03-20' }, admin.id)).rejects.toMatchObject({ code: 'CONFLICT' });

    const later = await createBillingPeriod({ ...base, startDate: '2037-05-01' }, admin.id);
    periodIds.push(later.id);
    expect(later.startDate).toBe('2037-05-01');
  });
});
