/**
 * 발송 재시도의 틈 — 발송 잡의 단계 사이에서 실패해 다시 도는 동안 바뀐 사정(수신거부 번호 · 보관기한 ·
 * 대상 삭제 · 응답 완료)과 「메시지 넣음」에 멈춘 묶음의 복구 (real local DB).
 *
 * Inngest 는 끝난 단계를 다시 돌리지 않는다. 그래서 여기 테스트는 **끝난 단계의 결과를 저장해 두는
 * step**(`memoStep`)으로 같은 실행의 재시도를 흉내 낸다 — 앞 단계의 확인이 뒤 단계의 재시도에 닿지
 * 않는 틈이 그대로 드러난다.
 *
 * 시각은 전부 넘긴다(낮 `NOON`) — 실제 회차는 야간에 발송을 미루므로 밤에 돌려도 같은 결과가 나오게.
 * 「오래 머문」 묶음은 묶음의 시각 열을 그 시각 기준으로 되돌려 만든다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sms_24`). 일반 pnpm test 에서는 스킵.
 */
import { asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable } from '@/db/schema';
import {
  smsCampaigns,
  smsOptoutNumbers,
  smsRecipients,
  smsSendBatches,
  smsTemplates,
} from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import {
  SMS_CAMPAIGN_DISPATCHED_EVENT,
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '@/server/sms/domain/sms-campaign';
import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import {
  SMS_SENDING_STALL_MS,
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import { createSmsCampaign, resendSmsCampaign } from '@/server/sms/services/campaigns';
import {
  listStalledSendingSmsBatches,
  listStalledSmsBatches,
} from '@/server/sms/services/fallback-sweep';
import { addSmsOptoutNumbers } from '@/server/sms/services/optout-numbers';
import { applySmsRecipientResult } from '@/server/sms/services/recipient-transition';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  handleSmsCampaignQueued,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';
import {
  type SmsSweepStep,
  runSmsFallbackSweep,
} from '@/server/workflows/jobs/sms-fallback-sweeper';

import {
  type InMemorySmsGateway,
  createInMemorySmsGateway,
} from '../helpers/in-memory-sms-gateway';

// 이 브라우저가 「테스트 데이터 보기」를 켰는가 — 이 스위트는 늘 실 파티션이다(server/data-scope).
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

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

/** 이 스위트 전용 번호 — `010-0024-NNNN`. 끝자리 1 은 가짜 결과 규칙에서 「LMS 로 받음」이다. */
const num = (last4: number) => `010-0024-${String(last4).padStart(4, '0')}`;
const digits = (value: string) => value.replace(/[^0-9]/g, '');
const blindOf = (value: string) => blindIndex('mobile', digits(value));

/** KST 시각 — 2026-11-10 */
const kst = (hhmm: string) => new Date(`2026-11-10T${hhmm}:00+09:00`);
const NOON = kst('12:00');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function dispatchOps(gateway: InMemorySmsGateway, now: Date = NOON): SmsDispatchOps {
  return {
    prepare: (batchId) => prepareSmsBatchDispatch(batchId, { now }),
    ensureGroup: (batchId) => ensureSmsBatchGroup(batchId, { gateway }),
    addMessages: (batchId) => addSmsBatchMessages(batchId, { gateway, now }),
    send: (batchId) => sendSmsBatch(batchId, { gateway, now }),
    reconcile: (batchId) => reconcileSmsBatch(batchId, { gateway }),
  };
}

type DispatchEvent = { name: string; data: SmsCampaignBatchEventData };

/** 단계를 매번 그대로 돌리는 step — 새 실행. */
function freshStep() {
  const ran: string[] = [];
  const events: DispatchEvent[] = [];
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

/** Inngest 처럼 끝난 단계의 결과를 저장해 두고, 다시 돌 때는 그 값을 그대로 돌려주는 step — 같은 실행의 재시도. */
function memoStep() {
  const memo = new Map<string, unknown>();
  const ran: string[] = [];
  const events: DispatchEvent[] = [];
  const step: SmsDispatchStep = {
    run: async (id, callback) => {
      if (memo.has(id)) return memo.get(id) as never;
      ran.push(id);
      const value = await callback();
      memo.set(id, value);
      return value;
    },
    sendEvent: async (_id, event) => {
      events.push(event);
    },
  };
  return { step, ran, events };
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

const UNAVAILABLE = () => new SmsGatewayError('unavailable', '일시 오류');

run('문자 발송 재시도의 틈과 「메시지 넣음」 복구 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    // 개발자 셸에 솔라피 키가 있어도 「연결 전」에서 시작한다 — 실제 게이트웨이는 테스트가 끼운 것뿐이다.
    for (const key of SOLAPI_ENV) vi.stubEnv(key, '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    // 전사 공통 표 — 이 스위트가 넣은 번호를 전부 지운다(다음 테스트 · 다른 스위트에 새지 않게).
    if (optedOut.length > 0) {
      await db
        .delete(smsOptoutNumbers)
        .where(inArray(smsOptoutNumbers.phoneBlindIndex, optedOut.splice(0).map(blindOf)));
    }
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  let nextNumber = 0;
  /** 스위트 대역에서 겹치지 않는 번호 하나 — 끝자리는 늘 1(받음). */
  const freshNumber = () => {
    nextNumber += 1;
    return num(nextNumber * 10 + 1);
  };

  async function newSurvey(opts: { piiRetentionUntil?: Date } = {}): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({
        title: '문자-재시도문지기-테스트-설문',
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

  async function newTarget(surveyId: string, resid: number, phone: string): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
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

  /** 설문 + 템플릿 + 대상 n 명. `phones[i]` 는 `targetIds[i]` 의 번호다. */
  async function seed(n: number, opts: { piiRetentionUntil?: Date } = {}) {
    const surveyId = await newSurvey(opts);
    const templateId = await newTemplate(surveyId);
    const targetIds: string[] = [];
    const phones: string[] = [];
    for (let i = 1; i <= n; i += 1) {
      const phone = freshNumber();
      phones.push(phone);
      targetIds.push(await newTarget(surveyId, i, phone));
    }
    return { surveyId, templateId, targetIds, phones };
  }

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

  /** 조사 대상 id → 그 대상의 수신자 줄 */
  async function recipientOf(campaignId: string, contactTargetId: string) {
    const rows = await loadRecipients(campaignId);
    const row = rows.find((r) => r.contactTargetId === contactTargetId);
    if (!row) throw new Error('수신자 없음');
    return row;
  }

  /** 목록에 번호를 넣는다(엑셀 들여오기와 같은 길 — 솔라피 자체 차단으로는 막히지 않는 번호). */
  const optedOut: string[] = [];
  const optOut = (...numbers: string[]) => {
    optedOut.push(...numbers);
    return addSmsOptoutNumbers(
      db,
      numbers.map((n) => ({ number: digits(n) })),
      { source: 'import', registeredBy: USER_ID },
    );
  };

  /**
   * 실제(가짜 아님) 회차 하나 — 실제 게이트웨이 자리에 메모리 게이트웨이.
   * `simulated: true` 면 게이트웨이를 주지 않아 가짜 발송 회차가 된다.
   */
  async function newCampaign(
    n: number,
    opts: { gateway?: InMemorySmsGateway; piiRetentionUntil?: Date } = {},
  ) {
    const seeded = await seed(
      n,
      opts.piiRetentionUntil ? { piiRetentionUntil: opts.piiRetentionUntil } : {},
    );
    const created = await createSmsCampaign(
      {
        surveyId: seeded.surveyId,
        smsTemplateId: seeded.templateId,
        contactTargetIds: seeded.targetIds,
        requestId: randomUUID(),
      },
      USER_ID,
      opts.gateway ? { gateway: opts.gateway, now: NOON } : { now: NOON },
    );
    const batch = await loadBatch(created.campaignId);
    const data: SmsCampaignBatchEventData = {
      campaignId: created.campaignId,
      surveyId: seeded.surveyId,
      batchId: batch.id,
    };
    return { ...seeded, campaignId: created.campaignId, batchId: batch.id, data };
  }

  /** prepare → 그룹 만들기 → 메시지 넣기까지 — 묶음이 「메시지 넣음」에 선다. */
  async function addOnly(batchId: string, gateway: InMemorySmsGateway, now: Date = NOON) {
    await prepareSmsBatchDispatch(batchId, { now });
    await ensureSmsBatchGroup(batchId, { gateway });
    await addSmsBatchMessages(batchId, { gateway, now });
  }

  /** 묶음이 `now` 기준으로 그만큼 전에 만들어지고 · 마지막으로 움직인 것으로 되돌린다. */
  async function ageBatch(
    batchId: string,
    now: Date,
    age: { createdAgoMs: number; updatedAgoMs: number },
  ) {
    await db
      .update(smsSendBatches)
      .set({
        createdAt: new Date(now.getTime() - age.createdAgoMs),
        updatedAt: new Date(now.getTime() - age.updatedAgoMs),
      })
      .where(eq(smsSendBatches.id, batchId));
  }

  /** 발송된 그룹들에 든 번호 — 실제로 문자가 나간 번호다(넣기만 하고 버린 그룹은 세지 않는다). */
  function sentNumbers(gateway: InMemorySmsGateway): string[] {
    return gateway
      .groupIds()
      .filter((groupId) => gateway.isSent(groupId))
      .flatMap((groupId) => gateway.messagesIn(groupId).map((m) => m.to))
      .sort();
  }

  /** 넣기든 발송이든 서비스에 넘어간 번호 전부 */
  function handedNumbers(gateway: InMemorySmsGateway): string[] {
    return gateway.groupIds().flatMap((groupId) => gateway.messagesIn(groupId).map((m) => m.to));
  }

  const callsOf = (gateway: InMemorySmsGateway, method: string) =>
    gateway.calls.filter((call) => call.method === method);

  const noPii = (value: unknown) => {
    const text = JSON.stringify(value);
    // 번호 모양(하이픈 있든 없든) · 본문 · 링크 — 글자 `010` 만 보면 무작위 UUID 에 우연히 걸린다.
    expect(text).not.toMatch(/010-?0024/);
    expect(text).not.toContain('메가리서치입니다');
    expect(text).not.toContain(LINK_BASE);
  };

  // ───────────────────────────────────────────────────────────────────────────
  // 1) 메시지를 넣는 단계 — 재시도 사이에 바뀐 사정
  // ───────────────────────────────────────────────────────────────────────────

  it.each([
    ['그룹 만들기', 'createGroup', ['prepare', 'ensure-group']],
    ['메시지 넣기', 'listGroupMessages', ['prepare', 'ensure-group', 'add-messages']],
  ] as const)(
    'prepare 가 끝난 뒤 %s가 실패하고 재시도 전에 수신거부 번호가 등록되면, 그 번호는 서비스에 넘어가지 않고 「건너뜀 · 수신거부 번호」로 닫힌다 — 나머지는 나간다',
    async (_label, failing, ranBeforeRetry) => {
      const gateway = createInMemorySmsGateway();
      const { campaignId, data, targetIds, phones } = await newCampaign(3, { gateway });
      const attempt = memoStep();

      gateway.failNext(failing, UNAVAILABLE());
      await expect(
        handleSmsCampaignQueued(data, attempt.step, captureLogger().logger, dispatchOps(gateway)),
      ).rejects.toBeInstanceOf(SmsGatewayError);
      expect(attempt.ran).toEqual(ranBeforeRetry);

      // 재시도 전에 담당자가 수신거부 번호를 들여왔다.
      await optOut(phones[1]!);
      const capture = captureLogger();
      const result = await handleSmsCampaignQueued(
        data,
        attempt.step,
        capture.logger,
        dispatchOps(gateway),
      );

      // prepare 는 저장된 결과를 썼다 — 다시 돌지 않았다.
      expect(attempt.ran.filter((id) => id === 'prepare')).toHaveLength(1);
      expect(result).toMatchObject({
        skipped: false,
        skippedRecipients: 1,
        add: { added: 2, failed: 0 },
        send: { outcome: 'sent', sent: 2 },
      });
      expect(handedNumbers(gateway)).not.toContain(digits(phones[1]!));
      expect(sentNumbers(gateway)).toEqual([digits(phones[0]!), digits(phones[2]!)].sort());

      expect(await recipientOf(campaignId, targetIds[1]!)).toMatchObject({
        status: 'skipped_unsubscribed',
        errorReason: '수신거부 번호',
        solapiMessageId: null,
      });
      expect(await recipientOf(campaignId, targetIds[0]!)).toMatchObject({ status: 'sent' });
      expect(await loadCampaign(campaignId)).toMatchObject({
        status: 'sending',
        recipientCount: 3,
        sentCount: 2,
        skippedUnsubscribedCount: 1,
      });
      noPii(capture.lines);
    },
  );

  it('prepare 가 끝난 뒤 조사 대상이 지워진 수신자도 메시지를 넣는 단계에서 걸린다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, data, targetIds, phones } = await newCampaign(2, { gateway });
    const attempt = memoStep();
    gateway.failNext('createGroup', UNAVAILABLE());
    await expect(
      handleSmsCampaignQueued(data, attempt.step, captureLogger().logger, dispatchOps(gateway)),
    ).rejects.toBeInstanceOf(SmsGatewayError);

    await db.delete(contactTargets).where(eq(contactTargets.id, targetIds[0]!));
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ skippedRecipients: 1, send: { outcome: 'sent', sent: 1 } });
    expect(handedNumbers(gateway)).toEqual([digits(phones[1]!)]);
    const rows = await loadRecipients(campaignId);
    expect(rows.find((r) => r.contactTargetId === null)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '조사 대상이 삭제됨',
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      sentCount: 1,
      skippedUnsubscribedCount: 1,
    });
  });

  it('대체 회차는 prepare 가 끝난 뒤 응답을 마친 대상도 메시지를 넣는 단계에서 걸린다 — 단체 회차는 거르지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const parent = await newCampaign(1, { gateway });
    const fallback = await newCampaign(2, { gateway });
    // 대체 회차로 바꿔 둔다 — 대체 회차를 만드는 길은 대체 발송 서비스의 것이고, 여기서 보는 것은 문지기다.
    await db
      .update(smsCampaigns)
      .set({ kind: 'fallback', parentCampaignId: parent.campaignId, clientRequestId: null })
      .where(eq(smsCampaigns.id, fallback.campaignId));
    const bulk = await newCampaign(1, { gateway });

    for (const campaign of [fallback, bulk]) {
      const attempt = memoStep();
      gateway.failNext('createGroup', UNAVAILABLE());
      await expect(
        handleSmsCampaignQueued(
          campaign.data,
          attempt.step,
          captureLogger().logger,
          dispatchOps(gateway),
        ),
      ).rejects.toBeInstanceOf(SmsGatewayError);
      await db
        .update(contactTargets)
        .set({ respondedAt: new Date() })
        .where(eq(contactTargets.id, campaign.targetIds[0]!));
      await handleSmsCampaignQueued(
        campaign.data,
        attempt.step,
        captureLogger().logger,
        dispatchOps(gateway),
      );
    }

    expect(await recipientOf(fallback.campaignId, fallback.targetIds[0]!)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '응답 완료로 대체 발송 생략',
    });
    expect(await recipientOf(fallback.campaignId, fallback.targetIds[1]!)).toMatchObject({
      status: 'sent',
    });
    expect(handedNumbers(gateway)).not.toContain(digits(fallback.phones[0]!));
    // 단체 회차는 응답자에게 일부러 보내는 경우가 있다 — 거르지 않는다.
    expect(await recipientOf(bulk.campaignId, bulk.targetIds[0]!)).toMatchObject({
      status: 'sent',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 2) 발송 단계 — 메시지를 넣은 뒤 바뀐 사정
  // ───────────────────────────────────────────────────────────────────────────

  it('메시지를 넣은 뒤 · 발송 전에 수신거부 번호가 등록되면 그 그룹은 보내지 않고 버린다 — 남은 수신자는 새 그룹으로 한 번씩만 나간다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data, targetIds, phones } = await newCampaign(3, { gateway });
    const attempt = memoStep();

    // 메시지는 다 넣었고 발송 요청이 일시 오류로 실패했다(잡이 다시 돈다).
    gateway.failNext('sendGroup', UNAVAILABLE());
    await expect(
      handleSmsCampaignQueued(data, attempt.step, captureLogger().logger, dispatchOps(gateway)),
    ).rejects.toBeInstanceOf(SmsGatewayError);
    expect(attempt.ran).toEqual(['prepare', 'ensure-group', 'add-messages', 'send']);
    const [firstGroup] = gateway.groupIds();
    expect(gateway.messagesIn(firstGroup!)).toHaveLength(3);

    await optOut(phones[1]!);
    const capture = captureLogger();
    const retried = await handleSmsCampaignQueued(
      data,
      attempt.step,
      capture.logger,
      dispatchOps(gateway),
    );

    // 그 그룹은 발송하지 않았다 — 걸린 번호가 든 채로는 보낼 수 없다.
    expect(gateway.isSent(firstGroup!)).toBe(false);
    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
    expect(retried).toMatchObject({
      skipped: false,
      skippedRecipients: 1,
      send: { outcome: 'held', held: 'regrouped', sent: 0 },
    });
    // 발송되지 않았으니 재조정 이벤트는 없고, 같은 묶음을 다시 큐에 올린다.
    expect(attempt.events).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'created', solapiGroupId: null });
    expect(await recipientOf(campaignId, targetIds[1]!)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '수신거부 번호',
      solapiMessageId: null,
    });
    expect(await recipientOf(campaignId, targetIds[0]!)).toMatchObject({
      status: 'queued',
      solapiMessageId: null,
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      sentCount: 0,
      skippedUnsubscribedCount: 1,
    });
    // 버린 그룹은 경고 로그 한 줄 — 식별자와 건수만.
    const warn = capture.lines.filter((l) => l.level === 'warn');
    expect(warn).toHaveLength(1);
    expect(warn[0]?.message).toContain('그룹을 버');
    expect(warn[0]?.fields).toMatchObject({
      campaignId,
      batchId,
      skippedRecipients: 1,
      discardedGroupId: firstGroup,
    });
    noPii(capture.lines);
    // 다시 올리는 발행이 유실돼도 묶음이 「만듦」에 있어 스위퍼가 집는다.
    expect(
      await listStalledSmsBatches(new Date(Date.now() + 3 * MINUTE), { surveyId: data.surveyId }),
    ).toEqual([data]);

    // 다시 큐에 오른 새 실행 — 새 그룹을 만들어 남은 둘만 보낸다.
    const next = freshStep();
    const sent = await handleSmsCampaignQueued(
      data,
      next.step,
      captureLogger().logger,
      dispatchOps(gateway),
    );
    expect(sent).toMatchObject({ skipped: false, send: { outcome: 'sent', sent: 2 } });
    expect(next.events).toEqual([{ name: SMS_CAMPAIGN_DISPATCHED_EVENT, data }]);
    expect(gateway.groupIds()).toHaveLength(2);
    expect(gateway.isSent(firstGroup!)).toBe(false);
    expect(sentNumbers(gateway)).toEqual([digits(phones[0]!), digits(phones[2]!)].sort());
    expect(await loadCampaign(campaignId)).toMatchObject({
      sentCount: 2,
      skippedUnsubscribedCount: 1,
    });

    // 같은 이벤트가 한 번 더 와도 더 나가지 않는다.
    await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );
    expect(sentNumbers(gateway)).toHaveLength(2);
  });

  it('메시지를 넣은 뒤 그룹의 전원이 걸리면 발송 요청 없이 묶음을 닫고 회차가 끝난다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data, phones } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    await optOut(phones[0]!);

    const run1 = freshStep();
    const result = await handleSmsCampaignQueued(
      data,
      run1.step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({
      skippedRecipients: 1,
      send: { outcome: 'held', held: 'all_skipped' },
    });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    expect(run1.events).toEqual([]);
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'sent' });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 0,
      skippedUnsubscribedCount: 1,
    });
  });

  it('메시지를 넣은 뒤 조사 대상이 지워진 수신자 · 대체 회차의 응답 완료 대상도 발송 단계에서 걸린다', async () => {
    const gateway = createInMemorySmsGateway();
    const parent = await newCampaign(1, { gateway });
    const fallback = await newCampaign(3, { gateway });
    await db
      .update(smsCampaigns)
      .set({ kind: 'fallback', parentCampaignId: parent.campaignId, clientRequestId: null })
      .where(eq(smsCampaigns.id, fallback.campaignId));
    await addOnly(fallback.batchId, gateway);

    await db.delete(contactTargets).where(eq(contactTargets.id, fallback.targetIds[0]!));
    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, fallback.targetIds[1]!));

    const held = await sendSmsBatch(fallback.batchId, { gateway, now: NOON });
    expect(held).toMatchObject({ outcome: 'held', held: 'regrouped', skipped: 2 });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);

    await handleSmsCampaignQueued(
      fallback.data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );
    expect(sentNumbers(gateway)).toEqual([digits(fallback.phones[2]!)]);
    const rows = await loadRecipients(fallback.campaignId);
    expect(rows.map((r) => [r.status, r.errorReason]).sort()).toEqual(
      [
        ['sent', null],
        ['skipped_unsubscribed', '응답 완료로 대체 발송 생략'],
        ['skipped_unsubscribed', '조사 대상이 삭제됨'],
      ].sort(),
    );
  });

  it('가짜 회차도 메시지를 넣은 뒤 걸린 수신자에게는 내지 않는다 — 나머지는 받음으로 끝난다', async () => {
    const { campaignId, batchId, data, targetIds, phones } = await newCampaign(2);
    expect((await loadCampaign(campaignId)).simulated).toBe(true);
    await prepareSmsBatchDispatch(batchId, { now: NOON });
    await ensureSmsBatchGroup(batchId);
    await addSmsBatchMessages(batchId, { now: NOON });
    await optOut(phones[0]!);

    const first = freshStep();
    const held = await handleSmsCampaignQueued(data, first.step, captureLogger().logger);
    expect(held).toMatchObject({ send: { outcome: 'held', held: 'regrouped' } });
    expect(first.events).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);

    await handleSmsCampaignQueued(data, freshStep().step, captureLogger().logger);
    expect(await recipientOf(campaignId, targetIds[0]!)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '수신거부 번호',
    });
    expect(await recipientOf(campaignId, targetIds[1]!)).toMatchObject({ status: 'delivered' });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 1,
      skippedUnsubscribedCount: 1,
    });
  });

  it('메시지를 넣은 뒤 · 발송 전에 보관기한이 지나면 발송 요청이 서비스로 가지 않고 수신자가 건너뜀으로 닫히며 회차가 끝난다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, data } = await newCampaign(2, {
      gateway,
      piiRetentionUntil: new Date(NOON.getTime() + MINUTE),
    });
    const attempt = memoStep();
    gateway.failNext('sendGroup', UNAVAILABLE());
    await expect(
      handleSmsCampaignQueued(data, attempt.step, captureLogger().logger, dispatchOps(gateway)),
    ).rejects.toBeInstanceOf(SmsGatewayError);
    expect((await loadBatch(campaignId)).stage).toBe('messages_added');

    // 재시도 전에 기한이 지났다(또는 담당자가 기한을 앞당겼다).
    const later = new Date(NOON.getTime() + 2 * MINUTE);
    const capture = captureLogger();
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      capture.logger,
      dispatchOps(gateway, later),
    );

    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
    expect(sentNumbers(gateway)).toEqual([]);
    expect(result).toMatchObject({
      skipped: false,
      skippedRecipients: 2,
      send: { outcome: 'held', held: 'retention_expired', sent: 0 },
    });
    expect(attempt.events).toEqual([]);
    expect((await loadRecipients(campaignId)).map((r) => [r.status, r.errorReason])).toEqual([
      ['skipped_unsubscribed', '개인정보 보관기한 경과'],
      ['skipped_unsubscribed', '개인정보 보관기한 경과'],
    ]);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 0,
      skippedUnsubscribedCount: 2,
    });
    expect((await loadBatch(campaignId)).stage).toBe('sent');
    expect(capture.lines.some((l) => l.level === 'warn' && l.message.includes('보관기한'))).toBe(
      true,
    );
    noPii(capture.lines);
  });

  it('가짜 회차도 메시지를 넣은 뒤 보관기한이 지나면 내지 않는다', async () => {
    const { campaignId, batchId } = await newCampaign(1, {
      piiRetentionUntil: new Date(NOON.getTime() + MINUTE),
    });
    await prepareSmsBatchDispatch(batchId, { now: NOON });
    await ensureSmsBatchGroup(batchId);
    await addSmsBatchMessages(batchId, { now: NOON });

    const result = await sendSmsBatch(batchId, { now: new Date(NOON.getTime() + 2 * MINUTE) });

    expect(result).toMatchObject({ outcome: 'held', held: 'retention_expired', skipped: 1 });
    expect((await loadRecipients(campaignId))[0]).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '개인정보 보관기한 경과',
    });
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'completed' });
  });

  it('이미 발송된 그룹의 발송 단계가 다시 돌면 보관기한 · 수신거부 번호와 무관하게 성공으로 치고 결과를 받는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data, phones } = await newCampaign(2, {
      gateway,
      piiRetentionUntil: new Date(NOON.getTime() + MINUTE),
    });
    await addOnly(batchId, gateway);
    // 발송 요청은 서비스에 닿아 문자가 나갔는데, 우리 표에 적기 전에 죽었다.
    const groupId = (await loadBatch(campaignId)).solapiGroupId!;
    await gateway.sendGroup(groupId);
    expect((await loadBatch(campaignId)).stage).toBe('messages_added');

    // 그 뒤 기한이 지나고 수신거부 번호가 등록됐다 — 이미 나간 문자는 되돌릴 수 없다.
    await optOut(phones[0]!);
    const later = new Date(NOON.getTime() + 2 * MINUTE);
    const attempt = freshStep();
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      captureLogger().logger,
      // prepare · 메시지 넣기는 기한 안에서 끝난 단계다 — 발송 단계만 늦게 다시 돈다.
      { ...dispatchOps(gateway), send: (id) => sendSmsBatch(id, { gateway, now: later }) },
    );

    expect(result).toMatchObject({ skipped: false, send: { outcome: 'already_sent', sent: 2 } });
    expect(attempt.events).toEqual([{ name: SMS_CAMPAIGN_DISPATCHED_EVENT, data }]);
    // 발송을 다시 요청하지 않았다.
    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'sent', solapiGroupId: groupId });
    expect((await loadRecipients(campaignId)).every((r) => r.status === 'sent')).toBe(true);

    // 결과를 받는다.
    await reconcileSmsBatch(batchId, { gateway });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 2,
      deliveredCount: 2,
      skippedUnsubscribedCount: 0,
    });
  });

  it('발송은 됐는데 기록이 안 된 묶음이 기한이 지난 뒤 새 실행으로 처음부터 다시 돌아도 수신자를 건너뜀으로 덮지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(2, {
      gateway,
      piiRetentionUntil: new Date(NOON.getTime() + MINUTE),
    });
    await addOnly(batchId, gateway);
    await gateway.sendGroup((await loadBatch(campaignId)).solapiGroupId!);

    // 새 실행 — prepare · 메시지 넣기 · 발송이 전부 기한이 지난 뒤에 돈다.
    const later = new Date(NOON.getTime() + 2 * MINUTE);
    const attempt = freshStep();
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      captureLogger().logger,
      dispatchOps(gateway, later),
    );

    // 앞 두 단계는 그룹에 든 수신자를 닫지 않고 발송 단계에 맡긴다 — 발송 단계가 그룹을 조회해 정한다.
    expect(attempt.ran).toEqual(['prepare', 'ensure-group', 'add-messages', 'send']);
    expect(result).toMatchObject({
      skipped: false,
      skippedRecipients: 0,
      send: { outcome: 'already_sent', sent: 2 },
    });
    expect((await loadRecipients(campaignId)).map((r) => [r.status, r.errorReason])).toEqual([
      ['sent', null],
      ['sent', null],
    ]);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      sentCount: 2,
      skippedUnsubscribedCount: 0,
    });
  });

  it('아직 넣지 않은 수신자와 그룹에 든 수신자가 섞인 묶음도 기한이 지나면 전원을 건너뛴다 — 건수는 한 번씩만 센다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(3, {
      gateway,
      piiRetentionUntil: new Date(NOON.getTime() + MINUTE),
    });
    await prepareSmsBatchDispatch(batchId, { now: NOON });
    await ensureSmsBatchGroup(batchId, { gateway });
    // 한 명만 서비스가 받았고 나머지 둘은 응답이 끊겨 아직 대기다 — 그 둘은 그룹에도 없다.
    const [first] = await loadRecipients(campaignId);
    const groupId = (await loadBatch(campaignId)).solapiGroupId!;
    const { accepted } = await gateway.addMessages(groupId, [
      { recipientId: first!.id, to: '01000240000', from: '', subject: '제목', text: '본문' },
    ]);
    await db
      .update(smsRecipients)
      .set({ status: 'sending', solapiMessageId: accepted[0]!.messageId })
      .where(eq(smsRecipients.id, first!.id));

    const later = new Date(NOON.getTime() + 2 * MINUTE);
    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway, later),
    );

    expect(result).toMatchObject({
      skippedRecipients: 3,
      send: { outcome: 'held', held: 'retention_expired', skipped: 1 },
    });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    // 기한이 지난 뒤로는 번호를 더 넘기지 않았다.
    expect(gateway.messagesIn(groupId)).toHaveLength(1);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      recipientCount: 3,
      sentCount: 0,
      skippedUnsubscribedCount: 3,
    });
    expect((await loadBatch(campaignId)).stage).toBe('sent');
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 3) 「메시지 넣음」에 멈춘 묶음 — 스위퍼가 집는다
  // ───────────────────────────────────────────────────────────────────────────

  const STALLED = { createdAgoMs: 30 * MINUTE, updatedAgoMs: 11 * MINUTE };

  /** 스위퍼 잡 한 번 — 이 설문의 묶음만 보고, 다시 올린 이벤트를 돌려준다. */
  async function sweep(surveyId: string, now: Date) {
    const sent: DispatchEvent[] = [];
    const step: SmsSweepStep = {
      run: async (_id, callback) => callback(),
      sendEvent: async (_id, events) => {
        sent.push(...events);
      },
    };
    const capture = captureLogger();
    const result = await runSmsFallbackSweep(step, capture.logger, {
      confirmPending: async () => ({ recipients: 0, batchIds: [], held: 0, failedBatches: 0 }),
      listStalled: () => listStalledSmsBatches(now, { surveyId }),
      listStalledSending: () => listStalledSendingSmsBatches(now, { surveyId }),
      closeOverdue: async () => ({ batchIds: [], closed: 0, failedBatches: 0 }),
    });
    return { result, sent, log: capture.lines };
  }

  it('「메시지 넣음」에 오래 머문 묶음을 스위퍼가 집는다 — 방금 넣은 묶음 · 닫힌 회차의 묶음은 집지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    const scope = { surveyId };

    // 방금 넣었다 — 발송 잡이 아직 재시도 중일 수 있다.
    await ageBatch(batchId, NOON, {
      createdAgoMs: 5 * MINUTE,
      updatedAgoMs: SMS_SENDING_STALL_MS - MINUTE,
    });
    expect(await listStalledSendingSmsBatches(NOON, scope)).toEqual([]);

    await ageBatch(batchId, NOON, STALLED);
    expect(await listStalledSendingSmsBatches(NOON, scope)).toEqual([data]);
    // 「만듦」 묶음을 올리는 점검과 겹치지 않는다.
    expect(await listStalledSmsBatches(NOON, scope)).toEqual([]);

    // 스위퍼 잡이 그 묶음을 다시 발행하고 경고 로그 한 줄을 남긴다.
    const swept = await sweep(surveyId, NOON);
    expect(swept.result).toMatchObject({ requeued: 0, resumed: 1 });
    expect(swept.sent).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);
    const warn = swept.log.filter((l) => l.level === 'warn');
    expect(warn).toHaveLength(1);
    expect(warn[0]?.message).toContain('메시지 넣음');
    expect(warn[0]?.fields).toMatchObject({ batchIds: [batchId] });

    // 취소 · 접수 실패로 닫힌 회차의 묶음은 올리지 않는다.
    await db
      .update(smsCampaigns)
      .set({ status: 'cancelled' })
      .where(eq(smsCampaigns.id, campaignId));
    expect(await listStalledSendingSmsBatches(NOON, scope)).toEqual([]);
  });

  it('멈춘 묶음의 그룹이 이미 발송됐으면 우리 기록을 「발송함」으로 맞추고 재조정 이벤트를 낸다 — 다시 보내지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(2, { gateway });
    await addOnly(batchId, gateway);
    // 발송은 됐는데 우리 쪽 기록이 재시도까지 다 실패했다.
    await gateway.sendGroup((await loadBatch(campaignId)).solapiGroupId!);
    await ageBatch(batchId, NOON, STALLED);

    const swept = await sweep(surveyId, NOON);
    expect(swept.sent).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);
    const resumed = freshStep();
    const capture = captureLogger();
    const result = await handleSmsCampaignQueued(
      data,
      resumed.step,
      capture.logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'already_sent', sent: 2 } });
    expect(resumed.events).toEqual([{ name: SMS_CAMPAIGN_DISPATCHED_EVENT, data }]);
    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'sent' });
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'sending', sentCount: 2 });
    expect(sentNumbers(gateway)).toHaveLength(2);
    expect(gateway.groupIds()).toHaveLength(1);
    expect(gateway.duplicateRecipientIds(gateway.groupIds()[0]!)).toEqual([]);
    // 복구는 경고 로그 한 줄.
    const warn = capture.lines.filter((l) => l.level === 'warn');
    expect(warn).toHaveLength(1);
    expect(warn[0]?.message).toContain('이미 발송');
    noPii(capture.lines);
    // 발송된 묶음은 더 올리지 않는다.
    expect(await listStalledSendingSmsBatches(NOON, { surveyId })).toEqual([]);
  });

  it('발송된 뒤 웹훅이 수신자 전원의 결과를 먼저 적어 회차가 완료된 묶음도 집어 「발송함」으로 맞춘다 — 회차는 다시 열리지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(2, { gateway });
    await addOnly(batchId, gateway);
    // 발송은 됐는데 우리 쪽 기록이 실패했다. 그사이 웹훅이 결과를 다 적었다(묶음에 넣음 → 받음).
    await gateway.sendGroup((await loadBatch(campaignId)).solapiGroupId!);
    for (const recipient of await loadRecipients(campaignId)) {
      await applySmsRecipientResult({
        recipientId: recipient.id,
        messageId: recipient.solapiMessageId!,
        statusCode: '4000',
        channel: 'lms',
      });
    }
    const completed = await loadCampaign(campaignId);
    expect(completed).toMatchObject({ status: 'completed', sentCount: 2, deliveredCount: 2 });
    expect((await loadBatch(campaignId)).stage).toBe('messages_added');
    await ageBatch(batchId, NOON, STALLED);

    expect(await listStalledSendingSmsBatches(NOON, { surveyId })).toEqual([data]);
    const attempt = freshStep();
    await handleSmsCampaignQueued(data, attempt.step, captureLogger().logger, dispatchOps(gateway));

    expect(await loadBatch(campaignId)).toMatchObject({ stage: 'sent' });
    expect((await loadBatch(campaignId)).sentAt).not.toBeNull();
    // 회차는 완료 그대로다 — 다시 「발송 중」으로 열리지 않고 건수도 그대로다.
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      completedAt: completed.completedAt,
      sentCount: 2,
      deliveredCount: 2,
    });
    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
    expect(await listStalledSendingSmsBatches(NOON, { surveyId })).toEqual([]);
  });

  it('멈춘 묶음의 그룹이 아직 발송 전이면 문지기를 다시 거쳐 이어 보낸다 — 같은 수신자에게 두 번 나가지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data, phones, targetIds } = await newCampaign(3, {
      gateway,
    });
    await addOnly(batchId, gateway);
    await ageBatch(batchId, NOON, STALLED);
    // 멈춰 있는 동안 한 명이 수신거부 번호가 됐다.
    await optOut(phones[2]!);

    const swept = await sweep(surveyId, NOON);
    expect(swept.sent).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);
    // 스위퍼가 같은 묶음을 두 번 올려도(겹친 점검) 결과는 같다 — 큐에 오른 이벤트를 다 돌린다.
    const queue: SmsCampaignBatchEventData[] = [data, data];
    while (queue.length > 0) {
      const next = queue.shift()!;
      const attempt = freshStep();
      await handleSmsCampaignQueued(
        next,
        attempt.step,
        captureLogger().logger,
        dispatchOps(gateway),
      );
      for (const event of attempt.events) {
        if (event.name === SMS_CAMPAIGN_QUEUED_EVENT) queue.push(event.data);
      }
    }

    expect(sentNumbers(gateway)).toEqual([digits(phones[0]!), digits(phones[1]!)].sort());
    expect(await recipientOf(campaignId, targetIds[2]!)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '수신거부 번호',
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      sentCount: 2,
      skippedUnsubscribedCount: 1,
    });
    expect((await loadBatch(campaignId)).stage).toBe('sent');
  });

  it('멈춘 묶음의 그룹이 서비스에서 사라졌으면 접수 실패로 닫는다 — 「다시 보내기」가 열린다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(2, { gateway });
    await addOnly(batchId, gateway);
    await ageBatch(batchId, NOON, STALLED);
    // 발송 요청이 없는 그룹은 서비스가 스스로 지운다.
    gateway.forgetGroup((await loadBatch(campaignId)).solapiGroupId!);

    const capture = captureLogger();
    const attempt = freshStep();
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      capture.logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'rejected', sent: 0, failed: 2 } });
    expect(attempt.events).toEqual([]);
    expect(await loadBatch(campaignId)).toMatchObject({
      stage: 'rejected',
      rejectReason: '발송 전에 솔라피 그룹이 지워져 보내지 못했습니다',
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'rejected',
      rejectReason: '발송 전에 솔라피 그룹이 지워져 보내지 못했습니다',
      failedCount: 2,
    });
    for (const recipient of await loadRecipients(campaignId)) {
      expect(recipient).toMatchObject({
        status: 'failed',
        failureCategory: 'platform',
        errorReason: '접수 실패',
        fallbackPendingAt: null,
      });
    }
    expect(capture.lines.some((l) => l.level === 'warn' && l.message.includes('접수 실패'))).toBe(
      true,
    );
    expect(await listStalledSendingSmsBatches(NOON, { surveyId })).toEqual([]);

    const resent = await resendSmsCampaign(
      { surveyId, campaignId, requestId: randomUUID() },
      USER_ID,
      { gateway, now: NOON },
    );
    expect(resent).toMatchObject({ recipientCount: 2 });
  });

  it('멈춘 묶음을 이어 보내다 서비스가 접수 실패로 돌려주면 접수 실패로 닫는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    await ageBatch(batchId, NOON, STALLED);
    gateway.failNext('sendGroup', new SmsGatewayError('unknown', '접수 거부', 'GroupFailed'));

    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'rejected', failed: 1 } });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'rejected',
      rejectReason: '솔라피가 접수하지 않았습니다',
    });
    expect(sentNumbers(gateway)).toEqual([]);
  });

  it('만든 지 하루가 넘은 묶음은 이어 보내지 않고 접수 실패로 닫는다 — 늦은 문자가 나가지 않는다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    await ageBatch(batchId, NOON, { createdAgoMs: 25 * HOUR, updatedAgoMs: 25 * HOUR });

    expect(await listStalledSendingSmsBatches(NOON, { surveyId })).toEqual([data]);
    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'rejected', failed: 1 } });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'rejected',
      rejectReason: '발송이 하루 넘게 멈춰 보내지 않았습니다',
    });
  });

  it('하루가 넘은 묶음의 그룹이 서비스에서 사라졌으면 「그룹이 지워짐」으로 닫는다 — 발송을 요청해 보지 않고 안다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    await ageBatch(batchId, NOON, { createdAgoMs: 25 * HOUR, updatedAgoMs: 25 * HOUR });
    gateway.forgetGroup((await loadBatch(campaignId)).solapiGroupId!);

    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'rejected', failed: 1 } });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'rejected',
      rejectReason: '발송 전에 솔라피 그룹이 지워져 보내지 못했습니다',
    });
  });

  it('하루가 넘은 묶음이라도 그룹이 이미 발송됐으면 기록을 맞춘다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway);
    await gateway.sendGroup((await loadBatch(campaignId)).solapiGroupId!);
    await ageBatch(batchId, NOON, { createdAgoMs: 25 * HOUR, updatedAgoMs: 25 * HOUR });

    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway),
    );

    expect(result).toMatchObject({ send: { outcome: 'already_sent', sent: 1 } });
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'sending', sentCount: 1 });
  });

  it('야간에는 스위퍼가 올린 「메시지 넣음」 묶음을 이어 보내지 않는다 — 아침에 한 번만 나간다', async () => {
    const gateway = createInMemorySmsGateway();
    const { surveyId, campaignId, batchId, data } = await newCampaign(2, { gateway });
    // 20:50 에 메시지를 넣었고 발송 요청이 재시도까지 다 실패했다.
    await addOnly(batchId, gateway, kst('20:50'));
    const night = new Date(kst('21:10').getTime());
    await ageBatch(batchId, night, { createdAgoMs: 25 * MINUTE, updatedAgoMs: 20 * MINUTE });

    const swept = await sweep(surveyId, night);
    expect(swept.sent).toEqual([{ name: SMS_CAMPAIGN_QUEUED_EVENT, data }]);
    const attempt = freshStep();
    const capture = captureLogger();
    const result = await handleSmsCampaignQueued(
      data,
      attempt.step,
      capture.logger,
      dispatchOps(gateway, night),
    );

    expect(result).toEqual({ skipped: true, batchId, deferred: 'night' });
    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    expect(attempt.events).toEqual([]);
    expect((await loadBatch(campaignId)).stage).toBe('messages_added');
    expect((await loadRecipients(campaignId)).every((r) => r.status === 'sending')).toBe(true);
    // 미룸은 경고 로그 한 줄.
    const warn = capture.lines.filter((l) => l.level === 'warn');
    expect(warn).toHaveLength(1);
    expect(warn[0]?.message).toContain('야간');

    // 아침 8시 — 스위퍼가 다시 올린 실행이 같은 그룹을 한 번 보낸다.
    const morning = new Date('2026-11-11T08:00:00+09:00');
    expect(await listStalledSendingSmsBatches(morning, { surveyId })).toEqual([data]);
    const sent = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway, morning),
    );
    expect(sent).toMatchObject({ skipped: false, send: { outcome: 'sent', sent: 2 } });
    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
    expect(gateway.groupIds()).toHaveLength(1);
  });

  it('야간에 멈춘 묶음이라도 그룹이 이미 발송됐으면 기록을 맞춘다 — 보내는 일이 아니다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data } = await newCampaign(1, { gateway });
    await addOnly(batchId, gateway, kst('20:50'));
    await gateway.sendGroup((await loadBatch(campaignId)).solapiGroupId!);
    const night = kst('23:00');
    await ageBatch(batchId, night, { createdAgoMs: 3 * HOUR, updatedAgoMs: 2 * HOUR });

    const result = await handleSmsCampaignQueued(
      data,
      freshStep().step,
      captureLogger().logger,
      dispatchOps(gateway, night),
    );

    expect(result).toMatchObject({ skipped: false, send: { outcome: 'already_sent', sent: 1 } });
    expect(callsOf(gateway, 'sendGroup')).toHaveLength(1);
  });

  it('그룹 상태를 조회하지 못하면 아무것도 바꾸지 않고 그대로 올린다 — 다음 점검이 다시 본다', async () => {
    const gateway = createInMemorySmsGateway();
    const { campaignId, batchId, data, phones } = await newCampaign(2, { gateway });
    await addOnly(batchId, gateway);
    await optOut(phones[0]!);
    gateway.failNext('getGroup', UNAVAILABLE());

    await expect(
      handleSmsCampaignQueued(data, freshStep().step, captureLogger().logger, dispatchOps(gateway)),
    ).rejects.toBeInstanceOf(SmsGatewayError);

    expect(callsOf(gateway, 'sendGroup')).toEqual([]);
    expect((await loadBatch(campaignId)).stage).toBe('messages_added');
    expect((await loadRecipients(campaignId)).every((r) => r.status === 'sending')).toBe(true);
    expect(await loadCampaign(campaignId)).toMatchObject({ skippedUnsubscribedCount: 0 });
  });
});
