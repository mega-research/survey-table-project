/**
 * 단체 문자 한 번을 가짜 발송으로 끝까지 — 회차 만들기 → 발송 잡 → 재조정 (real local DB).
 *
 * 0182(`sms_campaigns` · `sms_send_batches` · `sms_recipients`)이 빈 DB 에서 재생된 뒤
 * (`pnpm db:isolated sms_11`) 흐름 전체가 실제 표에서 도는지 고정한다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 이 브라우저가 「테스트 데이터 보기」를 켰는가 — 테스트마다 바꾼다(server/data-scope).
const cookieState = vi.hoisted(() => ({ testView: false }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieState.testView && name.startsWith('ops-test-view-') ? { name, value: '1' } : undefined,
  }),
}));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches, smsTemplates } from '@/db/schema/sms';
import { decryptPii, encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { logger } from '@/lib/logger';
import { SMS_OPTOUT_NOTICE } from '@/lib/sms/message';
import type { SmsCampaignBatchEventData } from '@/server/sms/domain/sms-campaign';
import {
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import {
  SmsCampaignInputError,
  SmsCampaignQueueError,
  SmsSendBlockedError,
  createSmsCampaign,
} from '@/server/sms/services/campaigns';
import {
  getSmsCampaignDetail,
  listSmsCampaignRecipients,
  listSmsCampaigns,
  listSmsCandidateIds,
  listSmsCandidates,
} from '@/server/sms/services/campaigns-read';
import { applySmsRecipientResult } from '@/server/sms/services/recipient-transition';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  handleSmsCampaignQueued,
  runSmsBatchDispatch,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';

import { createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';
import { resolvedFilterForTest } from '../helpers/resolved-contact-filter';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';

/** 단계를 그대로 실행하는 가짜 step — 발행한 이벤트를 모은다. */
function fakeStep() {
  const ran: string[] = [];
  const events: { name: string; data: SmsCampaignBatchEventData }[] = [];
  const step: SmsDispatchStep = {
    run: async (id, callback) => {
      ran.push(id);
      return callback();
    },
    sendEvent: async (_id, event) => {
      events.push(event);
    },
  };
  return { step, ran, events };
}

