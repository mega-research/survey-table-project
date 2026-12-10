/**
 * 문자 달 정산 확정 · 취소 — `confirmSmsSettlement` · `cancelSmsSettlement` (real local DB).
 *
 *  - 확정은 한 트랜잭션: 문자 정산 잠금 → 달이 끝났는지 · 잠정 0 · 과금 미정 0 을 **안에서 다시 센다** → 세 표 INSERT.
 *  - 거부 사유는 `data.reason` — month_not_ended · pending_batches(건수) · already_confirmed.
 *  - 확정한 달은 확정 표의 고정 숫자를 읽는다(설문의 팀을 바꿔도 그대로). 취소하면 지금 계산으로 돌아간다.
 *  - 같은 달 동시 확정은 하나만 된다. 취소는 달 순서로 가장 늦은 살아 있는 확정만.
 *
 * 다른 스위트와 섞이지 않게 아무도 쓰지 않는 먼 해(2017)의 달에 묶음을 둔다. 팀 · 확정은 전역이라 정산 실DB 파일과
 * 줄을 세우고(`billing-realdb-serial`), 확정 줄은 끝나면 지운다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sdb07`). 일반 pnpm test 에서는 스킵.
 */
import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  smsBillingSettlementSurveys,
  smsBillingSettlementTeams,
  smsBillingSettlements,
  surveys as surveysTable,
} from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { computeSmsMonthSummary } from '@/server/sms/services/month-summary';
import { cancelSmsSettlement, confirmSmsSettlement } from '@/server/sms/services/settlements';
import type { SmsCampaignKind } from '@/shared/contracts/sms';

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

const TAIL = randomUUID().slice(0, 8);
const TEAM_A = randomUUID();
const TEAM_B = randomUUID();
const ACTOR = { id: randomUUID(), email: 'sa@example.com' };

/** 2018-01-10 12:00 KST — 2017-12 는 끝난 달, 2018-01 은 진행 중 */
const NOW = new Date('2018-01-10T12:00:00+09:00');
/** 이 파일이 쓰는 달 범위(확정 줄 청소용) */
const RANGE_START = new Date('2017-01-01T00:00:00+09:00');
const RANGE_END = new Date('2018-12-01T00:00:00+09:00');

