/**
 * 문자 다음 순위로 보내기 — 없는 번호 결과 → 대체 회차 → 다음 순위 번호로 한 통 더 (real local DB).
 *
 * 0182 의 표가 빈 DB 에서 재생된 뒤(`pnpm db:isolated sms_14`) 대체 발송의 성질을 고정한다 —
 * 어떤 결과에서 넘기는가 · 어느 번호로 넘기는가 · 누구를 빼는가 · 대체 회차는 부모당 하나 ·
 * 이 설문의 없는 번호를 다음 회차가 건너뛰는가 · 웹훅만으로는 나가지 않는가 · 스위퍼가 메우는가.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactAttempts, contactPii, contactTargets, surveys as surveysTable } from '@/db/schema';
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
import { logger } from '@/lib/logger';
import type { SmsSendAvailability } from '@/lib/sms/send-availability';
import {
  SMS_CAMPAIGN_QUEUED_EVENT,
  type SmsCampaignBatchEventData,
} from '@/server/sms/domain/sms-campaign';
import {
  SMS_SKIP_REASON_RESPONDED,
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { requestSmsRecipientFallbacks } from '@/server/sms/services/campaign-fallback';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import { createSmsCampaign, preflightSmsCampaign } from '@/server/sms/services/campaigns';
import {
  getSmsCampaignDetail,
  listSmsCampaignRecipients,
} from '@/server/sms/services/campaigns-read';
import {
  SMS_OVERDUE_BATCH_MS,
  SMS_SWEEP_STALL_MS,
  closeOverdueSmsBatches,
  confirmPendingSmsFallbacks,
  listStalledSmsBatches,
} from '@/server/sms/services/fallback-sweep';
import {
  applySmsRecipientResult,
  closeUnconfirmedSmsRecipients,
} from '@/server/sms/services/recipient-transition';
import { processSolapiSingleReports } from '@/server/sms/services/solapi-webhook';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  runSmsBatchDispatch,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';
import {
  type SmsSweepStep,
  runSmsFallbackSweep,
} from '@/server/workflows/jobs/sms-fallback-sweeper';
import type { ContactResultCode } from '@/shared/contracts/contacts';

import {
  type InMemorySmsGateway,
  createInMemorySmsGateway,
} from '../helpers/in-memory-sms-gateway';

// 발송 가능 판정의 결과를 테스트가 정한다 — null 이면 원래 판정(로컬은 연결 전이라 가짜 발송).
const { availability, gateOverride } = vi.hoisted(() => ({
  availability: { current: null as SmsSendAvailability | null },
  // 「하지 않음」(drop)은 아직 그 결과를 내는 막힘 이유가 없어 판정 결과를 직접 정해 본다.
  gateOverride: { current: null as 'send' | 'hold' | 'drop' | null },
}));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));
vi.mock('@/lib/sms/fallback-gate', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/sms/fallback-gate')>();
  return {
    ...original,
    decideSmsFallbackGate: (input: Parameters<typeof original.decideSmsFallbackGate>[0]) =>
      gateOverride.current ?? original.decideSmsFallbackGate(input),
  };
});
vi.mock('@/server/sms/services/send-availability', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/server/sms/services/send-availability')>();
  return {
    ...original,
    resolveSmsSendAvailability: async (
      ...args: Parameters<typeof original.resolveSmsSendAvailability>
    ) => availability.current ?? original.resolveSmsSendAvailability(...args),
  };
});

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
/** 발송 잡이 보는 시각 — 한국 시각 정오 */
const DAYTIME = new Date('2026-11-10T03:00:00Z');
/** 수신거부 번호 목록(전사 공통)에 들어가는 번호 — 다른 스위트의 대상 번호와 겹치지 않게 따로 둔다 */
const OPTOUT_PHONE = '010-0014-9061';
const OPTOUT_NEXT_PHONE = '010-0014-9062';

const noopStep: SmsDispatchStep = {
  run: async (_id, callback) => callback(),
  sendEvent: async () => undefined,
};

