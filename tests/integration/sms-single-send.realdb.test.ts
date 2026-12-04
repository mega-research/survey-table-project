/**
 * 단건 문자 — 조사 대상 한 명에게 한 통을 보내고 문자 기록을 읽는다 (real local DB).
 *
 * 단건 창의 번호 선택지(`getSingleSmsOptions`) · 단건 발송(`sendSingleSms`) · 조사 대상 상세의 문자 기록
 * (`listSmsHistoryForTarget`)이 실제 표에서 도는지 고정한다. 마이그레이션은 없다 — 0182 의 회차 종류
 * `single` · 발번 함수의 단건 대역(1000001~) · 요청 식별자 유일 제약을 그대로 쓴다.
 *
 * 문자 수신거부 번호 목록(`sms_optout_numbers`)은 전사 공통이라 다른 스위트와 섞인다 — 이 스위트가
 * 쓰는 번호는 `010-0017-NNNN` 대역으로 따로 잡고, 테스트마다 넣은 번호를 지운다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { asc, eq, inArray } from 'drizzle-orm';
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
import {
  contactAttempts,
  contactPii,
  contactTargets,
  mailRecipients,
  surveys as surveysTable,
} from '@/db/schema';
import {
  smsCampaigns,
  smsOptoutNumbers,
  smsRecipients,
  smsSendBatches,
  smsTemplates,
} from '@/db/schema/sms';
import { decryptPii, encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { SMS_OPTOUT_NOTICE } from '@/lib/sms/message';
import { getMailRecipientsForTarget } from '@/server/read-models/contacts';
import {
  loadSendNumberMaterials,
  resolveSendNumbers,
} from '@/server/read-models/sms-send-number';
import type { SmsCampaignBatchEventData } from '@/server/sms/domain/sms-campaign';
import {
  SmsCampaignInputError,
  SmsCampaignQueueError,
  SmsSendBlockedError,
  createSmsCampaign,
} from '@/server/sms/services/campaigns';
import { getSmsCampaignDetail, listSmsCampaigns } from '@/server/sms/services/campaigns-read';
import { addSmsOptoutNumbers } from '@/server/sms/services/optout-numbers';
import { listSmsHistoryForTarget } from '@/server/sms/services/recipient-history';
import { planSmsRecipients } from '@/server/sms/services/recipient-plan';
import { getSingleSmsOptions, sendSingleSms } from '@/server/sms/services/single-send';
import {
  type SmsDispatchStep,
  runSmsBatchDispatch,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';
import type {
  ContactColumnDef,
  ContactColumnScheme,
  ContactResultCode,
} from '@/shared/contracts/contacts';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';

/** 이 스위트 전용 번호 — `010-0017-NNNN`. 끝 네 자리만 넘긴다. */
const num = (last4: number) => `010-0017-${String(last4).padStart(4, '0')}`;
const digits = (value: string) => value.replace(/[^0-9]/g, '');

/** 휴대폰 열 스킴 — [열 키, 열 이름, 문자 발송 순위?] */
function mobileScheme(columns: [key: string, label: string, smsOrder?: number][]): ContactColumnScheme {
  return {
    version: 1,
    headerRow: 1,
    columns: columns.map(
      ([key, label, smsOrder], i): ContactColumnDef => ({
        key,
        label,
        source: `pii.${key}`,
        order: i + 1,
        piiType: 'mobile',
        ...(smsOrder != null ? { smsOrder } : {}),
      }),
    ),
  };
}

/** 단계를 그대로 실행하는 가짜 step. */
function fakeStep(): SmsDispatchStep {
  return {
    run: async (_id, callback) => callback(),
    sendEvent: async () => {},
  };
}

