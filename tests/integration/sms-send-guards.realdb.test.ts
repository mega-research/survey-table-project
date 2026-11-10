/**
 * 문자 발송을 막는 조건과 비용 — 야간 · 한도 · 잔액 · 보관기한 · 접수 실패 · 다시 보내기 · 비용 확정
 * (real local DB).
 *
 * 실제 게이트웨이 자리에 메모리 게이트웨이를 끼워 「연결된」 상태로 돌린다 — 한도 · 잔액 · 단가 ·
 * 접수 거부 · 과금 합계를 바꿔 가며 우리 표에 무엇이 남는지 본다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sms_18`). 일반 pnpm test 에서는 스킵.
 */
import { asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import type { SmsCampaignBatchEventData } from '@/server/sms/domain/sms-campaign';
import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import { confirmSmsBatchCost } from '@/server/sms/services/campaign-cost';
import {
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import {
  loadSmsBatchReconcileTarget,
  reconcileSmsBatch,
} from '@/server/sms/services/campaign-reconcile';
import {
  SmsCampaignInputError,
  SmsSendBlockedError,
  createSmsCampaign,
  preflightSmsCampaign,
  resendSmsCampaign,
} from '@/server/sms/services/campaigns';
import { countSmsFallbackPending, listSmsCampaigns } from '@/server/sms/services/campaigns-read';
import { closeUnconfirmedSmsRecipients } from '@/server/sms/services/recipient-transition';
import { resolveSmsSendAvailability } from '@/server/sms/services/send-availability';
import { getSingleSmsOptions, sendSingleSms } from '@/server/sms/services/single-send';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  handleSmsCampaignQueued,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';
import {
  type SmsReconcileStep,
  runSmsBatchReconcile,
} from '@/server/workflows/jobs/sms-campaign-reconciler';

import {
  type InMemorySmsGateway,
  createInMemorySmsGateway,
} from '../helpers/in-memory-sms-gateway';

// 이 브라우저가 「테스트 데이터 보기」를 켰는가 — 테스트마다 바꾼다(server/data-scope).
const cookieState = vi.hoisted(() => ({ testView: false }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieState.testView && name.startsWith('ops-test-view-') ? { name, value: '1' } : undefined,
  }),
}));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/guest-viewer', () => ({ isGuestViewer: () => Promise.resolve(false) }));

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';

const SOLAPI_ENV = [
  'SOLAPI_API_KEY',
  'SOLAPI_API_SECRET',
  'SOLAPI_SENDER_NUMBER',
  'SOLAPI_WEBHOOK_SECRET',
] as const;
const FAKE_PRACTICE_ENV = [
  'SMS_FAKE_QUOTA_REMAINING',
  'SMS_FAKE_BALANCE',
  'SMS_FAKE_UNIT_PRICE',
  'SMS_FAKE_NIGHT',
] as const;

/** KST 시각 — 2026-11-10 */
const kst = (hhmm: string) => new Date(`2026-11-10T${hhmm}:00+09:00`);
const NOON = kst('12:00');

function dispatchOps(gateway: InMemorySmsGateway): SmsDispatchOps {
  return {
    prepare: prepareSmsBatchDispatch,
    ensureGroup: (batchId) => ensureSmsBatchGroup(batchId, { gateway }),
    addMessages: (batchId) => addSmsBatchMessages(batchId, { gateway }),
    send: (batchId) => sendSmsBatch(batchId, { gateway }),
    reconcile: (batchId) => reconcileSmsBatch(batchId, { gateway }),
  };
}

