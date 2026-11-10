/**
 * 보관기한이 지난 설문의 문자 수신자 번호 파기 — sweep_expired_pii() 의 문자 단계(0160) (real local DB).
 *
 * 0160 이 빈 DB 에서 재생된 뒤(`pnpm db:isolated sms_21`) 스윕 함수가 `sms_recipients` 의 번호 세 열
 * (암호문 · blind index · 가린 표시)을 파기 표식으로 바꾸고, 나머지(보낸 본문 · 상태 · 결과)는 남기는지 고정한다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { contactTargets, surveyResponses, surveys as surveysTable } from '@/db/schema';
import {
  type NewSmsRecipient,
  smsCampaigns,
  smsOptoutNumbers,
  smsRecipients,
  smsSendBatches,
} from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { SMS_PHONE_REDACTED_MARKER, smsPhoneDisplay } from '@/lib/sms/phone-redaction';
import { maskPhoneNumber, normalizePhoneDigits } from '@/lib/sms/send-number';
import { PII_REDACTED_MARKER } from '@/lib/survey/pii-retention';
import {
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import { getSmsCampaignDetail, listSmsCampaignRecipients } from '@/server/sms/services/campaigns-read';

import { createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 가장 가까운 지난 낮 12시(KST). 이 스위트의 회차는 실제 회차(가짜 아님)라 발송 단계가 야간에는 미룬다 —
 * 밤에 돌려도 같은 결과가 나오게 발송 단계의 시각을 낮으로 못박는다. 보관기한은 지금 기준 ±하루라
 * 「오늘」의 낮이어야 기한 판정이 어긋나지 않는다.
 */
function lastNoonKst(): Date {
  const now = Date.now();
  const kstDay = Math.floor((now + KST_OFFSET_MS) / DAY_MS);
  const noon = kstDay * DAY_MS - KST_OFFSET_MS + 12 * 60 * 60 * 1000;
  return new Date(noon > now ? noon - DAY_MS : noon);
}

