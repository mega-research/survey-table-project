/**
 * 확정한 문자 달의 설문별 줄 — 확정 뒤 소프트 삭제된 설문은 링크 없는 「지운 설문」(real local DB).
 *
 * 확정 표의 `survey_id` 는 설문 행이 실제로 지워질 때만 NULL 이 된다(FK set null). 설문 삭제는 소프트 삭제라
 * 행이 남으므로, 읽을 때 `surveys.deleted_at` 을 한 번 더 보고 지운 설문이면 id 를 비워 돌려준다 — 화면은 링크를
 * 걸지 않고 「지운 설문」을, 엑셀은 이름 뒤에 「(지운 설문)」을 적는다. 휴지통에서 되살리면 다시 링크가 선다
 * (확정 표는 건드리지 않았으므로).
 *
 * 다른 스위트와 섞이지 않게 아무도 쓰지 않는 먼 해(2015)의 달에 묶음을 둔다. 팀 · 확정은 전역이라 정산 실DB 파일과
 * 줄을 세우고(`billing-realdb-serial`), 확정 줄은 끝나면 지운다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sdb08`). 일반 pnpm test 에서는 스킵.
 */
import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { smsBillingSettlements, surveys as surveysTable } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches } from '@/db/schema/sms';
import { computeSmsMonthSummary } from '@/server/sms/services/month-summary';
import { confirmSmsSettlement } from '@/server/sms/services/settlements';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';
import { deleteBillingTestTeams, insertBillingTestTeams, surveyTeamColumns } from '../helpers/billing-realdb-teams';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const TAIL = randomUUID().slice(0, 8);
const TEAM_A = randomUUID();
const ACTOR = { id: randomUUID(), email: 'sa@example.com' };

/** 2016-01-10 12:00 KST — 2015-12 는 끝난 달 */
const NOW = new Date('2016-01-10T12:00:00+09:00');
const RANGE_START = new Date('2015-01-01T00:00:00+09:00');
const RANGE_END = new Date('2016-12-01T00:00:00+09:00');

run('확정한 문자 달의 지운 설문 (real local DB)', () => {
  serializeBillingRealdbFiles();

  const surveyIds: string[] = [];
  let runSeq = 0;

  beforeAll(async () => {
    await insertBillingTestTeams([{ id: TEAM_A, name: `문자지운설문A-${TAIL}` }]);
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
    await clearSettlements();
    await clearSurveys();
  });

  afterAll(async () => {
    await clearSettlements();
    await clearSurveys();
    await deleteBillingTestTeams([TEAM_A]);
  });

  async function newSurvey(title: string): Promise<string> {
    const [s] = await db
      .insert(surveysTable)
      .values({ title: `${title}-${TAIL}`, ...surveyTeamColumns(TEAM_A) })
      .returning({ id: surveysTable.id });
    if (!s) throw new Error('설문 삽입 실패');
    surveyIds.push(s.id);
    return s.id;
  }

  /** 단체 회차 + 과금이 정해진 묶음 하나 + 받은 수신자 n 명. */
  async function sendTo(surveyId: string, sentAt: Date, delivered: number, chargedAmount: number): Promise<void> {
    runSeq += 1;
    const [c] = await db
      .insert(smsCampaigns)
      .values({
        surveyId,
        runNumber: runSeq,
        kind: 'bulk',
        isTest: false,
        simulated: false,
        titleSnapshot: '안내',
        bodySnapshot: '본문',
        buttonLabelSnapshot: '설문하기',
        status: 'completed',
        recipientCount: delivered,
        estimatedCost: delivered * 45,
      })
      .returning({ id: smsCampaigns.id });
    if (!c) throw new Error('회차 삽입 실패');
    const [b] = await db
      .insert(smsSendBatches)
      .values({ campaignId: c.id, stage: 'sent', solapiGroupId: `G-${randomUUID()}`, chargedAmount, sentAt })
      .returning({ id: smsSendBatches.id });
    if (!b) throw new Error('묶음 삽입 실패');
    await db.insert(smsRecipients).values(
      Array.from({ length: delivered }, () => ({
        campaignId: c.id,
        batchId: b.id,
        phoneCipher: 'cipher',
        phoneMask: '010-****-0000',
        phoneColumnKey: '휴대폰',
        sentTitle: '안내',
        sentBody: '본문',
        sentAt,
        status: 'delivered' as const,
        deliveryChannel: 'lms' as const,
      })),
    );
  }

  it('확정 뒤 소프트 삭제한 설문은 id 없이(링크 없음) 제목 · 숫자 그대로 돌아오고, 되살리면 id 가 돌아온다', async () => {
    const kept = await newSurvey('문자지운설문-남는설문');
    const gone = await newSurvey('문자지운설문-지울설문');
    await sendTo(kept, new Date('2015-12-04T10:00:00+09:00'), 3, 135);
    await sendTo(gone, new Date('2015-12-05T10:00:00+09:00'), 2, 90);

    await confirmSmsSettlement({ month: '2015-12' }, ACTOR, { now: NOW });
    await db.update(surveysTable).set({ deletedAt: new Date() }).where(eq(surveysTable.id, gone));

    const { summary } = await computeSmsMonthSummary({ month: '2015-12', now: NOW });
    expect(summary.settlement).toBeTruthy();
    expect(summary.surveys.find((s) => s.surveyTitle === `문자지운설문-남는설문-${TAIL}`)?.surveyId).toBe(kept);
    expect(summary.surveys.find((s) => s.surveyTitle === `문자지운설문-지울설문-${TAIL}`)).toMatchObject({
      surveyId: null,
      teamId: TEAM_A,
      bulkSent: 2,
      costKrw: 90,
    });
    expect(summary.total.costKrw).toBe(225);

    // 휴지통에서 되살리면 확정 표는 그대로이고 다시 링크가 선다
    await db.update(surveysTable).set({ deletedAt: null }).where(eq(surveysTable.id, gone));
    const back = await computeSmsMonthSummary({ month: '2015-12', now: NOW });
    expect(back.summary.surveys.find((s) => s.surveyTitle === `문자지운설문-지울설문-${TAIL}`)?.surveyId).toBe(gone);
  });
});
