/**
 * 문자 결과 — 웹훅 · 재조정 · 「결과 미확인」 닫기가 실제 표에서 한 번씩만 반영되는가 (real local DB).
 *
 * 0182 의 표가 빈 DB 에서 재생된 뒤(`pnpm db:isolated sms_13`) 전이의 성질을 고정한다 —
 * 같은 결과 두 번 · 순서가 뒤바뀐 결과 · 웹훅과 재조정이 같은 수신자를 동시에 칠 때 · 조회가 웹훅을 덮을 때.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { createHash, randomUUID } from 'node:crypto';

import { asc, eq, inArray } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { afterTasks } = vi.hoisted(() => ({ afterTasks: [] as (() => Promise<void>)[] }));

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));
// 웹훅 라우트가 응답 뒤로 미룬 일을 모아 두었다가 테스트가 직접 돌린다.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (task: () => Promise<void>) => {
    afterTasks.push(task);
  },
}));

import { POST as solapiWebhookPost } from '@/app/api/webhooks/solapi/route';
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
import { logger } from '@/lib/logger';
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
import { createSmsCampaign } from '@/server/sms/services/campaigns';
import { listSmsCampaignRecipients } from '@/server/sms/services/campaigns-read';
import {
  applySmsRecipientResult,
  closeUnconfirmedSmsRecipients,
} from '@/server/sms/services/recipient-transition';
import { processSolapiSingleReports } from '@/server/sms/services/solapi-webhook';
import { runSmsBatchDispatch } from '@/server/workflows/jobs/sms-campaign-dispatcher';
import {
  type SmsReconcileOps,
  type SmsReconcileStep,
  runSmsBatchReconcile,
} from '@/server/workflows/jobs/sms-campaign-reconciler';

import { type InMemorySmsGateway, createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const WEBHOOK_SECRET = 'realdb-webhook-secret';

/** 단계를 그대로 실행하는 가짜 step — 재조정 잡의 흐름을 기록한다. */
function fakeReconcileStep() {
  const order: string[] = [];
  const step: SmsReconcileStep = {
    run: async (id, callback) => {
      order.push(id);
      return callback();
    },
    sleep: async (id) => {
      order.push(id);
    },
  };
  return { step, order };
}

