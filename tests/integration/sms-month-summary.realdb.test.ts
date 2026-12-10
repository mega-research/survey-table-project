/**
 * 문자 달 정산 읽기 — `computeSmsMonthSummary` (real local DB).
 *
 *  - 한 달 = 묶음 `sent_at` 이 한국 시간 그달 1일 0시 이상 · 다음 달 1일 0시 미만(11/30 23:30 KST 묶음은 11월).
 *  - 과금 대상 묶음만 센다 — 가짜 회차 · 실제로 나간 문자가 없는 묶음은 통수 · 비용에서 빠진다(`charge-state`).
 *  - 테스트 회차는 세고 「그중 테스트」로도 센다. 대체 묶음은 부모 회차와 달라도 자기 달에 든다.
 *  - 팀은 설문의 지금 팀 — 팀 없는 설문은 미배정, 지운 설문도 그 팀의 발송이다.
 *  - 잠정 · 과금 미정(14일, 기준은 지금 시각)을 센다.
 *
 * 다른 스위트와 섞이지 않게 아무도 쓰지 않는 먼 해(2019)의 달에 묶음을 둔다. 팀은 전역이라 메일 정산 실DB 파일과
 * 줄을 세우고(`billing-realdb-serial`), 단언은 내 팀 id 로만 한다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sdb06`). 일반 pnpm test 에서는 스킵.
 */
import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { surveys as surveysTable } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { computeSmsMonthSummary } from '@/server/sms/services/month-summary';
import type { SmsCampaignKind } from '@/shared/contracts/sms';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';
import {
  deleteBillingTestTeams,
  insertBillingTestTeams,
  surveyTeamColumns,
} from '../helpers/billing-realdb-teams';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const TAIL = randomUUID().slice(0, 8);
const TEAM_A = randomUUID();
const TEAM_B = randomUUID();

/** 2020-01-10 12:00 KST — 2019-12 는 끝난 달이다 */
const NOW = new Date('2020-01-10T12:00:00+09:00');

interface RecipientSeed {
  sent?: boolean;
  status?: 'sent' | 'delivered' | 'failed' | 'skipped_unsubscribed';
  channel?: 'rcs' | 'lms' | null;
  statusCode?: string | null;
}

