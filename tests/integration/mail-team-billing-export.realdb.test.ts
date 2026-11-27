import ExcelJS from 'exceljs';
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
  webhookEvents,
} from '@/db/schema';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import { confirmSettlement } from '@/server/mail/services/billing-settlements';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const { authState } = vi.hoisted(() => ({ authState: { user: null as null | { id: string } } }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: authState.user }, error: null })) },
  })),
}));

import { GET } from '@/app/api/billing/mail-cost/export/route';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';

/**
 * 정산 엑셀 라우트를 실DB 에 그대로 부른다 (PRD §8) — 확정 주기는 굳힌 숫자, 미확정은 지금 설정.
 *
 * 정산은 전역 집계라 아무도 쓰지 않는 먼 주기(2036년)에 요금제 행을 넣고 그 주기만 본다. 팀은 전역이라
 * 다른 파일의 팀이 몫 0 으로 함께 나올 수 있다 — 이 파일의 팀 이름으로만 단언한다.
 * 요금제 2036-03-05(결제일 5일, 포함 4통, 1,000통당 1,300원) → 주기 C1 3/5~4/5.
 */
run('메일 비용 정산 엑셀 (mail team billing export)', () => {
  serializeBillingRealdbFiles();

  const C1 = new Date('2036-03-05T00:00:00Z');
  const AFTER = new Date('2036-05-01T00:00:00Z');
  const ADMIN_ID = randomUUID();

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  const surveyC = randomUUID();
  const teamOne = randomUUID();
  const teamThree = randomUUID();
  const teamOneName = `엑셀시험1팀-${teamOne.slice(0, 6)}`;
  const teamThreeName = `엑셀시험3팀-${teamThree.slice(0, 6)}`;
  const eventIds: string[] = [];
  let periodId = '';
  let runNumber = 0;

  beforeAll(async () => {
    process.env['ADMIN_USER_IDS'] = ADMIN_ID;
    authState.user = { id: ADMIN_ID };

    await db.insert(surveys).values([
      { id: surveyA, title: '엑셀 A 설문' },
      { id: surveyB, title: '엑셀 B 설문' },
      { id: surveyC, title: '엑셀 C 설문' },
    ]);
    const [period] = await db
      .insert(mailBillingPeriods)
      .values({ startDate: '2036-03-05', billingDayOfMonth: 5, planLabel: '엑셀 시험', monthlyFeeKrw: 28_000, includedEmails: 4, overagePer1kKrw: 1_300 })
      .returning({ id: mailBillingPeriods.id });
    periodId = period!.id;
    await db.insert(billingTeams).values([
      { id: teamOne, name: teamOneName, sortOrder: 0 },
      { id: teamThree, name: teamThreeName, sortOrder: 1 },
    ]);
    await db.insert(billingTeamSurveys).values([
      { surveyId: surveyA, teamId: teamOne },
      { surveyId: surveyB, teamId: teamThree },
    ]);
    await db.insert(billingTeamShares).values([
      { periodId, teamId: teamOne, shareEmails: 2 },
      { periodId, teamId: teamThree, shareEmails: 2 },
    ]);

    // A: 단체 4 + 단건 1 · B: 단체 1 · C(미배정): 단체 2 · 받은 메일 1 → 총 9, 초과 5 → 1묶음
    const a1 = await seedCampaign(surveyA, new Date('2036-03-10T00:00:00Z'));
    await seedRecipients(a1, 4, new Date('2036-03-10T01:00:00Z'));
    const aSingle = await seedCampaign(surveyA, new Date('2036-03-11T00:00:00Z'), 'single');
    await seedRecipients(aSingle, 1, new Date('2036-03-11T00:00:00Z'));
    const b1 = await seedCampaign(surveyB, new Date('2036-03-12T00:00:00Z'));
    await seedRecipients(b1, 1, new Date('2036-03-12T00:00:00Z'));
    const c1 = await seedCampaign(surveyC, new Date('2036-03-13T00:00:00Z'));
    await seedRecipients(c1, 2, new Date('2036-03-13T00:00:00Z'));
    const eventId = `export-test-${randomUUID()}`;
    eventIds.push(eventId);
    await db.insert(webhookEvents).values({ id: eventId, eventType: 'email.received', receivedAt: new Date('2036-03-14T00:00:00Z') });
  });

  afterAll(async () => {
    delete process.env['ADMIN_USER_IDS'];
    authState.user = null;
    await db.delete(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
    await db.delete(webhookEvents).where(inArray(webhookEvents.id, eventIds));
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB, surveyC]));
    if (periodId) await db.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, periodId));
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

  async function download(): Promise<ExcelJS.Workbook> {
    const res = await GET(new NextRequest(`http://localhost/api/billing/mail-cost/export?cycle=${encodeURIComponent(C1.toISOString())}`));
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    return wb;
  }

  /** 시트를 [A열, …] 배열의 행 목록으로 — 값만 본다. */
  function sheetValues(wb: ExcelJS.Workbook, name: string): unknown[][] {
    const ws = wb.getWorksheet(name)!;
    const out: unknown[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      out.push(Array.from({ length: 7 }, (_, i) => row.getCell(i + 1).value ?? null));
    });
    return out;
  }

  const rowOf = (values: unknown[][], label: string) => {
    const row = values.find((r) => r[0] === label);
    if (!row) throw new Error(`「${label}」 행이 없다`);
    return row;
  };

  /** 설문별 통수 시트에서 이 파일의 설문·장부 줄만 [팀, 설문, 단체, 단건, 대체, 합]. */
  function surveyLines(wb: ExcelJS.Workbook): unknown[][] {
    return sheetValues(wb, '설문별 통수')
      .filter((r) => typeof r[1] === 'string' && (String(r[1]).startsWith('엑셀 ') || r[1] === '받은 메일'))
      .map((r) => r.slice(0, 6));
  }

  it('미확정 주기는 지금 설정으로 계산하고, 두 시트의 합이 정산 표 합계와 같다', async () => {
    const { cycles } = await computeCycleBreakdown();
    const cycle = cycles.find((c) => c.cycleKey === C1.toISOString())!;
    expect(cycle.settlement).toBeNull();
    expect(cycle.totalBillable).toBe(9);

    const wb = await download();
    const team = sheetValues(wb, '팀별 정산');
    expect(rowOf(team, '확정')[1]).toBe('미확정 — 지금 설정으로 계산');
    expect(rowOf(team, teamOneName).slice(1, 6)).toEqual([2, 5, 0, 3, cycle.teams.find((t) => t.teamId === teamOne)!.costKrw]);
    expect(rowOf(team, teamThreeName).slice(1, 6)).toEqual([2, 1, 1, 0, 0]);
    expect(rowOf(team, '미배정')[2]).toBe(3); // C 2통 + 받은 메일 1
    expect(rowOf(team, '총 통수')[2]).toBe(9);
    expect(rowOf(team, '초과 비용')[5]).toBe(1_300);
    expect(rowOf(team, '기간 합계')[5]).toBe(29_300);

    expect(surveyLines(wb)).toEqual([
      [teamOneName, '엑셀 A 설문', 4, 1, 0, 5],
      [teamThreeName, '엑셀 B 설문', 1, 0, 0, 1],
      ['미배정', '엑셀 C 설문', 2, 0, 0, 2],
      ['미배정', '받은 메일', 0, 1, 0, 1],
    ]);
    expect(rowOf(sheetValues(wb, '설문별 통수'), '합계')[5]).toBe(cycle.totalBillable);
  });

  it('미확정 주기는 설문의 팀을 바꾸면 엑셀도 다시 계산된다', async () => {
    await db.insert(billingTeamSurveys).values({ surveyId: surveyC, teamId: teamThree });
    const wb = await download();
    expect(rowOf(sheetValues(wb, '팀별 정산'), teamThreeName)[2]).toBe(3);
    expect(surveyLines(wb)).toContainEqual([teamThreeName, '엑셀 C 설문', 2, 0, 0, 2]);
  });

  it('확정 주기는 굳힌 숫자를 낸다 — 확정 뒤 팀을 바꾸고 늦은 발송이 들어와도 같다', async () => {
    const { cycles } = await computeCycleBreakdown({ now: AFTER });
    const cycle = cycles.find((c) => c.cycleKey === C1.toISOString())!;
    await confirmSettlement(
      { cycleKey: cycle.cycleKey, expectedFingerprint: cycle.settlementFingerprint },
      { id: ADMIN_ID, email: 'billing-admin@example.com' },
      { now: AFTER },
    );
    // 확정 줄은 그때 활성 팀 전부(다른 파일의 팀 포함)를 RESTRICT 로 잡는다 — 병렬로 도는 파일이 자기 팀을
    // 지우다 막히지 않게 이 테스트가 끝나면 바로 지운다.
    try {
      await assertFrozen();
    } finally {
      await db.delete(mailBillingSettlements).where(eq(mailBillingSettlements.cycleStart, C1));
    }
  });

  async function assertFrozen(): Promise<void> {
    const before = await download();
    expect(String(rowOf(sheetValues(before, '팀별 정산'), '확정')[1])).toMatch(/^확정 — billing-admin@example\.com · /);

    // 확정 뒤: C 를 다시 미배정으로, B 를 1팀으로 옮기고 늦은 발송 1통
    await db.delete(billingTeamSurveys).where(eq(billingTeamSurveys.surveyId, surveyC));
    await db.update(billingTeamSurveys).set({ teamId: teamOne }).where(eq(billingTeamSurveys.surveyId, surveyB));
    const late = await seedCampaign(surveyA, new Date('2036-03-20T00:00:00Z'));
    await seedRecipients(late, 1, new Date('2036-03-20T00:00:00Z'));

    const after = await download();
    const strip = (values: unknown[][]) => values.filter((r) => r[0] !== '만든 시각');
    expect(strip(sheetValues(after, '팀별 정산'))).toEqual(strip(sheetValues(before, '팀별 정산')));
    expect(sheetValues(after, '설문별 통수')).toEqual(sheetValues(before, '설문별 통수'));
    expect(surveyLines(after)).toContainEqual([teamThreeName, '엑셀 C 설문', 2, 0, 0, 2]);
    expect(rowOf(sheetValues(after, '팀별 정산'), '총 통수')[2]).toBe(9);
  }
});