run('문자 결과 — 웹훅 · 재조정 · 결과 미확인 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('SOLAPI_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
    afterTasks.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /**
   * 이 스위트의 대상 번호(`010-0000-70N5`)를 전사 공통 문자 수신거부 번호 목록에서 걷는다.
   * 「수신거부」 결과(3061)를 반영하는 테스트가 그 번호를 목록에 넣는데, 목록은 설문에 묶이지 않아
   * 설문을 지워도 남는다 — 남으면 같은 DB 에서 다시 돌 때 그 번호의 수신자가 발송 직전에 건너뛰어진다.
   */
  async function clearSuiteOptoutNumbers() {
    const mine = Array.from({ length: 20 }, (_, i) =>
      blindIndex('mobile', `010-0000-${String(7000 + (i + 1) * 10 + 5)}`),
    );
    await db.delete(smsOptoutNumbers).where(inArray(smsOptoutNumbers.phoneBlindIndex, mine));
  }

  beforeAll(clearSuiteOptoutNumbers);

  afterAll(async () => {
    await clearSuiteOptoutNumbers();
    for (const id of createdSurveyIds) {
      // 회차 · 묶음 · 수신자 · 대상 · 템플릿은 설문 CASCADE 로 함께 지워진다.
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
    // 수신거부 결과(3061)는 그 번호를 전사 공통 수신거부 번호 목록에 넣는다 — 설문을 지워도 남는다.
    // 걷지 않으면 같은 DB 에서 이 스위트를 다시 돌릴 때 그 번호의 대상이 「수신거부 번호」로 빠진다.
    await db.delete(smsOptoutNumbers).where(
      inArray(
        smsOptoutNumbers.phoneBlindIndex,
        Array.from({ length: 20 }, (_, i) => blindIndex('mobile', `010-0000-${7000 + (i + 1) * 10 + 5}`)),
      ),
    );
  });

  /**
   * 메모리 게이트웨이로 발송까지 끝낸 **실제**(가짜 아님) 회차 — 수신자는 전부 「접수됨」이고 결과를 기다린다.
   * 번호 끝자리는 5 라 가짜 결과 규칙으로는 「LMS 로 받음」이다(`setResult` 로 바꾼다).
   */
  async function sentCampaign(count: number) {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-결과-테스트-설문' })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    const [template] = await db
      .insert(smsTemplates)
      .values({
        surveyId: survey.id,
        name: '1차 안내',
        title: '설문 안내',
        body: '{{담당자}}님, 메가리서치입니다.',
        buttonLabel: '설문하러 가기',
      })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');

    const targetIds: string[] = [];
    for (let i = 1; i <= count; i++) {
      const phone = `010-0000-${String(7000 + i * 10 + 5)}`;
      const [target] = await db
        .insert(contactTargets)
        .values({
          surveyId: survey.id,
          resid: i,
          inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
          attrs: { 담당자: `비밀담당${i}` },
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

    const created = await createSmsCampaign(
      { surveyId: survey.id, smsTemplateId: template.id, contactTargetIds: targetIds, requestId: randomUUID() },
      USER_ID,
    );
    const [batch] = await db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, created.campaignId));
    if (!batch) throw new Error('묶음 없음');

    const gateway = createInMemorySmsGateway();
    const deps = { gateway };
    await prepareSmsBatchDispatch(batch.id);
    await ensureSmsBatchGroup(batch.id, deps);
    await addSmsBatchMessages(batch.id, deps);
    await sendSmsBatch(batch.id, deps);
    // 키가 없는 로컬에서 만든 회차는 가짜 표식이 선다. 여기서는 메모리 게이트웨이가 실제 서비스를
    // 대신하므로 실제 회차로 돌려 둔다 — 재조정 잡이 가짜 회차와 달리 일정대로 기다리는지 보려고.
    await db.update(smsCampaigns).set({ simulated: false }).where(eq(smsCampaigns.id, created.campaignId));

    const recipients = await db
      .select({ id: smsRecipients.id, messageId: smsRecipients.solapiMessageId })
      .from(smsRecipients)
      .innerJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.batchId, batch.id))
      .orderBy(asc(contactTargets.resid));
    return {
      surveyId: survey.id,
      campaignId: created.campaignId,
      batchId: batch.id,
      gateway,
      recipients: recipients.map((r) => ({ recipientId: r.id, messageId: r.messageId! })),
    };
  }

  async function loadCampaign(campaignId: string) {
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, campaignId));
    if (!campaign) throw new Error('회차 없음');
    return campaign;
  }

  async function loadRecipient(recipientId: string) {
    const [recipient] = await db.select().from(smsRecipients).where(eq(smsRecipients.id, recipientId));
    if (!recipient) throw new Error('수신자 없음');
    return recipient;
  }

  function spyWarn() {
    return vi.spyOn(logger, 'warn').mockImplementation((() => undefined) as never);
  }

  function reconcileOps(gateway: InMemorySmsGateway): SmsReconcileOps {
    return {
      load: loadSmsBatchReconcileTarget,
      reconcile: (batchId) => reconcileSmsBatch(batchId, { gateway }),
      closeUnconfirmed: closeUnconfirmedSmsRecipients,
      confirmCost: (batchId) => confirmSmsBatchCost(batchId, { gateway }),
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 같은 결과 두 번 · 순서가 뒤바뀐 결과
  // ───────────────────────────────────────────────────────────────────────────

  it('같은 결과가 여러 번 오거나 순서가 뒤바뀌어 와도 건수는 한 번만 움직인다', async () => {
    const { campaignId, recipients } = await sentCampaign(2);
    const first = recipients[0]!;
    const webhook = (statusCode: string, channel: 'lms' | null = null) =>
      applySmsRecipientResult({ ...first, statusCode, channel, source: 'webhook' });

    // 시간초과가 먼저 닿고, 그 앞에 났어야 할 「이통사 접수」와 엉뚱한 「받음」이 뒤늦게 온다
    expect(await webhook('3040')).toMatchObject({ changed: true, status: 'failed', failureCategory: 'timeout' });
    expect(await webhook('3000')).toEqual({ changed: false, reason: 'pending' });
    expect(await webhook('4000', 'lms')).toEqual({ changed: false, reason: 'settled' });

    // 수신자 id 가 uuid 모양이 아닌 결과는 없는 수신자로 본다(DB 오류로 번지지 않는다)
    expect(
      await applySmsRecipientResult({
        recipientId: "x'; DROP TABLE sms_recipients; --",
        messageId: first.messageId,
        statusCode: '4000',
        channel: 'lms',
        source: 'lookup',
      }),
    ).toEqual({ changed: false, reason: 'not_found' });

    // 같은 결과가 동시에 스무 번(솔라피 재시도) — 더 움직이지 않는다
    const repeats = await Promise.all(Array.from({ length: 20 }, () => webhook('3040')));
    expect(repeats.every((r) => !r.changed)).toBe(true);

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      sentCount: 2,
      deliveredCount: 0,
      failedCount: 1,
      deliveredLmsCount: 0,
      deliveredRcsCount: 0,
    });
    expect(await loadRecipient(first.recipientId)).toMatchObject({
      status: 'failed',
      statusCode: '3040',
      failureCategory: 'timeout',
      deliveryChannel: null,
      deliveredAt: null,
    });
  });

  it('아직 접수 전(묶음에 넣음)인 수신자에 결과가 먼저 닿아도 동시에 온 같은 결과 중 하나만 센다', async () => {
    const { campaignId, recipients } = await sentCampaign(1);
    const only = recipients[0]!;
    // 발송 단계의 커밋 전으로 되돌린다 — 결과가 접수 기록보다 먼저 닿은 경우
    await db.update(smsRecipients).set({ status: 'sending', sentAt: null }).where(eq(smsRecipients.id, only.recipientId));
    await db.update(smsCampaigns).set({ sentCount: 0 }).where(eq(smsCampaigns.id, campaignId));

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        applySmsRecipientResult({ ...only, statusCode: '4000', channel: 'lms', source: 'webhook' }),
      ),
    );

    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 1,
      deliveredCount: 1,
      deliveredLmsCount: 1,
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 웹훅은 정해진 결과를 못 바꾸고, 조회는 덮는다
  // ───────────────────────────────────────────────────────────────────────────

  it('받음 · 실패는 웹훅으로 다시 바뀌지 않고, 조회 결과와 다르면 조회가 이긴다 — 건수가 옮겨 가고 경고 로그가 남는다', async () => {
    const { campaignId, recipients } = await sentCampaign(2);
    const first = recipients[0]!;
    const warn = spyWarn();

    await applySmsRecipientResult({ ...first, statusCode: '4000', channel: 'lms', source: 'webhook' });
    expect(await loadCampaign(campaignId)).toMatchObject({ deliveredCount: 1, deliveredLmsCount: 1, failedCount: 0 });

    // 웹훅이 다른 결과를 들고 다시 와도 그대로다. 출처를 안 준 호출도 웹훅으로 본다
    expect(
      await applySmsRecipientResult({ ...first, statusCode: '3032', channel: null, source: 'webhook' }),
    ).toEqual({ changed: false, reason: 'settled' });
    expect(await applySmsRecipientResult({ ...first, statusCode: '3032', channel: null })).toEqual({
      changed: false,
      reason: 'settled',
    });
    expect(warn).not.toHaveBeenCalled();

    // 조회가 「없는 번호」라고 한다 — 조회가 이긴다
    const overridden = await applySmsRecipientResult({
      ...first,
      statusCode: '3032',
      channel: null,
      source: 'lookup',
    });
    expect(overridden).toMatchObject({
      changed: true,
      status: 'failed',
      failureCategory: 'dead_number',
      campaignCompleted: false,
      overrode: { status: 'delivered', statusCode: '4000', failureCategory: null, deliveryChannel: 'lms' },
    });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      sentCount: 2,
      deliveredCount: 0,
      deliveredLmsCount: 0,
      deliveredRcsCount: 0,
      failedCount: 1,
    });
    const failed = await loadRecipient(first.recipientId);
    expect(failed).toMatchObject({
      status: 'failed',
      statusCode: '3032',
      failureCategory: 'dead_number',
      deliveryChannel: null,
      deliveredAt: null,
    });
    expect(failed.failedAt).not.toBeNull();

    // 같은 조회 결과가 다시 와도 더 움직이지 않는다
    expect(
      await applySmsRecipientResult({ ...first, statusCode: '3032', channel: null, source: 'lookup' }),
    ).toEqual({ changed: false, reason: 'settled' });

    // 조회가 다시 「받음(RCS)」이라고 하면 반대로 옮겨 간다
    expect(
      await applySmsRecipientResult({ ...first, statusCode: '4000', channel: 'rcs', source: 'lookup' }),
    ).toMatchObject({ changed: true, status: 'delivered', overrode: { status: 'failed' } });
    expect(await loadCampaign(campaignId)).toMatchObject({
      deliveredCount: 1,
      deliveredRcsCount: 1,
      deliveredLmsCount: 0,
      failedCount: 0,
    });
    expect(await loadRecipient(first.recipientId)).toMatchObject({
      status: 'delivered',
      failureCategory: null,
      deliveryChannel: 'rcs',
      failedAt: null,
    });

    // 경고 로그 두 줄 — 식별자와 상태코드뿐이다
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]![0]).toMatchObject({
      campaignId,
      recipientId: first.recipientId,
      solapiMessageId: first.messageId,
      source: 'lookup',
      previousStatus: 'delivered',
      previousStatusCode: '4000',
      status: 'failed',
      statusCode: '3032',
    });
    const text = JSON.stringify(warn.mock.calls);
    for (const secret of ['7015', '7025', '비밀담당', '메가리서치입니다', '/i/']) {
      expect(text).not.toContain(secret);
    }
  });

  it('조회가 받은 방식만 채울 때는 건수만 맞추고 경고하지 않는다. 조회가 방식을 모르면 저장된 방식을 둔다', async () => {
    const { campaignId, recipients } = await sentCampaign(1);
    const only = recipients[0]!;
    const warn = spyWarn();

    // 웹훅은 RCS 계열의 받은 방식을 확정하지 못해 비워 둔다
    await applySmsRecipientResult({ ...only, statusCode: '4000', channel: null, source: 'webhook' });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 1,
      deliveredRcsCount: 0,
      deliveredLmsCount: 0,
    });

    expect(
      await applySmsRecipientResult({ ...only, statusCode: '4000', channel: 'lms', source: 'lookup' }),
    ).toMatchObject({ changed: true, status: 'delivered', overrode: { deliveryChannel: null } });
    expect(
      await applySmsRecipientResult({ ...only, statusCode: '4000', channel: null, source: 'lookup' }),
    ).toEqual({ changed: false, reason: 'settled' });

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      deliveredCount: 1,
      deliveredLmsCount: 1,
      deliveredRcsCount: 0,
    });
    expect(await loadRecipient(only.recipientId)).toMatchObject({ deliveryChannel: 'lms' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('표에 없는 상태코드는 「우리 쪽 문제」 실패로 반영하고 경고 로그를 남긴다', async () => {
    const { campaignId, recipients } = await sentCampaign(2);
    const warn = spyWarn();

    expect(
      await applySmsRecipientResult({ ...recipients[0]!, statusCode: '9999', channel: null, source: 'webhook' }),
    ).toMatchObject({ changed: true, status: 'failed', failureCategory: 'platform' });
    // 표에 있는 코드(우리 발신번호 문제)는 같은 분류여도 경고하지 않는다
    expect(
      await applySmsRecipientResult({ ...recipients[1]!, statusCode: '3059', channel: null, source: 'lookup' }),
    ).toMatchObject({ changed: true, status: 'failed', failureCategory: 'platform' });

    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatchObject({
      campaignId,
      recipientId: recipients[0]!.recipientId,
      statusCode: '9999',
    });
    expect(await loadRecipient(recipients[0]!.recipientId)).toMatchObject({ statusCode: '9999' });
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'completed', failedCount: 2 });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 웹훅과 재조정이 동시에
  // ───────────────────────────────────────────────────────────────────────────

  it('웹훅과 재조정이 같은 수신자를 동시에 쳐도 결과는 하나다 — 같은 결과면 한쪽만 반영된다', async () => {
    const { campaignId, recipients } = await sentCampaign(6);

    const pairs = await Promise.all(
      recipients.map((r) =>
        Promise.all([
          applySmsRecipientResult({ ...r, statusCode: '4000', channel: 'lms', source: 'webhook' }),
          applySmsRecipientResult({ ...r, statusCode: '4000', channel: 'lms', source: 'lookup' }),
        ]),
      ),
    );

    for (const pair of pairs) expect(pair.filter((p) => p.changed)).toHaveLength(1);
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 6,
      deliveredCount: 6,
      deliveredLmsCount: 6,
      failedCount: 0,
    });
  });

  it('웹훅과 재조정이 동시에 다른 결과를 들고 와도 조회 결과로 끝나고 건수가 한 사람 몫만 남는다', async () => {
    const { campaignId, recipients } = await sentCampaign(6);
    spyWarn();

    await Promise.all(
      recipients.flatMap((r) => [
        applySmsRecipientResult({ ...r, statusCode: '4000', channel: 'lms', source: 'webhook' }),
        applySmsRecipientResult({ ...r, statusCode: '3040', channel: null, source: 'lookup' }),
      ]),
    );

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 6,
      deliveredCount: 0,
      deliveredLmsCount: 0,
      failedCount: 6,
    });
    const rows = await db.select().from(smsRecipients).where(eq(smsRecipients.campaignId, campaignId));
    expect(rows.every((r) => r.status === 'failed' && r.failureCategory === 'timeout')).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 재조정 — 조회 얼굴로 결과를 읽는다
  // ───────────────────────────────────────────────────────────────────────────

  it('재조정은 결과가 나온 수신자만 정하고, 웹훅이 적어 둔 결과가 조회와 다르면 덮는다', async () => {
    const { campaignId, batchId, gateway, recipients } = await sentCampaign(3);
    spyWarn();
    gateway.setResult(recipients[0]!.recipientId, { statusCode: '3000', channel: null });
    gateway.setResult(recipients[1]!.recipientId, { statusCode: '3032', channel: null });
    // 웹훅이 둘째 수신자를 「받음」으로 먼저 적어 두었다(조회는 「없는 번호」라고 한다)
    await applySmsRecipientResult({ ...recipients[1]!, statusCode: '4000', channel: 'lms', source: 'webhook' });

    expect(await reconcileSmsBatch(batchId, { gateway })).toEqual({
      checked: 3,
      updated: 2,
      corrected: 1,
      pending: 1,
      remaining: 1,
    });
    // 다시 조회해도 더 움직이지 않는다 — 이미 반영된 줄은 트랜잭션도 열지 않는다
    const transactions = vi.spyOn(db, 'transaction');
    expect(await reconcileSmsBatch(batchId, { gateway })).toEqual({
      checked: 3,
      updated: 0,
      corrected: 0,
      pending: 1,
      remaining: 1,
    });
    expect(transactions).not.toHaveBeenCalled();

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      deliveredCount: 1,
      deliveredLmsCount: 1,
      failedCount: 1,
    });
    expect(await loadRecipient(recipients[0]!.recipientId)).toMatchObject({ status: 'sent' });
    expect(await loadRecipient(recipients[1]!.recipientId)).toMatchObject({
      status: 'failed',
      failureCategory: 'dead_number',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 73시간 — 결과 미확인으로 닫기
  // ───────────────────────────────────────────────────────────────────────────

  it('73시간 재조정 뒤에도 결과가 없는 수신자는 「결과 미확인」 실패이고 회차가 완료로 닫힌다', async () => {
    const { campaignId, batchId, gateway, recipients } = await sentCampaign(3);
    // 첫째는 끝내 결과가 오지 않는다
    gateway.setResult(recipients[0]!.recipientId, { statusCode: '3000', channel: null });
    gateway.setResult(recipients[2]!.recipientId, { statusCode: '3040', channel: null });

    const { step, order } = fakeReconcileStep();
    const result = await runSmsBatchReconcile(
      { campaignId, surveyId: 'unused', batchId },
      step,
      reconcileOps(gateway),
    );

    expect(order).toEqual([
      'load',
      'wait-5m',
      'reconcile-5m',
      'wait-1h',
      'reconcile-1h',
      'wait-24h',
      'reconcile-24h',
      'wait-73h',
      'reconcile-73h',
      'close-unconfirmed',
      'confirm-cost',
    ]);
    expect(result).toMatchObject({
      skipped: false,
      simulated: false,
      closedUnconfirmed: 1,
      rounds: [
        { round: '5m', ok: true, updated: 2, pending: 1, remaining: 1 },
        { round: '1h', ok: true, updated: 0, pending: 1, remaining: 1 },
        { round: '24h', ok: true, updated: 0 },
        { round: '73h', ok: true, updated: 0 },
      ],
    });

    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'completed',
      recipientCount: 3,
      sentCount: 3,
      deliveredCount: 1,
      failedCount: 2,
    });
    const unknown = await loadRecipient(recipients[0]!.recipientId);
    expect(unknown).toMatchObject({
      status: 'failed',
      failureCategory: 'unknown',
      statusCode: null,
      deliveryChannel: null,
      // 「결과 미확인」은 없는 번호가 아니다 — 다음 순위로 넘기지 않는다
      fallbackPendingAt: null,
    });
    expect(unknown.failedAt).not.toBeNull();

    // 화면이 읽는 얼굴에도 그대로 나온다
    const page = await listSmsCampaignRecipients({ campaignId, page: 1, pageSize: 20 });
    expect(page.rows.map((r) => [r.status, r.failureCategory, r.deliveryChannel])).toEqual([
      ['failed', 'unknown', null],
      ['delivered', null, 'lms'],
      ['failed', 'timeout', null],
    ]);

    // 닫힌 뒤 — 다시 닫아도, 웹훅이 뒤늦게 와도 그대로다
    expect(await closeUnconfirmedSmsRecipients(batchId)).toMatchObject({ closed: 0 });
    expect(
      await applySmsRecipientResult({ ...recipients[0]!, statusCode: '4000', channel: 'lms', source: 'webhook' }),
    ).toEqual({ changed: false, reason: 'settled' });
    expect(await loadCampaign(campaignId)).toMatchObject({ deliveredCount: 1, failedCount: 2 });
  });

  it('결과가 다 온 묶음은 첫 조회에서 끝난다 — 사흘을 기다리지 않고 닫을 것도 없다', async () => {
    const { campaignId, batchId, gateway } = await sentCampaign(2);

    const { step, order } = fakeReconcileStep();
    const result = await runSmsBatchReconcile(
      { campaignId, surveyId: 'unused', batchId },
      step,
      reconcileOps(gateway),
    );

    expect(order).toEqual(['load', 'wait-5m', 'reconcile-5m', 'confirm-cost']);
    expect(result).toMatchObject({ closedUnconfirmed: null });
    expect(await loadCampaign(campaignId)).toMatchObject({ status: 'completed', deliveredCount: 2 });
  });

  it('닫기와 뒤늦은 결과가 동시에 와도 수신자는 한 번만 세어진다', async () => {
    const { campaignId, batchId, recipients } = await sentCampaign(4);

    await Promise.all([
      closeUnconfirmedSmsRecipients(batchId),
      ...recipients.map((r) =>
        applySmsRecipientResult({ ...r, statusCode: '4000', channel: 'lms', source: 'webhook' }),
      ),
    ]);

    const campaign = await loadCampaign(campaignId);
    expect(campaign.status).toBe('completed');
    expect(campaign.deliveredCount + campaign.failedCount).toBe(4);
    expect(campaign.deliveredLmsCount).toBe(campaign.deliveredCount);
    const rows = await db.select().from(smsRecipients).where(eq(smsRecipients.campaignId, campaignId));
    expect(rows.filter((r) => r.status === 'delivered')).toHaveLength(campaign.deliveredCount);
    expect(rows.filter((r) => r.failureCategory === 'unknown')).toHaveLength(campaign.failedCount);
  });

  it('발송되지 않은 묶음은 재조정도 닫기도 하지 않는다', async () => {
    const { batchId, campaignId } = await sentCampaign(1);
    await db.update(smsSendBatches).set({ stage: 'messages_added' }).where(eq(smsSendBatches.id, batchId));

    expect(await loadSmsBatchReconcileTarget(batchId)).toBeNull();
    expect(await closeUnconfirmedSmsRecipients(batchId)).toMatchObject({ closed: 0 });
    expect(await loadSmsBatchReconcileTarget(randomUUID())).toBeNull();
    const rows = await db.select().from(smsRecipients).where(eq(smsRecipients.campaignId, campaignId));
    expect(rows.every((r) => r.status === 'sent')).toBe(true);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 가짜 회차 — 발송 직후 바로
  // ───────────────────────────────────────────────────────────────────────────

  it('가짜 회차는 재조정 잡이 기다리지 않고 한 번 돌고 끝난다(결과는 발송 잡이 이미 채웠다)', async () => {
    const { campaignId: sentId, surveyId } = await sentCampaign(1);
    // 같은 설문에 가짜 발송기로 도는 회차를 하나 더 만든다(운영의 가짜 발송기 — 우리 표를 읽는다)
    const [template] = await db.select().from(smsTemplates).where(eq(smsTemplates.surveyId, surveyId));
    const targets = await db.select().from(contactTargets).where(eq(contactTargets.surveyId, surveyId));
    const created = await createSmsCampaign(
      {
        surveyId,
        smsTemplateId: template!.id,
        contactTargetIds: targets.map((t) => t.id),
        requestId: randomUUID(),
      },
      USER_ID,
    );
    expect(created.campaignId).not.toBe(sentId);
    const [batch] = await db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, created.campaignId));
    const data = { campaignId: created.campaignId, surveyId, batchId: batch!.id };
    await runSmsBatchDispatch(data, {
      run: async (_id, callback) => callback(),
      sendEvent: async () => undefined,
    });
    expect(await loadCampaign(created.campaignId)).toMatchObject({ status: 'completed', simulated: true });

    const { step, order } = fakeReconcileStep();
    const result = await runSmsBatchReconcile(data, step);

    expect(order).toEqual(['load', 'reconcile-5m']);
    expect(result).toMatchObject({
      simulated: true,
      closedUnconfirmed: null,
      rounds: [{ round: '5m', ok: true, checked: 1, updated: 0, pending: 0, remaining: 0 }],
    });
    // 끝자리 5 — 기본 결과는 「LMS 로 받음」이다
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      deliveredCount: 1,
      deliveredLmsCount: 1,
      deliveredRcsCount: 0,
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 웹훅
  // ───────────────────────────────────────────────────────────────────────────

  it('웹훅은 수신자 id 와 솔라피 메시지 id 가 둘 다 맞을 때만 반영한다', async () => {
    const { campaignId, recipients } = await sentCampaign(3);
    const warn = spyWarn();
    const [a, b, c] = recipients as [(typeof recipients)[0], (typeof recipients)[0], (typeof recipients)[0]];

    const result = await processSolapiSingleReports([
      // 수신자 id 는 맞는데 메시지 id 가 다르다
      { recipientId: a.recipientId, messageId: 'M-someone-else', statusCode: '4000', channel: 'lms' },
      // 메시지 id 는 맞는데 수신자 id 가 다르다(다른 수신자 · 없는 수신자 · 빠짐)
      { recipientId: b.recipientId, messageId: a.messageId, statusCode: '4000', channel: 'lms' },
      { recipientId: randomUUID(), messageId: a.messageId, statusCode: '4000', channel: 'lms' },
      { recipientId: null, messageId: a.messageId, statusCode: '4000', channel: 'lms' },
      // 둘 다 맞는다
      { recipientId: c.recipientId, messageId: c.messageId, statusCode: '3061', channel: null },
      // 같은 줄이 한 번 더(재전송)
      { recipientId: c.recipientId, messageId: c.messageId, statusCode: '3061', channel: null },
    ]);

    expect(result).toMatchObject({ received: 6, applied: 1, unmatched: 4, settled: 1, failed: 0 });
    expect(await loadCampaign(campaignId)).toMatchObject({
      status: 'sending',
      deliveredCount: 0,
      failedCount: 1,
    });
    expect(await loadRecipient(a.recipientId)).toMatchObject({ status: 'sent', statusCode: null });
    expect(await loadRecipient(b.recipientId)).toMatchObject({ status: 'sent' });
    expect(await loadRecipient(c.recipientId)).toMatchObject({
      status: 'failed',
      statusCode: '3061',
      failureCategory: 'optout',
    });
    expect(warn).toHaveBeenCalledTimes(4);
  });

  it('웹훅 라우트 — secret 이 틀리면 401 이고, 맞으면 200 뒤에 수신자 상태가 정해진다. 로그에 번호가 실리지 않는다', async () => {
    const { campaignId, recipients } = await sentCampaign(2);
    const logged: unknown[] = [];
    for (const level of ['info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        logged.push(args);
      }) as never);
    }
    const body = JSON.stringify([
      {
        messageId: recipients[0]!.messageId,
        groupId: 'G-1',
        type: 'LMS',
        to: '01000007015',
        from: '0200000000',
        statusCode: '4000',
        statusMessage: '수신완료',
        customFields: { recipientId: recipients[0]!.recipientId },
      },
      {
        messageId: 'M-unknown',
        type: 'LMS',
        to: '01000009999',
        statusCode: '4000',
        customFields: { recipientId: randomUUID() },
      },
    ]);
    const post = (secretHeader: string) =>
      solapiWebhookPost(
        new NextRequest('http://localhost/api/webhooks/solapi', {
          method: 'POST',
          body,
          headers: { 'x-solapi-secret': secretHeader, 'x-solapi-event-name': 'SINGLE-REPORT' },
        }),
      );

    const denied = await post(createHash('sha1').update('wrong').digest('hex'));
    expect(denied.status).toBe(401);
    expect(afterTasks).toHaveLength(0);
    expect(await loadRecipient(recipients[0]!.recipientId)).toMatchObject({ status: 'sent' });

    const accepted = await post(createHash('sha1').update(WEBHOOK_SECRET).digest('hex'));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ ok: true, received: 2 });
    for (const task of afterTasks.splice(0)) await task();

    expect(await loadRecipient(recipients[0]!.recipientId)).toMatchObject({
      status: 'delivered',
      statusCode: '4000',
      deliveryChannel: 'lms',
    });
    expect(await loadRecipient(recipients[1]!.recipientId)).toMatchObject({ status: 'sent' });
    expect(await loadCampaign(campaignId)).toMatchObject({ deliveredCount: 1, deliveredLmsCount: 1 });

    const text = JSON.stringify(logged);
    expect(text).toContain('M-unknown');
    for (const secret of ['7015', '9999', '0200000000', '수신완료', WEBHOOK_SECRET]) {
      expect(text).not.toContain(secret);
    }
  });
});
