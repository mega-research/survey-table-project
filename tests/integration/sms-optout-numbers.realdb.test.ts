/**
 * 문자 수신거부 번호 — 전사 공통 목록이 모이고(엑셀 · 080 목록 · 발송 결과) 발송에서 빠진다 (real local DB).
 *
 * 0183(`sms_optout_numbers`)가 빈 DB 에서 재생된 뒤(`pnpm db:isolated sms_16`) 유일 제약 · 번호 판정 ·
 * 발송 직전 재확인 · 결과 전이가 실제 표에서 도는지 고정한다.
 *
 * 이 표는 설문에 묶이지 않는 전사 공통 표라 다른 실DB 스위트와 같은 DB 를 쓰면 서로 보인다 — 여기서
 * 쓰는 번호는 `010-0016-NNNN` 대역으로 따로 잡고, 테스트마다 넣은 번호를 지운다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { asc, eq, inArray } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookieState = vi.hoisted(() => ({ testView: false }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieState.testView && name.startsWith('ops-test-view-') ? { name, value: '1' } : undefined,
  }),
}));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));
// 080 수신거부 코드(1061 · 2061 · 3061)의 분류 — 분류표 전수는 결과 반영 조각의 몫이라, 이 스위트는
// 그 표가 채워지기 전에도 뒤에도 같은 뜻으로 돌게 세 코드만 여기서 못박는다.
vi.mock('@/lib/sms/result-classification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sms/result-classification')>();
  const OPTOUT_CODES = new Set(['1061', '2061', '3061']);
  return {
    ...actual,
    classifySmsStatusCode: (code: string) =>
      OPTOUT_CODES.has(code)
        ? ({ kind: 'failed', category: 'optout' } as const)
        : actual.classifySmsStatusCode(code),
  };
});

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable, teams } from '@/db/schema';
import {
  smsCampaigns,
  smsOptoutNumbers,
  smsRecipients,
  smsSendBatches,
  smsTeamSenderNumbers,
  smsTemplates,
} from '@/db/schema/sms';
import { decryptPii, encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { logger } from '@/lib/logger';
import { SMS_PHONE_REDACTED_MARKER } from '@/lib/sms/phone-redaction';
import {
  loadSendNumberMaterials,
  resolveSendNumbers,
} from '@/server/read-models/sms-send-number';
import {
  SMS_SKIP_REASON_OPTED_OUT,
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { SmsCampaignInputError, createSmsCampaign } from '@/server/sms/services/campaigns';
import { fakeSmsGateway } from '@/server/sms/services/gateway-fake';
import {
  SMS_OPTOUT_SEARCH_NOT_MOBILE,
  SmsOptoutImportError,
  addSmsOptoutNumbers,
  importSmsOptoutFile,
  listSmsOptoutNumbers,
  removeSmsOptoutNumber,
} from '@/server/sms/services/optout-numbers';
import { syncSmsOptoutNumbers } from '@/server/sms/services/optout-sync';
import { applySmsRecipientResult } from '@/server/sms/services/recipient-transition';
import { runSmsOptoutSync } from '@/server/workflows/jobs/sms-optout-sync';

import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';

import { IN_MEMORY_DEFAULT_SENDER, createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';

/** 이 스위트 전용 번호 — `010-0016-NNNN`. 끝 네 자리만 넘긴다. */
const num = (last4: number) => `010-0016-${String(last4).padStart(4, '0')}`;
const digits = (value: string) => value.replace(/[^0-9]/g, '');
const blindOf = (value: string) => blindIndex('mobile', digits(value));

async function xlsxFile(rows: (string | number)[][], name = '수신거부.xlsx'): Promise<File> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('목록');
  for (const row of rows) sheet.addRow(row);
  const buffer = await workbook.xlsx.writeBuffer();
  return new File([buffer], name);
}