run('보관기한이 지난 문자 수신자 번호 파기 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      // 회차 · 묶음 · 수신자 · 응답은 설문 CASCADE 로 함께 지워진다.
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  /** retention: 'expired' = 어제 끝남 · 'future' = 내일 끝남 · 'none' = 기한 없음 */
  async function newSurvey(
    retention: 'expired' | 'future' | 'none',
    opts: { softDeleted?: boolean } = {},
  ): Promise<string> {
    const piiRetentionUntil =
      retention === 'none'
        ? null
        : new Date(Date.now() + (retention === 'expired' ? -DAY_MS : DAY_MS));
    const [survey] = await db
      .insert(surveysTable)
      .values({
        title: '문자-파기-테스트-설문',
        piiRetentionUntil,
        deletedAt: opts.softDeleted ? new Date() : null,
      })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  let runSeq = 0;
  async function newCampaign(
    surveyId: string,
    opts: { isTest?: boolean; simulated?: boolean; status?: 'queued' | 'sending' | 'completed' } = {},
  ): Promise<{ campaignId: string; batchId: string }> {
    runSeq += 1;
    const [campaign] = await db
      .insert(smsCampaigns)
      .values({
        surveyId,
        runNumber: runSeq,
        isTest: opts.isTest ?? false,
        simulated: opts.simulated ?? false,
        status: opts.status ?? 'completed',
        titleSnapshot: '설문 안내',
        bodySnapshot: '메가리서치입니다.',
        buttonLabelSnapshot: '설문하러 가기',
      })
      .returning({ id: smsCampaigns.id });
    if (!campaign) throw new Error('campaign 삽입 실패');
    const [batch] = await db
      .insert(smsSendBatches)
      .values({ campaignId: campaign.id })
      .returning({ id: smsSendBatches.id });
    if (!batch) throw new Error('batch 삽입 실패');
    return { campaignId: campaign.id, batchId: batch.id };
  }

  let residSeq = 0;
  /** 조사 대상 한 명 — 발송 단계는 대상이 지워진 수신자를 건너뛰므로, 발송까지 가는 테스트는 대상을 둔다. */
  async function newTarget(surveyId: string): Promise<string> {
    residSeq += 1;
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid: residSeq,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { 업체명: `${residSeq}번상사` },
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    return target.id;
  }

  /** 아직 나가지 않은(대기) 수신자의 열 값 */
  const QUEUED = {
    status: 'queued',
    solapiMessageId: null,
    statusCode: null,
    deliveryChannel: null,
    sentAt: null,
    deliveredAt: null,
  } as const;

  /** 받음으로 끝난 수신자 한 줄. phone 은 가짜 번호(`010-0000-NNNN`) */
  async function newRecipient(
    ids: { campaignId: string; batchId: string },
    phone: string,
    overrides: Partial<NewSmsRecipient> = {},
  ) {
    const digits = normalizePhoneDigits(phone);
    const [row] = await db
      .insert(smsRecipients)
      .values({
        campaignId: ids.campaignId,
        batchId: ids.batchId,
        inviteTokenSnapshot: randomUUID(),
        phoneCipher: encryptPii(digits),
        phoneBlindIndex: blindIndex('mobile', digits),
        phoneMask: maskPhoneNumber(digits),
        phoneColumnKey: '담당자 휴대폰',
        sentTitle: '가나상사 설문 안내',
        sentBody: '담당1님, 메가리서치입니다.\n설문하러 가기: https://survey.example.kr/s/abc',
        status: 'delivered',
        solapiMessageId: `msg-${randomUUID()}`,
        statusCode: '4000',
        deliveryChannel: 'lms',
        sentAt: new Date('2026-11-01T01:00:00Z'),
        deliveredAt: new Date('2026-11-01T01:00:05Z'),
        ...overrides,
      })
      .returning();
    if (!row) throw new Error('recipient 삽입 실패');
    return row;
  }

  async function loadRecipient(id: string) {
    const [row] = await db.select().from(smsRecipients).where(eq(smsRecipients.id, id));
    if (!row) throw new Error('수신자 없음');
    return row;
  }

  const sweep = () => db.execute(sql`SELECT sweep_expired_pii()`);

  /** 설문의 보관기한을 실사 도중에 고친다 — 연장 · 단축은 즉시 반영된다. */
  const setRetention = (surveyId: string, to: 'expired' | 'future') =>
    db
      .update(surveysTable)
      .set({ piiRetentionUntil: new Date(Date.now() + (to === 'expired' ? -DAY_MS : DAY_MS)) })
      .where(eq(surveysTable.id, surveyId));

  // ───────────────────────────────────────────────────────────────────────────
  // 파기 대상
  // ───────────────────────────────────────────────────────────────────────────

  it('보관기한이 지난 설문의 문자 수신자 번호 열이 스윕 뒤 파기 표식이다 — 암호문 · 가린 표시는 표식, blind index 는 NULL', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    const before = await newRecipient(ids, '010-0000-0001');
    expect(before.phoneCipher).toMatch(/^v\d+:/);
    expect(before.phoneBlindIndex).not.toBeNull();
    expect(before.phoneMask).toBe('010-****-0001');

    await sweep();

    const after = await loadRecipient(before.id);
    expect(after.phoneCipher).toBe(SMS_PHONE_REDACTED_MARKER);
    expect(after.phoneMask).toBe(SMS_PHONE_REDACTED_MARKER);
    expect(after.phoneBlindIndex).toBeNull();
    // SQL 의 글자가 앱 상수와 같은 값이어야 읽는 자리가 알아본다.
    expect(after.phoneCipher).toBe(PII_REDACTED_MARKER);
  });

  it('보낸 본문 · 상태 · 결과 · 열 이름 · 시각은 그대로 남는다 — 번호 세 열만 바뀐다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    const delivered = await newRecipient(ids, '010-0000-0002');
    const failed = await newRecipient(ids, '010-0000-0003', {
      status: 'failed',
      statusCode: '3032',
      failureCategory: 'dead_number',
      deliveryChannel: null,
      errorReason: null,
      deliveredAt: null,
      failedAt: new Date('2026-11-01T01:00:07Z'),
    });

    await sweep();

    for (const before of [delivered, failed]) {
      const after = await loadRecipient(before.id);
      expect({
        ...after,
        phoneCipher: before.phoneCipher,
        phoneBlindIndex: before.phoneBlindIndex,
        phoneMask: before.phoneMask,
      }).toEqual(before);
    }
    // 회차 · 묶음도 건드리지 않는다.
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, ids.campaignId));
    expect(campaign).toMatchObject({ titleSnapshot: '설문 안내', bodySnapshot: '메가리서치입니다.' });
  });

  it('다시 돌려도 같다(멱등) — 이미 파기된 줄은 다시 쓰지 않는다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    const row = await newRecipient(ids, '010-0000-0004');

    await sweep();
    const first = await db.execute<{ xmin: string }>(
      sql`SELECT xmin::text AS xmin FROM sms_recipients WHERE id = ${row.id}`,
    );
    const afterFirst = await loadRecipient(row.id);

    await sweep();
    const second = await db.execute<{ xmin: string }>(
      sql`SELECT xmin::text AS xmin FROM sms_recipients WHERE id = ${row.id}`,
    );
    expect(await loadRecipient(row.id)).toEqual(afterFirst);
    // 행 버전이 그대로다 — 두 번째 스윕은 이 줄을 UPDATE 하지 않았다.
    expect([...second][0]?.xmin).toBe([...first][0]?.xmin);
  });

  it('blind index 가 처음부터 없던 수신자 · 일부 열만 표식인 수신자도 세 열이 전부 파기된다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    const noBlind = await newRecipient(ids, '010-0000-0005', { phoneBlindIndex: null });
    const half = await newRecipient(ids, '010-0000-0006', { phoneCipher: SMS_PHONE_REDACTED_MARKER });

    await sweep();

    for (const id of [noBlind.id, half.id]) {
      expect(await loadRecipient(id)).toMatchObject({
        phoneCipher: SMS_PHONE_REDACTED_MARKER,
        phoneBlindIndex: null,
        phoneMask: SMS_PHONE_REDACTED_MARKER,
      });
    }
  });

  it('테스트 파티션의 회차 · 가짜 발송 회차 · 휴지통에 든 설문의 수신자도 같은 스윕을 탄다', async () => {
    const surveyId = await newSurvey('expired');
    const testFake = await newRecipient(
      await newCampaign(surveyId, { isTest: true, simulated: true }),
      '010-0000-0007',
    );
    const deletedSurveyId = await newSurvey('expired', { softDeleted: true });
    const inTrash = await newRecipient(await newCampaign(deletedSurveyId), '010-0000-0008');

    await sweep();

    for (const id of [testFake.id, inTrash.id]) {
      expect(await loadRecipient(id)).toMatchObject({
        phoneCipher: SMS_PHONE_REDACTED_MARKER,
        phoneBlindIndex: null,
        phoneMask: SMS_PHONE_REDACTED_MARKER,
      });
    }
  });

  it('조사 대상이 지워진 수신자(contact_target_id NULL)도 설문의 기한을 따라 파기된다 — 회차로 설문을 찾는다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    const orphan = await newRecipient(ids, '010-0000-0009', { contactTargetId: null });

    await sweep();

    expect((await loadRecipient(orphan.id)).phoneCipher).toBe(SMS_PHONE_REDACTED_MARKER);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 파기 대상이 아닌 것
  // ───────────────────────────────────────────────────────────────────────────

  it('기한 전 설문 · 기한 없는 설문의 기록은 그대로다', async () => {
    const futureSurveyId = await newSurvey('future');
    const noneSurveyId = await newSurvey('none');
    const expiredSurveyId = await newSurvey('expired');
    const future = await newRecipient(await newCampaign(futureSurveyId), '010-0000-0011');
    const none = await newRecipient(await newCampaign(noneSurveyId), '010-0000-0012');
    const expired = await newRecipient(await newCampaign(expiredSurveyId), '010-0000-0013');

    await sweep();

    expect(await loadRecipient(future.id)).toEqual(future);
    expect(await loadRecipient(none.id)).toEqual(none);
    // 같은 스윕이 기한 지난 설문은 파기했다 — 위 둘이 「스윕이 안 돌아서」 남은 것이 아니다.
    expect((await loadRecipient(expired.id)).phoneCipher).toBe(SMS_PHONE_REDACTED_MARKER);
  });

  it('스윕은 문자 수신거부 번호 목록(sms_optout_numbers)을 건드리지 않는다 — 함수 본문이 그 표를 가리키지 않는다', async () => {
    const rows = await db.execute<{ def: string }>(
      sql`SELECT pg_get_functiondef('public.sweep_expired_pii()'::regprocedure) AS def`,
    );
    const def = [...rows][0]?.def ?? '';
    // 문자 단계가 실제로 들어 있는 본문을 읽었는지부터 확인한다.
    expect(def).toContain('sms_recipients');
    expect(def).not.toContain('sms_optout');
    // 문자 표 가운데 쓰는 것은 수신자 표 하나다 — 회차는 설문을 찾는 데만 쓴다.
    expect(def.match(/UPDATE\s+sms_\w+/g)).toEqual(['UPDATE sms_recipients']);
  });

  it('수신거부 번호 행은 스윕 뒤에도 그대로다 — 같은 번호로 나간 기한 지난 설문의 수신자 기록만 파기된다', async () => {
    // 이 스위트만 쓰는 번호 대역(010-0022-NNNN) — 전사 공통 표라 다른 스위트의 대상 번호를 넣지 않는다.
    const phones = ['010-0022-0001', '010-0022-0002', '010-0022-0003'] as const;
    const blinds = phones.map((p) => blindIndex('mobile', normalizePhoneDigits(p)));
    const clear = () => db.delete(smsOptoutNumbers).where(inArray(smsOptoutNumbers.phoneBlindIndex, blinds));
    await clear();
    try {
      // 들어온 길 셋(엑셀 들여오기 · 솔라피 080 · 발송 결과) 모두, 등록일은 보관기한보다 훨씬 전이다.
      const longAgo = new Date('2020-01-01T00:00:00Z');
      const sources = ['import', 'solapi_080', 'send_result'] as const;
      await db.insert(smsOptoutNumbers).values(
        phones.map((phone, i) => {
          const digits = normalizePhoneDigits(phone);
          return {
            phoneBlindIndex: blindIndex('mobile', digits),
            phoneCipher: encryptPii(digits),
            phoneMask: maskPhoneNumber(digits),
            source: sources[i]!,
            registeredAt: longAgo,
            createdAt: longAgo,
          };
        }),
      );
      const loadOptouts = () =>
        db
          .select()
          .from(smsOptoutNumbers)
          .where(inArray(smsOptoutNumbers.phoneBlindIndex, blinds))
          .orderBy(smsOptoutNumbers.phoneMask);
      const before = await loadOptouts();
      expect(before).toHaveLength(3);

      // 같은 번호로 나간 수신자 기록 — 기한이 지난 설문의 것(그중 하나는 080 수신거부로 끝난 줄).
      const surveyId = await newSurvey('expired');
      const ids = await newCampaign(surveyId);
      const delivered = await newRecipient(ids, phones[0]);
      const optedOut = await newRecipient(ids, phones[2], {
        status: 'failed',
        statusCode: '3061',
        failureCategory: 'optout',
        deliveryChannel: null,
        deliveredAt: null,
        failedAt: new Date('2026-11-01T01:00:07Z'),
      });

      await sweep();

      // 수신자 기록의 번호는 파기됐다 — 스윕이 실제로 돌았다.
      expect((await loadRecipient(delivered.id)).phoneCipher).toBe(SMS_PHONE_REDACTED_MARKER);
      expect((await loadRecipient(optedOut.id)).phoneBlindIndex).toBeNull();
      // 수신거부 번호는 행 수 · 모든 열이 그대로다 — 거부 의사는 설문의 보관기한과 무관하게 남는다.
      const after = await loadOptouts();
      expect(after).toEqual(before);
      for (const row of after) {
        expect(row.phoneCipher).toMatch(/^v\d+:/);
        expect(row.phoneCipher).not.toBe(SMS_PHONE_REDACTED_MARKER);
        expect(row.phoneMask).toMatch(/^010-\*{4}-000\d$/);
      }
    } finally {
      await clear();
    }
  });

  it('문자 단계를 더해도 응답의 암호문 파기는 그대로 돈다', async () => {
    const surveyId = await newSurvey('expired');
    const responseId = randomUUID();
    await db.insert(surveyResponses).values({
      id: responseId,
      surveyId,
      questionResponses: { q1: 'v1:top-level-cipher', t1: { c1: 'v1:cell-cipher', c2: '서울' }, q3: '평문' },
    });

    await sweep();

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect(row?.questionResponses).toEqual({
      q1: PII_REDACTED_MARKER,
      t1: { c1: PII_REDACTED_MARKER, c2: '서울' },
      q3: '평문',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 파기된 뒤 읽는 자리 · 쓰는 자리
  // ───────────────────────────────────────────────────────────────────────────

  it('파기된 회차의 상세 · 수신자 표 읽기가 깨지지 않고, 번호 칸은 「파기됨」으로 풀린다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId);
    await newRecipient(ids, '010-0000-0021');
    await newRecipient(ids, '010-0000-0022', {
      status: 'failed',
      statusCode: '3032',
      failureCategory: 'dead_number',
      deliveryChannel: null,
      deliveredAt: null,
      failedAt: new Date('2026-11-01T01:00:07Z'),
    });

    await sweep();

    const detail = await getSmsCampaignDetail(surveyId, ids.campaignId, 'real');
    expect(detail).toMatchObject({ id: ids.campaignId });
    const page = await listSmsCampaignRecipients({ campaignId: ids.campaignId, page: 1, pageSize: 25 });
    expect(page.rows).toHaveLength(2);
    expect(page.rows.map((r) => smsPhoneDisplay(r.phoneMask))).toEqual([
      { text: '파기됨', redacted: true },
      { text: '파기됨', redacted: true },
    ]);
    expect(page.rows.map((r) => [r.phoneColumnKey, r.status]).sort()).toEqual([
      ['담당자 휴대폰', 'delivered'],
      ['담당자 휴대폰', 'failed'],
    ]);
  });

  it('발송되기 전에 파기된 수신자에게는 문자가 나가지 않는다 — 기한을 다시 늘려도 「번호를 읽지 못함」 실패로 닫히고 회차는 끝난다', async () => {
    const surveyId = await newSurvey('expired');
    const ids = await newCampaign(surveyId, { status: 'queued' });
    const a = await newRecipient(ids, '010-0000-0031', {
      ...QUEUED,
      contactTargetId: await newTarget(surveyId),
    });
    const b = await newRecipient(ids, '010-0000-0032', {
      ...QUEUED,
      contactTargetId: await newTarget(surveyId),
    });
    await db
      .update(smsCampaigns)
      .set({ recipientCount: 2 })
      .where(eq(smsCampaigns.id, ids.campaignId));

    await sweep();
    // 기한이 지난 채로는 발송 잡이 수신자를 건너뛴다(sms-send-guards 「회차를 만든 뒤 보관기한이
    // 지나면 …」). 여기서 보는 것은 그 뒤의 막 — 번호가 파기된 뒤 담당자가 기한을 다시 늘린 경우다.
    // 기한은 살아 있지만 번호는 돌아오지 않는다.
    await setRetention(surveyId, 'future');

    const gateway = createInMemorySmsGateway();
    const deps = { gateway, now: lastNoonKst() };
    await prepareSmsBatchDispatch(ids.batchId, deps);
    await ensureSmsBatchGroup(ids.batchId, deps);
    expect(await addSmsBatchMessages(ids.batchId, deps)).toEqual({ added: 0, adopted: 0, failed: 2 });
    expect(await sendSmsBatch(ids.batchId, deps)).toEqual({ outcome: 'skipped', sent: 0 });

    // 게이트웨이에 번호 자리로 표식이 넘어가지 않았다 — 메시지 넣기 자체가 없다.
    expect(gateway.calls.filter((c) => c.method === 'addMessages')).toEqual([]);
    expect(gateway.calls.filter((c) => c.method === 'sendGroup')).toEqual([]);
    for (const id of [a.id, b.id]) {
      expect(await loadRecipient(id)).toMatchObject({
        status: 'failed',
        failureCategory: 'platform',
        errorReason: '번호를 읽지 못함',
        solapiMessageId: null,
      });
    }
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, ids.campaignId));
    expect(campaign).toMatchObject({ failedCount: 2, sentCount: 0, deliveredCount: 0 });
  });

  it('결과를 기다리는 사이 파기된 수신자도 결과는 받는다 — 재조정은 번호가 아니라 메시지 id 로 짝을 찾는다', async () => {
    // 보낼 때는 기한 안이다(기한이 지난 설문은 발송 잡이 보내지 않는다) — 결과를 기다리는 사이 지난다.
    const surveyId = await newSurvey('future');
    const ids = await newCampaign(surveyId, { status: 'queued' });
    const row = await newRecipient(ids, '010-0000-0041', {
      ...QUEUED,
      contactTargetId: await newTarget(surveyId),
    });
    await db
      .update(smsCampaigns)
      .set({ recipientCount: 1 })
      .where(eq(smsCampaigns.id, ids.campaignId));
    const gateway = createInMemorySmsGateway();
    const deps = { gateway, now: lastNoonKst() };
    await prepareSmsBatchDispatch(ids.batchId, deps);
    await ensureSmsBatchGroup(ids.batchId, deps);
    await addSmsBatchMessages(ids.batchId, deps);
    await sendSmsBatch(ids.batchId, deps);
    expect((await loadRecipient(row.id)).status).toBe('sent');

    await setRetention(surveyId, 'expired');
    await sweep();
    gateway.setResult(row.id, { statusCode: '4000', channel: 'lms' });
    await reconcileSmsBatch(ids.batchId, deps);

    expect(await loadRecipient(row.id)).toMatchObject({
      status: 'delivered',
      deliveryChannel: 'lms',
      phoneCipher: SMS_PHONE_REDACTED_MARKER,
      phoneBlindIndex: null,
      phoneMask: SMS_PHONE_REDACTED_MARKER,
    });
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, ids.campaignId));
    expect(campaign).toMatchObject({ status: 'completed', deliveredCount: 1 });
  });
});