run('문자 다음 순위로 보내기 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  /** 이미 발송 잡에 넘긴 묶음 — `drain` 이 같은 묶음을 두 번 돌리지 않게 */
  let dispatched = new Set<string>();

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr');
    vi.stubEnv('VERCEL_ENV', '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
    availability.current = null;
    gateOverride.current = null;
    dispatched = new Set();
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
    await db
      .delete(smsOptoutNumbers)
      .where(
        inArray(smsOptoutNumbers.phoneBlindIndex, [
          blindIndex('mobile', OPTOUT_PHONE),
          blindIndex('mobile', OPTOUT_NEXT_PHONE),
        ]),
      );
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 재료
  // ───────────────────────────────────────────────────────────────────────────

  async function newSurvey(opts: { resultCodes?: ContactResultCode[] } = {}) {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-대체발송-테스트-설문', contactResultCodes: opts.resultCodes ?? null })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    const [template] = await db
      .insert(smsTemplates)
      .values({
        surveyId: survey.id,
        name: '1차 안내',
        title: '설문 안내',
        body: '{{업체명}} 담당자님, 메가리서치입니다.',
        buttonLabel: '설문하러 가기',
      })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    return { surveyId: survey.id, templateId: template.id };
  }

  /** 조사 대상 한 명 + 휴대폰 열들. phones 는 { 열 키: 번호 } — 순서를 주지 않아 열 키 오름차순이 발송 순서다. */
  async function newTarget(surveyId: string, resid: number, phones: Record<string, string>) {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { 업체명: `${resid}번상사` },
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
    return target.id;
  }

  async function createCampaign(
    survey: { surveyId: string; templateId: string },
    contactTargetIds: string[],
    opts: { fallbackEnabled?: boolean } = {},
  ) {
    const created = await createSmsCampaign(
      {
        surveyId: survey.surveyId,
        smsTemplateId: survey.templateId,
        contactTargetIds,
        requestId: randomUUID(),
        ...(opts.fallbackEnabled !== undefined ? { fallbackEnabled: opts.fallbackEnabled } : {}),
      },
      USER_ID,
    );
    const [batch] = await db
      .select({ id: smsSendBatches.id })
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, created.campaignId));
    if (!batch) throw new Error('묶음 없음');
    return { campaignId: created.campaignId, batchId: batch.id };
  }

  /** 큐에 오른(`sms/campaign.queued`) 묶음들 — 발행 순서대로 */
  function queuedBatches(): SmsCampaignBatchEventData[] {
    return vi
      .mocked(inngest.send)
      .mock.calls.map((call) => call[0] as { name: string; data: SmsCampaignBatchEventData })
      .filter((event) => event.name === SMS_CAMPAIGN_QUEUED_EVENT)
      .map((event) => event.data);
  }

  function dispatchOps(gateway: InMemorySmsGateway): SmsDispatchOps {
    const deps = { gateway };
    return {
      // 실제(가짜 아님) 회차는 야간에 발송을 미룬다 — 밤에 돌려도 같은 결과가 나오게 낮으로 못박는다.
      prepare: (batchId) => prepareSmsBatchDispatch(batchId, { now: DAYTIME }),
      ensureGroup: (batchId) => ensureSmsBatchGroup(batchId, deps),
      // 메시지를 넣는 단계도 야간 · 보관기한을 다시 본다 — 같은 낮 시각으로 못박는다.
      addMessages: (batchId) => addSmsBatchMessages(batchId, { ...deps, now: DAYTIME }),
      send: (batchId) => sendSmsBatch(batchId, deps),
      reconcile: (batchId) => reconcileSmsBatch(batchId, deps),
    };
  }

  /** 묶음 하나를 발송 잡으로 끝까지 — 게이트웨이를 주면 그것으로, 안 주면 회차의 표식대로(가짜 발송기). */
  async function dispatch(batchId: string, gateway?: InMemorySmsGateway) {
    dispatched.add(batchId);
    const data = { campaignId: '', surveyId: '', batchId };
    return gateway
      ? runSmsBatchDispatch(data, noopStep, dispatchOps(gateway))
      : runSmsBatchDispatch(data, noopStep);
  }

  /** 큐에 오른 묶음을 더 오르지 않을 때까지 발송 잡으로 돌린다 — 대체 발송의 사슬이 끝까지 간다. */
  async function drain(gateway?: InMemorySmsGateway) {
    for (;;) {
      const next = queuedBatches().find((event) => !dispatched.has(event.batchId));
      if (!next) return;
      await dispatch(next.batchId, gateway);
    }
  }

  async function campaignsOf(surveyId: string) {
    return db
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.surveyId, surveyId))
      .orderBy(asc(smsCampaigns.createdAt), asc(smsCampaigns.runNumber));
  }

  async function fallbackOf(parentCampaignId: string) {
    const [fallback] = await db
      .select()
      .from(smsCampaigns)
      .where(
        and(eq(smsCampaigns.parentCampaignId, parentCampaignId), eq(smsCampaigns.kind, 'fallback')),
      );
    return fallback ?? null;
  }

  async function recipientsOf(campaignId: string) {
    return db
      .select()
      .from(smsRecipients)
      .innerJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.campaignId, campaignId))
      .orderBy(asc(contactTargets.resid))
      .then((rows) => rows.map((row) => row.sms_recipients));
  }

  async function recipientOf(campaignId: string, contactTargetId: string) {
    const [recipient] = await db
      .select()
      .from(smsRecipients)
      .where(
        and(
          eq(smsRecipients.campaignId, campaignId),
          eq(smsRecipients.contactTargetId, contactTargetId),
        ),
      );
    if (!recipient) throw new Error('수신자 없음');
    return recipient;
  }

  async function batchesOf(campaignId: string) {
    return db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, campaignId))
      .orderBy(asc(smsSendBatches.createdAt));
  }

  /**
   * 메모리 게이트웨이로 발송까지 끝낸 **실제**(가짜 아님) 회차 — 수신자는 전부 「접수됨」이고 결과를 기다린다.
   * 결과는 `gateway.setResult` 로 정한다.
   */
  async function sentRealCampaign(
    survey: { surveyId: string; templateId: string },
    contactTargetIds: string[],
    opts: { fallbackEnabled?: boolean } = {},
  ) {
    availability.current = { kind: 'real', quote: null };
    const gateway = createInMemorySmsGateway();
    const created = await createCampaign(survey, contactTargetIds, opts);
    await dispatch(created.batchId, gateway);
    const recipients = await recipientsOf(created.campaignId);
    return {
      ...created,
      gateway,
      recipients: recipients.map((r) => ({ recipientId: r.id, messageId: r.solapiMessageId! })),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 없는 번호 → 다음 순위 번호
  // ───────────────────────────────────────────────────────────────────────────

  it('없는 번호 결과 → 다음 순위 번호로 대체 회차의 수신자가 생기고 발송된다. 대체 회차는 부모의 값을 물려받는다', async () => {
    const survey = await newSurvey();
    // 끝자리 3 = 가짜 발송의 없는 번호
    const dead = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-1103',
      휴대폰2: '010-0000-1201',
    });
    const fine = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-1101',
      휴대폰2: '010-0000-1205',
    });
    const parent = await createCampaign(survey, [dead, fine]);

    await drain();

    const [parentRow] = await db
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, parent.campaignId));
    expect(parentRow).toMatchObject({ status: 'completed', deliveredCount: 1, failedCount: 1 });
    const source = await recipientOf(parent.campaignId, dead);
    expect(source).toMatchObject({
      status: 'failed',
      failureCategory: 'dead_number',
      phoneColumnKey: '휴대폰1',
      // 대체 발송을 처리하면서 표식을 지운다
      fallbackPendingAt: null,
    });

    const fallback = await fallbackOf(parent.campaignId);
    expect(fallback).toMatchObject({
      kind: 'fallback',
      parentCampaignId: parent.campaignId,
      isTest: false,
      simulated: true,
      fallbackEnabled: true,
      smsTemplateId: survey.templateId,
      titleSnapshot: parentRow!.titleSnapshot,
      bodySnapshot: parentRow!.bodySnapshot,
      buttonLabelSnapshot: parentRow!.buttonLabelSnapshot,
      senderNumberSnapshot: parentRow!.senderNumberSnapshot,
      createdBy: USER_ID,
      clientRequestId: null,
      status: 'completed',
      recipientCount: 1,
      sentCount: 1,
      deliveredCount: 1,
      failedCount: 0,
    });
    expect(fallback!.runNumber).toBeGreaterThanOrEqual(2_000_001);

    const fallbackRecipients = await recipientsOf(fallback!.id);
    expect(fallbackRecipients).toHaveLength(1);
    expect(fallbackRecipients[0]).toMatchObject({
      contactTargetId: dead,
      sourceRecipientId: source.id,
      phoneColumnKey: '휴대폰2',
      phoneMask: '010-****-1201',
      phoneBlindIndex: blindIndex('mobile', '010-0000-1201'),
      status: 'delivered',
      deliveryChannel: 'lms',
      sentTitle: '설문 안내',
    });
    // 번호 평문은 어디에도 없고, 본문은 그 대상의 값으로 다시 치환됐다
    expect(JSON.stringify(fallbackRecipients[0])).not.toContain('01000001201');
    expect(fallbackRecipients[0]!.sentBody).toContain('1번상사 담당자님');
    expect(fallbackRecipients[0]!.sentBody).toContain('https://survey.example.kr/');

    // 대체 발송 한 번 = 발송 묶음 하나
    expect(await batchesOf(fallback!.id)).toHaveLength(1);
    // 받은 대상에게는 아무것도 더 나가지 않았다
    expect(await campaignsOf(survey.surveyId)).toHaveLength(2);
  });

  it('사슬에서 이미 보낸 번호 · 같은 번호는 건너뛰고, 대체 발송이 또 없는 번호면 그 다음 순위로 이어진다 — 열이 다하면 멈춘다', async () => {
    const survey = await newSurvey();
    // 휴대폰2 는 휴대폰1 과 같은 번호(적는 모양만 다름) → 건너뛰고 휴대폰3 으로, 그것도 없는 번호 → 휴대폰4
    const chain = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-2103',
      휴대폰2: '01000002103',
      휴대폰3: '010-0000-2303',
      휴대폰4: '010-0000-2401',
    });
    // 세 열이 전부 없는 번호 — 2순위 · 3순위까지 가고 더 갈 열이 없다
    const allDead = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-2513',
      휴대폰2: '010-0000-2523',
      휴대폰3: '010-0000-2533',
    });
    const parent = await createCampaign(survey, [chain, allDead]);

    await drain();

    const first = await fallbackOf(parent.campaignId);
    const second = await fallbackOf(first!.id);
    expect(second).not.toBeNull();
    // 사슬은 대체 회차의 자식 회차로 이어진다 — 부모당 하나씩, 더는 없다
    expect(await fallbackOf(second!.id)).toBeNull();
    expect(await campaignsOf(survey.surveyId)).toHaveLength(3);

    const firstChain = await recipientOf(first!.id, chain);
    const secondChain = await recipientOf(second!.id, chain);
    expect(firstChain).toMatchObject({
      phoneColumnKey: '휴대폰3',
      status: 'failed',
      failureCategory: 'dead_number',
    });
    expect(secondChain).toMatchObject({
      phoneColumnKey: '휴대폰4',
      status: 'delivered',
      sourceRecipientId: firstChain.id,
    });

    expect(await recipientOf(first!.id, allDead)).toMatchObject({
      phoneColumnKey: '휴대폰2',
      status: 'failed',
    });
    const lastDead = await recipientOf(second!.id, allDead);
    expect(lastDead).toMatchObject({
      phoneColumnKey: '휴대폰3',
      status: 'failed',
      failureCategory: 'dead_number',
      // 더 보낼 번호가 없어 보내지 않기로 하고 표식을 지웠다
      fallbackPendingAt: null,
    });
    expect(second).toMatchObject({
      status: 'completed',
      recipientCount: 2,
      deliveredCount: 1,
      failedCount: 1,
    });
  });

  it('시간초과 · 080 수신거부 · 우리 쪽 문제 · 결과 미확인은 다음 순위로 넘기지 않는다', async () => {
    const survey = await newSurvey();
    const timeout = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-3101',
      휴대폰2: '010-0000-3201',
    });
    const optout = await newTarget(survey.surveyId, 2, {
      휴대폰1: OPTOUT_PHONE,
      휴대폰2: '010-0000-3202',
    });
    const platform = await newTarget(survey.surveyId, 3, {
      휴대폰1: '010-0000-3105',
      휴대폰2: '010-0000-3205',
    });
    const silent = await newTarget(survey.surveyId, 4, {
      휴대폰1: '010-0000-3106',
      휴대폰2: '010-0000-3206',
    });
    const sent = await sentRealCampaign(survey, [timeout, optout, platform, silent]);
    const [r1, r2, r3, r4] = sent.recipients;
    sent.gateway.setResult(r1!.recipientId, { statusCode: '3040', channel: null });
    sent.gateway.setResult(r2!.recipientId, { statusCode: '3061', channel: null });
    sent.gateway.setResult(r3!.recipientId, { statusCode: '3059', channel: null });
    sent.gateway.setResult(r4!.recipientId, { statusCode: '3000', channel: null });

    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    await closeUnconfirmedSmsRecipients(sent.batchId);
    await drain(sent.gateway);

    const rows = await recipientsOf(sent.campaignId);
    expect(rows.map((r) => [r.status, r.failureCategory, r.fallbackPendingAt])).toEqual([
      ['failed', 'timeout', null],
      ['failed', 'optout', null],
      ['failed', 'platform', null],
      ['failed', 'unknown', null],
    ]);
    expect(await fallbackOf(sent.campaignId)).toBeNull();
    expect(await campaignsOf(survey.surveyId)).toHaveLength(1);
    expect(queuedBatches()).toHaveLength(1);
  });

  it('회차의 「다음 순위로 보내기」가 꺼져 있으면 표식이 남지 않고 대체 회차도 생기지 않는다', async () => {
    const survey = await newSurvey();
    const dead = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-4103',
      휴대폰2: '010-0000-4201',
    });
    const parent = await createCampaign(survey, [dead], { fallbackEnabled: false });

    await drain();

    expect(await recipientOf(parent.campaignId, dead)).toMatchObject({
      status: 'failed',
      failureCategory: 'dead_number',
      fallbackPendingAt: null,
    });
    expect(await fallbackOf(parent.campaignId)).toBeNull();
    expect(queuedBatches()).toHaveLength(1);

    // 표식은 전이가 처음부터 찍지 않는다 — 대체 요청이 지워 준 것이 아니다(웹훅만 닿은 직후에 본다)
    const other = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-4305',
      휴대폰2: '010-0000-4405',
    });
    const sent = await sentRealCampaign(survey, [other], { fallbackEnabled: false });
    await processSolapiSingleReports([
      { ...sent.recipients[0]!, statusCode: '3032', channel: null },
    ]);
    expect(await recipientOf(sent.campaignId, other)).toMatchObject({
      failureCategory: 'dead_number',
      fallbackPendingAt: null,
    });
  });

  it('응답을 끝낸 대상 · 컨택 결과가 수신거부이거나 부정적 결과인 대상은 대체에서 빠진다 — 메일 수신거부는 빼지 않는다', async () => {
    const survey = await newSurvey({
      resultCodes: [
        { code: '9.휴/폐업', label: '9.휴/폐업', order: 1, tone: 'slate', status: 'negative' },
        { code: '수신거부', label: '수신거부', order: 2, tone: 'rose', status: 'neutral' },
      ],
    });
    const phones = (n: number) => ({ 휴대폰1: `010-0000-5${n}03`, 휴대폰2: `010-0000-5${n}01` });
    const responded = await newTarget(survey.surveyId, 1, phones(1));
    const refused = await newTarget(survey.surveyId, 2, phones(2));
    const closed = await newTarget(survey.surveyId, 3, phones(3));
    const mailUnsubscribed = await newTarget(survey.surveyId, 4, phones(4));
    const plain = await newTarget(survey.surveyId, 5, phones(5));
    const parent = await createCampaign(survey, [
      responded,
      refused,
      closed,
      mailUnsubscribed,
      plain,
    ]);

    // 단체 문자를 보낸 뒤 결과가 오기 전에 사정이 바뀐다
    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, responded));
    await db
      .insert(contactAttempts)
      .values({ contactTargetId: refused, attemptNo: 1, resultCode: '수신거부' });
    await db
      .insert(contactAttempts)
      .values({ contactTargetId: closed, attemptNo: 1, resultCode: '9.휴/폐업' });
    await db
      .update(contactTargets)
      .set({ unsubscribedAt: new Date() })
      .where(eq(contactTargets.id, mailUnsubscribed));

    await drain();

    const fallback = await fallbackOf(parent.campaignId);
    const fallbackRecipients = await recipientsOf(fallback!.id);
    expect(fallbackRecipients.map((r) => r.contactTargetId)).toEqual([mailUnsubscribed, plain]);
    // 빠진 대상의 표식도 지워진다 — 스위퍼가 다시 집지 않는다
    const sources = await recipientsOf(parent.campaignId);
    expect(
      sources.every((r) => r.failureCategory === 'dead_number' && r.fallbackPendingAt === null),
    ).toBe(true);
  });

  it('대체 수신자를 넣은 뒤 발송 전에 응답을 끝낸 대상은 발송 직전에 건너뛴다 — 대체 회차만', async () => {
    const survey = await newSurvey();
    const late = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-5703',
      휴대폰2: '010-0000-5701',
    });
    const plain = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-5803',
      휴대폰2: '010-0000-5801',
    });
    const parent = await createCampaign(survey, [late, plain]);
    await dispatch(parent.batchId);
    const fallback = await fallbackOf(parent.campaignId);
    expect(fallback).toMatchObject({ status: 'queued', recipientCount: 2 });

    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, late));
    await drain();

    expect(await recipientOf(fallback!.id, late)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: SMS_SKIP_REASON_RESPONDED,
      solapiMessageId: null,
    });
    expect(await recipientOf(fallback!.id, plain)).toMatchObject({ status: 'delivered' });
    expect(await fallbackOf(parent.campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 1,
      skippedUnsubscribedCount: 1,
    });
  });

  it('다음 순위 번호가 수신거부 번호면 건너뛴다', async () => {
    const survey = await newSurvey();
    const target = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-5903',
      휴대폰2: OPTOUT_NEXT_PHONE,
      휴대폰3: '010-0000-5901',
    });
    await db.insert(smsOptoutNumbers).values({
      phoneBlindIndex: blindIndex('mobile', OPTOUT_NEXT_PHONE),
      phoneCipher: encryptPii('01000149062'),
      phoneMask: '010-****-9062',
      source: 'import',
    });
    const parent = await createCampaign(survey, [target]);

    await drain();

    const fallback = await fallbackOf(parent.campaignId);
    expect(await recipientOf(fallback!.id, target)).toMatchObject({
      phoneColumnKey: '휴대폰3',
      status: 'delivered',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 대체 회차는 부모당 하나 · 요청 한 번마다 묶음 하나
  // ───────────────────────────────────────────────────────────────────────────

  it('한 번의 조회에서 없는 번호가 여럿이면 대체 회차 하나 · 묶음 하나에 같이 들어가고, 뒤늦은 없는 번호는 같은 회차의 새 묶음이 된다', async () => {
    const survey = await newSurvey();
    const targets = await Promise.all(
      [1, 2, 3].map((n) =>
        newTarget(survey.surveyId, n, { 휴대폰1: `010-0000-6${n}05`, 휴대폰2: `010-0000-6${n}06` }),
      ),
    );
    const sent = await sentRealCampaign(survey, targets);
    const [r1, r2, r3] = sent.recipients;
    sent.gateway.setResult(r1!.recipientId, { statusCode: '3032', channel: null });
    sent.gateway.setResult(r2!.recipientId, { statusCode: '3010', channel: null });
    sent.gateway.setResult(r3!.recipientId, { statusCode: '3000', channel: null });

    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    await drain(sent.gateway);

    const fallback = await fallbackOf(sent.campaignId);
    expect(fallback).toMatchObject({ simulated: false, recipientCount: 2, status: 'sending' });
    expect(await batchesOf(fallback!.id)).toHaveLength(1);
    // 대체 수신자 둘이 받음으로 끝나 대체 회차가 완료된다
    await reconcileSmsBatch((await batchesOf(fallback!.id))[0]!.id, { gateway: sent.gateway });
    expect(await fallbackOf(sent.campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 2,
    });

    // 사흘째에 셋째 대상도 없는 번호로 확정된다 — 끝난 대체 회차가 다시 열리고 묶음이 하나 더 생긴다
    sent.gateway.setResult(r3!.recipientId, { statusCode: '3050', channel: null });
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    const reopened = await fallbackOf(sent.campaignId);
    expect(reopened).toMatchObject({
      id: fallback!.id,
      status: 'queued',
      recipientCount: 3,
      completedAt: null,
    });
    const batches = await batchesOf(fallback!.id);
    expect(batches).toHaveLength(2);

    await drain(sent.gateway);
    await reconcileSmsBatch(batches[1]!.id, { gateway: sent.gateway });
    expect(await fallbackOf(sent.campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 3,
    });
    // 묶음마다 그룹 하나 — 같은 수신자가 두 그룹에 들어가지 않았다
    expect(sent.gateway.groupIds()).toHaveLength(3);
    for (const groupId of sent.gateway.groupIds()) {
      expect(sent.gateway.duplicateRecipientIds(groupId)).toEqual([]);
    }
  });

  it('조회가 없는 번호를 받음으로 덮었다가 다시 없는 번호로 덮어도 대체 수신자는 한 줄이고 빈 묶음이 남지 않는다', async () => {
    const survey = await newSurvey();
    const target = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-6705',
      휴대폰2: '010-0000-6806',
    });
    const sent = await sentRealCampaign(survey, [target]);
    const only = sent.recipients[0]!;
    vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);
    const lookup = async (statusCode: string) => {
      sent.gateway.setResult(only.recipientId, {
        statusCode,
        channel: statusCode === '4000' ? 'lms' : null,
      });
      await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    };

    await lookup('3032');
    const fallback = await fallbackOf(sent.campaignId);
    expect(await batchesOf(fallback!.id)).toHaveLength(1);

    await lookup('4000');
    await lookup('3050');

    // 표식이 다시 섰다가 처리됐지만, 같은 대상은 대체 회차에 이미 있다
    expect(await recipientOf(sent.campaignId, target)).toMatchObject({
      failureCategory: 'dead_number',
      statusCode: '3050',
      fallbackPendingAt: null,
    });
    expect(await recipientsOf(fallback!.id)).toHaveLength(1);
    expect(await batchesOf(fallback!.id)).toHaveLength(1);
    expect(await fallbackOf(sent.campaignId)).toMatchObject({ recipientCount: 1 });
    expect(queuedBatches()).toHaveLength(2);
  });

  it('대체 요청이 동시에 여럿 와도 대체 회차는 부모당 하나이고 수신자는 한 사람에 한 줄이다', async () => {
    const survey = await newSurvey();
    const targets = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        newTarget(survey.surveyId, n, { 휴대폰1: `010-0000-7${n}05`, 휴대폰2: `010-0000-7${n}06` }),
      ),
    );
    const sent = await sentRealCampaign(survey, targets);
    for (const recipient of sent.recipients) {
      await applySmsRecipientResult({
        ...recipient,
        statusCode: '3032',
        channel: null,
        source: 'lookup',
      });
    }
    const ids = sent.recipients.map((r) => r.recipientId);

    const results = await Promise.all([
      requestSmsRecipientFallbacks([ids[0]!]),
      requestSmsRecipientFallbacks([ids[1]!]),
      requestSmsRecipientFallbacks([ids[0]!, ids[2]!]),
      requestSmsRecipientFallbacks([ids[3]!, ids[1]!]),
      requestSmsRecipientFallbacks(ids),
      requestSmsRecipientFallbacks(ids),
    ]);

    const fallbacks = await db
      .select()
      .from(smsCampaigns)
      .where(
        and(eq(smsCampaigns.parentCampaignId, sent.campaignId), eq(smsCampaigns.kind, 'fallback')),
      );
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]).toMatchObject({ recipientCount: 4 });
    const fallbackRecipients = await recipientsOf(fallbacks[0]!.id);
    expect(fallbackRecipients.map((r) => r.contactTargetId)).toEqual(targets);
    expect(results.reduce((sum, r) => sum + r.queued, 0)).toBe(4);

    // 수신자를 넣은 요청마다 묶음 하나 — 빈 묶음은 남지 않는다
    const batches = await batchesOf(fallbacks[0]!.id);
    expect(batches).toHaveLength(results.filter((r) => r.queued > 0).length);
    const perBatch = new Map<string, number>();
    for (const r of fallbackRecipients)
      perBatch.set(r.batchId!, (perBatch.get(r.batchId!) ?? 0) + 1);
    expect([...perBatch.keys()].sort()).toEqual(batches.map((b) => b.id).sort());
    // 표식은 전부 지워졌다
    expect((await recipientsOf(sent.campaignId)).every((r) => r.fallbackPendingAt === null)).toBe(
      true,
    );
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 이 설문의 없는 번호
  // ───────────────────────────────────────────────────────────────────────────

  it('이 설문에서 없는 번호가 된 번호는 다음 단체 회차에서 건너뛰고 다음 순위 번호가 쓰인다. 그 번호로 보낸 문자가 받음이 되면 다시 대상이다', async () => {
    const survey = await newSurvey();
    const deadPhone = '010-0000-8103';
    const twoColumns = await newTarget(survey.surveyId, 1, {
      휴대폰1: deadPhone,
      휴대폰2: '010-0000-8201',
    });
    const onlyDead = await newTarget(survey.surveyId, 2, { 휴대폰1: '010-0000-8303' });
    // 다른 대상이 같은 번호를 갖고 있어도 설문 단위로 같이 빠진다
    const sameNumber = await newTarget(survey.surveyId, 3, {
      휴대폰1: '01000008103',
      휴대폰2: '010-0000-8401',
    });
    const first = await createCampaign(survey, [twoColumns, onlyDead], { fallbackEnabled: false });
    await drain();
    expect(await recipientOf(first.campaignId, twoColumns)).toMatchObject({
      failureCategory: 'dead_number',
    });

    // 사전 점검과 회차 만들기가 같은 판정을 쓴다
    const preflight = await preflightSmsCampaign({
      surveyId: survey.surveyId,
      smsTemplateId: survey.templateId,
      contactTargetIds: [twoColumns, onlyDead, sameNumber],
    });
    expect(preflight).toMatchObject({ sendCount: 2, excluded: { dead: 1 } });
    const second = await createCampaign(survey, [twoColumns, onlyDead, sameNumber], {
      fallbackEnabled: false,
    });
    const secondRecipients = await recipientsOf(second.campaignId);
    expect(secondRecipients.map((r) => [r.contactTargetId, r.phoneColumnKey])).toEqual([
      [twoColumns, '휴대폰2'],
      [sameNumber, '휴대폰2'],
    ]);

    // 다른 설문에서는 그 번호가 없는 번호가 아니다(설문 단위)
    const other = await newSurvey();
    const otherTarget = await newTarget(other.surveyId, 1, {
      휴대폰1: deadPhone,
      휴대폰2: '010-0000-8501',
    });
    const otherCampaign = await createCampaign(other, [otherTarget], { fallbackEnabled: false });
    expect(await recipientOf(otherCampaign.campaignId, otherTarget)).toMatchObject({
      phoneColumnKey: '휴대폰1',
    });

    // 「우리 쪽 문제」로 끝난 문자는 그 번호에 대해 말해 주는 것이 없다 — 없는 번호 그대로다
    const sendSingle = async (result: {
      status: 'delivered' | 'failed';
      failureCategory: 'platform' | null;
    }) => {
      const [single] = await db
        .insert(smsCampaigns)
        .values({
          surveyId: survey.surveyId,
          runNumber: 1_000_001 + (await campaignsOf(survey.surveyId)).length,
          kind: 'single',
          titleSnapshot: '설문 안내',
          bodySnapshot: '본문',
          buttonLabelSnapshot: '설문하러 가기',
          simulated: true,
          status: 'completed',
          recipientCount: 1,
        })
        .returning({ id: smsCampaigns.id });
      await db.insert(smsRecipients).values({
        campaignId: single!.id,
        contactTargetId: twoColumns,
        phoneCipher: encryptPii('01000008103'),
        phoneBlindIndex: blindIndex('mobile', deadPhone),
        phoneMask: '010-****-8103',
        phoneColumnKey: '휴대폰1',
        sentTitle: '설문 안내',
        sentBody: '본문',
        ...result,
      });
    };
    await sendSingle({ status: 'failed', failureCategory: 'platform' });
    const stillDead = await createCampaign(survey, [twoColumns], { fallbackEnabled: false });
    expect(await recipientOf(stillDead.campaignId, twoColumns)).toMatchObject({
      phoneColumnKey: '휴대폰2',
    });

    // 담당자가 그 번호를 직접 골라 보낸 단건이 받음이 됐다 — 가장 최근 결과가 받음이라 다시 대상이다
    await sendSingle({ status: 'delivered', failureCategory: null });
    const revived = await createCampaign(survey, [twoColumns, sameNumber], {
      fallbackEnabled: false,
    });
    expect((await recipientsOf(revived.campaignId)).map((r) => r.phoneColumnKey)).toEqual([
      '휴대폰1',
      '휴대폰1',
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 웹훅만으로는 나가지 않는다 — 조회가 확인해야 한다
  // ───────────────────────────────────────────────────────────────────────────

  it('웹훅만으로 정해진 없는 번호는 표식만 남기고, 조회가 같은 결과를 확인한 뒤에 대체 발송이 나간다', async () => {
    const survey = await newSurvey();
    const target = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9105',
      휴대폰2: '010-0000-9205',
    });
    const sent = await sentRealCampaign(survey, [target]);
    const only = sent.recipients[0]!;

    await processSolapiSingleReports([{ ...only, statusCode: '3032', channel: null }]);

    const marked = await recipientOf(sent.campaignId, target);
    expect(marked).toMatchObject({ status: 'failed', failureCategory: 'dead_number' });
    expect(marked.fallbackPendingAt).not.toBeNull();
    expect(await fallbackOf(sent.campaignId)).toBeNull();
    expect(queuedBatches()).toHaveLength(1);

    // 재조정의 조회가 같은 결과를 확인한다
    sent.gateway.setResult(only.recipientId, { statusCode: '3032', channel: null });
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });

    const fallback = await fallbackOf(sent.campaignId);
    expect(await recipientOf(fallback!.id, target)).toMatchObject({
      phoneColumnKey: '휴대폰2',
      status: 'queued',
    });
    expect((await recipientOf(sent.campaignId, target)).fallbackPendingAt).toBeNull();
    expect(queuedBatches()).toHaveLength(2);

    // 다시 조회해도 한 번만 나간다
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    expect(queuedBatches()).toHaveLength(2);
    expect(await batchesOf(fallback!.id)).toHaveLength(1);
  });

  it('조회가 웹훅의 「없는 번호」를 다른 결과로 덮으면 표식을 거두고, 다른 결과를 「없는 번호」로 덮으면 대체 발송을 낸다', async () => {
    const survey = await newSurvey();
    const forged = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9305',
      휴대폰2: '010-0000-9405',
    });
    const wrong = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-9505',
      휴대폰2: '010-0000-9605',
    });
    const sent = await sentRealCampaign(survey, [forged, wrong]);
    const [first, second] = sent.recipients;
    vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);

    // 웹훅: 첫째는 없는 번호(사실은 받음), 둘째는 받음(사실은 없는 번호)
    await processSolapiSingleReports([
      { ...first!, statusCode: '3032', channel: null },
      { ...second!, statusCode: '4000', channel: 'lms' },
    ]);
    expect((await recipientOf(sent.campaignId, forged)).fallbackPendingAt).not.toBeNull();

    sent.gateway.setResult(first!.recipientId, { statusCode: '4000', channel: 'lms' });
    sent.gateway.setResult(second!.recipientId, { statusCode: '3032', channel: null });
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });

    expect(await recipientOf(sent.campaignId, forged)).toMatchObject({
      status: 'delivered',
      failureCategory: null,
      fallbackPendingAt: null,
    });
    const fallback = await fallbackOf(sent.campaignId);
    const fallbackRecipients = await recipientsOf(fallback!.id);
    expect(fallbackRecipients.map((r) => [r.contactTargetId, r.phoneColumnKey])).toEqual([
      [wrong, '휴대폰2'],
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 보류와 스위퍼
  // ───────────────────────────────────────────────────────────────────────────

  it('발송 가능 판정이 보류면 표식을 남겨 두고, 풀린 뒤 스위퍼가 묶음을 조회해 대체 발송을 낸다', async () => {
    const survey = await newSurvey();
    const target = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9705',
      휴대폰2: '010-0000-9805',
    });
    const sent = await sentRealCampaign(survey, [target]);
    const only = sent.recipients[0]!;
    sent.gateway.setResult(only.recipientId, { statusCode: '3032', channel: null });
    const warn = vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);

    // 실제로 나간 회차인데 지금은 실제로 보낼 수 없다(연결이 끊겼다) — 보류
    availability.current = { kind: 'simulated', quote: null };
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });

    const held = await recipientOf(sent.campaignId, target);
    expect(held.fallbackPendingAt).not.toBeNull();
    expect(await fallbackOf(sent.campaignId)).toBeNull();
    expect(warn.mock.calls.some((call) => String(call[1]).includes('보류'))).toBe(true);
    // 로그에는 식별자와 건수만 — 번호 · 본문은 없다
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/0100000|담당자님/);

    const sweep = (now: Date) =>
      confirmPendingSmsFallbacks(now, { gateway: sent.gateway, surveyId: survey.surveyId });
    const lookups = () => sent.gateway.calls.filter((c) => c.method === 'listGroupMessages').length;

    // 보류 중에는 스위퍼가 조회하지도 않는다
    const later = new Date(held.fallbackPendingAt!.getTime() + SMS_SWEEP_STALL_MS + 1_000);
    const lookupsBefore = lookups();
    expect(await sweep(later)).toEqual({ recipients: 1, held: 1, batchIds: [], failedBatches: 0 });
    expect(lookups()).toBe(lookupsBefore);

    // 풀렸다. 방금 찍힌 표식(즉시 경로가 처리 중일 수 있다)은 아직 건드리지 않는다
    availability.current = { kind: 'real', quote: null };
    expect(await sweep(new Date(held.fallbackPendingAt!.getTime() + 1_000))).toMatchObject({
      recipients: 0,
    });
    expect(await fallbackOf(sent.campaignId)).toBeNull();

    // 기다린 뒤에는 스위퍼가 그 묶음을 한 번 조회하고 대체 발송을 낸다
    expect(await sweep(later)).toEqual({
      recipients: 1,
      held: 0,
      batchIds: [sent.batchId],
      failedBatches: 0,
    });
    expect(lookups()).toBe(lookupsBefore + 1);
    const fallback = await fallbackOf(sent.campaignId);
    expect(await recipientOf(fallback!.id, target)).toMatchObject({ phoneColumnKey: '휴대폰2' });
    expect((await recipientOf(sent.campaignId, target)).fallbackPendingAt).toBeNull();
    // 처리된 뒤에는 다시 볼 것이 없다
    expect(await sweep(later)).toMatchObject({ recipients: 0 });
  });

  it('발송 가능 판정이 「하지 않음」이면 대체 발송을 내지 않고 표식을 지운다 — 스위퍼가 다시 집지 않는다', async () => {
    const survey = await newSurvey();
    const target = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9905',
      휴대폰2: '010-0000-9906',
    });
    const sent = await sentRealCampaign(survey, [target]);
    sent.gateway.setResult(sent.recipients[0]!.recipientId, { statusCode: '3032', channel: null });

    gateOverride.current = 'drop';
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });

    expect(await recipientOf(sent.campaignId, target)).toMatchObject({
      failureCategory: 'dead_number',
      fallbackPendingAt: null,
    });
    expect(await fallbackOf(sent.campaignId)).toBeNull();
    expect(queuedBatches()).toHaveLength(1);
    // 판정이 풀려도 지운 표식은 되살아나지 않는다
    gateOverride.current = null;
    await reconcileSmsBatch(sent.batchId, { gateway: sent.gateway });
    expect(await fallbackOf(sent.campaignId)).toBeNull();
  });

  it('웹훅만으로 표식이 남은 수신자는 재조정을 기다리지 않고 스위퍼가 조회해 확인한다 — 조회가 아니라고 하면 내지 않는다', async () => {
    const survey = await newSurvey();
    const real = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9115',
      휴대폰2: '010-0000-9215',
    });
    const forged = await newTarget(survey.surveyId, 2, {
      휴대폰1: '010-0000-9315',
      휴대폰2: '010-0000-9415',
    });
    const sent = await sentRealCampaign(survey, [real, forged]);
    const [first, second] = sent.recipients;
    vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);
    await processSolapiSingleReports([
      { ...first!, statusCode: '3032', channel: null },
      { ...second!, statusCode: '3032', channel: null },
    ]);
    sent.gateway.setResult(first!.recipientId, { statusCode: '3032', channel: null });
    // 둘째는 조회해 보니 아직 결과가 없다 — 웹훅이 거짓이었다
    sent.gateway.setResult(second!.recipientId, { statusCode: '3000', channel: null });

    const later = new Date(Date.now() + SMS_SWEEP_STALL_MS + 1_000);
    await confirmPendingSmsFallbacks(later, { gateway: sent.gateway, surveyId: survey.surveyId });

    const fallback = await fallbackOf(sent.campaignId);
    expect((await recipientsOf(fallback!.id)).map((r) => r.contactTargetId)).toEqual([real]);
    // 확인되지 않은 쪽은 표식이 남아 다음 조회를 기다린다
    expect((await recipientOf(sent.campaignId, forged)).fallbackPendingAt).not.toBeNull();
  });

  it('대체 요청의 큐 발행이 유실돼도 스위퍼가 그 묶음을 다시 큐에 올린다 — 「대기」에 머문 단체 회차도 같다', async () => {
    const survey = await newSurvey();
    const dead = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9123',
      휴대폰2: '010-0000-9221',
    });
    const parent = await createCampaign(survey, [dead]);
    // 대체 묶음을 커밋한 뒤의 발행이 실패한다
    vi.mocked(inngest.send).mockRejectedValue(new Error('inngest down'));
    vi.spyOn(logger, 'error').mockImplementation((() => undefined) as never);
    await dispatch(parent.batchId);
    const fallback = await fallbackOf(parent.campaignId);
    const [stuck] = await batchesOf(fallback!.id);
    expect(stuck).toMatchObject({ stage: 'created' });
    expect(await recipientOf(fallback!.id, dead)).toMatchObject({ status: 'queued' });

    // 큐에 오르지 못한 채 「대기」에 머문 단체 회차
    const other = await newTarget(survey.surveyId, 2, { 휴대폰1: '010-0000-9321' });
    const waiting = await createSmsCampaign(
      {
        surveyId: survey.surveyId,
        smsTemplateId: survey.templateId,
        contactTargetIds: [other],
        requestId: randomUUID(),
      },
      USER_ID,
    ).catch(() => null);
    expect(waiting).toBeNull();
    const [waitingCampaign] = (await campaignsOf(survey.surveyId)).filter(
      (c) => c.kind === 'bulk' && c.id !== parent.campaignId,
    );
    expect(waitingCampaign).toMatchObject({ status: 'queued' });
    const [waitingBatch] = await batchesOf(waitingCampaign!.id);

    // 방금 만든 묶음은 아직 발송 잡이 집어 갈 수 있어 건드리지 않는다
    const scope = { surveyId: survey.surveyId };
    expect(await listStalledSmsBatches(new Date(), scope)).toEqual([]);

    const later = new Date(Date.now() + SMS_SWEEP_STALL_MS + 60_000);
    const stalled = await listStalledSmsBatches(later, scope);
    expect(stalled).toEqual(
      expect.arrayContaining([
        { campaignId: fallback!.id, surveyId: survey.surveyId, batchId: stuck!.id },
        { campaignId: waitingCampaign!.id, surveyId: survey.surveyId, batchId: waitingBatch!.id },
      ]),
    );
    expect(stalled).toHaveLength(2);

    // 스위퍼 잡이 그 묶음을 다시 발행하고, 발송 잡이 돌면 문자가 나간다
    const sentEvents: { name: string; data: SmsCampaignBatchEventData }[] = [];
    const step: SmsSweepStep = {
      run: async (_id, callback) => callback(),
      sendEvent: async (_id, events) => {
        sentEvents.push(...events);
      },
    };
    const sweep = await runSmsFallbackSweep(
      step,
      { info: () => undefined },
      {
        confirmPending: () => confirmPendingSmsFallbacks(later, scope),
        listStalled: () => listStalledSmsBatches(later, scope),
        listStalledSending: async () => [],
        closeOverdue: async () => ({ batchIds: [], closed: 0, failedBatches: 0 }),
      },
    );
    expect(sweep).toMatchObject({ requeued: 2 });
    expect(sentEvents.map((e) => e.name)).toEqual([
      SMS_CAMPAIGN_QUEUED_EVENT,
      SMS_CAMPAIGN_QUEUED_EVENT,
    ]);
    vi.mocked(inngest.send).mockResolvedValue({ ids: [] } as never);
    for (const event of sentEvents) await dispatch(event.data.batchId);

    expect(await recipientOf(fallback!.id, dead)).toMatchObject({
      status: 'delivered',
      phoneColumnKey: '휴대폰2',
    });
    expect(await recipientOf(waitingCampaign!.id, other)).toMatchObject({ status: 'delivered' });
    // 발송된 묶음은 더 올리지 않는다
    expect(await listStalledSmsBatches(later, scope)).toEqual([]);
  });

  it('사흘이 지났는데 결과를 기다리는 묶음은 스위퍼가 한 번 조회하고 「결과 미확인」으로 닫는다 — 조회하지 못하면 닫지 않는다', async () => {
    const survey = await newSurvey();
    const arrived = await newTarget(survey.surveyId, 1, { 휴대폰1: '010-0000-9131' });
    const silent = await newTarget(survey.surveyId, 2, { 휴대폰1: '010-0000-9135' });
    const sent = await sentRealCampaign(survey, [arrived, silent]);
    const [first, second] = sent.recipients;
    sent.gateway.setResult(first!.recipientId, { statusCode: '4000', channel: 'lms' });
    sent.gateway.setResult(second!.recipientId, { statusCode: '3000', channel: null });
    vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);
    const error = vi.spyOn(logger, 'error').mockImplementation((() => undefined) as never);
    const [batch] = await batchesOf(sent.campaignId);
    const sweep = (now: Date) =>
      closeOverdueSmsBatches(now, { gateway: sent.gateway, surveyId: survey.surveyId });

    // 아직 사흘이 안 됐다 — 재조정 잡의 몫이다
    const soon = new Date(batch!.sentAt!.getTime() + SMS_OVERDUE_BATCH_MS - 60_000);
    expect(await sweep(soon)).toEqual({ batchIds: [], closed: 0, failedBatches: 0 });

    // 조회가 실패하면 닫지 않는다
    const overdue = new Date(batch!.sentAt!.getTime() + SMS_OVERDUE_BATCH_MS + 60_000);
    sent.gateway.failNext('listGroupMessages', new Error('timeout'));
    expect(await sweep(overdue)).toEqual({ batchIds: [sent.batchId], closed: 0, failedBatches: 1 });
    expect(error).toHaveBeenCalled();
    expect(await recipientOf(sent.campaignId, silent)).toMatchObject({ status: 'sent' });

    // 조회가 되면 온 결과는 반영하고 나머지만 「결과 미확인」으로 닫는다
    expect(await sweep(overdue)).toEqual({ batchIds: [sent.batchId], closed: 1, failedBatches: 0 });
    expect(await recipientOf(sent.campaignId, arrived)).toMatchObject({
      status: 'delivered',
      deliveryChannel: 'lms',
    });
    expect(await recipientOf(sent.campaignId, silent)).toMatchObject({
      status: 'failed',
      failureCategory: 'unknown',
      fallbackPendingAt: null,
    });
    const [campaign] = await db
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, sent.campaignId));
    expect(campaign).toMatchObject({ status: 'completed', deliveredCount: 1, failedCount: 1 });
    // 다 닫힌 묶음은 다시 보지 않는다
    expect(await sweep(overdue)).toEqual({ batchIds: [], closed: 0, failedBatches: 0 });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 회차 상세가 대체 회차와 원래 수신자를 잇는다
  // ───────────────────────────────────────────────────────────────────────────

  it('회차 상세 읽기가 대체 회차와 원래 회차 · 원래 수신자를 잇는다', async () => {
    const survey = await newSurvey();
    const dead = await newTarget(survey.surveyId, 1, {
      휴대폰1: '010-0000-9143',
      휴대폰2: '010-0000-9241',
    });
    const fine = await newTarget(survey.surveyId, 2, { 휴대폰1: '010-0000-9341' });
    const parent = await createCampaign(survey, [dead, fine]);
    await drain();
    const fallback = await fallbackOf(parent.campaignId);

    const parentDetail = await getSmsCampaignDetail(survey.surveyId, parent.campaignId, 'real');
    expect(parentDetail).toMatchObject({
      kind: 'bulk',
      parent: null,
      fallbackCampaign: { id: fallback!.id, recipientCount: 1 },
    });
    const fallbackDetail = await getSmsCampaignDetail(survey.surveyId, fallback!.id, 'real');
    expect(fallbackDetail).toMatchObject({
      kind: 'fallback',
      parent: { id: parent.campaignId, kind: 'bulk', runNumber: 1 },
      fallbackCampaign: null,
    });

    // 원래 회차의 수신자 줄 — 없는 번호였던 줄에 어느 열로 한 통 더 갔는지가 붙는다
    const parentRows = await listSmsCampaignRecipients({
      campaignId: parent.campaignId,
      page: 1,
      pageSize: 25,
    });
    expect(parentRows.rows.map((r) => r.fallback ?? null)).toEqual([
      { phoneColumnKey: '휴대폰2', phoneMask: '010-****-9241' },
      null,
    ]);
    // 대체 회차의 수신자 줄 — 원래 어느 번호로 갔던 사람인지가 붙는다(가린 표시 · 열 이름만)
    const fallbackRows = await listSmsCampaignRecipients({
      campaignId: fallback!.id,
      page: 1,
      pageSize: 25,
    });
    expect(fallbackRows.rows).toHaveLength(1);
    expect(fallbackRows.rows[0]).toMatchObject({
      phoneColumnKey: '휴대폰2',
      source: { phoneColumnKey: '휴대폰1', phoneMask: '010-****-9143' },
    });
    expect(JSON.stringify([parentRows, fallbackRows])).not.toMatch(/0100000914|0100000924/);
  });
});
