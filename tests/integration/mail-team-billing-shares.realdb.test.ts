import { and, eq, inArray } from 'drizzle-orm';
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
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import {
  assignSurveysToTeam,
  createBillingTeam,
  getTeamManageOverview,
  saveTeamShares,
  setBillingTeamArchived,
} from '@/server/mail/services/billing-teams';
import type { CycleSummary, TeamSharePeriodRow } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 「팀 관리」 창의 몫 저장 (PRD §5 `billing.shares.save`) — 합 검사 · 통째 교체 · 멱등 · 빠진 팀 0 · 동시 저장.
 *
 * 정산은 전역 집계라 아무도 쓰지 않는 먼 주기(2033년, 결제일 3일)에 요금제 행을 넣고 그 주기만 본다.
 * 팀은 전역이라 다른 실DB 파일이 만든 활성 팀도 보인다 — 저장은 입력한 팀의 줄만 쓰므로 그 팀들에 닿지 않고,
 * 단언은 내 팀의 줄만 본다.
 */
run('메일 비용 팀 관리 — 팀 몫 (mail team billing shares)', () => {
  serializeBillingRealdbFiles();

  const tag = randomUUID().slice(0, 8);
  const ADMIN = randomUUID();
  const PERIOD_START = '2033-03-03';
  const CYCLE = new Date('2033-03-03T00:00:00Z');
  const SENT_AT = new Date('2033-03-05T03:00:00Z');
  const NOW = new Date('2033-03-10T00:00:00Z');
  const INCLUDED = 4;

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  let periodId = '';
  let teamA = '';
  let teamB = '';
  const teamIds: string[] = [];
  const settlementIds: string[] = [];

  beforeAll(async () => {
    await db.insert(surveys).values([
      { id: surveyA, title: `몫 시험 A 설문 ${tag}` },
      { id: surveyB, title: `몫 시험 B 설문 ${tag}` },
    ]);
    const [period] = await db
      .insert(mailBillingPeriods)
      .values({
        startDate: PERIOD_START,
        billingDayOfMonth: 3,
        planLabel: '시험 요금제',
        monthlyFeeKrw: 28_000,
        includedEmails: INCLUDED,
        overagePer1kKrw: 1_300,
      })
      .returning({ id: mailBillingPeriods.id });
    periodId = period!.id;

    // A 설문 2통, B 설문 4통 — 주기 전체 6통이라 포함 4통을 2통 넘는다(1묶음 1,300원).
    for (const [surveyId, count] of [
      [surveyA, 2],
      [surveyB, 4],
    ] as const) {
      const campaignId = randomUUID();
      await db.insert(mailCampaigns).values({
        id: campaignId,
        surveyId,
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
      await db
        .insert(mailRecipients)
        .values(Array.from({ length: count }, () => ({ campaignId, status: 'delivered' as const, sentAt: SENT_AT })));
    }

    teamA = await newTeam('몫A');
    teamB = await newTeam('몫B');
    await assignSurveysToTeam({ surveyIds: [surveyA], teamId: teamA }, ADMIN);
    await assignSurveysToTeam({ surveyIds: [surveyB], teamId: teamB }, ADMIN);
  });

  afterAll(async () => {
    if (settlementIds.length > 0) {
      await db.delete(mailBillingSettlements).where(inArray(mailBillingSettlements.id, settlementIds));
    }
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB]));
    await db.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, periodId));
    if (teamIds.length > 0) {
      // 팀을 지우기 전에 내 팀을 가리키는 몫 줄을 걷는다(FK RESTRICT).
      await db.delete(billingTeamShares).where(inArray(billingTeamShares.teamId, teamIds));
      await db.delete(billingTeamSurveys).where(inArray(billingTeamSurveys.teamId, teamIds));
      await db.delete(billingTeams).where(inArray(billingTeams.id, teamIds));
    }
  });

  async function newTeam(label: string): Promise<string> {
    const { id } = await createBillingTeam({ name: `${label}-${tag}` }, ADMIN);
    teamIds.push(id);
    return id;
  }

  /** 이 기간에 저장된 내 팀의 몫 — teamId → 통. */
  async function myShares(): Promise<Map<string, number>> {
    const rows = await db
      .select({ teamId: billingTeamShares.teamId, shareEmails: billingTeamShares.shareEmails })
      .from(billingTeamShares)
      .where(and(eq(billingTeamShares.periodId, periodId), inArray(billingTeamShares.teamId, teamIds)));
    return new Map(rows.map((r) => [r.teamId, r.shareEmails]));
  }

  async function cycle(): Promise<CycleSummary> {
    const { cycles } = await computeCycleBreakdown({ now: NOW });
    const found = cycles.find((c) => c.startedAt.getTime() === CYCLE.getTime());
    if (!found) throw new Error('2033 주기가 없다');
    return found;
  }

  async function overviewPeriod(): Promise<TeamSharePeriodRow> {
    const overview = await getTeamManageOverview({ now: NOW });
    const found = overview.periods.find((p) => p.periodId === periodId);
    if (!found) throw new Error('2033 요금제 기간이 창 데이터에 없다');
    return found;
  }

  it('합이 포함 통수보다 하나 모자라면 거부하고 아무것도 저장하지 않는다 — 문구에 지금 합이 있다', async () => {
    const before = await cycle();
    expect(before.shareStatus).toBe('provisional-equal');

    const err = await saveTeamShares(
      {
        periodId,
        shares: [
          { teamId: teamA, shareEmails: 2 },
          { teamId: teamB, shareEmails: 1 },
        ],
      },
      ADMIN,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'BAD_REQUEST' });
    expect((err as Error).message).toContain('지금 3');
    expect((await myShares()).size).toBe(0);
    expect((await overviewPeriod()).savedShares).toBeNull();
  });

  it('합이 맞으면 저장되고, 정산이 저장한 몫으로 다시 계산된다', async () => {
    await saveTeamShares(
      {
        periodId,
        shares: [
          { teamId: teamA, shareEmails: 3 },
          { teamId: teamB, shareEmails: 1 },
        ],
      },
      ADMIN,
    );
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: 3, [teamB]: 1 });

    const settled = await cycle();
    expect(settled.shareStatus).toBe('saved');
    const a = settled.teams.find((t) => t.teamId === teamA)!;
    const b = settled.teams.find((t) => t.teamId === teamB)!;
    // A 는 몫 3 에 2통(몫 안) → 0원, B 는 몫 1 에 4통(3 넘김) → 초과 1묶음 1,300원을 혼자 낸다.
    expect(a).toMatchObject({ share: 3, sent: 2, overShare: 0, costKrw: 0 });
    expect(b).toMatchObject({ share: 1, sent: 4, overShare: 3, costKrw: 1_300 });
    expect(settled.overageCostKrw).toBe(1_300);

    const period = await overviewPeriod();
    expect(period.savedShares?.filter((s) => teamIds.includes(s.teamId))).toEqual(
      expect.arrayContaining([
        { teamId: teamA, shareEmails: 3 },
        { teamId: teamB, shareEmails: 1 },
      ]),
    );
  });

  it('같은 요청을 두 번 보내도 결과가 같다 — 고친 시각도 그대로다', async () => {
    const input = {
      periodId,
      shares: [
        { teamId: teamA, shareEmails: 2 },
        { teamId: teamB, shareEmails: 2 },
      ],
    };
    await saveTeamShares(input, ADMIN);
    const first = await db.select().from(billingTeamShares).where(eq(billingTeamShares.periodId, periodId));
    await saveTeamShares(input, ADMIN);
    const second = await db.select().from(billingTeamShares).where(eq(billingTeamShares.periodId, periodId));

    const mine = (rows: typeof first) =>
      rows
        .filter((r) => teamIds.includes(r.teamId))
        .map((r) => ({ teamId: r.teamId, shareEmails: r.shareEmails, updatedAt: r.updatedAt.getTime() }))
        .sort((x, y) => x.teamId.localeCompare(y.teamId));
    expect(mine(second)).toEqual(mine(first));
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: 2, [teamB]: 2 });
  });

  it('입력에서 빠진 팀은 몫 0 이다 — 그 기간의 줄이 통째로 바뀌고 정산은 0 으로 센다', async () => {
    await saveTeamShares({ periodId, shares: [{ teamId: teamA, shareEmails: INCLUDED }] }, ADMIN);
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: INCLUDED });

    const settled = await cycle();
    expect(settled.shareStatus).toBe('saved');
    expect(settled.teams.find((t) => t.teamId === teamB)).toMatchObject({ share: 0, sent: 4, overShare: 4 });

    // 0 을 적어 보내면 0 줄로 남는다(창은 보이는 팀을 전부 보낸다).
    await saveTeamShares(
      {
        periodId,
        shares: [
          { teamId: teamA, shareEmails: INCLUDED },
          { teamId: teamB, shareEmails: 0 },
        ],
      },
      ADMIN,
    );
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: INCLUDED, [teamB]: 0 });
  });

  it('동시에 두 저장이 와도 어느 한쪽의 몫 전체가 남는다', async () => {
    const left = [
      { teamId: teamA, shareEmails: 4 },
      { teamId: teamB, shareEmails: 0 },
    ];
    const right = [
      { teamId: teamA, shareEmails: 1 },
      { teamId: teamB, shareEmails: 3 },
    ];
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled([
        saveTeamShares({ periodId, shares: left }, ADMIN),
        saveTeamShares({ periodId, shares: right }, ADMIN),
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
      const saved = Object.fromEntries(await myShares());
      const asMap = (shares: typeof left) => Object.fromEntries(shares.map((s) => [s.teamId, s.shareEmails]));
      expect([asMap(left), asMap(right)]).toContainEqual(saved);
    }
  });

  it('없는 요금제 기간·없는 팀은 NOT_FOUND 이고 아무것도 바뀌지 않는다', async () => {
    await saveTeamShares({ periodId, shares: [{ teamId: teamA, shareEmails: INCLUDED }] }, ADMIN);
    await expect(
      saveTeamShares({ periodId: randomUUID(), shares: [{ teamId: teamA, shareEmails: INCLUDED }] }, ADMIN),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      saveTeamShares(
        {
          periodId,
          shares: [
            { teamId: teamB, shareEmails: 1 },
            { teamId: randomUUID(), shareEmails: INCLUDED - 1 },
          ],
        },
        ADMIN,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: INCLUDED });
  });

  it('보관된 팀도 입력에 넣으면 몫을 가질 수 있고, 빼면 줄이 사라진다', async () => {
    const archived = await newTeam('몫보관');
    await setBillingTeamArchived({ id: archived, archived: true });

    await saveTeamShares(
      {
        periodId,
        shares: [
          { teamId: teamA, shareEmails: 3 },
          { teamId: archived, shareEmails: 1 },
        ],
      },
      ADMIN,
    );
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: 3, [archived]: 1 });

    await saveTeamShares({ periodId, shares: [{ teamId: teamA, shareEmails: INCLUDED }] }, ADMIN);
    expect(Object.fromEntries(await myShares())).toEqual({ [teamA]: INCLUDED });
  });

  it('창 데이터는 기간마다 포함 통수·균등 분할·지금 기간 여부를 싣는다', async () => {
    const period = await overviewPeriod();
    expect(period).toMatchObject({ startDate: PERIOD_START, includedEmails: INCLUDED, isCurrent: true });
    // 균등 분할은 지금의 활성 팀 전부(다른 파일의 팀 포함)에 나눈다 — 합만 본다.
    expect(period.equalShares.reduce((sum, s) => sum + s.shareEmails, 0)).toBe(INCLUDED);
    expect(period.equalShares.map((s) => s.teamId)).toEqual(expect.arrayContaining([teamA, teamB]));
  });

  it('살아 있는 정산 확정이 그 기간 안에 있으면 hasConfirmedCycle 이고, 취소하면 아니다', async () => {
    expect((await overviewPeriod()).hasConfirmedCycle).toBe(false);

    const [settlement] = await db
      .insert(mailBillingSettlements)
      .values({
        cycleStart: CYCLE,
        cycleEnd: new Date('2033-04-03T00:00:00Z'),
        planLabel: '시험 요금제',
        monthlyFeeKrw: 28_000,
        includedEmails: INCLUDED,
        overagePer1kKrw: 1_300,
        totalBillable: 6,
        overageCount: 2,
        overageBundles: 1,
        overageCostKrw: 1_300,
        commonOverageCostKrw: 0,
        confirmedBy: ADMIN,
      })
      .returning({ id: mailBillingSettlements.id });
    settlementIds.push(settlement!.id);
    expect((await overviewPeriod()).hasConfirmedCycle).toBe(true);

    await db
      .update(mailBillingSettlements)
      .set({ cancelledAt: new Date(), cancelledBy: ADMIN })
      .where(eq(mailBillingSettlements.id, settlement!.id));
    expect((await overviewPeriod()).hasConfirmedCycle).toBe(false);
  });
});