run('단체 문자 가짜 발송 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  let sendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cookieState.testView = false;
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    sendSpy = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      // 회차 · 묶음 · 수신자 · 대상 · 템플릿은 설문 CASCADE 로 함께 지워진다.
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(opts: { testMode?: boolean } = {}): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-단체발송-테스트-설문', testModeEnabled: opts.testMode ?? false })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  async function newTemplate(surveyId: string): Promise<string> {
    const [template] = await db
      .insert(smsTemplates)
      .values({
        surveyId,
        name: '1차 안내',
        title: '{{업체명}} 설문 안내',
        body: '{{담당자}}님, 메가리서치입니다.',
        buttonLabel: '설문하러 가기',
      })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    return template.id;
  }

  /** 조사 대상 한 명 + 휴대폰 열들. phones 는 { 열 키: 번호 } */
  async function newTarget(
    surveyId: string,
    resid: number,
    phones: Record<string, string>,
    opts: { isTest?: boolean; attrs?: Record<string, string> } = {},
  ): Promise<{ id: string; inviteCode: string }> {
    const inviteCode = `c${randomUUID().replace(/-/g, '').slice(0, 9)}`;
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        isTest: opts.isTest ?? false,
        inviteCode,
        attrs: opts.attrs ?? { 업체명: `${resid}번상사`, 담당자: `담당${resid}` },
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    for (const [columnKey, phone] of Object.entries(phones)) {
      await db.insert(contactPii).values({
        contactTargetId: target.id,
        fieldType: 'mobile',
        columnKey,
        cipher: encryptPii(phone),
        blindIndex: blindIndex('mobile', phone),
        maskHint: maskHint('mobile', phone),
      });
    }
    return { id: target.id, inviteCode };
  }

  async function loadCampaign(campaignId: string) {
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, campaignId));
    if (!campaign) throw new Error('회차 없음');
    return campaign;
  }

  async function loadBatch(campaignId: string) {
    const batches = await db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, campaignId));
    expect(batches).toHaveLength(1);
    return batches[0]!;
  }

  async function loadRecipients(campaignId: string) {
    return db
      .select({
        recipient: smsRecipients,
        resid: contactTargets.resid,
      })
      .from(smsRecipients)
      .leftJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.campaignId, campaignId))
      .orderBy(asc(contactTargets.resid));
  }

  async function loadOnlyRecipient(campaignId: string) {
    const rows = await loadRecipients(campaignId);
    expect(rows).toHaveLength(1);
    return rows[0]!.recipient;
  }

  function createInput(surveyId: string, smsTemplateId: string, contactTargetIds: string[]) {
    return { surveyId, smsTemplateId, contactTargetIds, requestId: randomUUID() };
  }

  /** 회차 만들기가 낸 큐 이벤트의 payload */
  function queuedEvents(): SmsCampaignBatchEventData[] {
    return sendSpy.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: SmsCampaignBatchEventData }).data,
    );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 끝까지 한 번
  // ───────────────────────────────────────────────────────────────────────────

  it('단체 발송 → 문자 회차가 생기고 → 수신자마다 가짜 결과로 상태가 정해져 회차 상세에 보인다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    // 번호 끝자리 1 LMS 로 받음(기본) · 2 RCS 로 받음 · 3 없는 번호 · 4 시간초과
    const targets = await Promise.all([
      newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }),
      newTarget(surveyId, 2, { 휴대폰: '010-0000-0002' }),
      newTarget(surveyId, 3, { 휴대폰: '010-0000-0003' }),
      newTarget(surveyId, 4, { 휴대폰: '010-0000-0004' }),
    ]);

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, targets.map((t) => t.id)),
      USER_ID,
    );
    expect(created).toMatchObject({ recipientCount: 4, excludedCount: 0, simulated: true });

    const batch = await loadBatch(created.campaignId);
    expect(queuedEvents()).toEqual([{ campaignId: created.campaignId, surveyId, batchId: batch.id }]);
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'queued',
      kind: 'bulk',
      runNumber: 1,
      isTest: false,
      simulated: true,
      fallbackEnabled: true,
      recipientCount: 4,
      titleSnapshot: '{{업체명}} 설문 안내',
      senderNumberSnapshot: '',
      createdBy: USER_ID,
    });

    // 발송 잡 — 운영의 가짜 발송기(자기 상태 없이 우리 표를 읽는다)로 끝까지.
    const { step, ran, events } = fakeStep();
    const result = await runSmsBatchDispatch(queuedEvents()[0]!, step);
    expect(ran).toEqual(['prepare', 'ensure-group', 'add-messages', 'send', 'reconcile-simulated']);
    expect(result).toMatchObject({
      skipped: false,
      simulated: true,
      add: { added: 4, adopted: 0, failed: 0 },
      send: { outcome: 'sent', sent: 4 },
      reconcile: { checked: 4, updated: 4 },
    });
    expect(events).toEqual([
      {
        name: 'sms/campaign.dispatched',
        data: { campaignId: created.campaignId, surveyId, batchId: batch.id },
      },
    ]);

    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 4,
      deliveredCount: 2,
      failedCount: 2,
      skippedUnsubscribedCount: 0,
      deliveredRcsCount: 1,
      deliveredLmsCount: 1,
    });
    expect(await loadBatch(created.campaignId)).toMatchObject({ stage: 'sent' });

    const rows = await loadRecipients(created.campaignId);
    expect(
      rows.map(({ recipient: r, resid }) => ({
        resid,
        status: r.status,
        statusCode: r.statusCode,
        failureCategory: r.failureCategory,
        deliveryChannel: r.deliveryChannel,
      })),
    ).toEqual([
      { resid: 1, status: 'delivered', statusCode: '4000', failureCategory: null, deliveryChannel: 'lms' },
      { resid: 2, status: 'delivered', statusCode: '4000', failureCategory: null, deliveryChannel: 'rcs' },
      { resid: 3, status: 'failed', statusCode: '3032', failureCategory: 'dead_number', deliveryChannel: null },
      { resid: 4, status: 'failed', statusCode: '3040', failureCategory: 'timeout', deliveryChannel: null },
    ]);

    // 화면이 읽는 얼굴 — 목록 · 상세 · 수신자 표
    const list = await listSmsCampaigns(surveyId, 'real');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: created.campaignId,
      simulated: true,
      status: 'completed',
      recipientCount: 4,
      deliveredCount: 2,
      failedCount: 2,
    });
    expect(await getSmsCampaignDetail(surveyId, created.campaignId, 'real')).toMatchObject({
      simulated: true,
      deliveredRcsCount: 1,
      deliveredLmsCount: 1,
    });
    // 다른 파티션 · 다른 설문에서는 없는 회차다
    expect(await getSmsCampaignDetail(surveyId, created.campaignId, 'test')).toBeNull();
    expect(await getSmsCampaignDetail(randomUUID(), created.campaignId, 'real')).toBeNull();

    const page = await listSmsCampaignRecipients({
      campaignId: created.campaignId,
      page: 1,
      pageSize: 20,
    });
    expect(page.total).toBe(4);
    expect(page.rows.map((r) => [r.resid, r.phoneMask, r.phoneColumnKey, r.status])).toEqual([
      [1, '010-****-0001', '휴대폰', 'delivered'],
      [2, '010-****-0002', '휴대폰', 'delivered'],
      [3, '010-****-0003', '휴대폰', 'failed'],
      [4, '010-****-0004', '휴대폰', 'failed'],
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 수신자 기록 — 번호 평문 없음 · 보낸 본문 고정
  // ───────────────────────────────────────────────────────────────────────────

  it('수신자 기록에 번호 평문이 없다 — 암호문 · blind index · 가린 표시 · 열 키만. 보낸 본문은 수신자별로 저장된다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(
      surveyId,
      1,
      { 휴대폰: '010-0000-5678' },
      { attrs: { 업체명: '가나상사', 담당자: '홍길동' } },
    );

    const created = await createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    const recipient = await loadOnlyRecipient(created.campaignId);

    expect(recipient.phoneMask).toBe('010-****-5678');
    expect(recipient.phoneColumnKey).toBe('휴대폰');
    expect(recipient.phoneBlindIndex).toBe(blindIndex('mobile', '010-0000-5678'));
    expect(decryptPii(recipient.phoneCipher)).toBe('01000005678');
    // 어느 열에도 번호 평문(하이픈 유무 모두)이 없다
    const serialized = JSON.stringify(recipient);
    expect(serialized).not.toContain('01000005678');
    expect(serialized).not.toContain('010-0000-5678');
    expect(JSON.stringify(await loadCampaign(created.campaignId))).not.toContain('5678');

    // 보낸 본문 — 치환된 제목과 링크 줄 · 수신거부 문구까지 붙은 최종 본문
    expect(recipient.sentTitle).toBe('가나상사 설문 안내');
    expect(recipient.sentBody).toBe(
      [
        '홍길동님, 메가리서치입니다.',
        `설문하러 가기\n${LINK_BASE}/i/${target.inviteCode}`,
        SMS_OPTOUT_NOTICE,
      ].join('\n\n'),
    );
  });

  it('번호가 없는 대상 · 휴대폰 번호 모양이 아닌 대상은 수신자로 들어가지 않고, 번호는 열 키 오름차순 첫 칸이다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const two = await newTarget(surveyId, 1, {
      '나 휴대폰': '010-0000-0022',
      '가 휴대폰': '010-0000-0011',
    });
    const none = await newTarget(surveyId, 2, {});
    const landline = await newTarget(surveyId, 3, { 휴대폰: '02-000-0001' });

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [two.id, none.id, landline.id]),
      USER_ID,
    );
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 2 });
    const rows = await loadRecipients(created.campaignId);
    expect(rows.map((r) => [r.recipient.contactTargetId, r.recipient.phoneColumnKey, r.recipient.phoneMask])).toEqual([
      [two.id, '가 휴대폰', '010-****-0011'],
    ]);
  });

  it('보낼 수 있는 수신자가 한 명도 없으면 회차를 만들지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const none = await newTarget(surveyId, 1, {});

    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [none.id]), USER_ID),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 중복 방지 — 유일 제약 · 발송 버튼 연타
  // ───────────────────────────────────────────────────────────────────────────

  it('같은 회차 · 같은 대상의 수신자는 DB 유일 제약으로 하나다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const created = await createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    const recipient = await loadOnlyRecipient(created.campaignId);

    await expect(
      db.insert(smsRecipients).values({
        campaignId: recipient.campaignId,
        contactTargetId: target.id,
        phoneCipher: recipient.phoneCipher,
        phoneMask: recipient.phoneMask,
        phoneColumnKey: recipient.phoneColumnKey,
        sentTitle: recipient.sentTitle,
        sentBody: recipient.sentBody,
      }),
    ).rejects.toThrow();
    expect(await loadRecipients(created.campaignId)).toHaveLength(1);
  });

  it('어휘 밖 상태 · 실패 분류 · 받은 방식은 CHECK 가 막는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const created = await createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    const where = eq(smsRecipients.campaignId, created.campaignId);

    await expect(db.update(smsRecipients).set({ status: 'opened' as never }).where(where)).rejects.toThrow();
    await expect(
      db.update(smsRecipients).set({ failureCategory: 'bounced' as never }).where(where),
    ).rejects.toThrow();
    await expect(
      db.update(smsRecipients).set({ deliveryChannel: 'sms' as never }).where(where),
    ).rejects.toThrow();
    await expect(
      db.update(smsCampaigns).set({ status: 'draft' as never }).where(eq(smsCampaigns.id, created.campaignId)),
    ).rejects.toThrow();
    await expect(
      db.update(smsCampaigns).set({ kind: 'resend' as never }).where(eq(smsCampaigns.id, created.campaignId)),
    ).rejects.toThrow();
    await expect(
      db.update(smsSendBatches).set({ stage: 'done' as never }).where(eq(smsSendBatches.campaignId, created.campaignId)),
    ).rejects.toThrow();
  });

  it('발송 버튼을 연타해도(같은 요청이 동시에 둘) 회차는 하나다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const targets = await Promise.all([
      newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }),
      newTarget(surveyId, 2, { 휴대폰: '010-0000-0005' }),
    ]);
    const input = createInput(surveyId, templateId, targets.map((t) => t.id));

    const [first, second] = await Promise.all([
      createSmsCampaign(input, USER_ID),
      createSmsCampaign(input, USER_ID),
    ]);
    expect(second.campaignId).toBe(first.campaignId);
    expect(second).toEqual(first);

    const campaigns = await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId));
    expect(campaigns).toHaveLength(1);
    expect(await loadRecipients(first.campaignId)).toHaveLength(2);
    expect(await db.select().from(smsSendBatches).where(eq(smsSendBatches.campaignId, first.campaignId))).toHaveLength(1);

    // 끊긴 통신 뒤 같은 요청으로 다시 — 여전히 하나
    const again = await createSmsCampaign(input, USER_ID);
    expect(again.campaignId).toBe(first.campaignId);
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toHaveLength(1);

    // 다른 요청이면 다음 회차 번호로 따로 생긴다
    const next = await createSmsCampaign(
      createInput(surveyId, templateId, targets.map((t) => t.id)),
      USER_ID,
    );
    expect(next.campaignId).not.toBe(first.campaignId);
    expect((await loadCampaign(next.campaignId)).runNumber).toBe(2);
  });

  it('같은 요청 식별자를 가진 회차를 DB 가 둘 받지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const created = await createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    const campaign = await loadCampaign(created.campaignId);

    await expect(
      db.insert(smsCampaigns).values({
        surveyId,
        runNumber: 99,
        clientRequestId: campaign.clientRequestId,
        titleSnapshot: 't',
        bodySnapshot: 'b',
        buttonLabelSnapshot: 'l',
      }),
    ).rejects.toThrow();
  });

  it('큐에 올리지 못하면 회차는 대기로 남고, 같은 요청으로 다시 하면 새 회차 없이 다시 올린다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const input = createInput(surveyId, templateId, [target.id]);

    sendSpy.mockRejectedValueOnce(new Error('inngest down'));
    await expect(createSmsCampaign(input, USER_ID)).rejects.toBeInstanceOf(SmsCampaignQueueError);
    const [stuck] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId));
    expect(stuck).toMatchObject({ status: 'queued' });

    const retried = await createSmsCampaign(input, USER_ID);
    expect(retried.campaignId).toBe(stuck!.id);
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toHaveLength(1);
    expect(queuedEvents().at(-1)).toMatchObject({ campaignId: stuck!.id });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 발송 잡 — 어느 단계를 다시 돌려도 한 번
  // ───────────────────────────────────────────────────────────────────────────

  async function queuedCampaign(count: number) {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const targets = [];
    for (let i = 1; i <= count; i++) {
      targets.push(await newTarget(surveyId, i, { 휴대폰: `010-0000-00${i}5` }));
    }
    const created = await createSmsCampaign(
      createInput(surveyId, templateId, targets.map((t) => t.id)),
      USER_ID,
    );
    const batch = await loadBatch(created.campaignId);
    return { surveyId, campaignId: created.campaignId, batchId: batch.id, targets };
  }

  it('단계를 전부 두 번씩 돌려도 그룹은 하나, 수신자는 그룹에 한 번, 건수도 한 번만 움직인다', async () => {
    const { campaignId, batchId } = await queuedCampaign(3);
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };

    await prepareSmsBatchDispatch(batchId);
    await prepareSmsBatchDispatch(batchId);
    const g1 = await ensureSmsBatchGroup(batchId, deps);
    const g2 = await ensureSmsBatchGroup(batchId, deps);
    expect(g2).toEqual({ groupId: g1.groupId, created: false });
    expect(gateway.groupIds()).toEqual([g1.groupId]);

    expect(await addSmsBatchMessages(batchId, deps)).toEqual({ added: 3, adopted: 0, failed: 0 });
    expect(await addSmsBatchMessages(batchId, deps)).toEqual({ added: 0, adopted: 0, failed: 0 });
    expect(gateway.messagesIn(g1.groupId)).toHaveLength(3);
    expect(gateway.duplicateRecipientIds(g1.groupId)).toEqual([]);

    expect(await sendSmsBatch(batchId, deps)).toEqual({ outcome: 'sent', sent: 3 });
    // 발송된 묶음을 다시 보내라고 해도 서비스를 다시 부르지 않는다
    expect(await sendSmsBatch(batchId, deps)).toEqual({ outcome: 'skipped', sent: 0 });
    expect(await addSmsBatchMessages(batchId, deps)).toEqual({ added: 0, adopted: 0, failed: 0 });
    expect(gateway.calls.filter((c) => c.method === 'sendGroup')).toHaveLength(1);

    expect(await reconcileSmsBatch(batchId, deps)).toMatchObject({ checked: 3, updated: 3, remaining: 0 });
    expect(await reconcileSmsBatch(batchId, deps)).toMatchObject({ checked: 3, updated: 0, remaining: 0 });

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      recipientCount: 3,
      sentCount: 3,
      deliveredCount: 3,
      failedCount: 0,
    });
    // 발송이 끝난 묶음의 이벤트가 다시 와도 잡은 아무것도 하지 않는다
    const again = fakeStep();
    expect(
      await runSmsBatchDispatch({ campaignId, surveyId: 'unused', batchId }, again.step),
    ).toEqual({ skipped: true, batchId });
    expect(again.ran).toEqual(['prepare']);
  });

  it('메시지를 넣은 뒤 응답이 끊겨 다시 돌아도 같은 수신자를 두 번 넣지 않는다', async () => {
    const { batchId } = await queuedCampaign(3);
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };
    await prepareSmsBatchDispatch(batchId);
    const { groupId } = await ensureSmsBatchGroup(batchId, deps);

    // 서비스에는 셋 다 들어갔는데 응답을 받지 못했다 — 우리 표에는 메시지 id 가 없다
    gateway.loseNextAddResponse();
    await expect(addSmsBatchMessages(batchId, deps)).rejects.toThrow();
    expect(gateway.messagesIn(groupId)).toHaveLength(3);

    // 다시 돈다 — 그룹을 조회해 이미 든 수신자는 넣지 않고 메시지 id 만 받아 적는다
    expect(await addSmsBatchMessages(batchId, deps)).toEqual({ added: 0, adopted: 3, failed: 0 });
    expect(gateway.messagesIn(groupId)).toHaveLength(3);
    expect(gateway.duplicateRecipientIds(groupId)).toEqual([]);
    const rows = await db.select().from(smsRecipients).where(eq(smsRecipients.batchId, batchId));
    expect(rows.every((r) => r.status === 'sending' && r.solapiMessageId?.startsWith('mem-msg-'))).toBe(true);
  });

  it('「이미 발송됨」을 성공으로 친다 — 발송은 됐는데 적기 전에 죽은 묶음을 다시 돌리면 적기만 마저 한다', async () => {
    const { campaignId, batchId } = await queuedCampaign(2);
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };
    await prepareSmsBatchDispatch(batchId);
    const { groupId } = await ensureSmsBatchGroup(batchId, deps);
    await addSmsBatchMessages(batchId, deps);

    // 서비스에서는 발송됐지만 우리 표의 묶음은 아직 「메시지 넣음」이다
    await gateway.sendGroup(groupId);
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'messages_added' });

    expect(await sendSmsBatch(batchId, deps)).toEqual({ outcome: 'already_sent', sent: 2 });
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'sent' });
    expect(await loadCampaign(campaignId)).toMatchObject({ sentCount: 2 });
    const rows = await db.select().from(smsRecipients).where(eq(smsRecipients.batchId, batchId));
    expect(rows.every((r) => r.status === 'sent')).toBe(true);
  });

  it('잡이 중간 단계에서 실패해 처음부터 다시 돌아도 문자는 한 번만 나간다', async () => {
    const { campaignId, surveyId, batchId } = await queuedCampaign(3);
    const gateway = createInMemorySmsGateway();
    const ops: SmsDispatchOps = {
      prepare: prepareSmsBatchDispatch,
      ensureGroup: (id) => ensureSmsBatchGroup(id, { gateway }),
      addMessages: (id) => addSmsBatchMessages(id, { gateway }),
      send: (id) => sendSmsBatch(id, { gateway }),
      reconcile: (id) => reconcileSmsBatch(id, { gateway }),
    };
    const data = { campaignId, surveyId, batchId };

    gateway.failNext('sendGroup', new Error('network reset'));
    await expect(runSmsBatchDispatch(data, fakeStep().step, ops)).rejects.toThrow('network reset');
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'sending', sentCount: 0 });

    // 저장된 단계 없이 통째로 다시 — 가장 나쁜 경우
    const retry = fakeStep();
    const result = await runSmsBatchDispatch(data, retry.step, ops);
    expect(result).toMatchObject({
      skipped: false,
      add: { added: 0, adopted: 0, failed: 0 },
      send: { outcome: 'sent', sent: 3 },
      reconcile: { checked: 3, updated: 3 },
    });
    expect(gateway.groupIds()).toHaveLength(1);
    const groupId = gateway.groupIds()[0]!;
    expect(gateway.messagesIn(groupId)).toHaveLength(3);
    expect(gateway.duplicateRecipientIds(groupId)).toEqual([]);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 3,
      deliveredCount: 3,
    });
  });

  it('서비스가 넣기를 거부한 수신자는 「우리 쪽 문제」 실패로 닫히고 나머지만 나간다', async () => {
    const { campaignId, batchId } = await queuedCampaign(3);
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };
    const recipients = await db
      .select({ id: smsRecipients.id })
      .from(smsRecipients)
      .where(eq(smsRecipients.batchId, batchId))
      .orderBy(asc(smsRecipients.id));
    gateway.rejectOnAdd(recipients[0]!.id, '1062');

    await prepareSmsBatchDispatch(batchId);
    await ensureSmsBatchGroup(batchId, deps);
    expect(await addSmsBatchMessages(batchId, deps)).toEqual({ added: 2, adopted: 0, failed: 1 });
    expect(await sendSmsBatch(batchId, deps)).toEqual({ outcome: 'sent', sent: 2 });
    await reconcileSmsBatch(batchId, deps);

    const [rejected] = await db.select().from(smsRecipients).where(eq(smsRecipients.id, recipients[0]!.id));
    expect(rejected).toMatchObject({
      status: 'failed',
      statusCode: '1062',
      failureCategory: 'platform',
      solapiMessageId: null,
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 2,
      deliveredCount: 2,
      failedCount: 1,
    });
  });

  it('회차를 만든 뒤 지워진 조사 대상은 발송 직전에 건너뛴다', async () => {
    const { campaignId, batchId, targets } = await queuedCampaign(2);
    await db.delete(contactTargets).where(eq(contactTargets.id, targets[0]!.id));
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };

    const prepared = await prepareSmsBatchDispatch(batchId);
    expect(prepared).toMatchObject({ pending: 1, skipped: 1 });
    const { groupId } = await ensureSmsBatchGroup(batchId, deps);
    await addSmsBatchMessages(batchId, deps);
    await sendSmsBatch(batchId, deps);
    await reconcileSmsBatch(batchId, deps);

    expect(gateway.messagesIn(groupId)).toHaveLength(1);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      recipientCount: 2,
      sentCount: 1,
      deliveredCount: 1,
      skippedUnsubscribedCount: 1,
    });
    const skipped = await db
      .select()
      .from(smsRecipients)
      .where(and(eq(smsRecipients.campaignId, campaignId), eq(smsRecipients.status, 'skipped_unsubscribed')));
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ contactTargetId: null, errorReason: '조사 대상이 삭제됨' });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 결과 전이
  // ───────────────────────────────────────────────────────────────────────────

  it('같은 결과가 두 번 와도, 끝난 수신자에 다른 결과가 와도 건수는 한 번만 움직인다', async () => {
    const { campaignId, batchId } = await queuedCampaign(2);
    const gateway = createInMemorySmsGateway();
    const deps = { gateway };
    await prepareSmsBatchDispatch(batchId);
    await ensureSmsBatchGroup(batchId, deps);
    await addSmsBatchMessages(batchId, deps);
    await sendSmsBatch(batchId, deps);
    const [first] = await db
      .select()
      .from(smsRecipients)
      .where(eq(smsRecipients.batchId, batchId))
      .orderBy(asc(smsRecipients.id));
    const base = { recipientId: first!.id, messageId: first!.solapiMessageId! };

    // 아직 결과 없음 · 짝이 안 맞는 결과 · 없는 수신자는 아무것도 바꾸지 않는다
    expect(await applySmsRecipientResult({ ...base, statusCode: '3000', channel: null })).toEqual({
      changed: false,
      reason: 'pending',
    });
    expect(
      await applySmsRecipientResult({ ...base, messageId: 'other', statusCode: '4000', channel: 'lms' }),
    ).toEqual({ changed: false, reason: 'mismatch' });
    expect(
      await applySmsRecipientResult({ ...base, recipientId: randomUUID(), statusCode: '4000', channel: 'lms' }),
    ).toEqual({ changed: false, reason: 'not_found' });
    expect(await loadCampaign(campaignId)).toMatchObject({ deliveredCount: 0, failedCount: 0 });

    // 동시에 같은 결과 둘 — 하나만 반영된다
    const results = await Promise.all([
      applySmsRecipientResult({ ...base, statusCode: '4000', channel: 'lms' }),
      applySmsRecipientResult({ ...base, statusCode: '4000', channel: 'lms' }),
    ]);
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    // 끝난 수신자에 뒤늦게 다른 결과
    expect(await applySmsRecipientResult({ ...base, statusCode: '3032', channel: null })).toEqual({
      changed: false,
      reason: 'settled',
    });

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      deliveredCount: 1,
      deliveredLmsCount: 1,
      deliveredRcsCount: 0,
      failedCount: 0,
    });
    const [after] = await db.select().from(smsRecipients).where(eq(smsRecipients.id, first!.id));
    expect(after).toMatchObject({ status: 'delivered', statusCode: '4000', deliveryChannel: 'lms' });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 솔라피 키가 없을 때 — 운영은 테스트 모드만 가짜로
  // ───────────────────────────────────────────────────────────────────────────

  it('키 없음 + 운영 + 실 파티션은 「문자 발송이 설정되지 않았습니다」로 막히고 아무것도 쓰지 않는다', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });

    const attempt = createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    await expect(attempt).rejects.toBeInstanceOf(SmsSendBlockedError);
    await expect(attempt).rejects.toThrow('문자 발송이 설정되지 않았습니다');
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('키 없음 + 운영의 테스트 모드는 가짜로 돈다 — 테스트 파티션의 회차에 simulated 표식이 선다', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    cookieState.testView = true;
    const surveyId = await newSurvey({ testMode: true });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }, { isTest: true });

    const created = await createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID);
    expect(created.simulated).toBe(true);
    expect(await loadCampaign(created.campaignId)).toMatchObject({ isTest: true, simulated: true });

    await runSmsBatchDispatch(queuedEvents()[0]!, fakeStep().step);
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'completed',
      simulated: true,
      deliveredCount: 1,
    });
    // 테스트 파티션의 회차는 실데이터 콘솔 목록에 나오지 않는다
    expect(await listSmsCampaigns(surveyId, 'real')).toEqual([]);
    expect(await listSmsCampaigns(surveyId, 'test')).toHaveLength(1);
  });

  it('테스트 데이터 보기를 켠 화면에서 고른 대상은 실 파티션 회차로 강등되지 않는다', async () => {
    const surveyId = await newSurvey({ testMode: true });
    const templateId = await newTemplate(surveyId);
    const testTarget = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }, { isTest: true });

    // 화면을 연 뒤 보기를 껐다 — 지금 쓰기 파티션은 실데이터인데 고른 대상은 테스트 대상이다
    cookieState.testView = false;
    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [testTarget.id]), USER_ID),
    ).rejects.toThrow('운영 모드가 변경되었습니다');
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toEqual([]);
  });

  it('필터를 해석하지 못하면 회차 만들기가 거부된다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });

    await expect(
      createSmsCampaign(
        {
          ...createInput(surveyId, templateId, [target.id]),
          // 지워진 컨택원을 가리키는 조건 — 버리면 화면이 보여 준 명단보다 넓어진다
          filterSnapshot: {
            clauses: [{ source: 'system.contact_owner', value: randomUUID(), op: null }],
          },
        },
        USER_ID,
      ),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toEqual([]);
  });

  it('다른 설문의 템플릿 · 지운 템플릿으로는 회차를 만들 수 없다', async () => {
    const surveyId = await newSurvey();
    const otherSurveyId = await newSurvey();
    const otherTemplateId = await newTemplate(otherSurveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });

    await expect(
      createSmsCampaign(createInput(surveyId, otherTemplateId, [target.id]), USER_ID),
    ).rejects.toThrow('선택한 문자 템플릿을 찾을 수 없습니다');

    const templateId = await newTemplate(surveyId);
    await db.update(smsTemplates).set({ deletedAt: new Date() }).where(eq(smsTemplates.id, templateId));
    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [target.id]), USER_ID),
    ).rejects.toThrow('선택한 문자 템플릿을 찾을 수 없습니다');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 마법사 — 대상 후보
  // ───────────────────────────────────────────────────────────────────────────

  it('마법사의 대상 표는 콘솔 파티션의 조사 대상을 시스템ID 순으로, 번호는 마스킹 힌트로만 준다', async () => {
    const surveyId = await newSurvey();
    const withPhone = await newTarget(surveyId, 2, { 휴대폰: '010-0000-0001' });
    const noPhone = await newTarget(surveyId, 1, {});
    const responded = await newTarget(surveyId, 3, { 휴대폰: '010-0000-0002' });
    await newTarget(surveyId, 1, { 휴대폰: '010-0000-0009' }, { isTest: true });
    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, responded.id));
    const base = { surveyId, scope: 'real' as const, filter: resolvedFilterForTest() };

    const all = await listSmsCandidates({ ...base, unrespondedOnly: false, page: 1, pageSize: 20 });
    expect(all.total).toBe(3);
    expect(all.rows.map((r) => [r.id, r.resid, r.phoneMasked])).toEqual([
      [noPhone.id, 1, ''],
      [withPhone.id, 2, '010-00...'],
      [responded.id, 3, '010-00...'],
    ]);
    // 번호 평문은 어느 행에도 없다
    expect(JSON.stringify(all.rows)).not.toContain('0000-0001');
    expect(JSON.stringify(all.rows)).not.toContain('01000000001');

    const unresponded = await listSmsCandidates({ ...base, unrespondedOnly: true, page: 1, pageSize: 20 });
    expect(unresponded.rows.map((r) => r.id)).toEqual([noPhone.id, withPhone.id]);
    expect(await listSmsCandidateIds({ ...base, unrespondedOnly: true, limit: 10 })).toEqual([
      noPhone.id,
      withPhone.id,
    ]);
    // 쪽 번호가 범위를 넘으면 마지막 쪽으로 맞춘다
    const clamped = await listSmsCandidates({ ...base, unrespondedOnly: false, page: 9, pageSize: 2 });
    expect(clamped.page).toBe(2);
    expect(clamped.rows.map((r) => r.id)).toEqual([responded.id]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 개인정보 — 로그
  // ───────────────────────────────────────────────────────────────────────────

  it('로그에 번호 · 본문 · 개인 링크가 실리지 않는다', async () => {
    const logged: unknown[] = [];
    const capture = (...args: unknown[]) => {
      logged.push(args);
    };
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(capture as never);
    }
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);

    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const targets = await Promise.all([
      newTarget(surveyId, 1, { 휴대폰: '010-0000-7771' }, { attrs: { 업체명: '비밀상사', 담당자: '홍길동' } }),
      newTarget(surveyId, 2, { 휴대폰: '010-0000-7773' }, { attrs: { 업체명: '숨은상사', 담당자: '성춘향' } }),
    ]);
    const created = await createSmsCampaign(
      createInput(surveyId, templateId, targets.map((t) => t.id)),
      USER_ID,
    );
    const jobLogger = { info: (fields: Record<string, unknown>, message: string) => capture(fields, message) };
    await handleSmsCampaignQueued(queuedEvents()[0]!, fakeStep().step, jobLogger);
    expect(await loadCampaign(created.campaignId)).toMatchObject({ status: 'completed' });

    // 잡이 한 줄은 남겼다 — 식별자와 건수
    expect(logged.length).toBeGreaterThan(0);
    const text = JSON.stringify(logged);
    expect(text).toContain(created.campaignId);
    for (const secret of [
      '7771',
      '7773',
      '홍길동',
      '성춘향',
      '비밀상사',
      '메가리서치입니다',
      '/i/',
      targets[0]!.inviteCode,
      targets[1]!.inviteCode,
      SMS_OPTOUT_NOTICE,
    ]) {
      expect(text).not.toContain(secret);
    }
    // 큐 이벤트에도 식별자뿐이다
    expect(Object.keys(queuedEvents()[0]!).sort()).toEqual(['batchId', 'campaignId', 'surveyId']);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 회차 번호 — 종류마다 대역이 따로
  // ───────────────────────────────────────────────────────────────────────────

  it('문자 회차 번호는 단체 1~ · 단건 1000001~ · 대체 2000001~ 로 따로 센다(메일 회차와도 따로)', async () => {
    const surveyId = await newSurvey();
    const next = async (kind: string, isTest = false) => {
      const rows = await db.execute<{ n: number }>(
        sql`SELECT next_sms_campaign_run_number(${surveyId}, ${isTest}, ${kind}) AS n`,
      );
      return Number(rows[0]?.n);
    };
    expect(await next('bulk')).toBe(1);
    expect(await next('single')).toBe(1_000_001);
    expect(await next('fallback')).toBe(2_000_001);

    await db.insert(smsCampaigns).values([
      { surveyId, runNumber: 1, kind: 'bulk', titleSnapshot: 't', bodySnapshot: 'b', buttonLabelSnapshot: 'l' },
      { surveyId, runNumber: 1_000_001, kind: 'single', titleSnapshot: 't', bodySnapshot: 'b', buttonLabelSnapshot: 'l' },
    ]);
    expect(await next('bulk')).toBe(2);
    expect(await next('single')).toBe(1_000_002);
    // 파티션마다 따로
    expect(await next('bulk', true)).toBe(1);
    await expect(next('resend')).rejects.toThrow();

    // 대체 회차는 부모당 하나
    const [parent] = await db
      .select({ id: smsCampaigns.id })
      .from(smsCampaigns)
      .where(and(eq(smsCampaigns.surveyId, surveyId), eq(smsCampaigns.kind, 'bulk')));
    const fallbackRow = (runNumber: number) => ({
      surveyId,
      runNumber,
      kind: 'fallback' as const,
      parentCampaignId: parent!.id,
      titleSnapshot: 't',
      bodySnapshot: 'b',
      buttonLabelSnapshot: 'l',
    });
    await db.insert(smsCampaigns).values(fallbackRow(2_000_001));
    await expect(db.insert(smsCampaigns).values(fallbackRow(2_000_002))).rejects.toThrow();
    expect(
      await db
        .select({ id: smsCampaigns.id })
        .from(smsCampaigns)
        .where(and(eq(smsCampaigns.surveyId, surveyId), inArray(smsCampaigns.kind, ['fallback']))),
    ).toHaveLength(1);
  });
});
