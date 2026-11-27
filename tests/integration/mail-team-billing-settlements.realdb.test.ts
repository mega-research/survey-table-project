import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamShares,
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailBillingSettlementSurveys,
  mailBillingSettlementTeams,
  mailBillingSettlements,
  mailCampaigns,
  mailRecipients,
  surveys,
} from '@/db/schema';
import { deleteLatestBillingPeriod } from '@/server/mail/services/billing';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import { cancelSettlement, confirmSettlement } from '@/server/mail/services/billing-settlements';
import type { CycleSummary } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 정산 확정과 취소 (PRD §5, 결정 B~E) — 서비스를 실DB 에 직접 부른다.
 *
 * 정산은 전역 집계라 아무도 쓰지 않는 먼 주기(2034년)에 요금제 행을 넣고 그 주기들만 본다.
 * 요금제 P1(2034-03-05, 몫 저장) → 주기 C1 3/5~4/5 · C2 4/5~5/5. 요금제 P2(2034-08-05, 처음엔 몫 없음) → C3 8/5~9/5.
 * 결제일 5일이라 경계는 UTC 0시(한국 09:00).
 */
run('메일 비용 팀별 정산 — 확정과 취소 (mail team billing settlements)', () => {
  serializeBillingRealdbFiles();

  const C1 = new Date('2034-03-05T00:00:00Z');
  const C2 = new Date('2034-04-05T00:00:00Z');
  const C3 = new Date('2034-08-05T00:00:00Z');
  const AFTER_ALL = new Date('2034-10-01T00:00:00Z');
  const admin = { id: randomUUID(), email: 'billing-admin@example.com' };

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  const teamOne = randomUUID();
  const teamThree = randomUUID();
  let p1 = '';
  let p2 = '';
  let runNumber = 0;

  beforeAll(async () => {
    await db.insert(surveys).values([
      { id: surveyA, title: '확정 A 설문' },
      { id: surveyB, title: '확정 B 설문' },
    ]);
    const periods = await db
      .insert(mailBillingPeriods)
      .values([
        { startDate: '2034-03-05', billingDayOfMonth: 5, planLabel: '시험 P1', monthlyFeeKrw: 28_000, includedEmails: 4, overagePer1kKrw: 1_300 },
        { startDate: '2034-08-05', billingDayOfMonth: 5, planLabel: '시험 P2', monthlyFeeKrw: 30_000, includedEmails: 4, overagePer1kKrw: 1_500 },
      ])
      .returning({ id: mailBillingPeriods.id, startDate: mailBillingPeriods.startDate });
    p1 = periods.find((p) => p.startDate === '2034-03-05')!.id;
    p2 = periods.find((p) => p.startDate === '2034-08-05')!.id;
    await db.insert(billingTeams).values([
      { id: teamOne, name: `확정시험1팀-${teamOne.slice(0, 6)}`, sortOrder: 0 },
      { id: teamThree, name: `확정시험3팀-${teamThree.slice(0, 6)}`, sortOrder: 1 },
    ]);
    await db.insert(billingTeamSurveys).values([
      { surveyId: surveyA, teamId: teamOne },
      { surveyId: surveyB, teamId: teamThree },
    ]);
    await db.insert(billingTeamShares).values([
      { periodId: p1, teamId: teamOne, shareEmails: 2 },
      { periodId: p1, teamId: teamThree, shareEmails: 2 },
    ]);

    // C1: A 5통(단체 4 + 단건 1) · B 1통 → 총 6, 초과 2 → 1묶음.  C2: A 1통.  C3: B 1통.
    const a1 = await seedCampaign(surveyA, new Date('2034-03-10T00:00:00Z'));
    await seedRecipients(a1, 4, new Date('2034-03-10T01:00:00Z'));
    const aSingle = await seedCampaign(surveyA, new Date('2034-03-11T00:00:00Z'), 'single');
    await seedRecipients(aSingle, 1, new Date('2034-03-11T00:00:00Z'));
    const b1 = await seedCampaign(surveyB, new Date('2034-03-12T00:00:00Z'));
    await seedRecipients(b1, 1, new Date('2034-03-12T00:00:00Z'));
    const a2 = await seedCampaign(surveyA, new Date('2034-04-10T00:00:00Z'));
    await seedRecipients(a2, 1, new Date('2034-04-10T00:00:00Z'));
    const b3 = await seedCampaign(surveyB, new Date('2034-08-10T00:00:00Z'));
    await seedRecipients(b3, 1, new Date('2034-08-10T00:00:00Z'));
  });

  afterAll(async () => {
    // 확정 줄이 팀을 RESTRICT 로 잡으므로 확정부터 지운다.
    const cycleStarts = [C1, C2, C3];
    await db.delete(mailBillingSettlements).where(inArray(mailBillingSettlements.cycleStart, cycleStarts));
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB]));
    await db.delete(mailBillingPeriods).where(inArray(mailBillingPeriods.id, [p1, p2].filter(Boolean)));
    await db.delete(billingTeams).where(inArray(billingTeams.id, [teamOne, teamThree]));
  });

  async function seedCampaign(surveyId: string, startedAt: Date, kind: 'bulk' | 'single' = 'bulk'): Promise<string> {
    const id = randomUUID();
    runNumber += 1;
    await db.insert(mailCampaigns).values({
      id,
      surveyId,
      runNumber: kind === 'single' ? 1_000_000 + runNumber : runNumber,
      kind,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
      startedAt,
    });
    return id;
  }

  async function seedRecipients(campaignId: string, count: number, sentAt: Date): Promise<void> {
    await db
      .insert(mailRecipients)
      .values(Array.from({ length: count }, () => ({ campaignId, status: 'delivered' as const, sentAt })));
  }

  async function cycleAt(start: Date, now: Date = AFTER_ALL): Promise<CycleSummary> {
    const { cycles } = await computeCycleBreakdown({ now });
    const cycle = cycles.find((c) => c.startedAt.getTime() === start.getTime());
    if (!cycle) throw new Error(`주기 ${start.toISOString()} 가 없다`);
    return cycle;
  }

  async function confirmAt(start: Date, now: Date = AFTER_ALL) {
    const cycle = await cycleAt(start, now);
    return confirmSettlement({ cycleKey: cycle.cycleKey, expectedFingerprint: cycle.settlementFingerprint }, admin, { now });
  }

  it('진행 중 주기는 확정할 수 없다(BAD_REQUEST) — 화면도 확정 버튼을 내지 않는다', async () => {
    const during = new Date('2034-03-20T00:00:00Z');
    const cycle = await cycleAt(C1, during);
    expect(cycle.isCurrent).toBe(true);
    expect(cycle.canConfirm).toBe(false);
    await expect(confirmAt(C1, during)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('몫을 저장하지 않은 요금제 기간의 주기는 확정할 수 없다(결정 B)', async () => {
    const cycle = await cycleAt(C3);
    expect(cycle.shareStatus).toBe('provisional-equal');
    expect(cycle.canConfirm).toBe(false);
    await expect(confirmAt(C3)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('화면이 보던 정산 지문과 다시 계산한 값이 다르면 CONFLICT(결정 C) — 아무것도 남지 않는다', async () => {
    const cycle = await cycleAt(C1);
    expect(cycle.totalBillable).toBe(6);
    await expect(
      confirmSettlement({ cycleKey: cycle.cycleKey, expectedFingerprint: 'stale-fingerprint' }, admin, { now: AFTER_ALL }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    const rows = await db.select().from(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
    expect(rows).toHaveLength(0);
  });

  it('동시 확정 둘 중 하나만 성공하고 나머지는 CONFLICT 다', async () => {
    const cycle = await cycleAt(C1);
    expect(cycle.canConfirm).toBe(true);
    const input = { cycleKey: cycle.cycleKey, expectedFingerprint: cycle.settlementFingerprint };
    const results = await Promise.allSettled([
      confirmSettlement(input, admin, { now: AFTER_ALL }),
      confirmSettlement(input, admin, { now: AFTER_ALL }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: 'CONFLICT' });

    const rows = await db.select().from(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      totalBillable: 6,
      overageCount: 2,
      overageBundles: 1,
      overageCostKrw: 1_300,
      planLabel: '시험 P1',
      includedEmails: 4,
      overagePer1kKrw: 1_300,
      monthlyFeeKrw: 28_000,
      confirmedBy: admin.id,
      confirmedByEmail: admin.email,
      cancelledAt: null,
    });
    const teamRows = await db
      .select()
      .from(mailBillingSettlementTeams)
      .where(eq(mailBillingSettlementTeams.settlementId, rows[0]!.id));
    expect(teamRows.find((t) => t.teamId === teamOne)).toMatchObject({ sentCount: 5, overShareCount: 3, costKrw: 1_300 });
    expect(teamRows.find((t) => t.teamId === null)).toMatchObject({ teamName: '미배정', sentCount: 0 });
    const surveyRows = await db
      .select()
      .from(mailBillingSettlementSurveys)
      .where(eq(mailBillingSettlementSurveys.settlementId, rows[0]!.id));
    expect(surveyRows.find((s) => s.surveyId === surveyA)).toMatchObject({ bulkCount: 4, singleCount: 1, fallbackCount: 0 });
  });

  it('확정 뒤 설문의 팀을 바꾸고 늦은 발송이 들어오고 설문을 지워도 확정 주기 숫자는 그대로다', async () => {
    const before = await cycleAt(C1);
    expect(before.settlement).not.toBeNull();
    expect(before.canConfirm).toBe(false);

    await db.update(billingTeamSurveys).set({ teamId: teamOne }).where(eq(billingTeamSurveys.surveyId, surveyB));
    const late = await seedCampaign(surveyA, new Date('2034-03-20T00:00:00Z'));
    await seedRecipients(late, 3, new Date('2034-03-20T00:00:00Z'));
    await db.delete(surveys).where(eq(surveys.id, surveyB));

    const after = await cycleAt(C1);
    expect(after.totalBillable).toBe(6);
    expect(after.overageCostKrw).toBe(1_300);
    expect(after.teams).toEqual(before.teams);
    expect(after.unassigned).toEqual(before.unassigned);
    expect(after.campaigns).toEqual([]);
    const settledB = after.settlement!.surveys.find((s) => s.title === '확정 B 설문');
    expect(settledB).toMatchObject({ surveyId: null, bulkCount: 1, teamName: expect.stringContaining('확정시험3팀') });
  });

  it('가장 최근 확정이 아닌 주기는 취소할 수 없고, 취소를 두 번 해도 ok 다', async () => {
    await confirmAt(C2);
    const c1 = await cycleAt(C1);
    const c2 = await cycleAt(C2);
    expect(c1.settlement!.isLatestConfirmed).toBe(false);
    expect(c2.settlement!.isLatestConfirmed).toBe(true);

    await expect(cancelSettlement({ settlementId: c1.settlement!.id }, admin)).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    await cancelSettlement({ settlementId: c2.settlement!.id }, admin);
    await expect(cancelSettlement({ settlementId: c2.settlement!.id }, admin)).resolves.toBeUndefined();

    const [cancelled] = await db
      .select()
      .from(mailBillingSettlements)
      .where(eq(mailBillingSettlements.id, c2.settlement!.id));
    expect(cancelled).toMatchObject({ cancelledBy: admin.id, cancelledByEmail: admin.email });
    expect(cancelled!.cancelledAt).not.toBeNull();

    // C2 를 취소했으니 C1 이 가장 최근 확정이 된다.
    expect((await cycleAt(C1)).settlement!.isLatestConfirmed).toBe(true);
    // 취소한 주기는 다시 지금 설정으로 계산된다.
    const recomputed = await cycleAt(C2);
    expect(recomputed.settlement).toBeNull();
    expect(recomputed.canConfirm).toBe(true);
  });

  it('취소 뒤 다시 확정하면 새 줄이 생기고 옛 줄은 취소 기록과 함께 남는다', async () => {
    const oldId = (await db.select().from(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C2)))[0]!.id;
    const { settlementId } = await confirmAt(C2);
    expect(settlementId).not.toBe(oldId);
    const rows = await db.select().from(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C2));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === oldId)!.cancelledAt).not.toBeNull();
    expect(rows.find((r) => r.id === settlementId)!.cancelledAt).toBeNull();
  });

  it('정산 확정된 주기가 있는 요금제 행은 지울 수 없다(결정 E)', async () => {
    await db.insert(billingTeamShares).values([
      { periodId: p2, teamId: teamOne, shareEmails: 4 },
      { periodId: p2, teamId: teamThree, shareEmails: 0 },
    ]);
    // 설문 B 를 지워 C3 에는 발송이 없다 — 주기를 남기려 A 로 한 통.
    const a3 = await seedCampaign(surveyA, new Date('2034-08-12T00:00:00Z'));
    await seedRecipients(a3, 1, new Date('2034-08-12T00:00:00Z'));
    await confirmAt(C3);

    await expect(deleteLatestBillingPeriod(p2)).rejects.toMatchObject({ code: 'CONFLICT' });
    const still = await db.select().from(mailBillingPeriods).where(eq(mailBillingPeriods.id, p2));
    expect(still).toHaveLength(1);
  });
});
