import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamShares,
  billingTeamSurveys,
  billingTeams,
  mailBillingPeriods,
  mailCampaigns,
  mailRecipients,
  surveys,
} from '@/db/schema';
import { forecastSend } from '@/server/mail/domain/send-forecast';
import { loadSendForecastBasis } from '@/server/mail/services/send-forecast';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 단체 메일 발송 확인 창의 정산 예측 재료(PRD §7) — 메일 비용 화면과 같은 집계에서 지금 주기를 고른다.
 *
 * 정산은 전역 집계라 다른 데이터와 섞이지 않도록 아무도 쓰지 않는 먼 해(2035년)에 요금제 행 둘을 넣는다.
 * 기간 A(2035-03-05~, 결제일 5일)는 몫을 저장하고, 기간 B(2035-09-05~)는 저장하지 않는다.
 */
run('메일 비용 팀별 정산 — 발송 확인 창 예측 재료 (mail team billing forecast)', () => {
  serializeBillingRealdbFiles();

  const surveyTeamOne = randomUUID();
  const surveyUnassigned = randomUUID();
  const teamOne = randomUUID();
  const teamTwo = randomUUID();
  const periodIds: string[] = [];

  beforeAll(async () => {
    await db.insert(surveys).values([
      { id: surveyTeamOne, title: '예측 1팀 설문' },
      { id: surveyUnassigned, title: '예측 팀 없는 설문' },
    ]);
    const periods = await db
      .insert(mailBillingPeriods)
      .values([
        {
          startDate: '2035-03-05',
          billingDayOfMonth: 5,
          planLabel: '예측 시험 요금제',
          monthlyFeeKrw: 28_000,
          includedEmails: 10,
          overagePer1kKrw: 1_300,
        },
        {
          startDate: '2035-09-05',
          billingDayOfMonth: 5,
          planLabel: '예측 시험 요금제 2',
          monthlyFeeKrw: 28_000,
          includedEmails: 10,
          overagePer1kKrw: 1_300,
        },
      ])
      .returning({ id: mailBillingPeriods.id, startDate: mailBillingPeriods.startDate });
    const periodA = periods.find((p) => p.startDate === '2035-03-05')!.id;
    periodIds.push(...periods.map((p) => p.id));

    await db.insert(billingTeams).values([
      { id: teamOne, name: `예측1팀-${teamOne.slice(0, 6)}`, sortOrder: 0 },
      { id: teamTwo, name: `예측2팀-${teamTwo.slice(0, 6)}`, sortOrder: 1 },
    ]);
    await db.insert(billingTeamSurveys).values({ surveyId: surveyTeamOne, teamId: teamOne });
    await db.insert(billingTeamShares).values([
      { periodId: periodA, teamId: teamOne, shareEmails: 6 },
      { periodId: periodA, teamId: teamTwo, shareEmails: 4 },
    ]);

    // 2035-04-05 주기: 1팀 설문 3통 · 팀 없는 설문 2통
    let runNumber = 0;
    for (const [surveyId, count, sentAt] of [
      [surveyTeamOne, 3, new Date('2035-04-10T03:00:00Z')],
      [surveyUnassigned, 2, new Date('2035-04-11T03:00:00Z')],
    ] as const) {
      const id = randomUUID();
      runNumber += 1;
      await db.insert(mailCampaigns).values({
        id,
        surveyId,
        runNumber,
        kind: 'bulk',
        isTest: false,
        title: `${runNumber}차 안내`,
        subjectSnapshot: '제목',
        bodyHtmlSnapshot: '<p>본문</p>',
        fromLocalSnapshot: 'survey',
        fromNameSnapshot: '조사',
        status: 'completed',
        startedAt: sentAt,
      });
      await db
        .insert(mailRecipients)
        .values(Array.from({ length: count }, () => ({ campaignId: id, status: 'delivered' as const, sentAt })));
    }
  });

  afterAll(async () => {
    await db.delete(surveys).where(inArray(surveys.id, [surveyTeamOne, surveyUnassigned]));
    await db.delete(mailBillingPeriods).where(inArray(mailBillingPeriods.id, periodIds));
    await db.delete(billingTeams).where(inArray(billingTeams.id, [teamOne, teamTwo]));
  });

  it('보낸 메일이 있는 지금 주기 — 팀 줄·미배정·이 설문의 팀을 집계에서 가져온다', async () => {
    const basis = await loadSendForecastBasis({ surveyId: surveyTeamOne, now: new Date('2035-04-20T00:00:00Z') });
    expect(basis.plan.includedEmails).toBe(10);
    expect(basis.shareStatus).toBe('saved');
    expect(basis.surveyTeam).toEqual({ teamId: teamOne, name: `예측1팀-${teamOne.slice(0, 6)}` });
    expect(basis.unassignedSent).toBe(2);
    const one = basis.teams.find((t) => t.teamId === teamOne);
    const two = basis.teams.find((t) => t.teamId === teamTwo);
    expect(one).toMatchObject({ share: 6, sent: 3 });
    expect(two).toMatchObject({ share: 4, sent: 0 });

    // 지금 5통 + 이번 7통 = 12통 → 2통 초과 → 1묶음
    const f = forecastSend(basis, 7);
    expect(f.remainingIncluded).toBe(5);
    expect(f.team).toEqual({ name: `예측1팀-${teamOne.slice(0, 6)}`, remainingShare: 3 });
    expect(f.projectedOverage).toBe(2);
    expect(f.projectedOverageBundles).toBe(1);
    expect(f.projectedOverageCostKrw).toBe(1_300);
  });

  it('팀 없는 설문은 surveyTeam 이 null 이고 이번 발송은 미배정으로 더한다', async () => {
    const basis = await loadSendForecastBasis({ surveyId: surveyUnassigned, now: new Date('2035-04-20T00:00:00Z') });
    expect(basis.surveyTeam).toBeNull();
    const f = forecastSend(basis, 5);
    expect(f.team).toBeNull();
    expect(f.projectedOverage).toBe(0); // 5 + 5 = 10, 포함 통수 정확히
  });

  it('보낸 메일이 없는 지금 주기 — 보낸 통수 0, 몫은 그 요금제 기간에 저장한 것', async () => {
    const basis = await loadSendForecastBasis({ surveyId: surveyTeamOne, now: new Date('2035-06-20T00:00:00Z') });
    expect(basis.shareStatus).toBe('saved');
    expect(basis.unassignedSent).toBe(0);
    expect(basis.teams.find((t) => t.teamId === teamOne)).toMatchObject({ share: 6, sent: 0 });
    expect(basis.teams.find((t) => t.teamId === teamTwo)).toMatchObject({ share: 4, sent: 0 });
    const f = forecastSend(basis, 4);
    expect(f.remainingIncluded).toBe(10);
    expect(f.team?.remainingShare).toBe(6);
    expect(f.projectedOverage).toBe(0);
  });

  it('몫을 저장하지 않은 요금제 기간 — 활성 팀 균등으로 임시 계산(합 = 포함 통수)', async () => {
    const basis = await loadSendForecastBasis({ surveyId: surveyTeamOne, now: new Date('2035-09-20T00:00:00Z') });
    expect(basis.shareStatus).toBe('provisional-equal');
    expect(basis.teams.reduce((sum, t) => sum + t.share, 0)).toBe(10);
    expect(basis.teams.every((t) => t.sent === 0)).toBe(true);
  });

  it('연결표에서 팀을 떼면 다음 예측부터 미배정이다(지금 설정으로 다시 계산)', async () => {
    await db.delete(billingTeamSurveys).where(eq(billingTeamSurveys.surveyId, surveyTeamOne));
    try {
      const basis = await loadSendForecastBasis({ surveyId: surveyTeamOne, now: new Date('2035-04-20T00:00:00Z') });
      expect(basis.surveyTeam).toBeNull();
      expect(basis.unassignedSent).toBe(5);
    } finally {
      await db.insert(billingTeamSurveys).values({ surveyId: surveyTeamOne, teamId: teamOne });
    }
  });
});