run('문자 달 정산 읽기 (real local DB)', () => {
  serializeBillingRealdbFiles();

  const surveyIds: string[] = [];
  let runSeq = 0;

  beforeAll(async () => {
    await insertBillingTestTeams([
      { id: TEAM_A, name: `문자정산A-${TAIL}` },
      { id: TEAM_B, name: `문자정산B-${TAIL}` },
    ]);
  });

  afterAll(async () => {
    if (surveyIds.length > 0) await db.delete(surveysTable).where(inArray(surveysTable.id, surveyIds));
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
    opts: {
      kind?: SmsCampaignKind;
      isTest?: boolean;
      simulated?: boolean;
      estimatedCost?: number | null;
      recipientCount?: number;
      parentCampaignId?: string | null;
    } = {},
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
        simulated: opts.simulated ?? false,
        parentCampaignId: opts.parentCampaignId ?? null,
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

  /** 발송함 묶음 + 수신자. 나간 수신자는 묶음 시각에 나간 것으로 둔다. */
  async function newBatch(
    campaignId: string,
    sentAt: Date,
    chargedAmount: number | null,
    recipients: RecipientSeed[],
  ): Promise<string> {
    const [b] = await db
      .insert(smsSendBatches)
      .values({
        campaignId,
        stage: 'sent',
        solapiGroupId: `G-${randomUUID()}`,
        chargedAmount,
        sentAt,
      })
      .returning({ id: smsSendBatches.id });
    if (!b) throw new Error('묶음 삽입 실패');
    if (recipients.length > 0) {
      await db.insert(smsRecipients).values(
        recipients.map((r) => ({
          campaignId,
          batchId: b.id,
          phoneCipher: 'cipher',
          phoneMask: '010-****-0000',
          phoneColumnKey: '휴대폰',
          sentTitle: '안내',
          sentBody: '본문',
          status: r.status ?? (r.sent === false ? 'skipped_unsubscribed' : 'delivered'),
          deliveryChannel: r.channel ?? null,
          statusCode: r.statusCode ?? null,
          sentAt: r.sent === false ? null : sentAt,
        })),
      );
    }
    return b.id;
  }

  function delivered(n: number, channel: 'rcs' | 'lms' = 'lms'): RecipientSeed[] {
    return Array.from({ length: n }, () => ({ status: 'delivered' as const, channel }));
  }

  it('한국 시간 달 경계 · 가짜 회차 · 나간 문자 없는 묶음 · 테스트 · 팀 · 미배정 · 지운 설문 · 대체 묶음', async () => {
    const sA = await newSurvey(TEAM_A, '문자정산-A설문');
    const sB = await newSurvey(TEAM_B, '문자정산-B설문');
    const sNone = await newSurvey(null, '문자정산-미배정설문');
    const sGone = await newSurvey(TEAM_B, '문자정산-지운설문');

    // A: 11/30 23:30 KST 에 나간 묶음 — 11월
    const novA = await newCampaign(sA, { estimatedCost: 450, recipientCount: 10 });
    await newBatch(novA, new Date('2019-11-30T23:30:00+09:00'), 400, [
      ...delivered(6),
      ...delivered(2, 'rcs'),
      { status: 'failed', channel: null, statusCode: '3054' },
      { status: 'sent', channel: null },
    ]);

    // A: 12/1 0시 KST 묶음 — 12월. 확정 묶음(10통 · 400원)
    const decA = await newCampaign(sA, { estimatedCost: 450, recipientCount: 10 });
    await newBatch(decA, new Date('2019-12-01T00:00:00+09:00'), 400, delivered(10));

    // A: 테스트 단건(12월) — 그중 테스트
    const testA = await newCampaign(sA, { kind: 'single', isTest: true, estimatedCost: 45, recipientCount: 1 });
    await newBatch(testA, new Date('2019-12-03T10:00:00+09:00'), 45, delivered(1));

    // A: 대체 회차 — 부모는 11월, 대체 묶음은 12월 · 잠정(예상 단가는 부모의 45원)
    const fbA = await newCampaign(sA, { kind: 'fallback', parentCampaignId: novA });
    await newBatch(fbA, new Date('2019-12-31T10:00:00+09:00'), null, [{ status: 'sent', channel: null }, ...delivered(1)]);

    // 가짜 회차(12월) — 세지 않는다
    const fake = await newCampaign(sA, { simulated: true });
    await newBatch(fake, new Date('2019-12-05T10:00:00+09:00'), null, delivered(5));

    // 전원 건너뛴 묶음(12월) — 나간 문자가 없어 세지 않는다
    const skipped = await newCampaign(sA, { estimatedCost: 90, recipientCount: 2 });
    await newBatch(skipped, new Date('2019-12-06T10:00:00+09:00'), null, [{ sent: false }, { sent: false }]);

    // B: 12/2 — 과금 미정(보낸 지 14일 넘게 과금 합이 빔)
    const decB = await newCampaign(sB, { estimatedCost: 900, recipientCount: 20 });
    await newBatch(decB, new Date('2019-12-02T10:00:00+09:00'), null, delivered(20));

    // 미배정 설문(12월)
    const none = await newCampaign(sNone, { estimatedCost: 180, recipientCount: 4 });
    await newBatch(none, new Date('2019-12-10T10:00:00+09:00'), 170, delivered(4));

    // 지운 설문(팀 B, 12월) — 그 팀의 발송이다
    const gone = await newCampaign(sGone, { estimatedCost: 90, recipientCount: 2 });
    await newBatch(gone, new Date('2019-12-11T10:00:00+09:00'), 80, delivered(2));
    await db.update(surveysTable).set({ deletedAt: new Date() }).where(eq(surveysTable.id, sGone));

    // ── 11월 ──
    const nov = await computeSmsMonthSummary({ month: '2019-11', now: NOW });
    expect(nov.summary.monthKey).toBe('2019-11');
    expect(nov.hasAnySms).toBe(true);
    const novTeamA = nov.summary.teams.find((t) => t.teamId === TEAM_A);
    expect(novTeamA).toMatchObject({
      sent: 10,
      deliveredLms: 6,
      deliveredRcs: 2,
      failed: 1,
      chargedFailed: 1,
      resultPending: 1,
      costKrw: 400,
    });
    expect(nov.summary.total.sent).toBe(10);

    // ── 12월 ──
    const dec = await computeSmsMonthSummary({ month: '2019-12', now: NOW });
    const s = dec.summary;
    expect(s.monthKey).toBe('2019-12');
    expect(s.isCurrent).toBe(false);

    const a = s.teams.find((t) => t.teamId === TEAM_A);
    // 10(확정) + 1(테스트) + 2(대체, 잠정) — 가짜 5통 · 건너뛴 2명은 없다
    expect(a).toMatchObject({ sent: 13, testSent: 1, deliveredLms: 12, resultPending: 1, provisionalBatches: 1 });
    expect(a?.costKrw).toBe(400 + 45 + 2 * 45);
    // 평균 단가는 확정 묶음(11통 · 445원)만
    expect(a?.averageUnitPriceKrw).toBeCloseTo(445 / 11, 5);

    const b = s.teams.find((t) => t.teamId === TEAM_B);
    // 과금 미정 20통(예상 45원) + 지운 설문 2통 확정 80원
    expect(b).toMatchObject({ sent: 22, costKrw: 20 * 45 + 80, provisionalBatches: 1 });

    expect(s.unassigned.surveys).toEqual([{ surveyId: sNone, title: `문자정산-미배정설문-${TAIL}`, sent: 4 }]);
    expect(s.unassigned).toMatchObject({ sent: 4, costKrw: 170 });

    expect(s.total.sent).toBe(13 + 22 + 4);
    expect(s.pendingBatches).toBe(2);
    expect(s.overdueBatches).toBe(1);
    expect(s.canConfirm).toBe(false);
    expect(s.confirmBlock).toBe('pending_batches');

    // 회차별 — 가짜 · 건너뛴 회차는 없고, 지운 설문은 표시가 붙는다
    const campaignIds = s.campaigns.map((c) => c.campaignId);
    expect(campaignIds).toEqual(expect.arrayContaining([decA, testA, fbA, decB, none, gone]));
    expect(campaignIds).not.toContain(fake);
    expect(campaignIds).not.toContain(skipped);
    expect(campaignIds).not.toContain(novA);
    expect(s.campaigns.find((c) => c.campaignId === gone)?.surveyDeleted).toBe(true);
    expect(s.campaigns.find((c) => c.campaignId === fbA)).toMatchObject({ kind: 'fallback', provisional: true, sent: 2 });

    // 달 목록 — 두 달 모두 있고 최근순, 잠정이 든 달 표시
    const keys = dec.months.map((m) => m.monthKey);
    expect(keys.indexOf('2019-12')).toBeLessThan(keys.indexOf('2019-11'));
    const decOption = dec.months.find((m) => m.monthKey === '2019-12');
    expect(decOption?.provisional).toBe(true);
    expect(decOption?.totalCostKrw).toBe(s.total.costKrw);
    expect(dec.months.find((m) => m.monthKey === '2019-11')?.totalCostKrw).toBe(400);
    expect(dec.months.find((m) => m.monthKey === '2020-01')?.isCurrent).toBe(true);
  });

  it('모르는 달 · 문자를 보내지 않은 달은 지금 달로 돌아간다', async () => {
    const bad = await computeSmsMonthSummary({ month: 'nope', now: NOW });
    expect(bad.summary.monthKey).toBe('2020-01');
    expect(bad.summary.isCurrent).toBe(true);
    expect(bad.summary.confirmBlock).toBe('month_not_ended');

    const empty = await computeSmsMonthSummary({ month: '2018-03', now: NOW });
    expect(empty.summary.monthKey).toBe('2020-01');
  });
});
