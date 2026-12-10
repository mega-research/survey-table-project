/**
 * 문자 발송 묶음의 과금 상태와 회차 0원 확정 (real local DB).
 *
 *  - 「잠정 묶음」 = 가짜 회차가 아니고 · 발송함 단계에 그룹이 있고 · 실제로 나간 문자가 있는데 · 과금 합이
 *    빈 묶음. 그중 보낸 지 14일이 넘은 것이 「과금 미정」이다. 점검(`closeOverdueSmsBatches`)과 달 정산이
 *    같은 판정(`services/charge-state.ts`)을 부른다.
 *  - 회차가 끝나는 전이(완료 · 접수 실패)에서 그 회차에 실제로 나간 문자가 한 통도 없으면 실제 비용 0 ·
 *    확정 시각을 같은 트랜잭션에서 찍는다. 가짜 회차는 손대지 않는다.
 *  - 0185 가 이미 끝난 옛 회차를 같은 조건으로 한 번 채운다(두 번 돌려도 같다).
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sdb05`). 일반 pnpm test 에서는 스킵.
 */
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable } from '@/db/schema';
import { smsCampaigns, smsRecipients, smsSendBatches, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import {
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import { createSmsCampaign } from '@/server/sms/services/campaigns';
import {
  SMS_CHARGE_UNSETTLED_AGE_MS,
  loadSmsBatchChargeStates,
} from '@/server/sms/services/charge-state';
import { completeSmsCampaignIfSettled } from '@/server/sms/services/recipient-transition';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  handleSmsCampaignQueued,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';

import {
  type InMemorySmsGateway,
  createInMemorySmsGateway,
} from '../helpers/in-memory-sms-gateway';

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

/** 낮 12시(KST) — 실제 회차는 야간에 발송을 미루므로 낮으로 못박는다. */
const NOON = new Date('2026-11-10T12:00:00+09:00');
const DAY_MS = 24 * 60 * 60_000;

function dispatchOps(gateway: InMemorySmsGateway): SmsDispatchOps {
  return {
    prepare: (batchId) => prepareSmsBatchDispatch(batchId, { now: NOON }),
    ensureGroup: (batchId) => ensureSmsBatchGroup(batchId, { gateway }),
    addMessages: (batchId) => addSmsBatchMessages(batchId, { gateway, now: NOON }),
    send: (batchId) => sendSmsBatch(batchId, { gateway }),
    reconcile: (batchId) => reconcileSmsBatch(batchId, { gateway }),
  };
}

const step: SmsDispatchStep = {
  run: async (_id, callback) => callback(),
  sendEvent: async () => undefined,
};
const silentLogger = { info: () => undefined, warn: () => undefined };

run('문자 묶음의 과금 상태와 회차 0원 확정 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    for (const key of SOLAPI_ENV) vi.stubEnv(key, '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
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

  async function newSurvey(): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-과금상태-테스트-설문' })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  /** 설문 + 템플릿 + 끝자리 1(LMS 로 받음)인 대상 n 명 */
  async function seed(n: number) {
    const surveyId = await newSurvey();
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId, name: '1차 안내', title: '설문 안내', body: '안녕하세요.', buttonLabel: '설문하기' })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    const targetIds: string[] = [];
    for (let i = 1; i <= n; i += 1) {
      const phone = `010-0185-${String(1000 + i * 10 + 1)}`;
      const [target] = await db
        .insert(contactTargets)
        .values({
          surveyId,
          resid: i,
          inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
          attrs: {},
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
      targetIds.push(target.id);
    }
    return { surveyId, templateId: template.id, targetIds };
  }

  /** 회차를 만든다 — gateway 를 주면 「연결된」 실제 회차, 안 주면 가짜 회차. */
  async function createCampaign(n: number, gateway?: InMemorySmsGateway) {
    const seeded = await seed(n);
    const created = await createSmsCampaign(
      {
        surveyId: seeded.surveyId,
        smsTemplateId: seeded.templateId,
        contactTargetIds: seeded.targetIds,
        requestId: randomUUID(),
      },
      USER_ID,
      gateway ? { gateway, now: NOON } : { now: NOON },
    );
    const batch = await loadBatch(created.campaignId);
    return { ...seeded, campaignId: created.campaignId, batchId: batch.id };
  }

  async function dispatch(
    c: { campaignId: string; surveyId: string; batchId: string },
    gateway?: InMemorySmsGateway,
  ) {
    return handleSmsCampaignQueued(
      { campaignId: c.campaignId, surveyId: c.surveyId, batchId: c.batchId },
      step,
      silentLogger,
      gateway ? dispatchOps(gateway) : undefined,
    );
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
      .where(eq(smsSendBatches.campaignId, campaignId))
      .orderBy(asc(smsSendBatches.createdAt));
    if (!batch) throw new Error('묶음 없음');
    return batch;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 손으로 만든 회차 · 묶음 · 수신자 — 판정 조건을 하나씩 바꿔 본다
  // ───────────────────────────────────────────────────────────────────────────

  interface HandBatch {
    stage?: 'created' | 'messages_added' | 'sent' | 'rejected';
    groupId?: string | null;
    chargedAmount?: number | null;
    sentAt?: Date | null;
    /** 수신자마다 실제로 나갔는가(sent_at) */
    recipientsSent?: boolean[];
  }

  async function handCampaign(opts: {
    surveyId: string;
    simulated?: boolean;
    status?: 'queued' | 'sending' | 'completed' | 'rejected' | 'cancelled';
    completedAt?: Date | null;
    costConfirmedAt?: Date | null;
    actualCost?: number | null;
    batches: HandBatch[];
  }) {
    const [maxRun] = await db
      .select({ n: sql<number>`COALESCE(MAX(${smsCampaigns.runNumber}), 0)::int` })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.surveyId, opts.surveyId));
    const [campaign] = await db
      .insert(smsCampaigns)
      .values({
        surveyId: opts.surveyId,
        runNumber: (maxRun?.n ?? 0) + 1,
        titleSnapshot: '안내',
        bodySnapshot: '본문',
        buttonLabelSnapshot: '설문하기',
        simulated: opts.simulated ?? false,
        status: opts.status ?? 'sending',
        completedAt: opts.completedAt ?? null,
        costConfirmedAt: opts.costConfirmedAt ?? null,
        actualCost: opts.actualCost ?? null,
        estimatedCost: 45,
      })
      .returning({ id: smsCampaigns.id });
    if (!campaign) throw new Error('회차 삽입 실패');
    const batchIds: string[] = [];
    for (const b of opts.batches) {
      const [batch] = await db
        .insert(smsSendBatches)
        .values({
          campaignId: campaign.id,
          stage: b.stage ?? 'sent',
          solapiGroupId: b.groupId === undefined ? `g-${randomUUID()}` : b.groupId,
          chargedAmount: b.chargedAmount ?? null,
          sentAt: b.sentAt === undefined ? new Date() : b.sentAt,
        })
        .returning({ id: smsSendBatches.id });
      if (!batch) throw new Error('묶음 삽입 실패');
      batchIds.push(batch.id);
      for (const sent of b.recipientsSent ?? [true]) {
        await db.insert(smsRecipients).values({
          campaignId: campaign.id,
          batchId: batch.id,
          phoneCipher: encryptPii('01001850000'),
          phoneMask: '010-****-0000',
          phoneColumnKey: '휴대폰',
          sentTitle: '안내',
          sentBody: '본문',
          status: sent ? 'delivered' : 'skipped_unsubscribed',
          sentAt: sent ? new Date() : null,
        });
      }
    }
    return { campaignId: campaign.id, batchIds };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 「잠정 묶음」 · 「과금 미정」 판정
  // ───────────────────────────────────────────────────────────────────────────

  describe('묶음의 과금 상태', () => {
    it('실제로 나간 문자가 있고 과금 합이 빈 실제 회차의 묶음은 잠정이고, 과금 합이 있으면 확정이다', async () => {
      const surveyId = await newSurvey();
      const now = new Date();
      const pending = await handCampaign({ surveyId, batches: [{ sentAt: new Date(now.getTime() - DAY_MS) }] });
      const charged = await handCampaign({ surveyId, batches: [{ chargedAmount: 90 }] });
      // 과금 합이 0원이어도(전원 환급) 정해진 것이다.
      const zero = await handCampaign({ surveyId, batches: [{ chargedAmount: 0 }] });

      const states = await loadSmsBatchChargeStates(
        [...pending.batchIds, ...charged.batchIds, ...zero.batchIds],
        { now },
      );
      expect(states.get(pending.batchIds[0]!)).toBe('provisional');
      expect(states.get(charged.batchIds[0]!)).toBe('charged');
      expect(states.get(zero.batchIds[0]!)).toBe('charged');
    });

    it('가짜 회차 · 전원 건너뛴 묶음 · 그룹 없이 닫힌 묶음 · 아직 발송 전이거나 접수 실패한 묶음은 과금 대상이 아니다', async () => {
      const surveyId = await newSurvey();
      const simulated = await handCampaign({ surveyId, simulated: true, batches: [{}] });
      const allSkipped = await handCampaign({
        surveyId,
        batches: [{ recipientsSent: [false, false] }],
      });
      const noGroup = await handCampaign({ surveyId, batches: [{ groupId: null, recipientsSent: [false] }] });
      const inFlight = await handCampaign({
        surveyId,
        batches: [{ stage: 'messages_added', sentAt: null }],
      });
      const rejected = await handCampaign({
        surveyId,
        batches: [{ stage: 'rejected', sentAt: null, recipientsSent: [false] }],
      });

      const ids = [simulated, allSkipped, noGroup, inFlight, rejected].flatMap((c) => c.batchIds);
      const states = await loadSmsBatchChargeStates(ids, { now: new Date() });
      for (const id of ids) expect(states.get(id)).toBe('excluded');
    });

    it('일부만 나간 묶음도 잠정이다 — 한 통이라도 나갔으면 과금이 있다', async () => {
      const surveyId = await newSurvey();
      const partly = await handCampaign({ surveyId, batches: [{ recipientsSent: [false, true] }] });
      const states = await loadSmsBatchChargeStates(partly.batchIds, { now: new Date() });
      expect(states.get(partly.batchIds[0]!)).toBe('provisional');
    });

    it('보낸 지 14일이 넘도록 과금 합이 빈 묶음은 과금 미정이다 — 14일 경계', async () => {
      const surveyId = await newSurvey();
      const sentAt = new Date('2026-11-01T10:00:00+09:00');
      const { batchIds } = await handCampaign({ surveyId, batches: [{ sentAt }] });
      const batchId = batchIds[0]!;
      const at = (offsetMs: number) => new Date(sentAt.getTime() + SMS_CHARGE_UNSETTLED_AGE_MS + offsetMs);

      expect(SMS_CHARGE_UNSETTLED_AGE_MS).toBe(14 * DAY_MS);
      expect((await loadSmsBatchChargeStates([batchId], { now: at(-60_000) })).get(batchId)).toBe(
        'provisional',
      );
      // 경계 시각 정각은 아직 점검이 보는 묶음이다(점검은 sent_at >= now - 14일).
      expect((await loadSmsBatchChargeStates([batchId], { now: at(0) })).get(batchId)).toBe(
        'provisional',
      );
      expect((await loadSmsBatchChargeStates([batchId], { now: at(60_000) })).get(batchId)).toBe(
        'overdue',
      );

      // 과금이 정해지면 14일이 넘어도 확정이다.
      await db.update(smsSendBatches).set({ chargedAmount: 45 }).where(eq(smsSendBatches.id, batchId));
      expect((await loadSmsBatchChargeStates([batchId], { now: at(60_000) })).get(batchId)).toBe(
        'charged',
      );
    });

    it('없는 묶음 id 는 결과에 없다', async () => {
      const states = await loadSmsBatchChargeStates([randomUUID()], { now: new Date() });
      expect(states.size).toBe(0);
      expect((await loadSmsBatchChargeStates([], { now: new Date() })).size).toBe(0);
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 회차 0원 확정
  // ───────────────────────────────────────────────────────────────────────────

  describe('보낸 문자가 없는 회차의 0원 확정', () => {
    it('발송 직전에 전원이 건너뛰어져 끝난 실제 회차는 실제 비용 0원으로 확정된다', async () => {
      const gateway = createInMemorySmsGateway();
      gateway.setUnitPrice(45);
      const c = await createCampaign(2, gateway);
      // 회차를 만든 뒤 대상이 지워졌다 — 발송 잡의 문지기가 전원을 건너뛴다.
      await db.delete(contactTargets).where(inArray(contactTargets.id, c.targetIds));

      await dispatch(c, gateway);

      const campaign = await loadCampaign(c.campaignId);
      expect(campaign).toMatchObject({
        status: 'completed',
        skippedUnsubscribedCount: 2,
        estimatedCost: 90,
        actualCost: 0,
      });
      expect(campaign.costConfirmedAt).toBeInstanceOf(Date);
      expect(gateway.calls.filter((call) => call.method === 'sendGroup')).toEqual([]);
    });

    it('서비스가 접수하지 않아 「접수 실패」로 닫힌 실제 회차도 0원으로 확정된다', async () => {
      const gateway = createInMemorySmsGateway();
      gateway.failNext('sendGroup', new SmsGatewayError('insufficient_balance', '잔액 부족'));
      const c = await createCampaign(2, gateway);

      await dispatch(c, gateway);

      const campaign = await loadCampaign(c.campaignId);
      expect(campaign).toMatchObject({ status: 'rejected', failedCount: 2, actualCost: 0 });
      expect(campaign.costConfirmedAt).toBeInstanceOf(Date);
    });

    it('가짜 회차는 끝나도 비용을 적지 않는다', async () => {
      const c = await createCampaign(2);
      await db.delete(contactTargets).where(inArray(contactTargets.id, c.targetIds));

      await dispatch(c);

      const campaign = await loadCampaign(c.campaignId);
      expect(campaign).toMatchObject({
        simulated: true,
        status: 'completed',
        actualCost: null,
        costConfirmedAt: null,
      });
    });

    it('문자가 나간 회차는 끝나도 0원으로 확정하지 않는다 — 과금 합을 기다린다(잠정)', async () => {
      const gateway = createInMemorySmsGateway();
      const c = await createCampaign(2, gateway);

      await dispatch(c, gateway);
      // 발송 뒤 5분 재조정이 결과를 적어 회차가 완료된다 — 비용 확정은 재조정 잡의 다음 단계다.
      await reconcileSmsBatch(c.batchId, { gateway });

      const campaign = await loadCampaign(c.campaignId);
      expect(campaign).toMatchObject({ status: 'completed', deliveredCount: 2, actualCost: null });
      expect(campaign.costConfirmedAt).toBeNull();
    });

    it('결과가 묶음의 「발송함」 기록보다 먼저 와서 회차가 끝나도 0원으로 확정하지 않는다', async () => {
      // 발송은 됐는데 묶음을 「발송함」으로 적기 전에 웹훅이 수신자 전원의 결과를 먼저 적은 모양 —
      // 묶음은 아직 「메시지 넣음」이지만 수신자에는 나간 시각이 있다.
      const surveyId = await newSurvey();
      const { campaignId } = await handCampaign({
        surveyId,
        status: 'sending',
        batches: [{ stage: 'messages_added', sentAt: null, recipientsSent: [true] }],
      });
      await db
        .update(smsCampaigns)
        .set({ recipientCount: 1, deliveredCount: 1 })
        .where(eq(smsCampaigns.id, campaignId));

      const completed = await db.transaction((tx) => completeSmsCampaignIfSettled(tx, campaignId));

      expect(completed).toBe(true);
      const campaign = await loadCampaign(campaignId);
      expect(campaign).toMatchObject({ status: 'completed', actualCost: null, costConfirmedAt: null });
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 0185 — 이미 끝난 옛 회차 채우기
  // ───────────────────────────────────────────────────────────────────────────

  describe('0185 옛 회차 0원 채우기', () => {
    const migration = readFileSync(
      join(process.cwd(), 'supabase/migrations/0185_sms_campaign_zero_cost_backfill.sql'),
      'utf8',
    );

    it('끝났는데 나간 문자가 없는 실제 회차만 0원 확정으로 채우고, 두 번 돌려도 같다', async () => {
      const surveyId = await newSurvey();
      const completedAt = new Date('2026-11-20T10:00:00+09:00');
      const skipped = await handCampaign({
        surveyId,
        status: 'completed',
        completedAt,
        batches: [{ recipientsSent: [false, false] }],
      });
      const rejected = await handCampaign({
        surveyId,
        status: 'rejected',
        completedAt,
        batches: [{ stage: 'rejected', sentAt: null, recipientsSent: [false] }],
      });
      const cancelled = await handCampaign({
        surveyId,
        status: 'cancelled',
        completedAt: null,
        batches: [{ stage: 'created', groupId: null, sentAt: null, recipientsSent: [false] }],
      });
      // 손대지 않는 것들
      const sent = await handCampaign({ surveyId, status: 'completed', completedAt, batches: [{}] });
      const simulated = await handCampaign({
        surveyId,
        simulated: true,
        status: 'completed',
        completedAt,
        batches: [{ recipientsSent: [false] }],
      });
      const open = await handCampaign({
        surveyId,
        status: 'sending',
        batches: [{ stage: 'created', groupId: null, sentAt: null, recipientsSent: [false] }],
      });
      const confirmedAt = new Date('2026-11-21T10:00:00+09:00');
      const alreadyConfirmed = await handCampaign({
        surveyId,
        status: 'completed',
        completedAt,
        costConfirmedAt: confirmedAt,
        actualCost: 45,
        batches: [{ chargedAmount: 45 }],
      });

      await db.execute(sql.raw(migration));
      const first = new Map(
        await Promise.all(
          [skipped, rejected, cancelled, sent, simulated, open, alreadyConfirmed].map(
            async (c) => [c.campaignId, await loadCampaign(c.campaignId)] as const,
          ),
        ),
      );

      expect(first.get(skipped.campaignId)).toMatchObject({ actualCost: 0, costConfirmedAt: completedAt });
      expect(first.get(rejected.campaignId)).toMatchObject({ actualCost: 0, costConfirmedAt: completedAt });
      expect(first.get(cancelled.campaignId)?.actualCost).toBe(0);
      expect(first.get(cancelled.campaignId)?.costConfirmedAt).toBeInstanceOf(Date);
      expect(first.get(sent.campaignId)).toMatchObject({ actualCost: null, costConfirmedAt: null });
      expect(first.get(simulated.campaignId)).toMatchObject({ actualCost: null, costConfirmedAt: null });
      expect(first.get(open.campaignId)).toMatchObject({ actualCost: null, costConfirmedAt: null });
      expect(first.get(alreadyConfirmed.campaignId)).toMatchObject({
        actualCost: 45,
        costConfirmedAt: confirmedAt,
      });

      // 다시 돌려도 같다 — 확정 시각도 움직이지 않는다.
      await db.execute(sql.raw(migration));
      for (const [id, before] of first) {
        const after = await loadCampaign(id);
        expect({ actualCost: after.actualCost, costConfirmedAt: after.costConfirmedAt }).toEqual({
          actualCost: before.actualCost,
          costConfirmedAt: before.costConfirmedAt,
        });
      }
    });
  });
});