run('문자 달 정산 확정 · 취소 (real local DB)', () => {
  serializeBillingRealdbFiles();

  const surveyIds: string[] = [];
  let runSeq = 0;

  beforeAll(async () => {
    await insertBillingTestTeams([
      { id: TEAM_A, name: `문자확정A-${TAIL}` },
      { id: TEAM_B, name: `문자확정B-${TAIL}` },
    ]);
  });

  async function clearSettlements(): Promise<void> {
    await db
      .delete(smsBillingSettlements)
      .where(and(gte(smsBillingSettlements.monthStart, RANGE_START), lt(smsBillingSettlements.monthStart, RANGE_END)));
  }

  async function clearSurveys(): Promise<void> {
    if (surveyIds.length === 0) return;
    await db.delete(surveysTable).where(inArray(surveysTable.id, surveyIds.splice(0)));
  }

  afterEach(async () => {
    // 확정 줄이 팀을 RESTRICT 로 잡으므로 확정 → 설문 순서로 걷는다. 묶음 · 수신자는 설문과 함께 지워진다.
    await clearSettlements();
    await clearSurveys();
  });

  afterAll(async () => {
    await clearSettlements();
    await clearSurveys();
    await deleteBillingTestTeams([TEAM_A, TEAM_B]);
  });

  async function newSurvey(teamId: string | null, title: string): Promise<string> {
    const [s] = await db
      .insert(surveysTable)
      .values({ title: `${title}-${TAIL}`, ...surveyTeamColumns(teamId) })
      .returning({ id: surveysTable.id });
    if (!s) throw new Error('설문 삽입 실패');
    surveyIds.push(s.id);
    return s.id;
  }

  async function newCampaign(
    surveyId: string,
    opts: { kind?: SmsCampaignKind; isTest?: boolean; estimatedCost?: number | null; recipientCount?: number } = {},
  ): Promise<string> {
    runSeq += 1;
    const kind = opts.kind ?? 'bulk';
    const base = kind === 'single' ? 1_000_000 : kind === 'fallback' ? 2_000_000 : 0;
    const [c] = await db
      .insert(smsCampaigns)
      .values({
        surveyId,
        runNumber: base + runSeq,
        kind,
        isTest: opts.isTest ?? false,
        simulated: false,
        titleSnapshot: '안내',
        bodySnapshot: '본문',
        buttonLabelSnapshot: '설문하기',
        status: 'completed',
        recipientCount: opts.recipientCount ?? 0,
        estimatedCost: opts.estimatedCost ?? null,
      })
      .returning({ id: smsCampaigns.id });
    if (!c) throw new Error('회차 삽입 실패');
    return c.id;
  }

  /** 발송함 묶음 + 받은 수신자 n 명(+ 실패). 나간 수신자는 묶음 시각에 나간 것으로 둔다. */
  async function newBatch(
    campaignId: string,
    sentAt: Date,
    chargedAmount: number | null,
    delivered: number,
    failed: { statusCode: string }[] = [],
  ): Promise<string> {
    const [b] = await db
      .insert(smsSendBatches)
      .values({ campaignId, stage: 'sent', solapiGroupId: `G-${randomUUID()}`, chargedAmount, sentAt })
      .returning({ id: smsSendBatches.id });
    if (!b) throw new Error('묶음 삽입 실패');
    const base = {
      campaignId,
      batchId: b.id,
      phoneCipher: 'cipher',
      phoneMask: '010-****-0000',
      phoneColumnKey: '휴대폰',
      sentTitle: '안내',
      sentBody: '본문',
      sentAt,
    };
    await db.insert(smsRecipients).values([
      ...Array.from({ length: delivered }, () => ({ ...base, status: 'delivered' as const, deliveryChannel: 'lms' as const })),
      ...failed.map((f) => ({ ...base, status: 'failed' as const, statusCode: f.statusCode })),
    ]);
    return b.id;
  }

  /** 12월: A설문(팀 A) 단체 10통 400원 + 실패 2(그중 3054 하나) · 단건 테스트 1통 45원, 미배정 설문 4통 170원. */
  async function seedDecember(): Promise<{ sA: string; sNone: string }> {
    const sA = await newSurvey(TEAM_A, '문자확정-A설문');
    const sNone = await newSurvey(null, '문자확정-미배정설문');
    const bulk = await newCampaign(sA, { estimatedCost: 540, recipientCount: 12 });
    await newBatch(bulk, new Date('2017-12-04T10:00:00+09:00'), 400, 10, [{ statusCode: '3054' }, { statusCode: '3018' }]);
    const single = await newCampaign(sA, { kind: 'single', isTest: true, estimatedCost: 45, recipientCount: 1 });
    await newBatch(single, new Date('2017-12-05T10:00:00+09:00'), 45, 1);
    const none = await newCampaign(sNone, { estimatedCost: 180, recipientCount: 4 });
    await newBatch(none, new Date('2017-12-10T10:00:00+09:00'), 170, 4);
    return { sA, sNone };
  }

  it('진행 중인 달은 month_not_ended 로 거부한다', async () => {
    const sA = await newSurvey(TEAM_A, '문자확정-진행중');
    const c = await newCampaign(sA, { estimatedCost: 45, recipientCount: 1 });
    await newBatch(c, new Date('2018-01-05T10:00:00+09:00'), 45, 1);

    await expect(confirmSmsSettlement({ month: '2018-01' }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      data: { reason: 'month_not_ended' },
    });
  });

  it('잠정 묶음 · 과금 미정 묶음이 남으면 pending_batches(건수)로 거부하고, 과금이 채워지면 확정된다', async () => {
    const { sA } = await seedDecember();
    // 12/31 묶음 — 보낸 지 10일, 잠정
    const late = await newCampaign(sA, { estimatedCost: 90, recipientCount: 2 });
    const lateBatch = await newBatch(late, new Date('2017-12-31T20:00:00+09:00'), null, 2);
    // 12/20 묶음 — 보낸 지 14일 넘음, 과금 미정
    const old = await newCampaign(sA, { estimatedCost: 45, recipientCount: 1 });
    const oldBatch = await newBatch(old, new Date('2017-12-20T10:00:00+09:00'), null, 1);

    await expect(confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      data: { reason: 'pending_batches', pendingBatches: 2, overdueBatches: 1 },
    });

    await db.update(smsSendBatches).set({ chargedAmount: 90 }).where(eq(smsSendBatches.id, lateBatch));
    await expect(confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      data: { reason: 'pending_batches', pendingBatches: 1, overdueBatches: 1 },
    });

    await db.update(smsSendBatches).set({ chargedAmount: 45 }).where(eq(smsSendBatches.id, oldBatch));
    const { settlementId } = await confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW });
    expect(settlementId).toEqual(expect.any(String));
  });

  it('문자를 보내지 않은 달은 확정하지 않는다', async () => {
    await expect(confirmSmsSettlement({ month: '2017-06' }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('통과하면 확정 · 팀별 · 설문별 세 표에 굳히고, 그 뒤 설문의 팀을 바꿔도 숫자는 그대로다', async () => {
    const { sA, sNone } = await seedDecember();
    const { settlementId } = await confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW });

    const [row] = await db.select().from(smsBillingSettlements).where(eq(smsBillingSettlements.id, settlementId));
    expect(row).toMatchObject({
      monthStart: new Date('2017-12-01T00:00:00+09:00'),
      monthEnd: new Date('2018-01-01T00:00:00+09:00'),
      totalSent: 12 + 1 + 4,
      totalCostKrw: 400 + 45 + 170,
      confirmedBy: ACTOR.id,
      confirmedByEmail: ACTOR.email,
      cancelledAt: null,
    });

    const teamRows = await db
      .select()
      .from(smsBillingSettlementTeams)
      .where(eq(smsBillingSettlementTeams.settlementId, settlementId));
    // 쓴 것이 없는 팀 B 는 굳히지 않는다(팀을 RESTRICT 로 붙잡지 않게), 미배정 줄은 늘 있다
    expect(teamRows.map((t) => t.teamId).sort()).toEqual([TEAM_A, null].sort());
    expect(teamRows.find((t) => t.teamId === TEAM_A)).toMatchObject({
      sent: 13,
      deliveredLms: 11,
      deliveredRcs: 0,
      failed: 2,
      testSent: 1,
      costKrw: 445,
    });
    expect(teamRows.find((t) => t.teamId === null)).toMatchObject({ teamName: '미배정', sent: 4, costKrw: 170 });

    const surveyRows = await db
      .select()
      .from(smsBillingSettlementSurveys)
      .where(eq(smsBillingSettlementSurveys.settlementId, settlementId));
    expect(surveyRows.find((s) => s.surveyId === sA)).toMatchObject({
      surveyTitle: `문자확정-A설문-${TAIL}`,
      teamId: TEAM_A,
      teamName: `문자확정A-${TAIL}`,
      bulkCount: 12,
      singleCount: 1,
      fallbackCount: 0,
      testCount: 1,
      failedCount: 2,
      chargedFailedCount: 1,
      costKrw: 445,
    });
    expect(surveyRows.find((s) => s.surveyId === sNone)).toMatchObject({ teamId: null, teamName: null, bulkCount: 4 });

    // 확정 뒤 설문 A 를 팀 B 로 옮기고 늦은 과금이 묶음 금액을 바꿔도 — 화면은 고정 숫자를 읽는다
    await setSurveyTeam(sA, TEAM_B);
    await db
      .update(smsSendBatches)
      .set({ chargedAmount: 999 })
      .where(inArray(smsSendBatches.campaignId, db.select({ id: smsCampaigns.id }).from(smsCampaigns).where(eq(smsCampaigns.surveyId, sA))));

    const { summary, months } = await computeSmsMonthSummary({ month: '2017-12', now: NOW });
    expect(summary.settlement).toMatchObject({
      id: settlementId,
      confirmedByEmail: ACTOR.email,
      isLatestConfirmed: true,
    });
    expect(summary.canConfirm).toBe(false);
    expect(summary.confirmBlock).toBe('already_confirmed');
    expect(summary.campaigns).toEqual([]);
    expect(summary.teams.find((t) => t.teamId === TEAM_A)).toMatchObject({ sent: 13, costKrw: 445 });
    expect(summary.teams.find((t) => t.teamId === TEAM_B)).toBeUndefined();
    expect(summary.unassigned).toMatchObject({ sent: 4, costKrw: 170 });
    expect(summary.unassigned.surveys).toEqual([{ surveyId: sNone, title: `문자확정-미배정설문-${TAIL}`, sent: 4 }]);
    expect(summary.total).toMatchObject({ sent: 17, costKrw: 615, failed: 2, testSent: 1, provisionalBatches: 0 });
    expect(summary.pendingBatches).toBe(0);
    expect(summary.surveys.find((s) => s.surveyId === sA)).toMatchObject({
      teamName: `문자확정A-${TAIL}`,
      bulkSent: 12,
      singleSent: 1,
      sent: 13,
      chargedFailed: 1,
      costKrw: 445,
      provisional: false,
    });
    // 달 목록의 금액도 고정 숫자다
    expect(months.find((m) => m.monthKey === '2017-12')).toMatchObject({ totalCostKrw: 615, provisional: false });

    // 확정 뒤 설문을 지우면 설문 줄은 남고 id 만 비는다(제목 사본)
    await db.delete(surveysTable).where(eq(surveysTable.id, sNone));
    const after = await computeSmsMonthSummary({ month: '2017-12', now: NOW });
    expect(after.summary.surveys.find((s) => s.surveyTitle === `문자확정-미배정설문-${TAIL}`)?.surveyId).toBeNull();
  });

  it('이미 확정한 달은 already_confirmed 로 거부하고, 같은 달 동시 확정은 하나만 된다', async () => {
    await seedDecember();
    const results = await Promise.allSettled([
      confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW }),
      confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected && rejected.status === 'rejected' ? rejected.reason : null).toMatchObject({
      code: 'CONFLICT',
      data: { reason: 'already_confirmed' },
    });

    const active = await db
      .select({ id: smsBillingSettlements.id })
      .from(smsBillingSettlements)
      .where(eq(smsBillingSettlements.monthStart, new Date('2017-12-01T00:00:00+09:00')));
    expect(active).toHaveLength(1);
  });

  it('가장 최근 확정만 취소할 수 있고, 취소하면 지금 계산으로 돌아간다', async () => {
    const { sA } = await seedDecember();
    const novSurvey = await newSurvey(TEAM_B, '문자확정-11월');
    const nov = await newCampaign(novSurvey, { estimatedCost: 90, recipientCount: 2 });
    await newBatch(nov, new Date('2017-11-15T10:00:00+09:00'), 88, 2);

    const { settlementId: novId } = await confirmSmsSettlement({ month: '2017-11' }, ACTOR, { now: NOW });
    const { settlementId: decId } = await confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW });

    const novView = await computeSmsMonthSummary({ month: '2017-11', now: NOW });
    expect(novView.summary.settlement?.isLatestConfirmed).toBe(false);

    await expect(cancelSmsSettlement({ settlementId: novId }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    await setSurveyTeam(sA, TEAM_B);
    const canceller = { id: randomUUID(), email: null };
    await cancelSmsSettlement({ settlementId: decId }, canceller, { now: NOW });

    const [decRow] = await db.select().from(smsBillingSettlements).where(eq(smsBillingSettlements.id, decId));
    expect(decRow).toMatchObject({ cancelledBy: canceller.id, cancelledByEmail: null, cancelledAt: NOW });

    // 이미 취소한 확정은 다시 취소하지 않는다
    await expect(cancelSmsSettlement({ settlementId: decId }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    // 12월은 지금 계산 — 설문 A 의 발송이 지금 팀 B 로 간다
    const dec = await computeSmsMonthSummary({ month: '2017-12', now: NOW });
    expect(dec.summary.settlement ?? null).toBeNull();
    expect(dec.summary.canConfirm).toBe(true);
    expect(dec.summary.teams.find((t) => t.teamId === TEAM_B)).toMatchObject({ sent: 13 });
    expect(dec.summary.campaigns.length).toBeGreaterThan(0);

    // 이제 11월이 가장 최근 확정이라 취소된다
    await cancelSmsSettlement({ settlementId: novId }, ACTOR, { now: NOW });

    // 취소한 달은 다시 확정할 수 있다(새 줄)
    const again = await confirmSmsSettlement({ month: '2017-12' }, ACTOR, { now: NOW });
    expect(again.settlementId).not.toBe(decId);
  });

  it('없는 확정 id 는 NOT_FOUND', async () => {
    await expect(cancelSmsSettlement({ settlementId: randomUUID() }, ACTOR, { now: NOW })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