function dispatchStep() {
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

function reconcileStep() {
  const ran: string[] = [];
  const step: SmsReconcileStep = {
    run: async (id, callback) => {
      ran.push(id);
      return callback();
    },
    sleep: async () => undefined,
  };
  return { step, ran };
}

function captureLogger() {
  const lines: { level: 'info' | 'warn'; fields: Record<string, unknown>; message: string }[] = [];
  return {
    lines,
    logger: {
      info: (fields: Record<string, unknown>, message: string) =>
        lines.push({ level: 'info', fields, message }),
      warn: (fields: Record<string, unknown>, message: string) =>
        lines.push({ level: 'warn', fields, message }),
    },
  };
}

run('문자 발송을 막는 조건과 비용 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  let sendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cookieState.testView = false;
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    // 개발자 셸에 솔라피 키가 있어도 「연결 전」에서 시작한다 — 실제 게이트웨이는 테스트가 끼운 것뿐이다.
    for (const key of SOLAPI_ENV) vi.stubEnv(key, '');
    for (const key of FAKE_PRACTICE_ENV) vi.stubEnv(key, '');
    sendSpy = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(
    opts: { testMode?: boolean | undefined; piiRetentionUntil?: Date } = {},
  ): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({
        title: '문자-발송가드-테스트-설문',
        testModeEnabled: opts.testMode ?? false,
        piiRetentionUntil: opts.piiRetentionUntil ?? null,
      })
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

  async function newTarget(
    surveyId: string,
    resid: number,
    phone: string,
    opts: { isTest?: boolean | undefined } = {},
  ): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        isTest: opts.isTest ?? false,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { 업체명: `${resid}번상사`, 담당자: `담당${resid}` },
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    await db.insert(contactPii).values({
      contactTargetId: target.id,
      fieldType: 'mobile',
      columnKey: '휴대폰',
      cipher: encryptPii(phone),
      blindIndex: blindIndex('mobile', phone),
      maskHint: maskHint('mobile', phone),
    });
    return target.id;
  }

  /** 설문 + 템플릿 + 끝자리 1(LMS 로 받음)인 대상 n 명 */
  async function seed(n: number, opts: { testMode?: boolean; isTest?: boolean } = {}) {
    const surveyId = await newSurvey({ testMode: opts.testMode });
    const templateId = await newTemplate(surveyId);
    const targetIds: string[] = [];
    for (let i = 1; i <= n; i += 1) {
      targetIds.push(
        await newTarget(surveyId, i, `010-0000-${String(1000 + i * 10 + 1)}`, {
          isTest: opts.isTest,
        }),
      );
    }
    return { surveyId, templateId, targetIds };
  }

  const createInput = (surveyId: string, smsTemplateId: string, contactTargetIds: string[]) => ({
    surveyId,
    smsTemplateId,
    contactTargetIds,
    requestId: randomUUID(),
  });

  async function loadCampaign(campaignId: string) {
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, campaignId));
    if (!campaign) throw new Error('회차 없음');
    return campaign;
  }

  async function loadBatch(campaignId: string) {
    const [batch] = await db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, campaignId));
    if (!batch) throw new Error('묶음 없음');
    return batch;
  }

  const loadRecipients = (campaignId: string) =>
    db
      .select()
      .from(smsRecipients)
      .where(eq(smsRecipients.campaignId, campaignId))
      .orderBy(asc(smsRecipients.createdAt), asc(smsRecipients.id));

  const countCampaigns = async (surveyId: string) =>
    (
      await db
        .select({ id: smsCampaigns.id })
        .from(smsCampaigns)
        .where(eq(smsCampaigns.surveyId, surveyId))
    ).length;

  const queuedEvents = (): SmsCampaignBatchEventData[] =>
    sendSpy.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: SmsCampaignBatchEventData }).data,
    );

  /** 회차를 만들고 발송 잡까지 돌린다 — 실제 게이트웨이 자리에 메모리 게이트웨이. */
  async function createAndDispatch(gateway: InMemorySmsGateway, n: number) {
    const seeded = await seed(n);
    const created = await createSmsCampaign(
      createInput(seeded.surveyId, seeded.templateId, seeded.targetIds),
      USER_ID,
      { gateway, now: NOON },
    );
    const batch = await loadBatch(created.campaignId);
    const { step, ran, events } = dispatchStep();
    const capture = captureLogger();
    const result = await handleSmsCampaignQueued(
      { campaignId: created.campaignId, surveyId: seeded.surveyId, batchId: batch.id },
      step,
      capture.logger,
      dispatchOps(gateway),
    );
    return { ...seeded, created, batchId: batch.id, ran, events, result, log: capture.lines };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 회차 만들기 — 막힘과 예상 비용
  // ───────────────────────────────────────────────────────────────────────────

  it('실제 발송 회차에는 예상 비용(발송 직전 인원 × 단가)이 적히고 실제 비용은 아직 없다', async () => {
    const { surveyId, templateId, targetIds } = await seed(3);
    const gateway = createInMemorySmsGateway();
    gateway.setUnitPrice(45);

    const created = await createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
      gateway,
      now: NOON,
    });

    expect(created).toMatchObject({ recipientCount: 3, simulated: false });
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      simulated: false,
      status: 'queued',
      estimatedCost: 135,
      actualCost: null,
      costConfirmedAt: null,
    });
  });

  it('예상 비용은 고른 인원이 아니라 실제로 나갈 인원으로 센다 — 번호 없는 대상은 빠진다', async () => {
    const { surveyId, templateId, targetIds } = await seed(2);
    const [noPhone] = await db
      .insert(contactTargets)
      .values({ surveyId, resid: 99, inviteCode: `c${randomUUID().slice(0, 9)}`, attrs: {} })
      .returning({ id: contactTargets.id });
    const gateway = createInMemorySmsGateway();

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [...targetIds, noPhone!.id]),
      USER_ID,
      { gateway, now: NOON },
    );

    expect(created).toMatchObject({ recipientCount: 2, excludedCount: 1 });
    expect((await loadCampaign(created.campaignId)).estimatedCost).toBe(90);
  });

  it.each([
    ['20:59', false],
    ['21:00', true],
    ['07:59', true],
    ['08:00', false],
  ])('야간 경계 %s — 막힘 %s (서버 시계, Asia/Seoul)', async (hhmm, blocked) => {
    const { surveyId, templateId, targetIds } = await seed(1);
    const gateway = createInMemorySmsGateway();
    const attempt = createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
      gateway,
      now: kst(hhmm),
    });

    if (blocked) {
      await expect(attempt).rejects.toMatchObject({ name: 'SmsSendBlockedError', reason: 'night' });
      await expect(attempt).rejects.toThrow('아침에 보내세요');
      expect(await countCampaigns(surveyId)).toBe(0);
      expect(sendSpy).not.toHaveBeenCalled();
      // 야간에는 한도 · 잔액을 물어보지도 않는다.
      expect(gateway.calls).toEqual([]);
    } else {
      await expect(attempt).resolves.toMatchObject({ recipientCount: 1, simulated: false });
    }
  });

  it('인원이 오늘 남은 한도를 넘으면 「오늘은 N건까지」로 막히고 아무것도 쓰지 않는다 — 나눠 보내지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(3);
    const gateway = createInMemorySmsGateway();
    gateway.setDailyQuota(2, 1000);

    const attempt = createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
      gateway,
      now: NOON,
    });

    await expect(attempt).rejects.toBeInstanceOf(SmsSendBlockedError);
    await expect(attempt).rejects.toMatchObject({
      reason: 'quota_exceeded',
      message: '오늘은 2건까지 보낼 수 있습니다',
    });
    expect(await countCampaigns(surveyId)).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(gateway.groupIds()).toEqual([]);
  });

  it('예상 비용이 잔액을 넘으면 「N원이 더 필요합니다」로 막히고 아무것도 쓰지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(3);
    const gateway = createInMemorySmsGateway();
    gateway.setUnitPrice(45);
    gateway.setBalance(100);

    const attempt = createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
      gateway,
      now: NOON,
    });

    await expect(attempt).rejects.toMatchObject({
      reason: 'insufficient_balance',
      message: '35원이 더 필요합니다',
    });
    expect(await countCampaigns(surveyId)).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it.each(['getDailyQuota', 'getBalance', 'getUnitPrice'] as const)(
    '%s 조회가 실패하면 발송을 막고 「솔라피에 연결하지 못했습니다」를 보인다',
    async (method) => {
      const { surveyId, templateId, targetIds } = await seed(1);
      const gateway = createInMemorySmsGateway();
      gateway.failNext(method, new SmsGatewayError('unavailable', '응답 없음'));

      const attempt = createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
        gateway,
        now: NOON,
      });

      await expect(attempt).rejects.toMatchObject({
        reason: 'gateway_unavailable',
        message: '솔라피에 연결하지 못했습니다',
      });
      expect(await countCampaigns(surveyId)).toBe(0);
    },
  );

  it('같은 요청이 다시 오면 그사이 야간이 됐어도 먼저 만든 회차를 돌려준다 — 한도를 두 번 세지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(2);
    const gateway = createInMemorySmsGateway();
    const input = createInput(surveyId, templateId, targetIds);

    const first = await createSmsCampaign(input, USER_ID, { gateway, now: kst('20:59') });
    const again = await createSmsCampaign(input, USER_ID, { gateway, now: kst('21:01') });

    expect(again.campaignId).toBe(first.campaignId);
    expect(await countCampaigns(surveyId)).toBe(1);
  });

  it('가짜 발송은 야간 · 한도 · 잔액을 보지 않고 비용을 적지 않는다', async () => {
    vi.useFakeTimers({ now: kst('23:30'), toFake: ['Date'] });
    try {
      const { surveyId, templateId, targetIds } = await seed(2);

      const created = await createSmsCampaign(
        createInput(surveyId, templateId, targetIds),
        USER_ID,
      );

      expect(created).toMatchObject({ recipientCount: 2, simulated: true });
      expect(await loadCampaign(created.campaignId)).toMatchObject({
        simulated: true,
        estimatedCost: null,
        actualCost: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('연습 값(SMS_FAKE_*)을 주면 가짜 발송도 한도에 막힌다 — 운영 배포에서는 그 값을 보지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(3, { testMode: true, isTest: true });
    cookieState.testView = true;
    vi.stubEnv('SMS_FAKE_QUOTA_REMAINING', '2');

    await expect(
      createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, { now: NOON }),
    ).rejects.toMatchObject({
      reason: 'quota_exceeded',
      message: '오늘은 2건까지 보낼 수 있습니다',
    });

    // 두 명이면 통과하고, 가짜 회차라 비용은 적지 않는다.
    const two = await createSmsCampaign(
      createInput(surveyId, templateId, targetIds.slice(0, 2)),
      USER_ID,
      { now: NOON },
    );
    expect(await loadCampaign(two.campaignId)).toMatchObject({
      simulated: true,
      estimatedCost: null,
    });

    vi.stubEnv('VERCEL_ENV', 'production');
    const prod = await createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, {
      now: NOON,
    });
    expect(prod).toMatchObject({ recipientCount: 3, simulated: true });
  });

  it('연습 값 SMS_FAKE_NIGHT=1 이면 가짜 발송도 야간으로 막힌다 — 낮에 야간 경우를 눌러 볼 수 있다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1);
    vi.stubEnv('SMS_FAKE_NIGHT', '1');

    await expect(
      createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID, { now: NOON }),
    ).rejects.toMatchObject({ reason: 'night' });
    expect(
      (
        await preflightSmsCampaign(
          { surveyId, smsTemplateId: templateId, contactTargetIds: targetIds },
          { now: NOON },
        )
      ).send,
    ).toMatchObject({ kind: 'blocked', blockReason: 'night' });
  });

  it('단건 발송도 같은 판정에 막힌다 — 야간 · 한도 · 잔액 · 보관기한, 통과하면 예상 비용은 한 통의 단가다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1);
    const single = (requestId = randomUUID()) => ({
      surveyId,
      contactTargetId: targetIds[0]!,
      smsTemplateId: templateId,
      columnKey: '휴대폰',
      requestId,
    });

    await expect(
      sendSingleSms(single(), USER_ID, { gateway: createInMemorySmsGateway(), now: kst('21:00') }),
    ).rejects.toMatchObject({ name: 'SmsSendBlockedError', reason: 'night' });

    const noQuota = createInMemorySmsGateway();
    noQuota.setDailyQuota(0, 1000);
    await expect(
      sendSingleSms(single(), USER_ID, { gateway: noQuota, now: NOON }),
    ).rejects.toMatchObject({
      reason: 'quota_exceeded',
      message: '오늘은 0건까지 보낼 수 있습니다',
    });

    const noBalance = createInMemorySmsGateway();
    noBalance.setBalance(10);
    await expect(
      sendSingleSms(single(), USER_ID, { gateway: noBalance, now: NOON }),
    ).rejects.toMatchObject({ reason: 'insufficient_balance', message: '35원이 더 필요합니다' });
    expect(await countCampaigns(surveyId)).toBe(0);

    // 창을 열 때도 같은 판정으로 막힘을 알린다.
    expect(
      (
        await getSingleSmsOptions(
          { surveyId, contactTargetId: targetIds[0]! },
          { gateway: noBalance, now: NOON },
        )
      ).sendMode,
    ).toEqual({ kind: 'blocked', message: '35원이 더 필요합니다' });

    const sent = await sendSingleSms(single(), USER_ID, {
      gateway: createInMemorySmsGateway(),
      now: NOON,
    });
    expect(await loadCampaign(sent.campaignId)).toMatchObject({
      kind: 'single',
      simulated: false,
      estimatedCost: 45,
    });
  });

  it('보관기한이 지난 설문은 문자를 보낼 수 없다 — 가짜 발송도, 실제 발송도', async () => {
    const surveyId = await newSurvey({ piiRetentionUntil: new Date(NOON.getTime() - 60_000) });
    const templateId = await newTemplate(surveyId);
    const targetId = await newTarget(surveyId, 1, '010-0000-2001');

    for (const deps of [{ now: NOON }, { now: NOON, gateway: createInMemorySmsGateway() }]) {
      const attempt = createSmsCampaign(
        createInput(surveyId, templateId, [targetId]),
        USER_ID,
        deps,
      );
      await expect(attempt).rejects.toMatchObject({
        reason: 'retention_expired',
        message: '개인정보 보관기한이 지나 문자를 보낼 수 없습니다',
      });
    }
    expect(await countCampaigns(surveyId)).toBe(0);
  });

  it('보관기한이 아직 남은 설문은 보낼 수 있다', async () => {
    const surveyId = await newSurvey({ piiRetentionUntil: new Date(NOON.getTime() + 60_000) });
    const templateId = await newTemplate(surveyId);
    const targetId = await newTarget(surveyId, 1, '010-0000-2011');

    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [targetId]), USER_ID, { now: NOON }),
    ).resolves.toMatchObject({ recipientCount: 1 });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 사전 점검 — 발송 확인 창의 네 경우
  // ───────────────────────────────────────────────────────────────────────────

  it('사전 점검이 예상 비용 · 잔액 · 오늘 남은 한도를 같이 돌려준다(정상)', async () => {
    const { surveyId, templateId, targetIds } = await seed(3);
    const gateway = createInMemorySmsGateway();
    gateway.setDailyQuota(700, 1000);
    gateway.setBalance(50_000);
    gateway.setUnitPrice(45);

    const result = await preflightSmsCampaign(
      { surveyId, smsTemplateId: templateId, contactTargetIds: targetIds },
      { gateway, now: NOON },
    );

    expect(result).toMatchObject({
      sendCount: 3,
      isTest: false,
      send: {
        kind: 'real',
        blockReason: null,
        blockMessage: null,
        quote: {
          recipientCount: 3,
          unitPrice: 45,
          estimatedCost: 135,
          balance: 50_000,
          quotaRemaining: 700,
          quotaLimit: 1000,
        },
      },
    });
  });

  it('사전 점검의 막힘 세 경우 — 한도 초과 · 잔액 부족 · 야간', async () => {
    const { surveyId, templateId, targetIds } = await seed(3);
    const input = { surveyId, smsTemplateId: templateId, contactTargetIds: targetIds };

    const quota = createInMemorySmsGateway();
    quota.setDailyQuota(1, 1000);
    expect((await preflightSmsCampaign(input, { gateway: quota, now: NOON })).send).toMatchObject({
      kind: 'blocked',
      blockReason: 'quota_exceeded',
      blockMessage: '오늘은 1건까지 보낼 수 있습니다',
      quote: { quotaRemaining: 1 },
    });

    const balance = createInMemorySmsGateway();
    balance.setBalance(0);
    expect((await preflightSmsCampaign(input, { gateway: balance, now: NOON })).send).toMatchObject(
      {
        kind: 'blocked',
        blockReason: 'insufficient_balance',
        blockMessage: '135원이 더 필요합니다',
      },
    );

    const night = createInMemorySmsGateway();
    expect(
      (await preflightSmsCampaign(input, { gateway: night, now: kst('22:10') })).send,
    ).toMatchObject({ kind: 'blocked', blockReason: 'night', quote: null });
  });

  it('사전 점검도 한도 · 잔액 조회가 실패하면 막힘으로 알린다 — 점검 자체는 실패하지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1);
    const gateway = createInMemorySmsGateway();
    gateway.failNext('getBalance', new SmsGatewayError('unavailable', '응답 없음'));

    const result = await preflightSmsCampaign(
      { surveyId, smsTemplateId: templateId, contactTargetIds: targetIds },
      { gateway, now: NOON },
    );

    expect(result.sendCount).toBe(1);
    expect(result.send).toMatchObject({
      kind: 'blocked',
      blockReason: 'gateway_unavailable',
      blockMessage: '솔라피에 연결하지 못했습니다',
    });
  });

  it('가짜로 나갈 발송의 사전 점검에는 비용 · 잔액 · 한도가 없다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1);

    const result = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: targetIds,
    });

    expect(result.send).toEqual({
      kind: 'simulated',
      blockReason: null,
      blockMessage: null,
      quote: null,
    });
  });

  it('테스트 파티션의 사전 점검은 테스트 회차임을 알린다 — 확인 창이 「요금이 나갑니다」를 붙인다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1, { testMode: true, isTest: true });
    cookieState.testView = true;

    const result = await preflightSmsCampaign(
      { surveyId, smsTemplateId: templateId, contactTargetIds: targetIds },
      { gateway: createInMemorySmsGateway(), now: NOON },
    );

    expect(result).toMatchObject({ isTest: true, send: { kind: 'real' } });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 대체 발송이 부르는 판정 — 보류
  // ───────────────────────────────────────────────────────────────────────────

  it('대체 발송의 판정은 야간 · 한도 · 잔액 · 조회 실패에 보류를 내고, 보관기한에는 막음을 낸다', async () => {
    const { surveyId } = await seed(0);
    const base = {
      surveyId,
      isTest: false,
      recipientCount: 1,
      purpose: 'fallback' as const,
      inheritedSimulated: false,
    };

    const ok = createInMemorySmsGateway();
    await expect(
      resolveSmsSendAvailability(db, base, { gateway: ok, now: NOON }),
    ).resolves.toMatchObject({ kind: 'real', quote: { estimatedCost: 45 } });

    await expect(
      resolveSmsSendAvailability(db, base, { gateway: ok, now: kst('02:00') }),
    ).resolves.toMatchObject({ kind: 'held', reason: 'night' });

    const noQuota = createInMemorySmsGateway();
    noQuota.setDailyQuota(0, 1000);
    await expect(
      resolveSmsSendAvailability(db, base, { gateway: noQuota, now: NOON }),
    ).resolves.toMatchObject({ kind: 'held', reason: 'quota_exceeded' });

    const noBalance = createInMemorySmsGateway();
    noBalance.setBalance(44);
    await expect(
      resolveSmsSendAvailability(db, base, { gateway: noBalance, now: NOON }),
    ).resolves.toMatchObject({ kind: 'held', reason: 'insufficient_balance' });

    const down = createInMemorySmsGateway();
    down.failNext('getDailyQuota', new SmsGatewayError('unavailable', '응답 없음'));
    await expect(
      resolveSmsSendAvailability(db, base, { gateway: down, now: NOON }),
    ).resolves.toMatchObject({ kind: 'held', reason: 'gateway_unavailable' });

    // 가짜 회차의 대체 발송은 가짜다 — 서비스에 묻지 않는다.
    const untouched = createInMemorySmsGateway();
    await expect(
      resolveSmsSendAvailability(
        db,
        { ...base, inheritedSimulated: true },
        { gateway: untouched, now: kst('02:00') },
      ),
    ).resolves.toEqual({ kind: 'simulated', quote: null });
    expect(untouched.calls).toEqual([]);

    const expired = await newSurvey({ piiRetentionUntil: new Date(NOON.getTime() - 1000) });
    await expect(
      resolveSmsSendAvailability(db, { ...base, surveyId: expired }, { gateway: ok, now: NOON }),
    ).resolves.toMatchObject({ kind: 'blocked', reason: 'retention_expired' });
  });

  it('회차 상세의 보류 건수는 다음 순위 발송을 기다리는 표식이 남은 수신자 수다', async () => {
    const gateway = createInMemorySmsGateway();
    const { created } = await createAndDispatch(gateway, 2);
    expect(await countSmsFallbackPending(created.campaignId)).toBe(0);

    const [first] = await loadRecipients(created.campaignId);
    await db
      .update(smsRecipients)
      .set({ fallbackPendingAt: new Date() })
      .where(eq(smsRecipients.id, first!.id));

    expect(await countSmsFallbackPending(created.campaignId)).toBe(1);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 접수 실패
  // ───────────────────────────────────────────────────────────────────────────

  it.each([
    ['quota_exceeded', null, '오늘 발송 한도를 넘어 접수되지 않았습니다'],
    ['insufficient_balance', null, '솔라피 잔액이 모자라 접수되지 않았습니다'],
    // 솔라피가 200 + 그룹 상태 FAILED 로 돌려준 경우 — 이유를 모르지만 접수되지 않은 것은 같다.
    ['unknown', 'GroupFailed', '솔라피가 접수하지 않았습니다'],
  ] as const)(
    '서비스가 발송을 접수 실패(%s %s)로 돌려주면 회차 · 묶음을 「접수 실패」로 닫고 수신자 전원을 「우리 쪽 문제」 실패로 적는다',
    async (kind, code, reason) => {
      const gateway = createInMemorySmsGateway();
      gateway.failNext('sendGroup', new SmsGatewayError(kind, '접수 거부', code));

      const { created, batchId, ran, events, result, log } = await createAndDispatch(gateway, 3);

      expect(result).toMatchObject({ skipped: false, send: { outcome: 'rejected', sent: 0 } });
      // 발송되지 않았으니 재조정을 부르지 않는다.
      expect(ran).toEqual(['prepare', 'ensure-group', 'add-messages', 'send']);
      expect(events).toEqual([]);
      expect(await loadSmsBatchReconcileTarget(batchId)).toBeNull();

      expect(await loadCampaign(created.campaignId)).toMatchObject({
        status: 'rejected',
        rejectReason: reason,
        recipientCount: 3,
        sentCount: 0,
        deliveredCount: 0,
        failedCount: 3,
      });
      expect(await loadBatch(created.campaignId)).toMatchObject({
        stage: 'rejected',
        rejectReason: reason,
      });
      const recipients = await loadRecipients(created.campaignId);
      expect(recipients).toHaveLength(3);
      for (const recipient of recipients) {
        expect(recipient).toMatchObject({
          status: 'failed',
          failureCategory: 'platform',
          errorReason: '접수 실패',
          // 다음 순위로 넘기지 않는다.
          fallbackPendingAt: null,
        });
      }

      // 경고 로그 — 식별자와 건수만.
      const warn = log.find((line) => line.level === 'warn');
      expect(warn?.message).toContain('접수 실패');
      expect(warn?.fields).toMatchObject({ campaignId: created.campaignId, batchId });
      expect(JSON.stringify(log)).not.toContain('010');
    },
  );

  it('접수 실패로 닫힌 묶음은 발송 잡이 다시 돌아도 그대로다 — 서비스를 다시 부르지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('sendGroup', new SmsGatewayError('quota_exceeded', '접수 거부'));
    const { created, surveyId, batchId } = await createAndDispatch(gateway, 2);
    const callsBefore = gateway.calls.length;

    const again = dispatchStep();
    const result = await handleSmsCampaignQueued(
      { campaignId: created.campaignId, surveyId, batchId },
      again.step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toEqual({ skipped: true, batchId });
    expect(gateway.calls).toHaveLength(callsBefore);
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'rejected',
      failedCount: 2,
    });
  });

  it('메시지를 넣는 단계에서 접수 실패가 와도 같은 모양으로 닫는다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('addMessages', new SmsGatewayError('insufficient_balance', '접수 거부'));

    const { created, ran, events } = await createAndDispatch(gateway, 2);

    expect(ran).toEqual(['prepare', 'ensure-group', 'add-messages', 'send']);
    expect(events).toEqual([]);
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'rejected',
      failedCount: 2,
    });
    expect(gateway.calls.some((call) => call.method === 'sendGroup')).toBe(false);
  });

  it.each([
    ['unavailable', null],
    // 종류를 모르는 오류라고 다 접수 실패는 아니다 — 그룹 실패(`GroupFailed`)만 닫는다.
    ['unknown', 'SomethingElse'],
  ] as const)(
    '접수 실패가 아닌 서비스 오류(%s %s)는 닫지 않고 그대로 올린다 — 잡이 다시 돈다',
    async (kind, code) => {
      const gateway = createInMemorySmsGateway();
      gateway.failNext('sendGroup', new SmsGatewayError(kind, '응답 없음', code));
      const seeded = await seed(1);
      const created = await createSmsCampaign(
        createInput(seeded.surveyId, seeded.templateId, seeded.targetIds),
        USER_ID,
        { gateway, now: NOON },
      );
      const batch = await loadBatch(created.campaignId);

      await expect(
        handleSmsCampaignQueued(
          { campaignId: created.campaignId, surveyId: seeded.surveyId, batchId: batch.id },
          dispatchStep().step,
          captureLogger().logger,
          dispatchOps(gateway),
        ),
      ).rejects.toMatchObject({ kind });

      expect(await loadCampaign(created.campaignId)).toMatchObject({
        status: 'sending',
        failedCount: 0,
      });
      expect((await loadBatch(created.campaignId)).stage).toBe('messages_added');
    },
  );

  // ───────────────────────────────────────────────────────────────────────────
  // 같은 대상으로 다시 보내기
  // ───────────────────────────────────────────────────────────────────────────

  it('접수 실패한 회차의 「같은 대상으로 다시 보내기」가 같은 대상 · 같은 문구로 새 회차를 만든다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('sendGroup', new SmsGatewayError('quota_exceeded', '접수 거부'));
    const { created, surveyId, targetIds, templateId } = await createAndDispatch(gateway, 3);
    // 그사이 템플릿을 고쳐도 다시 보내는 문구는 접수 실패한 회차의 것이다.
    await db.update(smsTemplates).set({ body: '고친 본문' }).where(eq(smsTemplates.id, templateId));
    await db
      .update(smsCampaigns)
      .set({ fallbackEnabled: false })
      .where(eq(smsCampaigns.id, created.campaignId));
    sendSpy.mockClear();

    const requestId = randomUUID();
    const resent = await resendSmsCampaign(
      { surveyId, campaignId: created.campaignId, requestId },
      USER_ID,
      { gateway, now: NOON },
    );

    expect(resent.campaignId).not.toBe(created.campaignId);
    expect(resent).toMatchObject({ recipientCount: 3, simulated: false });
    expect(await loadCampaign(resent.campaignId)).toMatchObject({
      kind: 'bulk',
      runNumber: 2,
      status: 'queued',
      titleSnapshot: '{{업체명}} 설문 안내',
      bodySnapshot: '{{담당자}}님, 메가리서치입니다.',
      buttonLabelSnapshot: '설문하러 가기',
      fallbackEnabled: false,
      smsTemplateId: templateId,
      estimatedCost: 135,
    });
    const recipients = await loadRecipients(resent.campaignId);
    expect(recipients.map((r) => r.contactTargetId).sort()).toEqual([...targetIds].sort());
    expect(recipients.every((r) => r.status === 'queued')).toBe(true);
    expect(queuedEvents()).toHaveLength(1);
    expect(queuedEvents()[0]).toMatchObject({ campaignId: resent.campaignId });

    // 접수 실패한 회차는 그대로 남는다.
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'rejected',
      failedCount: 3,
    });

    // 같은 요청이 다시 와도 회차는 하나다.
    const again = await resendSmsCampaign(
      { surveyId, campaignId: created.campaignId, requestId },
      USER_ID,
      { gateway, now: NOON },
    );
    expect(again.campaignId).toBe(resent.campaignId);
    expect(await countCampaigns(surveyId)).toBe(2);
  });

  it('다시 보내기도 같은 발송 가능 판정에 막힌다 — 한도가 여전히 모자라면 새 회차가 생기지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('sendGroup', new SmsGatewayError('quota_exceeded', '접수 거부'));
    const { created, surveyId } = await createAndDispatch(gateway, 3);
    gateway.setDailyQuota(1, 1000);

    await expect(
      resendSmsCampaign(
        { surveyId, campaignId: created.campaignId, requestId: randomUUID() },
        USER_ID,
        { gateway, now: NOON },
      ),
    ).rejects.toMatchObject({ reason: 'quota_exceeded' });
    await expect(
      resendSmsCampaign(
        { surveyId, campaignId: created.campaignId, requestId: randomUUID() },
        USER_ID,
        { gateway, now: kst('21:30') },
      ),
    ).rejects.toMatchObject({ reason: 'night' });
    expect(await countCampaigns(surveyId)).toBe(1);
  });

  it('접수 실패가 아닌 회차 · 다른 설문의 회차는 다시 보낼 수 없다', async () => {
    const gateway = createInMemorySmsGateway();
    const done = await createAndDispatch(gateway, 1);
    const other = await seed(0);

    await expect(
      resendSmsCampaign(
        { surveyId: done.surveyId, campaignId: done.created.campaignId, requestId: randomUUID() },
        USER_ID,
        { gateway, now: NOON },
      ),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);

    const rejectedGateway = createInMemorySmsGateway();
    rejectedGateway.failNext('sendGroup', new SmsGatewayError('quota_exceeded', '접수 거부'));
    const rejected = await createAndDispatch(rejectedGateway, 1);
    await expect(
      resendSmsCampaign(
        {
          surveyId: other.surveyId,
          campaignId: rejected.created.campaignId,
          requestId: randomUUID(),
        },
        USER_ID,
        { gateway: rejectedGateway, now: NOON },
      ),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);
    expect(await countCampaigns(other.surveyId)).toBe(0);
  });

  it('조사 대상이 지워진 수신자는 다시 보내기에서 빠진다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('sendGroup', new SmsGatewayError('quota_exceeded', '접수 거부'));
    const { created, surveyId, targetIds } = await createAndDispatch(gateway, 2);
    await db.delete(contactTargets).where(eq(contactTargets.id, targetIds[0]!));

    const resent = await resendSmsCampaign(
      { surveyId, campaignId: created.campaignId, requestId: randomUUID() },
      USER_ID,
      { gateway, now: NOON },
    );

    expect(resent.recipientCount).toBe(1);
    const recipients = await loadRecipients(resent.campaignId);
    expect(recipients.map((r) => r.contactTargetId)).toEqual([targetIds[1]]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 실제 비용 확정
  // ───────────────────────────────────────────────────────────────────────────

  it('재조정이 끝나면 묶음의 과금 합계로 실제 비용이 확정된다 — 그 전에는 잠정이다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.setUnitPrice(45);
    const { created, surveyId, batchId, events } = await createAndDispatch(gateway, 3);
    expect(events).toHaveLength(1);

    // 발송 직후 — 예상 비용만 있고 확정 전이다(잠정).
    const before = (await listSmsCampaigns(surveyId, 'real'))[0]!;
    expect(before).toMatchObject({ estimatedCost: 135, actualCost: null, costConfirmedAt: null });

    const { step, ran } = reconcileStep();
    const result = await runSmsBatchReconcile(
      { campaignId: created.campaignId, surveyId, batchId },
      step,
      {
        load: loadSmsBatchReconcileTarget,
        reconcile: (id) => reconcileSmsBatch(id, { gateway }),
        closeUnconfirmed: closeUnconfirmedSmsRecipients,
        confirmCost: (id) => confirmSmsBatchCost(id, { gateway }),
      },
    );

    expect(ran).toEqual(['load', 'reconcile-5m', 'confirm-cost']);
    expect(result).toMatchObject({ skipped: false, cost: { confirmed: true, chargedAmount: 135 } });
    const after = await loadCampaign(created.campaignId);
    expect(after).toMatchObject({ estimatedCost: 135, actualCost: 135 });
    expect(after.costConfirmedAt).toBeInstanceOf(Date);
    expect((await loadBatch(created.campaignId)).chargedAmount).toBe(135);
  });

  it('실제 비용은 예상이 아니라 서비스가 과금한 금액이다 — 다시 확정해도 같다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.setUnitPrice(45);
    const { created, batchId } = await createAndDispatch(gateway, 2);
    // 과금 단가가 발송 뒤 달라졌다고 치자(대체 · 환급) — 메모리 게이트웨이는 지금 단가로 합계를 낸다.
    gateway.setUnitPrice(40);

    await expect(confirmSmsBatchCost(batchId, { gateway })).resolves.toMatchObject({
      confirmed: true,
      chargedAmount: 80,
    });
    await expect(confirmSmsBatchCost(batchId, { gateway })).resolves.toMatchObject({
      confirmed: true,
      chargedAmount: 80,
    });
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      estimatedCost: 90,
      actualCost: 80,
    });
  });

  it('73시간에도 결과가 없어 「결과 미확인」으로 닫은 뒤에도 비용을 확정한다', async () => {
    const gateway = createInMemorySmsGateway();
    const { created, surveyId, batchId } = await createAndDispatch(gateway, 1);
    const [recipient] = await loadRecipients(created.campaignId);
    gateway.setResult(recipient!.id, { statusCode: '3000', channel: null });

    const { step, ran } = reconcileStep();
    const result = await runSmsBatchReconcile(
      { campaignId: created.campaignId, surveyId, batchId },
      step,
      {
        load: loadSmsBatchReconcileTarget,
        reconcile: (id) => reconcileSmsBatch(id, { gateway }),
        closeUnconfirmed: closeUnconfirmedSmsRecipients,
        confirmCost: (id) => confirmSmsBatchCost(id, { gateway }),
      },
    );

    expect(ran.slice(-2)).toEqual(['close-unconfirmed', 'confirm-cost']);
    expect(result).toMatchObject({ closedUnconfirmed: 1, cost: { confirmed: true } });
    expect((await loadCampaign(created.campaignId)).costConfirmedAt).toBeInstanceOf(Date);
  });

  it('가짜 회차는 비용이 없다 — 확정 단계가 서비스를 부르지 않는다', async () => {
    const { surveyId, templateId, targetIds } = await seed(1);
    const created = await createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID);
    const batch = await loadBatch(created.campaignId);
    await handleSmsCampaignQueued(
      { campaignId: created.campaignId, surveyId, batchId: batch.id },
      dispatchStep().step,
      captureLogger().logger,
    );

    const { step, ran } = reconcileStep();
    const result = await runSmsBatchReconcile(
      { campaignId: created.campaignId, surveyId, batchId: batch.id },
      step,
    );

    expect(ran).not.toContain('confirm-cost');
    expect(result).toMatchObject({ skipped: false, simulated: true, cost: null });
    await expect(confirmSmsBatchCost(batch.id)).resolves.toMatchObject({
      confirmed: false,
      reason: 'simulated',
    });
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      estimatedCost: null,
      actualCost: null,
      costConfirmedAt: null,
    });
  });

  it('서비스가 과금 합계를 아직 주지 않으면 확정하지 않고 잠정으로 둔다', async () => {
    const gateway = createInMemorySmsGateway();
    const { created, batchId } = await createAndDispatch(gateway, 1);
    const real = gateway.getGroup.bind(gateway);
    gateway.getGroup = async (groupId) => ({ ...(await real(groupId)), chargedAmount: null });

    await expect(confirmSmsBatchCost(batchId, { gateway })).resolves.toMatchObject({
      confirmed: false,
      reason: 'unknown_amount',
    });
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      actualCost: null,
      costConfirmedAt: null,
    });
  });
});