run('단건 문자 발송과 문자 기록 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  const optoutNumbers: string[] = [];
  let sendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cookieState.testView = false;
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    sendSpy = vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    const mine = optoutNumbers.splice(0).map((n) => blindIndex('mobile', n));
    if (mine.length > 0) {
      await db.delete(smsOptoutNumbers).where(inArray(smsOptoutNumbers.phoneBlindIndex, mine));
    }
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      // 회차 · 묶음 · 수신자 · 대상 · 템플릿은 설문 CASCADE 로 함께 지워진다.
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(
    opts: {
      testMode?: boolean;
      columns?: ContactColumnScheme;
      testColumns?: ContactColumnScheme;
      resultCodes?: ContactResultCode[];
    } = {},
  ): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({
        title: '문자-단건발송-테스트-설문',
        testModeEnabled: opts.testMode ?? false,
        contactColumns: opts.columns ?? null,
        testContactColumns: opts.testColumns ?? null,
        contactResultCodes: opts.resultCodes ?? null,
      })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  async function newTemplate(
    surveyId: string,
    fields: { title?: string; body?: string } = {},
  ): Promise<string> {
    const [template] = await db
      .insert(smsTemplates)
      .values({
        surveyId,
        name: '1차 안내',
        title: fields.title ?? '{{업체명}} 설문 안내',
        body: fields.body ?? '{{담당자}}님, 메가리서치입니다.',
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
    opts: {
      isTest?: boolean;
      attrs?: Record<string, string>;
      contactMethod?: 'email' | 'sms' | 'visit' | 'mail';
    } = {},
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
        contactMethod: opts.contactMethod ?? null,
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

  async function optOut(number: string) {
    optoutNumbers.push(number);
    await addSmsOptoutNumbers(db, [{ number: digits(number) }], { source: 'import' });
  }

  function sendInput(
    surveyId: string,
    smsTemplateId: string,
    contactTargetId: string,
    columnKey: string,
  ) {
    return { surveyId, smsTemplateId, contactTargetId, columnKey, requestId: randomUUID() };
  }

  /** 단건 발송이 낸 큐 이벤트의 payload */
  function queuedEvents(): SmsCampaignBatchEventData[] {
    return sendSpy.mock.calls.map(
      (call: unknown[]) => (call[0] as { data: SmsCampaignBatchEventData }).data,
    );
  }

  /** 발송 잡을 끝까지 — 가짜 발송기가 번호 끝자리로 결과를 정한다. */
  async function dispatchLast() {
    const events = queuedEvents();
    await runSmsBatchDispatch(events[events.length - 1]!, fakeStep());
  }

  async function loadCampaign(campaignId: string) {
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, campaignId));
    if (!campaign) throw new Error('회차 없음');
    return campaign;
  }

  async function loadRecipients(campaignId: string) {
    return db.select().from(smsRecipients).where(eq(smsRecipients.campaignId, campaignId));
  }

  async function campaignsOf(surveyId: string) {
    return db
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.surveyId, surveyId))
      .orderBy(asc(smsCampaigns.runNumber));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 끝까지 한 번
  // ───────────────────────────────────────────────────────────────────────────

  it('단건 문자를 보내면 수신자 한 명짜리 회차가 생기고 문자 기록에 보인다 — 단체 회차 목록에는 나오지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(
      surveyId,
      1,
      { 휴대폰: num(1) },
      { attrs: { 업체명: '가나상사', 담당자: '홍길동' } },
    );

    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    expect(sent.simulated).toBe(true);

    const campaign = await loadCampaign(sent.campaignId);
    expect(campaign).toMatchObject({
      kind: 'single',
      runNumber: 1_000_001,
      isTest: false,
      simulated: true,
      status: 'queued',
      recipientCount: 1,
      fallbackEnabled: true,
      titleSnapshot: '{{업체명}} 설문 안내',
      createdBy: USER_ID,
      filterSnapshot: {},
    });
    const batches = await db
      .select()
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, sent.campaignId));
    expect(batches).toHaveLength(1);
    expect(queuedEvents()).toEqual([
      { campaignId: sent.campaignId, surveyId, batchId: batches[0]!.id },
    ]);

    // 수신자 기록 — 번호 평문 없음, 보낸 본문은 단체와 같은 모양
    const recipients = await loadRecipients(sent.campaignId);
    expect(recipients).toHaveLength(1);
    const recipient = recipients[0]!;
    expect(recipient).toMatchObject({
      contactTargetId: target.id,
      batchId: batches[0]!.id,
      phoneMask: '010-****-0001',
      phoneColumnKey: '휴대폰',
      phoneBlindIndex: blindIndex('mobile', num(1)),
      status: 'queued',
      sentTitle: '가나상사 설문 안내',
    });
    expect(recipient.sentBody).toBe(
      [
        '홍길동님, 메가리서치입니다.',
        `설문하러 가기: ${LINK_BASE}/i/${target.inviteCode}`,
        SMS_OPTOUT_NOTICE,
      ].join('\n\n'),
    );
    expect(decryptPii(recipient.phoneCipher)).toBe(digits(num(1)));
    expect(JSON.stringify(recipient)).not.toContain(digits(num(1)));
    expect(JSON.stringify(recipient)).not.toContain(num(1));

    // 발송 잡 — 단체와 같은 잡이 단건 회차를 끝까지 보낸다
    await dispatchLast();
    expect(await loadCampaign(sent.campaignId)).toMatchObject({
      status: 'completed',
      sentCount: 1,
      deliveredCount: 1,
      failedCount: 0,
    });

    // 조사 대상 상세의 문자 기록
    const history = await listSmsHistoryForTarget(target.id, 'real');
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      id: recipient.id,
      campaignId: sent.campaignId,
      kind: 'single',
      runNumber: 1_000_001,
      title: '가나상사 설문 안내',
      simulated: true,
      phoneMask: '010-****-0001',
      phoneColumnKey: '휴대폰',
      status: 'delivered',
      failureCategory: null,
      deliveryChannel: 'lms',
    });
    expect(history[0]!.deliveredAt).toBeInstanceOf(Date);
    expect(JSON.stringify(history)).not.toContain(digits(num(1)));

    // 단체 회차 목록에는 나오지 않는다 — 상세는 주소로 열 수 있다
    expect(await listSmsCampaigns(surveyId, 'real')).toEqual([]);
    expect(await getSmsCampaignDetail(surveyId, sent.campaignId, 'real')).toMatchObject({
      kind: 'single',
      recipientCount: 1,
    });
  });

  it('단건 회차 번호는 1000001 부터 따로 센다 — 단체 회차 번호(1~)와 섞이지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const a = await newTarget(surveyId, 1, { 휴대폰: num(11) });
    const b = await newTarget(surveyId, 2, { 휴대폰: num(15) });

    await sendSingleSms(sendInput(surveyId, templateId, a.id, '휴대폰'), USER_ID);
    await createSmsCampaign(
      { surveyId, smsTemplateId: templateId, contactTargetIds: [a.id, b.id], requestId: randomUUID() },
      USER_ID,
    );
    await sendSingleSms(sendInput(surveyId, templateId, b.id, '휴대폰'), USER_ID);

    expect((await campaignsOf(surveyId)).map((c) => [c.kind, c.runNumber])).toEqual([
      ['bulk', 1],
      ['single', 1_000_001],
      ['single', 1_000_002],
    ]);
    // 단체 목록에는 단체 회차 하나뿐이다
    expect((await listSmsCampaigns(surveyId, 'real')).map((c) => c.runNumber)).toEqual([1]);
    // 한 대상의 기록에는 단건과 단체가 함께 최신순으로 보인다
    expect((await listSmsHistoryForTarget(a.id, 'real')).map((r) => [r.kind, r.runNumber])).toEqual([
      ['bulk', 1],
      ['single', 1_000_001],
    ]);
    expect((await listSmsHistoryForTarget(b.id, 'real')).map((r) => [r.kind, r.runNumber])).toEqual([
      ['single', 1_000_002],
      ['bulk', 1],
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 번호 선택지 — 열 이름 + 가린 번호, 기본 선택은 번호 판정
  // ───────────────────────────────────────────────────────────────────────────

  it('창의 번호 선택지는 열 이름과 가린 번호다 — 평문이 없고, 기본 선택은 번호 판정 모듈의 결과다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([
        ['가 휴대폰', '대표자 휴대폰', 2],
        ['나 휴대폰', '실무자 휴대폰', 1],
      ]),
    });
    const target = await newTarget(
      surveyId,
      7,
      { '가 휴대폰': num(21), '나 휴대폰': num(22) },
      { attrs: { 업체명: '가나상사', 담당자: '홍길동' } },
    );

    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    // 문자 발송 순서대로(1순위 「나 휴대폰」이 먼저), 열 이름은 컬럼 설정의 것
    expect(options.numbers).toEqual([
      { columnKey: '나 휴대폰', label: '실무자 휴대폰', phoneMask: '010-****-0022', state: 'ok', selectable: true },
      { columnKey: '가 휴대폰', label: '대표자 휴대폰', phoneMask: '010-****-0021', state: 'ok', selectable: true },
    ]);
    expect(options.defaultColumnKey).toBe('나 휴대폰');
    expect(options.isTest).toBe(false);
    expect(options.sendMode).toEqual({ kind: 'simulated' });
    expect(options.sample).toEqual({
      attrs: { 업체명: '가나상사', 담당자: '홍길동' },
      inviteUrl: `${LINK_BASE}/i/${target.inviteCode}`,
      resid: 7,
    });
    const serialized = JSON.stringify(options);
    expect(serialized).not.toContain('0017');

    // 단체 발송이 쓰는 번호 판정과 같은 열이다
    const materials = await loadSendNumberMaterials(db, surveyId, false);
    const resolved = (await resolveSendNumbers(db, [target.id], materials)).get(target.id);
    expect(resolved).toMatchObject({ kind: 'send', columnKey: options.defaultColumnKey });
  });

  it('담당자가 다른 휴대폰 열로 바꾸면 그 열의 번호로 나간다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([
        ['가 휴대폰', '대표자 휴대폰', 1],
        ['나 휴대폰', '실무자 휴대폰', 2],
      ]),
    });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { '가 휴대폰': num(31), '나 휴대폰': num(32) });
    expect((await getSingleSmsOptions({ surveyId, contactTargetId: target.id })).defaultColumnKey).toBe(
      '가 휴대폰',
    );

    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '나 휴대폰'), USER_ID);
    const [recipient] = await loadRecipients(sent.campaignId);
    expect(recipient).toMatchObject({ phoneColumnKey: '나 휴대폰', phoneMask: '010-****-0032' });
    expect(decryptPii(recipient!.phoneCipher)).toBe(digits(num(32)));
  });

  it('문자 발송 순서 밖의 열 · 일반 전화 값 · 빈 열은 고를 수 없다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([
        ['가 휴대폰', '대표자 휴대폰', 1],
        ['나 휴대폰', '실무자 휴대폰'],
        ['다 휴대폰', '기타 휴대폰', 2],
      ]),
    });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, {
      '가 휴대폰': num(41),
      '나 휴대폰': num(42),
      '다 휴대폰': '02-0017-0043',
    });

    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    expect(options.numbers.map((n) => [n.columnKey, n.state, n.selectable, n.phoneMask])).toEqual([
      ['가 휴대폰', 'ok', true, '010-****-0041'],
      ['다 휴대폰', 'not_mobile', false, ''],
    ]);

    for (const columnKey of ['나 휴대폰', '다 휴대폰', '없는 열']) {
      await expect(
        sendSingleSms(sendInput(surveyId, templateId, target.id, columnKey), USER_ID),
      ).rejects.toBeInstanceOf(SmsCampaignInputError);
    }
    expect(await campaignsOf(surveyId)).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 없는 번호는 고를 수 있고 수신거부 번호는 고를 수 없다
  // ───────────────────────────────────────────────────────────────────────────

  it('없는 번호로 실패한 번호를 담당자가 다시 골라 보낼 수 있다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    // 끝자리 3 — 가짜 발송기가 「없는 번호」로 돌려준다
    const target = await newTarget(surveyId, 1, { 휴대폰: num(53) });

    const first = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    await dispatchLast();
    expect((await loadRecipients(first.campaignId))[0]).toMatchObject({
      status: 'failed',
      failureCategory: 'dead_number',
    });

    // 이 설문에서 없는 번호가 된 뒤에도 선택지에 남고 고를 수 있다 — 「없는 번호」 표식이 붙는다
    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    expect(options.numbers).toHaveLength(1);
    expect(options.numbers[0]).toMatchObject({ columnKey: '휴대폰', state: 'dead', selectable: true });

    const second = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    expect(second.campaignId).not.toBe(first.campaignId);
    expect(await loadRecipients(second.campaignId)).toHaveLength(1);
    expect((await listSmsHistoryForTarget(target.id, 'real')).map((r) => r.runNumber)).toEqual([
      1_000_002, 1_000_001,
    ]);
  });

  it('수신거부 번호는 선택지에서 꺼지고 기본 선택이 다음 순위로 넘어간다 — 그 열로 보내면 거부한다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([
        ['가 휴대폰', '대표자 휴대폰', 1],
        ['나 휴대폰', '실무자 휴대폰', 2],
      ]),
    });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { '가 휴대폰': num(61), '나 휴대폰': num(62) });
    await optOut(num(61));

    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    expect(options.numbers.map((n) => [n.columnKey, n.state, n.selectable])).toEqual([
      ['가 휴대폰', 'opted_out', false],
      ['나 휴대폰', 'ok', true],
    ]);
    expect(options.defaultColumnKey).toBe('나 휴대폰');

    const attempt = sendSingleSms(sendInput(surveyId, templateId, target.id, '가 휴대폰'), USER_ID);
    await expect(attempt).rejects.toBeInstanceOf(SmsCampaignInputError);
    await expect(attempt).rejects.toThrow('문자 수신거부 번호로는 보낼 수 없습니다.');
    expect(await campaignsOf(surveyId)).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();

    // 다른 열로는 보낼 수 있다
    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '나 휴대폰'), USER_ID);
    expect((await loadRecipients(sent.campaignId))[0]).toMatchObject({ phoneColumnKey: '나 휴대폰' });
  });

  it('번호가 하나뿐인데 수신거부 번호면 기본 선택이 없고 고를 수 있는 열도 없다', async () => {
    const surveyId = await newSurvey();
    const target = await newTarget(surveyId, 1, { 휴대폰: num(71) });
    await optOut(num(71));

    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    expect(options.defaultColumnKey).toBeNull();
    expect(options.numbers).toEqual([
      { columnKey: '휴대폰', label: '휴대폰', phoneMask: '010-****-0071', state: 'opted_out', selectable: false },
    ]);
  });

  it('만든 뒤 발송 전에 수신거부 번호가 되면 발송 직전 재확인이 단건 회차도 건너뛴다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(81) });

    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    await optOut(num(81));
    await dispatchLast();

    expect((await loadRecipients(sent.campaignId))[0]).toMatchObject({ status: 'skipped_unsubscribed' });
    expect((await listSmsHistoryForTarget(target.id, 'real'))[0]).toMatchObject({
      status: 'skipped_unsubscribed',
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 발송 가능 판정 — 단체 발송과 같은 판정
  // ───────────────────────────────────────────────────────────────────────────

  it('키 없음 + 운영 + 실 파티션은 단체 발송과 같은 이유로 막히고 아무것도 쓰지 않는다', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(91) });

    const single = sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    await expect(single).rejects.toBeInstanceOf(SmsSendBlockedError);
    await expect(single).rejects.toThrow('문자 발송이 설정되지 않았습니다');
    // 단체 발송도 같은 오류 · 같은 이유다
    const bulk = createSmsCampaign(
      { surveyId, smsTemplateId: templateId, contactTargetIds: [target.id], requestId: randomUUID() },
      USER_ID,
    );
    const [singleErr, bulkErr] = await Promise.all([
      single.catch((e: unknown) => e),
      bulk.catch((e: unknown) => e),
    ]);
    expect((singleErr as SmsSendBlockedError).reason).toBe((bulkErr as SmsSendBlockedError).reason);
    expect((singleErr as Error).message).toBe((bulkErr as Error).message);

    expect(await campaignsOf(surveyId)).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();

    // 창도 같은 이유를 보인다
    expect((await getSingleSmsOptions({ surveyId, contactTargetId: target.id })).sendMode).toEqual({
      kind: 'blocked',
      message: '문자 발송이 설정되지 않았습니다',
    });
  });

  it('테스트 파티션의 단건은 가짜로 돌고 제목 머리에 [TEST] 가 붙는다 — 기록도 파티션마다 따로다', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    cookieState.testView = true;
    const surveyId = await newSurvey({ testMode: true });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(101) }, { isTest: true });

    const options = await getSingleSmsOptions({ surveyId, contactTargetId: target.id });
    expect(options).toMatchObject({ isTest: true, sendMode: { kind: 'simulated' } });

    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    expect(sent.simulated).toBe(true);
    expect(await loadCampaign(sent.campaignId)).toMatchObject({
      kind: 'single',
      isTest: true,
      simulated: true,
      runNumber: 1_000_001,
      titleSnapshot: '[TEST] {{업체명}} 설문 안내',
    });
    expect((await loadRecipients(sent.campaignId))[0]!.sentTitle).toBe('[TEST] 1번상사 설문 안내');

    expect(await listSmsHistoryForTarget(target.id, 'test')).toHaveLength(1);
    expect(await listSmsHistoryForTarget(target.id, 'real')).toEqual([]);
  });

  it('콘솔이 보는 파티션 밖의 대상 · 다른 설문의 대상 · 지운 템플릿으로는 보내지 않는다', async () => {
    const surveyId = await newSurvey({ testMode: true });
    const otherSurveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const testTarget = await newTarget(surveyId, 1, { 휴대폰: num(111) }, { isTest: true });
    const otherTarget = await newTarget(otherSurveyId, 1, { 휴대폰: num(112) });
    const realTarget = await newTarget(surveyId, 2, { 휴대폰: num(113) });

    // 실데이터를 보는 콘솔에서 테스트 대상 · 다른 설문 대상
    for (const target of [testTarget, otherTarget]) {
      await expect(
        sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID),
      ).rejects.toBeInstanceOf(SmsCampaignInputError);
      await expect(
        getSingleSmsOptions({ surveyId, contactTargetId: target.id }),
      ).rejects.toBeInstanceOf(SmsCampaignInputError);
    }
    // 다른 설문의 템플릿 · 지운 템플릿
    const otherTemplateId = await newTemplate(otherSurveyId);
    await expect(
      sendSingleSms(sendInput(surveyId, otherTemplateId, realTarget.id, '휴대폰'), USER_ID),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);
    await db.update(smsTemplates).set({ deletedAt: new Date() }).where(eq(smsTemplates.id, templateId));
    await expect(
      sendSingleSms(sendInput(surveyId, templateId, realTarget.id, '휴대폰'), USER_ID),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);

    expect(await campaignsOf(surveyId)).toEqual([]);
    expect(await campaignsOf(otherSurveyId)).toEqual([]);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('명단 값을 넣은 글자가 한도를 넘으면 잘라 보내지 않고 거부한다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(
      surveyId,
      1,
      { 휴대폰: num(121) },
      { attrs: { 업체명: '가'.repeat(30), 담당자: '홍길동' } },
    );

    const attempt = sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    await expect(attempt).rejects.toBeInstanceOf(SmsCampaignInputError);
    await expect(attempt).rejects.toThrow('한도');
    expect(await campaignsOf(surveyId)).toEqual([]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 중복 방지 · 큐
  // ───────────────────────────────────────────────────────────────────────────

  it('발송 버튼을 연타해도(같은 요청이 동시에 둘) 회차는 하나이고 큐에도 한 묶음만 오른다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(131) });
    const input = sendInput(surveyId, templateId, target.id, '휴대폰');

    const [first, second] = await Promise.all([
      sendSingleSms(input, USER_ID),
      sendSingleSms(input, USER_ID),
    ]);
    expect(second).toEqual(first);
    expect(await campaignsOf(surveyId)).toHaveLength(1);
    expect(await loadRecipients(first.campaignId)).toHaveLength(1);
    expect(new Set(queuedEvents().map((e) => e.batchId)).size).toBe(1);

    // 발송 잡이 집어 간 뒤 같은 요청이 또 와도 새 회차도 새 큐 발행도 없다
    await dispatchLast();
    sendSpy.mockClear();
    expect(await sendSingleSms(input, USER_ID)).toEqual(first);
    expect(await campaignsOf(surveyId)).toHaveLength(1);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(await listSmsHistoryForTarget(target.id, 'real')).toHaveLength(1);
  });

  it('큐에 올리지 못하면 회차는 대기로 남고, 같은 요청으로 다시 하면 이어서 올린다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(141) });
    const input = sendInput(surveyId, templateId, target.id, '휴대폰');

    sendSpy.mockRejectedValueOnce(new Error('inngest down'));
    await expect(sendSingleSms(input, USER_ID)).rejects.toBeInstanceOf(SmsCampaignQueueError);
    const [pending] = await campaignsOf(surveyId);
    expect(pending).toMatchObject({ kind: 'single', status: 'queued' });

    const retried = await sendSingleSms(input, USER_ID);
    expect(retried.campaignId).toBe(pending!.id);
    expect(await campaignsOf(surveyId)).toHaveLength(1);
    expect(queuedEvents().filter((e) => e.campaignId === pending!.id)).toHaveLength(2);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 조사 대상을 바꾸지 않는다 · 메일 기록과 따로
  // ───────────────────────────────────────────────────────────────────────────

  it('문자 결과(받음 · 없는 번호)가 조사 대상의 연락 방법 · 결과 코드 · 회차를 바꾸지 않는다', async () => {
    const surveyId = await newSurvey({
      resultCodes: [
        { code: '부재', label: '부재', order: 1, tone: 'slate', status: 'neutral' },
        { code: '수신거부', label: '수신거부', order: 2, tone: 'rose', status: 'neutral' },
      ] as ContactResultCode[],
    });
    const templateId = await newTemplate(surveyId);
    // 끝자리 1 받음 · 3 없는 번호
    const delivered = await newTarget(surveyId, 1, { 휴대폰: num(151) }, { contactMethod: 'email' });
    const dead = await newTarget(surveyId, 2, { 휴대폰: num(153) }, { contactMethod: 'visit' });
    await db.insert(contactAttempts).values([
      { contactTargetId: delivered.id, attemptNo: 1, resultCode: '부재' },
      { contactTargetId: dead.id, attemptNo: 1, resultCode: '부재' },
    ]);

    const snapshot = async () => ({
      targets: await db
        .select()
        .from(contactTargets)
        .where(inArray(contactTargets.id, [delivered.id, dead.id]))
        .orderBy(asc(contactTargets.resid)),
      attempts: await db
        .select()
        .from(contactAttempts)
        .where(inArray(contactAttempts.contactTargetId, [delivered.id, dead.id]))
        .orderBy(asc(contactAttempts.contactTargetId), asc(contactAttempts.attemptNo)),
      pii: await db
        .select()
        .from(contactPii)
        .where(inArray(contactPii.contactTargetId, [delivered.id, dead.id]))
        .orderBy(asc(contactPii.contactTargetId)),
    });
    const before = await snapshot();

    for (const target of [delivered, dead]) {
      await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
      await dispatchLast();
    }
    expect((await listSmsHistoryForTarget(delivered.id, 'real'))[0]).toMatchObject({ status: 'delivered' });
    expect((await listSmsHistoryForTarget(dead.id, 'real'))[0]).toMatchObject({
      status: 'failed',
      failureCategory: 'dead_number',
    });

    // 조사 대상 행 · 컨택 회차 · 명단의 번호가 한 글자도 바뀌지 않았다(updated_at 포함)
    expect(await snapshot()).toEqual(before);
    expect(before.targets.map((t) => t.contactMethod)).toEqual(['email', 'visit']);
  });

  it('컨택 결과가 수신거부인 대상에게도 단건은 나간다 — 담당자가 직접 고른 한 명이다', async () => {
    const surveyId = await newSurvey({
      resultCodes: [
        { code: '수신거부', label: '수신거부', order: 1, tone: 'rose', status: 'neutral' },
      ] as ContactResultCode[],
    });
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(161) });
    await db
      .insert(contactAttempts)
      .values({ contactTargetId: target.id, attemptNo: 1, resultCode: '수신거부' });

    // 단체 발송에서는 빠진다
    await expect(
      createSmsCampaign(
        { surveyId, smsTemplateId: templateId, contactTargetIds: [target.id], requestId: randomUUID() },
        USER_ID,
      ),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);

    const sent = await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    expect(await loadRecipients(sent.campaignId)).toHaveLength(1);
  });

  it('단건 창은 컨택 결과로 단체 발송에서 빠지는 대상임을 알린다 — 수신거부 · 부정적 결과 · 해당 없음', async () => {
    const surveyId = await newSurvey({
      resultCodes: [
        { code: '부재', label: '부재', order: 1, tone: 'slate', status: 'neutral' },
        { code: '수신거부', label: '수신거부', order: 2, tone: 'rose', status: 'neutral' },
        { code: '폐업', label: '폐업', order: 3, tone: 'rose', status: 'negative' },
      ] as ContactResultCode[],
    });
    const plain = await newTarget(surveyId, 1, { 휴대폰: num(191) });
    const absent = await newTarget(surveyId, 2, { 휴대폰: num(192) });
    const refused = await newTarget(surveyId, 3, { 휴대폰: num(193) });
    const closed = await newTarget(surveyId, 4, { 휴대폰: num(194) });
    // 수신거부였다가 뒤 회차에 다른 결과를 받은 대상 — 「최근」 결과가 수신거부가 아니다
    const recovered = await newTarget(surveyId, 5, { 휴대폰: num(195) });
    await db.insert(contactAttempts).values([
      { contactTargetId: absent.id, attemptNo: 1, resultCode: '부재' },
      { contactTargetId: refused.id, attemptNo: 1, resultCode: '부재' },
      { contactTargetId: refused.id, attemptNo: 2, resultCode: '수신거부' },
      { contactTargetId: closed.id, attemptNo: 1, resultCode: '폐업' },
      { contactTargetId: recovered.id, attemptNo: 1, resultCode: '수신거부' },
      { contactTargetId: recovered.id, attemptNo: 2, resultCode: '부재' },
    ]);

    const resultOf = async (contactTargetId: string) =>
      (await getSingleSmsOptions({ surveyId, contactTargetId })).contactResult;
    expect(await resultOf(plain.id)).toBeNull();
    expect(await resultOf(absent.id)).toBeNull();
    expect(await resultOf(refused.id)).toBe('contact_refused');
    expect(await resultOf(closed.id)).toBe('negative_code');
    expect(await resultOf(recovered.id)).toBeNull();

    // 경고는 단체 발송의 제외와 같은 판정이다 — 경고가 뜨는 대상만 단체 대상에서 빠진다
    const plan = await planSmsRecipients(db, {
      surveyId,
      isTest: false,
      contactTargetIds: [plain.id, absent.id, refused.id, closed.id, recovered.id],
      template: { title: '안내', body: '본문', buttonLabel: '설문하러 가기' },
      linkBaseUrl: LINK_BASE,
    });
    expect(plan.excluded).toMatchObject({ contact_refused: 1, negative_code: 1 });
    expect(plan.recipients.map((r) => r.contactTargetId).sort()).toEqual(
      [plain.id, absent.id, recovered.id].sort(),
    );
  });

  it('문자 기록과 메일 기록은 따로 읽힌다 — 문자를 보내도 메일 기록 · 메일 수신자 표에 아무것도 생기지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(171) });

    await sendSingleSms(sendInput(surveyId, templateId, target.id, '휴대폰'), USER_ID);
    await dispatchLast();

    expect(await listSmsHistoryForTarget(target.id, 'real')).toHaveLength(1);
    expect(await getMailRecipientsForTarget(target.id, 'real')).toEqual([]);
    expect(
      await db.select().from(mailRecipients).where(eq(mailRecipients.contactTargetId, target.id)),
    ).toEqual([]);
  });

  it('「다음 순위로 보내기」를 끄면 회차에 꺼짐으로 남는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(181) });

    const sent = await sendSingleSms(
      { ...sendInput(surveyId, templateId, target.id, '휴대폰'), fallbackEnabled: false },
      USER_ID,
    );
    expect((await loadCampaign(sent.campaignId)).fallbackEnabled).toBe(false);
  });
});