run('문자 수신거부 번호 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    cookieState.testView = false;
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    // 전사 공통 표 — 이 스위트 대역의 번호를 전부 지운다(다음 테스트 · 다른 스위트에 새지 않게).
    const mine = Array.from({ length: 200 }, (_, i) => blindOf(num(i)));
    await db.delete(smsOptoutNumbers).where(inArray(smsOptoutNumbers.phoneBlindIndex, mine));
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(opts: { testMode?: boolean } = {}): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-수신거부-테스트-설문', testModeEnabled: opts.testMode ?? false })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  async function newTemplate(surveyId: string): Promise<string> {
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId, name: '1차 안내', title: '설문 안내', body: '메가리서치입니다.' })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    return template.id;
  }

  /** 조사 대상 한 명 + 휴대폰 열들. phones 는 { 열 키: 번호 } */
  async function newTarget(
    surveyId: string,
    resid: number,
    phones: Record<string, string>,
    opts: { isTest?: boolean; unsubscribedAt?: Date } = {},
  ): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        isTest: opts.isTest ?? false,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { 업체명: `${resid}번상사` },
        ...(opts.unsubscribedAt ? { unsubscribedAt: opts.unsubscribedAt } : {}),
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

  /** 목록에 번호를 바로 넣는다(엑셀 들여오기와 같은 길). */
  async function optOut(...numbers: string[]) {
    return addSmsOptoutNumbers(
      db,
      numbers.map((n) => ({ number: digits(n) })),
      { source: 'import', registeredBy: USER_ID },
    );
  }

  async function optoutRowsOf(...numbers: string[]) {
    return db
      .select()
      .from(smsOptoutNumbers)
      .where(inArray(smsOptoutNumbers.phoneBlindIndex, numbers.map(blindOf)))
      .orderBy(asc(smsOptoutNumbers.phoneMask));
  }

  function createInput(surveyId: string, smsTemplateId: string, contactTargetIds: string[]) {
    return { surveyId, smsTemplateId, contactTargetIds, requestId: randomUUID() };
  }

  async function loadCampaign(campaignId: string) {
    const [campaign] = await db.select().from(smsCampaigns).where(eq(smsCampaigns.id, campaignId));
    if (!campaign) throw new Error('회차 없음');
    return campaign;
  }

  async function loadBatchId(campaignId: string): Promise<string> {
    const [batch] = await db
      .select({ id: smsSendBatches.id })
      .from(smsSendBatches)
      .where(eq(smsSendBatches.campaignId, campaignId));
    if (!batch) throw new Error('묶음 없음');
    return batch.id;
  }

  async function loadRecipients(campaignId: string) {
    return db
      .select({ recipient: smsRecipients, resid: contactTargets.resid })
      .from(smsRecipients)
      .leftJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.campaignId, campaignId))
      .orderBy(asc(contactTargets.resid));
  }

  /** 회차를 만들고 메모리 게이트웨이로 발송까지 — 수신자는 「접수됨」에 선다. */
  async function sendCampaign(surveyId: string, targetIds: string[]) {
    const templateId = await newTemplate(surveyId);
    const created = await createSmsCampaign(createInput(surveyId, templateId, targetIds), USER_ID);
    const batchId = await loadBatchId(created.campaignId);
    const gateway = createInMemorySmsGateway();
    await prepareSmsBatchDispatch(batchId);
    await ensureSmsBatchGroup(batchId, { gateway });
    await addSmsBatchMessages(batchId, { gateway });
    await sendSmsBatch(batchId, { gateway });
    return { campaignId: created.campaignId, batchId, gateway };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 엑셀 들여오기
  // ───────────────────────────────────────────────────────────────────────────

  it('엑셀을 여러 번 올려도 같은 번호는 한 번만 들어가고 결과가 새로 · 이미 있음 · 번호 아님으로 갈린다', async () => {
    const rows = [
      ['순번', '수신거부번호', '등록일'],
      [1, num(1), '2026-01-02'],
      [2, num(2), '2026-01-03'],
      [3, digits(num(2)), '2026-01-04'], // 같은 번호의 다른 표기 — 파일 안에서 겹친다
      [4, '02-000-0000', '2026-01-05'], // 휴대폰 번호 아님
      [5, Number(digits(num(3))), '2026-01-06'], // 숫자 칸 — 앞의 0 이 떨어졌다
    ];

    const first = await importSmsOptoutFile(await xlsxFile(rows), USER_ID);
    expect(first).toEqual({ added: 3, existing: 1, invalid: 1 });

    const second = await importSmsOptoutFile(await xlsxFile(rows), USER_ID);
    expect(second).toEqual({ added: 0, existing: 4, invalid: 1 });

    // 한 번호 더 붙여 다시 올리면 그것만 새로 들어간다
    const third = await importSmsOptoutFile(await xlsxFile([...rows, [6, num(4), '']]), USER_ID);
    expect(third).toEqual({ added: 1, existing: 4, invalid: 1 });

    const stored = await optoutRowsOf(num(1), num(2), num(3), num(4));
    expect(stored).toHaveLength(4);
    expect(stored.map((r) => r.phoneMask)).toEqual([
      '010-****-0001',
      '010-****-0002',
      '010-****-0003',
      '010-****-0004',
    ]);
    for (const row of stored) {
      expect(row).toMatchObject({ source: 'import', registeredBy: USER_ID });
      expect(row.registeredAt).toBeInstanceOf(Date);
    }
  });

  it('목록 행에 번호 평문이 없다 — 암호문 · blind index · 가린 표시만', async () => {
    await importSmsOptoutFile(await xlsxFile([[num(11)]]), USER_ID);
    const [row] = await optoutRowsOf(num(11));
    expect(row).toBeDefined();
    const plain = digits(num(11));
    expect(JSON.stringify(row)).not.toContain(plain);
    expect(JSON.stringify(row)).not.toContain(num(11));
    expect(row!.phoneBlindIndex).toBe(blindOf(num(11)));
    expect(decryptPii(row!.phoneCipher)).toBe(plain);
    expect(row!.phoneMask).toBe('010-****-0011');
  });

  it('csv 도 들여온다', async () => {
    const csv = new File([`번호,메모\n${num(21)},거부\n${num(22)},\n`], '거부목록.csv');
    expect(await importSmsOptoutFile(csv, USER_ID)).toEqual({ added: 2, existing: 0, invalid: 0 });
  });

  it('읽을 수 없는 파일 · 받지 않는 형식 · 값이 없는 파일은 사람이 읽는 문구로 거부하고 아무것도 넣지 않는다', async () => {
    await expect(
      importSmsOptoutFile(new File(['이건 엑셀이 아니다'], '가짜.xlsx'), USER_ID),
    ).rejects.toBeInstanceOf(SmsOptoutImportError);
    await expect(
      importSmsOptoutFile(new File([num(31)], '옛엑셀.xls'), USER_ID),
    ).rejects.toThrow(/xlsx/);
    await expect(importSmsOptoutFile(await xlsxFile([['', '']]), USER_ID)).rejects.toThrow(
      /값을 찾지 못했습니다/,
    );
    expect(await optoutRowsOf(num(31))).toHaveLength(0);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 유일 제약 — 동시에 들어와도 한 행
  // ───────────────────────────────────────────────────────────────────────────

  it('같은 번호를 DB 가 둘 받지 않는다', async () => {
    const row = {
      phoneBlindIndex: blindOf(num(41)),
      phoneCipher: encryptPii(digits(num(41))),
      phoneMask: '010-****-0041',
      source: 'import' as const,
    };
    await db.insert(smsOptoutNumbers).values(row);
    await expect(db.insert(smsOptoutNumbers).values(row)).rejects.toThrow();
  });

  it('어휘 밖 출처는 CHECK 가 막는다', async () => {
    await expect(
      db.insert(smsOptoutNumbers).values({
        phoneBlindIndex: blindOf(num(42)),
        phoneCipher: encryptPii(digits(num(42))),
        phoneMask: '010-****-0042',
        source: 'manual' as never,
      }),
    ).rejects.toThrow();
  });

  it('같은 번호들을 동시에 · 서로 다른 순서로 들여와도 번호마다 한 행이다', async () => {
    const numbers = Array.from({ length: 30 }, (_, i) => num(50 + i));
    const forward = await xlsxFile(numbers.map((n) => [n]));
    const backward = await xlsxFile([...numbers].reverse().map((n) => [n]));

    const results = await Promise.all([
      importSmsOptoutFile(forward, USER_ID),
      importSmsOptoutFile(backward, USER_ID),
      importSmsOptoutFile(forward, USER_ID),
    ]);
    // 새로 들어간 수의 합은 번호 수와 같다 — 어느 요청이 이겼든 한 번호는 한 번만 「새로」다
    expect(results.reduce((sum, r) => sum + r.added, 0)).toBe(30);
    for (const result of results) expect(result.added + result.existing).toBe(30);
    expect(await optoutRowsOf(...numbers)).toHaveLength(30);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 번호 판정 — 단체 발송 · 사전 점검 · 대체 발송이 같이 쓰는 재료
  // ───────────────────────────────────────────────────────────────────────────

  it('수신거부 번호와 blind index 가 같은 칸은 번호 판정에서 빠지고 다음 순위 번호가 있으면 그 번호로 간다', async () => {
    const surveyId = await newSurvey();
    const hasNext = await newTarget(surveyId, 1, { 휴대폰1: num(81), 휴대폰2: num(82) });
    const onlyOptedOut = await newTarget(surveyId, 2, { 휴대폰1: num(83) });
    const untouched = await newTarget(surveyId, 3, { 휴대폰1: num(84) });
    // 표기가 달라도(하이픈 없이) 같은 번호다
    await optOut(digits(num(81)), num(83));

    const materials = await loadSendNumberMaterials(db, surveyId, false);
    const resolved = await resolveSendNumbers(db, [hasNext, onlyOptedOut, untouched], materials);
    expect(resolved.get(hasNext)).toEqual({
      kind: 'send',
      columnKey: '휴대폰2',
      number: digits(num(82)),
    });
    expect(resolved.get(onlyOptedOut)).toEqual({ kind: 'opted_out' });
    expect(resolved.get(untouched)).toEqual({
      kind: 'send',
      columnKey: '휴대폰1',
      number: digits(num(84)),
    });
  });

  it('단체 발송은 수신거부 번호를 빼고 만든다 — 다음 순위 번호가 있으면 그 번호로, 없으면 대상에서 빠진다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const hasNext = await newTarget(surveyId, 1, { 휴대폰1: num(85), 휴대폰2: num(86) });
    const onlyOptedOut = await newTarget(surveyId, 2, { 휴대폰1: num(87) });
    await optOut(num(85), num(87));

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [hasNext, onlyOptedOut]),
      USER_ID,
    );
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 1 });
    const rows = await loadRecipients(created.campaignId);
    expect(rows.map(({ recipient: r, resid }) => [resid, r.phoneColumnKey, r.phoneMask])).toEqual([
      [1, '휴대폰2', '010-****-0086'],
    ]);

    // 고른 대상이 전부 수신거부 번호뿐이면 회차를 만들지 않는다
    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [onlyOptedOut]), USER_ID),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);
  });

  it('수신거부 번호는 전사 공통이다 — 다른 설문 · 테스트 파티션의 발송에서도 빠진다', async () => {
    await optOut(num(88));
    const otherSurvey = await newSurvey({ testMode: true });
    const real = await newTarget(otherSurvey, 1, { 휴대폰: num(88) });
    const test = await newTarget(otherSurvey, 2, { 휴대폰: num(88) }, { isTest: true });

    const realResolved = await resolveSendNumbers(
      db,
      [real],
      await loadSendNumberMaterials(db, otherSurvey, false),
    );
    const testResolved = await resolveSendNumbers(
      db,
      [test],
      await loadSendNumberMaterials(db, otherSurvey, true),
    );
    expect(realResolved.get(real)).toEqual({ kind: 'opted_out' });
    expect(testResolved.get(test)).toEqual({ kind: 'opted_out' });
  });

  it('메일 수신거부는 문자 발송을 막지 않고 문자 수신거부는 조사 대상의 메일 수신거부를 건드리지 않는다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const mailUnsubscribed = await newTarget(
      surveyId,
      1,
      { 휴대폰: num(91) },
      { unsubscribedAt: new Date('2026-10-01T00:00:00Z') },
    );
    const smsOptedOut = await newTarget(surveyId, 2, { 휴대폰: num(92) });
    await optOut(num(92));

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [mailUnsubscribed, smsOptedOut]),
      USER_ID,
    );
    // 메일을 수신거부한 대상에게 문자는 간다. 문자 수신거부 번호만 빠진다.
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 1 });
    const rows = await loadRecipients(created.campaignId);
    expect(rows.map((r) => r.resid)).toEqual([1]);

    // 문자 수신거부가 조사 대상의 메일 수신거부 표식을 세우지 않는다
    const [target] = await db
      .select({ unsubscribedAt: contactTargets.unsubscribedAt })
      .from(contactTargets)
      .where(eq(contactTargets.id, smsOptedOut));
    expect(target?.unsubscribedAt).toBeNull();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 발송 직전 재확인
  // ───────────────────────────────────────────────────────────────────────────

  it('회차를 만든 뒤 수신거부 번호가 된 수신자는 발송 직전 재확인에서 건너뛴다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const targets = [
      await newTarget(surveyId, 1, { 휴대폰: num(101) }),
      await newTarget(surveyId, 2, { 휴대폰: num(102) }),
    ];
    const created = await createSmsCampaign(createInput(surveyId, templateId, targets), USER_ID);
    expect(created.recipientCount).toBe(2);
    const batchId = await loadBatchId(created.campaignId);

    // 회차를 만든 뒤, 발송 잡이 돌기 전에 2번의 번호가 목록에 들어왔다
    await optOut(num(102));

    const gateway = createInMemorySmsGateway();
    const prepared = await prepareSmsBatchDispatch(batchId);
    expect(prepared).toMatchObject({ pending: 1, skipped: 1 });
    // 다시 돌아도 한 번만 센다
    expect(await prepareSmsBatchDispatch(batchId)).toMatchObject({ pending: 1, skipped: 0 });

    const { groupId } = await ensureSmsBatchGroup(batchId, { gateway });
    await addSmsBatchMessages(batchId, { gateway });
    await sendSmsBatch(batchId, { gateway });

    // 게이트웨이에는 1번의 번호만 넘어갔다
    expect(gateway.messagesIn(groupId).map((m) => m.to)).toEqual([digits(num(101))]);
    const rows = await loadRecipients(created.campaignId);
    expect(rows.map(({ recipient: r, resid }) => [resid, r.status, r.errorReason])).toEqual([
      [1, 'sent', null],
      [2, 'skipped_unsubscribed', SMS_SKIP_REASON_OPTED_OUT],
    ]);
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      skippedUnsubscribedCount: 1,
      sentCount: 1,
      recipientCount: 2,
    });
  });

  it('수신자 전원이 수신거부 번호가 되면 아무것도 보내지 않고 회차가 완료된다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(103) });
    const created = await createSmsCampaign(createInput(surveyId, templateId, [target]), USER_ID);
    const batchId = await loadBatchId(created.campaignId);
    await optOut(num(103));

    expect(await prepareSmsBatchDispatch(batchId)).toMatchObject({ pending: 0, skipped: 1 });
    expect(await loadCampaign(created.campaignId)).toMatchObject({
      status: 'completed',
      skippedUnsubscribedCount: 1,
      sentCount: 0,
    });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 발송 결과의 080 수신거부
  // ───────────────────────────────────────────────────────────────────────────

  it('발송 결과가 080 수신거부면 그 번호가 즉시 목록에 들어가고 다음 발송부터 빠진다', async () => {
    const surveyId = await newSurvey();
    const targets = [
      await newTarget(surveyId, 1, { 휴대폰: num(111) }),
      await newTarget(surveyId, 2, { 휴대폰: num(112) }),
    ];
    const { campaignId } = await sendCampaign(surveyId, targets);
    const [first, second] = (await loadRecipients(campaignId)).map((r) => r.recipient);

    const optedOut = await applySmsRecipientResult({
      recipientId: first!.id,
      messageId: first!.solapiMessageId!,
      statusCode: '2061',
      channel: null,
    });
    expect(optedOut).toMatchObject({ changed: true, status: 'failed', failureCategory: 'optout' });
    // 받음은 목록에 넣지 않는다
    await applySmsRecipientResult({
      recipientId: second!.id,
      messageId: second!.solapiMessageId!,
      statusCode: '4000',
      channel: 'lms',
    });

    const stored = await optoutRowsOf(num(111), num(112));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      phoneBlindIndex: blindOf(num(111)),
      phoneMask: '010-****-0111',
      source: 'send_result',
      registeredBy: null,
    });
    expect(decryptPii(stored[0]!.phoneCipher)).toBe(digits(num(111)));

    // 같은 결과가 다시 와도 한 행이다
    await applySmsRecipientResult({
      recipientId: first!.id,
      messageId: first!.solapiMessageId!,
      statusCode: '2061',
      channel: null,
    });
    expect(await optoutRowsOf(num(111))).toHaveLength(1);

    // 다음 발송 — 그 번호는 대상이 아니다
    const resolved = await resolveSendNumbers(
      db,
      targets,
      await loadSendNumberMaterials(db, surveyId, false),
    );
    expect(resolved.get(targets[0]!)).toEqual({ kind: 'opted_out' });
    expect(resolved.get(targets[1]!)?.kind).toBe('send');
  });

  it('보관기한이 지나 번호가 파기된 수신자의 080 수신거부는 목록에 옮기지 않는다', async () => {
    const surveyId = await newSurvey();
    const targets = [
      await newTarget(surveyId, 1, { 휴대폰: num(115) }),
      await newTarget(surveyId, 2, { 휴대폰: num(116) }),
    ];
    const { campaignId } = await sendCampaign(surveyId, targets);
    const [swept, markerOnly] = (await loadRecipients(campaignId)).map((r) => r.recipient);
    // 파기 스윕이 지나간 행 — 암호문 · 가린 표시는 표식, blind index 는 NULL
    await db
      .update(smsRecipients)
      .set({
        phoneCipher: SMS_PHONE_REDACTED_MARKER,
        phoneMask: SMS_PHONE_REDACTED_MARKER,
        phoneBlindIndex: null,
      })
      .where(eq(smsRecipients.id, swept!.id));
    // 암호문만 표식인 행(해시가 남았어도) — 표식을 목록의 암호문 자리에 옮기지 않는다
    await db
      .update(smsRecipients)
      .set({ phoneCipher: SMS_PHONE_REDACTED_MARKER })
      .where(eq(smsRecipients.id, markerOnly!.id));

    for (const recipient of [swept!, markerOnly!]) {
      // 전이 자체는 된다 — 수신자는 수신거부 실패로 닫힌다
      expect(
        await applySmsRecipientResult({
          recipientId: recipient.id,
          messageId: recipient.solapiMessageId!,
          statusCode: '2061',
          channel: null,
        }),
      ).toMatchObject({ changed: true, failureCategory: 'optout' });
    }
    expect(await optoutRowsOf(num(115), num(116))).toHaveLength(0);
    const marked = await db
      .select({ id: smsOptoutNumbers.id })
      .from(smsOptoutNumbers)
      .where(eq(smsOptoutNumbers.phoneCipher, SMS_PHONE_REDACTED_MARKER));
    expect(marked).toHaveLength(0);
  });

  it('서로 다른 회차의 080 수신거부 결과가 동시에 같은 번호로 들어와도 한 행이다', async () => {
    const shared = num(121);
    const sent = await Promise.all(
      [1, 2, 3, 4].map(async () => {
        const surveyId = await newSurvey();
        const target = await newTarget(surveyId, 1, { 휴대폰: shared });
        const { campaignId } = await sendCampaign(surveyId, [target]);
        const [row] = await loadRecipients(campaignId);
        return { campaignId, recipient: row!.recipient };
      }),
    );

    const results = await Promise.all(
      sent.map(({ recipient }) =>
        applySmsRecipientResult({
          recipientId: recipient.id,
          messageId: recipient.solapiMessageId!,
          statusCode: '3061',
          channel: null,
        }),
      ),
    );
    // 전이는 넷 다 성공하고(수신자는 저마다 실패로 닫힌다) 목록에는 한 행만 남는다
    for (const result of results) {
      expect(result).toMatchObject({ changed: true, failureCategory: 'optout' });
    }
    expect(await optoutRowsOf(shared)).toHaveLength(1);
    for (const { campaignId } of sent) {
      expect(await loadCampaign(campaignId)).toMatchObject({ status: 'completed', failedCount: 1 });
    }
  });

  it('엑셀 들여오기와 발송 결과가 동시에 같은 번호를 넣어도 한 행이고 먼저 넣은 쪽의 출처가 남는다', async () => {
    const surveyId = await newSurvey();
    const target = await newTarget(surveyId, 1, { 휴대폰: num(131) });
    const { campaignId } = await sendCampaign(surveyId, [target]);
    const [row] = await loadRecipients(campaignId);

    await Promise.all([
      importSmsOptoutFile(await xlsxFile([[num(131)], [num(132)]]), USER_ID),
      applySmsRecipientResult({
        recipientId: row!.recipient.id,
        messageId: row!.recipient.solapiMessageId!,
        statusCode: '1061',
        channel: null,
      }),
    ]);
    const stored = await optoutRowsOf(num(131));
    expect(stored).toHaveLength(1);
    expect(['import', 'send_result']).toContain(stored[0]!.source);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 솔라피 080 목록 가져오기
  // ───────────────────────────────────────────────────────────────────────────

  it('솔라피 080 목록을 가져와 넣고 다시 돌려도 겹치지 않는다. 등록일은 솔라피의 것이다', async () => {
    const gateway = createInMemorySmsGateway();
    const registeredAt = new Date('2026-11-01T03:00:00Z');
    gateway.setOptoutEntries([
      { number: digits(num(141)), registeredAt },
      { number: num(142), registeredAt },
      { number: '0212345678', registeredAt }, // 휴대폰 번호가 아니다
    ]);

    expect(await syncSmsOptoutNumbers({ gateway })).toMatchObject({
      fetched: 3,
      added: 2,
      skipped: 1,
    });
    expect(await syncSmsOptoutNumbers({ gateway })).toMatchObject({ fetched: 3, added: 0 });

    const stored = await optoutRowsOf(num(141), num(142));
    expect(stored).toHaveLength(2);
    for (const row of stored) {
      expect(row).toMatchObject({ source: 'solapi_080', registeredBy: null });
      expect(row.registeredAt.toISOString()).toBe(registeredAt.toISOString());
    }
  });

  it('이미 다른 길로 들어온 번호는 080 목록이 출처 · 등록일을 덮지 않는다', async () => {
    await optOut(num(143));
    const [before] = await optoutRowsOf(num(143));
    const gateway = createInMemorySmsGateway();
    gateway.setOptoutEntries([
      { number: digits(num(143)), registeredAt: new Date('2020-01-01T00:00:00Z') },
    ]);
    expect(await syncSmsOptoutNumbers({ gateway })).toMatchObject({ fetched: 1, added: 0 });
    const [after] = await optoutRowsOf(num(143));
    expect(after).toMatchObject({ source: 'import', registeredBy: USER_ID });
    expect(after!.registeredAt.toISOString()).toBe(before!.registeredAt.toISOString());
  });

  it('080 목록은 발신번호마다 따로 — 솔라피에 등록된 번호(만료 포함)와 팀 발신번호 모두에서 가져온다', async () => {
    const EXPIRED_SENDER = '0200001401';
    const TEAM_ONLY_SENDER = '0200001402';
    const [team] = await db
      .insert(teams)
      .values({ name: `080-가져오기-팀-${randomUUID().slice(0, 8)}` })
      .returning({ id: teams.id });
    await db.insert(smsTeamSenderNumbers).values({ teamId: team!.id, senderNumber: TEAM_ONLY_SENDER });
    try {
      const gateway = createInMemorySmsGateway();
      gateway.setSenderNumbers([
        { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
        { number: EXPIRED_SENDER, status: 'inactive', expiresAt: new Date('2026-11-01T00:00:00Z') },
      ]);
      const registeredAt = new Date('2026-11-02T00:00:00Z');
      gateway.setOptoutEntries([{ number: digits(num(144)), registeredAt }], IN_MEMORY_DEFAULT_SENDER);
      gateway.setOptoutEntries([{ number: digits(num(145)), registeredAt }], EXPIRED_SENDER);
      gateway.setOptoutEntries([{ number: digits(num(146)), registeredAt }], TEAM_ONLY_SENDER);

      const result = await syncSmsOptoutNumbers({ gateway });
      expect(result).toMatchObject({ added: 3, failedSenderCount: 0 });
      expect(await optoutRowsOf(num(144), num(145), num(146))).toHaveLength(3);
      const asked = gateway.calls.flatMap((c) => (c.method === 'listOptoutNumbers' ? [c.senderNumber] : []));
      expect(asked).toEqual(expect.arrayContaining([IN_MEMORY_DEFAULT_SENDER, EXPIRED_SENDER, TEAM_ONLY_SENDER]));
    } finally {
      await db.delete(teams).where(eq(teams.id, team!.id));
    }
  });

  it('번호 하나의 080 목록을 읽지 못해도 다른 번호는 가져오고, 실패한 번호 수를 남긴다', async () => {
    const OTHER_SENDER = '0200001403';
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([
      { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
      { number: OTHER_SENDER, status: 'active', expiresAt: null },
    ]);
    gateway.setOptoutEntries([{ number: digits(num(147)), registeredAt: new Date() }], OTHER_SENDER);
    // 번호는 숫자 순으로 돈다 — 첫 번호(대표)의 조회가 실패한다.
    gateway.failNext('listOptoutNumbers', new SmsGatewayError('unavailable', '솔라피에 연결하지 못했습니다'));
    const result = await syncSmsOptoutNumbers({ gateway });
    expect(result).toMatchObject({ added: 1, failedSenderCount: 1 });
    expect(await optoutRowsOf(num(147))).toHaveLength(1);
  });

  it('솔라피 조회 오류가 아닌 실패(우리 쪽 — DB 쓰기 등)는 삼키지 않고 잡으로 올린다 — 잡이 다시 돈다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('listOptoutNumbers', new Error('db write failed'));
    await expect(syncSmsOptoutNumbers({ gateway })).rejects.toThrow('db write failed');
  });

  it('솔라피에 쓸 수 있는(ACTIVE) 발신번호가 하나도 없으면 「가져오기를 확인할 수 없음」을 결과에 남긴다 — 0건과 구별', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([{ number: IN_MEMORY_DEFAULT_SENDER, status: 'inactive', expiresAt: new Date('2026-11-01T00:00:00Z') }]);
    expect(await syncSmsOptoutNumbers({ gateway })).toMatchObject({ noActiveSender: true });

    const healthy = createInMemorySmsGateway();
    expect(await syncSmsOptoutNumbers({ gateway: healthy })).toMatchObject({ noActiveSender: false });
  });

  it('솔라피 발신번호 목록을 읽지 못하면 DB 의 대표 · 팀 번호만으로 가져온다', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('listSenderNumbers', new SmsGatewayError('unavailable', '솔라피에 연결하지 못했습니다'));
    gateway.setOptoutEntries([{ number: digits(num(148)), registeredAt: new Date() }], IN_MEMORY_DEFAULT_SENDER);
    expect(await syncSmsOptoutNumbers({ gateway })).toMatchObject({ added: 1, failedSenderCount: 0 });
  });

  it('연결 전에는 가짜 발송기의 빈 목록이라 잡이 아무것도 넣지 않는다', async () => {
    expect(await syncSmsOptoutNumbers({ gateway: fakeSmsGateway })).toMatchObject({
      fetched: 0,
      added: 0,
      skipped: 0,
      failedSenderCount: 0,
      gatewayKind: 'fake',
    });
    // 잡 본문 — 게이트웨이를 주지 않으면 연결 여부로 고른다(지금은 연결 전)
    const info = vi.fn();
    const result = await runSmsOptoutSync({ run: (_id, callback) => callback() }, { info });
    expect(result).toMatchObject({ fetched: 0, added: 0, gatewayKind: 'fake' });
    expect(info).toHaveBeenCalledTimes(1);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 목록 · 번호로 찾기 · 지우기
  // ───────────────────────────────────────────────────────────────────────────

  it('목록은 가린 번호 · 출처 · 등록일만 돌려주고 번호로 찾기는 입력을 해시로 바꿔 대조한다', async () => {
    await optOut(num(151), num(152));

    // 표기가 달라도 같은 번호를 찾는다
    for (const search of [num(151), digits(num(151)), ` ${num(151)} `, `+82 ${num(151).slice(1)}`]) {
      const found = await listSmsOptoutNumbers({ page: 1, search });
      expect(found.total).toBe(1);
      expect(found.searchProblem).toBeNull();
      expect(found.rows).toHaveLength(1);
      expect(Object.keys(found.rows[0]!).sort()).toEqual(['id', 'phoneMask', 'registeredAt', 'source']);
      expect(found.rows[0]).toMatchObject({ phoneMask: '010-****-0151', source: 'import' });
    }

    // 목록에 없는 번호 · 번호의 일부 · 번호가 아닌 입력
    expect(await listSmsOptoutNumbers({ page: 1, search: num(159) })).toMatchObject({
      rows: [],
      total: 0,
      searchProblem: null,
    });
    for (const search of ['0151', '010-0016', '홍길동']) {
      expect(await listSmsOptoutNumbers({ page: 1, search })).toEqual({
        rows: [],
        total: 0,
        page: 1,
        pageSize: 50,
        searchProblem: SMS_OPTOUT_SEARCH_NOT_MOBILE,
      });
    }

    // 찾는 값 없이 — 전체 목록(등록일 최신순). 돌려준 어느 행에도 번호 평문이 없다
    const all = await listSmsOptoutNumbers({ page: 1 });
    expect(all.total).toBeGreaterThanOrEqual(2);
    const text = JSON.stringify(all);
    for (const n of [num(151), num(152)]) {
      expect(text).not.toContain(n);
      expect(text).not.toContain(digits(n));
      expect(text).not.toContain(blindOf(n));
    }
  });

  it('목록에서 지우면 다음 발송부터 대상이 된다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const target = await newTarget(surveyId, 1, { 휴대폰: num(161) });
    await optOut(num(161));
    await expect(
      createSmsCampaign(createInput(surveyId, templateId, [target]), USER_ID),
    ).rejects.toBeInstanceOf(SmsCampaignInputError);

    const found = await listSmsOptoutNumbers({ page: 1, search: num(161) });
    expect(await removeSmsOptoutNumber(found.rows[0]!.id)).toBe(true);
    // 이미 지운 행 · 없는 행
    expect(await removeSmsOptoutNumber(found.rows[0]!.id)).toBe(false);
    expect(await removeSmsOptoutNumber(randomUUID())).toBe(false);

    const created = await createSmsCampaign(createInput(surveyId, templateId, [target]), USER_ID);
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 0 });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 로그
  // ───────────────────────────────────────────────────────────────────────────

  it('들여오기 · 가져오기 · 찾기 · 080 결과 전이의 로그에 번호가 실리지 않는다', async () => {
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

    await importSmsOptoutFile(await xlsxFile([[num(171)], ['02-000-0171']]), USER_ID);
    await listSmsOptoutNumbers({ page: 1, search: num(171) });
    const gateway = createInMemorySmsGateway();
    gateway.setOptoutEntries([{ number: digits(num(172)), registeredAt: new Date() }]);
    await runSmsOptoutSync(
      { run: (_id, callback) => callback() },
      { info: (fields: Record<string, unknown>, message: string) => capture(fields, message) },
      { gateway },
    );
    const surveyId = await newSurvey();
    const target = await newTarget(surveyId, 1, { 휴대폰: num(173) });
    const { campaignId } = await sendCampaign(surveyId, [target]);
    const [row] = await loadRecipients(campaignId);
    await applySmsRecipientResult({
      recipientId: row!.recipient.id,
      messageId: row!.recipient.solapiMessageId!,
      statusCode: '2061',
      channel: null,
    });
    expect(await optoutRowsOf(num(171), num(172), num(173))).toHaveLength(3);

    // 잡은 건수 한 줄을 남겼다
    expect(logged.length).toBeGreaterThan(0);
    const text = JSON.stringify(logged);
    for (const n of [num(171), num(172), num(173), '02-000-0171']) {
      expect(text).not.toContain(n);
      expect(text).not.toContain(digits(n));
      // 가린 표시에 남는 끝 네 자리 앞까지 — 번호 가운데 토막도 없다
      expect(text).not.toContain(digits(n).slice(3));
    }
  });
});
