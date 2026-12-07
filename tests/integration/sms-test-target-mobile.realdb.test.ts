/**
 * 테스트 대상자의 받는 휴대폰 번호 → 번호 판정 → 테스트 문자 회차 (real local DB).
 *
 * 테스트 대상자 만들기가 넣은 번호가 테스트 파티션의 휴대폰 열에 암호화돼 저장되고, 문자 번호 판정이
 * 그 번호를 고르며, 테스트 회차의 제목에 머리(`[TEST]`)가 붙지 않고 쓴 그대로 나가는 것을 실제 표에서
 * 고정한다(2026-12-07 사용자 결정).
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL(`pnpm db:isolated sms_19`). 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { and, asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 이 브라우저가 「테스트 데이터 보기」를 켰는가 — 테스트마다 바꾼다(server/data-scope).
const cookieState = vi.hoisted(() => ({ testView: true }));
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
import { smsCampaigns, smsRecipients, smsTemplates } from '@/db/schema/sms';
import { decryptPii, encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { generateTestContacts } from '@/server/contacts/services/test-contacts';
import { loadSendNumberMaterials, resolveSendNumbers } from '@/server/read-models/sms-send-number';
import type { SmsCampaignBatchEventData } from '@/server/sms/domain/sms-campaign';
import {
  addSmsBatchMessages,
  ensureSmsBatchGroup,
  prepareSmsBatchDispatch,
  sendSmsBatch,
} from '@/server/sms/services/campaign-dispatch';
import { reconcileSmsBatch } from '@/server/sms/services/campaign-reconcile';
import { SmsCampaignInputError, createSmsCampaign } from '@/server/sms/services/campaigns';
import {
  type SmsDispatchOps,
  type SmsDispatchStep,
  runSmsBatchDispatch,
} from '@/server/workflows/jobs/sms-campaign-dispatcher';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

import { createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';
const MOBILE = '010-0000-0001';
const MOBILE_DIGITS = '01000000001';

function fakeStep() {
  const step: SmsDispatchStep = {
    run: async (_id, callback) => callback(),
    sendEvent: async () => {},
  };
  return step;
}

run('테스트 대상자의 받는 휴대폰 번호 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  let sendSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    cookieState.testView = true;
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
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  async function newSurvey(contactColumns: ContactColumnScheme | null = null): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-테스트대상자-번호-설문', testModeEnabled: true, contactColumns })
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
        title: '{{test_company}} 설문 안내',
        body: '메가리서치입니다.',
        buttonLabel: '설문하러 가기',
      })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    return template.id;
  }

  async function testTargets(surveyId: string) {
    return db
      .select({ id: contactTargets.id, resid: contactTargets.resid, isTest: contactTargets.isTest })
      .from(contactTargets)
      .where(eq(contactTargets.surveyId, surveyId))
      .orderBy(asc(contactTargets.resid));
  }

  async function piiRows(contactTargetId: string) {
    return db
      .select()
      .from(contactPii)
      .where(eq(contactPii.contactTargetId, contactTargetId))
      .orderBy(asc(contactPii.columnKey));
  }

  async function resolveFor(surveyId: string, ids: string[]) {
    const materials = await loadSendNumberMaterials(db, surveyId, true);
    return resolveSendNumbers(db, ids, materials);
  }

  function createInput(surveyId: string, smsTemplateId: string, contactTargetIds: string[]) {
    return { surveyId, smsTemplateId, contactTargetIds, requestId: randomUUID() };
  }

  it('넣은 번호가 테스트 파티션의 휴대폰 열에 암호화돼 저장되고 번호 판정이 그 번호를 고른다', async () => {
    const surveyId = await newSurvey();

    await generateTestContacts(
      { surveyId, count: 2, recipientEmail: 'qa@example.com', recipientMobile: MOBILE },
      false,
    );

    const targets = await testTargets(surveyId);
    expect(targets).toHaveLength(2);
    expect(targets.every((target) => target.isTest)).toBe(true);

    for (const target of targets) {
      const mobileRows = (await piiRows(target.id)).filter((row) => row.fieldType === 'mobile');
      expect(mobileRows).toHaveLength(1);
      const row = mobileRows[0]!;
      expect(row.columnKey).toBe('test_mobile');
      // 평문이 아니라 암호문 · blind index · 가린 힌트로 남는다.
      expect(row.cipher).not.toContain(MOBILE);
      expect(row.cipher).not.toContain(MOBILE_DIGITS);
      expect(decryptPii(row.cipher)).toBe(MOBILE);
      expect(row.blindIndex).toBe(blindIndex('mobile', MOBILE));
      expect(row.maskHint).not.toContain('0001');
    }

    const resolutions = await resolveFor(
      surveyId,
      targets.map((target) => target.id),
    );
    for (const target of targets) {
      expect(resolutions.get(target.id)).toEqual({
        kind: 'send',
        columnKey: 'test_mobile',
        number: MOBILE_DIGITS,
      });
    }

    // 테스트 스킴에 「휴대폰」 열이 생겨 조사 대상 화면에서도 보인다.
    const [survey] = await db
      .select({ test: surveysTable.testContactColumns, real: surveysTable.contactColumns })
      .from(surveysTable)
      .where(eq(surveysTable.id, surveyId));
    expect(survey?.test?.columns.filter((column) => column.piiType === 'mobile')).toMatchObject([
      { key: 'test_mobile', source: 'pii.test_mobile' },
    ]);
    expect(survey?.real).toBeNull();
  });

  it('번호를 안 넣은 테스트 대상은 「번호 없음」이다 — 가짜 전화번호가 문자 후보가 되지 않는다', async () => {
    // 실제 명단에 휴대폰 열이 있어도 가짜 전화번호(000-0000-NNNN)를 그 열에 넣지 않는다.
    const surveyId = await newSurvey({
      version: 1,
      headerRow: 1,
      columns: [
        { key: '담당자', label: '담당자', source: 'pii.담당자', piiType: 'name', order: 1 },
        { key: '휴대폰', label: '휴대폰', source: 'pii.휴대폰', piiType: 'mobile', order: 2 },
      ],
    });
    const templateId = await newTemplate(surveyId);

    await generateTestContacts({ surveyId, count: 2, recipientEmail: 'qa@example.com' }, false);

    const targets = await testTargets(surveyId);
    expect(targets).toHaveLength(2);
    for (const target of targets) {
      const rows = await piiRows(target.id);
      expect(rows.filter((row) => row.fieldType === 'mobile')).toEqual([]);
      expect(rows.some((row) => decryptPii(row.cipher).startsWith('000-'))).toBe(false);
    }

    const ids = targets.map((target) => target.id);
    const resolutions = await resolveFor(surveyId, ids);
    expect(ids.map((id) => resolutions.get(id))).toEqual([{ kind: 'missing' }, { kind: 'missing' }]);

    // 전원이 번호 없음이면 회차가 만들어지지 않는다.
    await expect(createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID)).rejects.toThrow(
      SmsCampaignInputError,
    );

    // 한 명에게만 번호를 넣으면(조사 대상 상세에서 고친 것과 같은 모양) 나머지는 빠진 인원으로 센다.
    await db.insert(contactPii).values({
      contactTargetId: ids[0]!,
      fieldType: 'mobile',
      columnKey: '휴대폰',
      cipher: encryptPii(MOBILE),
      blindIndex: blindIndex('mobile', MOBILE),
      maskHint: maskHint('mobile', MOBILE),
    });
    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 1 });
  });

  it('테스트 회차의 제목은 쓴 그대로(머리 [TEST] 없이) 그 번호로 나간다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    await generateTestContacts(
      { surveyId, count: 2, recipientEmail: 'qa@example.com', recipientMobile: MOBILE },
      false,
    );
    const ids = (await testTargets(surveyId)).map((target) => target.id);

    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 2, excludedCount: 0, simulated: true });

    const [campaign] = await db
      .select()
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, created.campaignId));
    expect(campaign).toMatchObject({
      isTest: true,
      titleSnapshot: '{{test_company}} 설문 안내',
    });

    const recipients = await db
      .select({
        sentTitle: smsRecipients.sentTitle,
        sentBody: smsRecipients.sentBody,
        phoneCipher: smsRecipients.phoneCipher,
        phoneMask: smsRecipients.phoneMask,
        phoneColumnKey: smsRecipients.phoneColumnKey,
        resid: contactTargets.resid,
      })
      .from(smsRecipients)
      .innerJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.campaignId, created.campaignId))
      .orderBy(asc(contactTargets.resid));
    expect(recipients.map((recipient) => recipient.sentTitle)).toEqual([
      '테스트기업 01 설문 안내',
      '테스트기업 02 설문 안내',
    ]);
    for (const recipient of recipients) {
      expect(recipient.sentBody.startsWith('메가리서치입니다.')).toBe(true);
      expect(recipient.sentBody).not.toContain('[TEST]');
      expect(decryptPii(recipient.phoneCipher)).toBe(MOBILE_DIGITS);
      expect(recipient.phoneMask).toBe('010-****-0001');
      expect(recipient.phoneColumnKey).toBe('test_mobile');
    }

    // 발송기가 받는 제목도 같은 글자다.
    const gateway = createInMemorySmsGateway();
    const queued = (sendSpy.mock.calls[0]![0] as { data: SmsCampaignBatchEventData }).data;
    const ops: SmsDispatchOps = {
      prepare: prepareSmsBatchDispatch,
      ensureGroup: (id) => ensureSmsBatchGroup(id, { gateway }),
      addMessages: (id) => addSmsBatchMessages(id, { gateway }),
      send: (id) => sendSmsBatch(id, { gateway }),
      reconcile: (id) => reconcileSmsBatch(id, { gateway }),
    };
    await runSmsBatchDispatch(queued, fakeStep(), ops);
    const sent = gateway.messagesIn(gateway.groupIds()[0]!);
    expect(sent).toHaveLength(2);
    expect(sent.map((message) => message.subject).sort()).toEqual([
      '테스트기업 01 설문 안내',
      '테스트기업 02 설문 안내',
    ]);
    expect(sent.every((message) => message.to === MOBILE_DIGITS)).toBe(true);
  });

  it('실제 회차의 제목에는 [TEST] 가 붙지 않는다', async () => {
    cookieState.testView = false;
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-실제회차-제목-설문', testModeEnabled: false })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    const templateId = await newTemplate(survey.id);
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId: survey.id,
        resid: 1,
        isTest: false,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { test_company: '가나상사' },
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    await db.insert(contactPii).values({
      contactTargetId: target.id,
      fieldType: 'mobile',
      columnKey: '휴대폰',
      cipher: encryptPii(MOBILE),
      blindIndex: blindIndex('mobile', MOBILE),
      maskHint: maskHint('mobile', MOBILE),
    });

    const created = await createSmsCampaign(createInput(survey.id, templateId, [target.id]), USER_ID);

    const [campaign] = await db
      .select({ isTest: smsCampaigns.isTest, titleSnapshot: smsCampaigns.titleSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, created.campaignId));
    expect(campaign).toEqual({ isTest: false, titleSnapshot: '{{test_company}} 설문 안내' });
    const [recipient] = await db
      .select({ sentTitle: smsRecipients.sentTitle })
      .from(smsRecipients)
      .where(and(eq(smsRecipients.campaignId, created.campaignId)));
    expect(recipient?.sentTitle).toBe('가나상사 설문 안내');
  });
});
