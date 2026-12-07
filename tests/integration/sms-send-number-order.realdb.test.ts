/**
 * 문자 발송 순서와 번호 판정 — 컬럼 설정의 순서 → 사전 점검 → 회차 만들기 (real local DB).
 *
 * 「이 대상에게 어느 번호로 보내는가」와 「누가 왜 빠지는가」를 사전 점검과 회차 만들기가 같은
 * 모듈로 정하는지 실제 표에서 고정한다. 마이그레이션은 없다(`smsOrder` 는 컬럼 설정 JSONB).
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL (`pnpm db:isolated sms_12`). 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { asc, eq } from 'drizzle-orm';
import ExcelJS from 'exceljs';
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
  surveys as surveysTable,
} from '@/db/schema';
import { smsCampaigns, smsRecipients, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import type { PiiFieldType } from '@/lib/crypto/pii-fields';
import { inngest } from '@/lib/inngest/client';
import { eucKrByteLength } from '@/lib/sms/euc-kr';
import { SMS_BODY_MAX_BYTES } from '@/lib/sms/message';
import { totalSmsExclusions } from '@/lib/sms/send-exclusion';
import { updateContactColumns } from '@/server/contacts/services/contact-columns';
import { ingestContactUpload } from '@/server/contacts/services/contact-uploads';
import {
  SmsCampaignInputError,
  createSmsCampaign,
  preflightSmsCampaign,
} from '@/server/sms/services/campaigns';
import { listSmsCandidateIds, listSmsCandidates } from '@/server/sms/services/campaigns-read';
import type {
  ContactColumnDef,
  ContactColumnScheme,
  ContactResultCode,
} from '@/shared/contracts/contacts';

import { resolvedFilterForTest } from '../helpers/resolved-contact-filter';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';

const NO_EXCLUSIONS = {
  contact_refused: 0,
  negative_code: 0,
  missing: 0,
  not_mobile: 0,
  opted_out: 0,
  dead: 0,
  too_long: 0,
};

/** 휴대폰 열 스킴 — [열 키, 문자 발송 순위?] */
function mobileScheme(columns: [key: string, smsOrder?: number][]): ContactColumnScheme {
  return {
    version: 1,
    headerRow: 1,
    columns: columns.map(
      ([key, smsOrder], i): ContactColumnDef => ({
        key,
        label: key,
        source: `pii.${key}`,
        order: i + 1,
        piiType: 'mobile',
        ...(smsOrder != null ? { smsOrder } : {}),
      }),
    ),
  };
}

run('문자 발송 순서와 번호 판정 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    cookieState.testView = false;
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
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
        title: '문자-발송순서-테스트-설문',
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
    text: { title?: string; body?: string } = {},
  ): Promise<string> {
    const [template] = await db
      .insert(smsTemplates)
      .values({
        surveyId,
        name: '1차 안내',
        title: text.title ?? '설문 안내',
        body: text.body ?? '메가리서치입니다.',
        buttonLabel: '설문하러 가기',
      })
      .returning({ id: smsTemplates.id });
    if (!template) throw new Error('template 삽입 실패');
    return template.id;
  }

  /** 조사 대상 한 명 + 개인정보 열들. phones 는 { 열 키: 번호 }, 기본은 휴대폰(mobile) 열이다. */
  async function newTarget(
    surveyId: string,
    resid: number,
    phones: Record<string, string>,
    opts: {
      isTest?: boolean;
      attrs?: Record<string, string>;
      /** 열 키 → 개인정보 종류(기본 mobile) */
      fieldTypes?: Record<string, PiiFieldType>;
    } = {},
  ): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        isTest: opts.isTest ?? false,
        inviteCode: `c${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: opts.attrs ?? { 업체명: `${resid}번상사` },
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    for (const [columnKey, phone] of Object.entries(phones)) {
      const fieldType = opts.fieldTypes?.[columnKey] ?? 'mobile';
      await db.insert(contactPii).values({
        contactTargetId: target.id,
        fieldType,
        columnKey,
        cipher: encryptPii(phone),
        blindIndex: blindIndex(fieldType, phone),
        maskHint: maskHint(fieldType, phone),
      });
    }
    return target.id;
  }

  async function addAttempt(contactTargetId: string, attemptNo: number, resultCode: string) {
    await db.insert(contactAttempts).values({ contactTargetId, attemptNo, resultCode });
  }

  /** 회차의 수신자 — [대상 id, 쓴 열, 가린 번호] 를 시스템ID 순으로 */
  async function recipientsOf(campaignId: string) {
    const rows = await db
      .select({
        contactTargetId: smsRecipients.contactTargetId,
        phoneColumnKey: smsRecipients.phoneColumnKey,
        phoneMask: smsRecipients.phoneMask,
        resid: contactTargets.resid,
      })
      .from(smsRecipients)
      .leftJoin(contactTargets, eq(smsRecipients.contactTargetId, contactTargets.id))
      .where(eq(smsRecipients.campaignId, campaignId))
      .orderBy(asc(contactTargets.resid));
    return rows.map((r) => [r.contactTargetId, r.phoneColumnKey, r.phoneMask]);
  }

  const createInput = (surveyId: string, smsTemplateId: string, contactTargetIds: string[]) => ({
    surveyId,
    smsTemplateId,
    contactTargetIds,
    requestId: randomUUID(),
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 문자 발송 순서
  // ───────────────────────────────────────────────────────────────────────────

  it('순위를 준 열만 후보이고 순위 오름차순으로 보낼 수 있는 첫 칸을 쓴다', async () => {
    // 열 키 오름차순이면 「가」가 먼저지만 순위는 「다」 → 「나」다. 「가」에는 순위가 없다.
    const surveyId = await newSurvey({
      columns: mobileScheme([['가 휴대폰'], ['나 휴대폰', 2], ['다 휴대폰', 1]]),
    });
    const templateId = await newTemplate(surveyId);
    const all = await newTarget(surveyId, 1, {
      '가 휴대폰': '010-0000-0011',
      '나 휴대폰': '010-0000-0022',
      '다 휴대폰': '010-0000-0033',
    });
    // 1순위 칸이 없으면 다음 순위로
    const secondOnly = await newTarget(surveyId, 2, {
      '가 휴대폰': '010-0000-0044',
      '나 휴대폰': '010-0000-0055',
    });
    // 1순위 칸이 휴대폰 번호 모양이 아니면 다음 순위로
    const firstBroken = await newTarget(surveyId, 3, {
      '나 휴대폰': '010-0000-0066',
      '다 휴대폰': '02-000-0001',
    });
    // 순위 밖 열에만 번호가 있으면 보내지 않는다
    const unrankedOnly = await newTarget(surveyId, 4, { '가 휴대폰': '010-0000-0077' });
    const ids = [all, secondOnly, firstBroken, unrankedOnly];

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: ids,
    });
    expect(preflight).toMatchObject({
      selectedCount: 4,
      sendCount: 3,
      excluded: { ...NO_EXCLUSIONS, missing: 1 },
    });

    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 3, excludedCount: 1 });
    expect(await recipientsOf(created.campaignId)).toEqual([
      [all, '다 휴대폰', '010-****-0033'],
      [secondOnly, '나 휴대폰', '010-****-0055'],
      [firstBroken, '나 휴대폰', '010-****-0066'],
    ]);
  });

  it('어느 열에도 순위가 없으면 열 키 오름차순 첫 열이다 — 컬럼 설정이 아예 없어도 같다', async () => {
    for (const columns of [mobileScheme([['나 휴대폰'], ['가 휴대폰']]), undefined]) {
      const surveyId = await newSurvey(columns ? { columns } : {});
      const templateId = await newTemplate(surveyId);
      const target = await newTarget(surveyId, 1, {
        '나 휴대폰': '010-0000-0022',
        '가 휴대폰': '010-0000-0011',
      });
      const created = await createSmsCampaign(createInput(surveyId, templateId, [target]), USER_ID);
      expect(await recipientsOf(created.campaignId)).toEqual([[target, '가 휴대폰', '010-****-0011']]);
    }
  });

  it('일반 전화 열은 번호 후보가 아니다 — 휴대폰 번호가 들어 있어도, 순위가 저장돼 있어도', async () => {
    // 저장 검증을 건너 JSONB 에 직접 들어간 순위(일반 전화 열)는 해석이 버린다.
    const scheme: ContactColumnScheme = {
      version: 1,
      headerRow: 1,
      columns: [
        { key: '대표 전화', label: '대표 전화', source: 'pii.대표 전화', order: 1, piiType: 'phone', smsOrder: 1 },
        { key: '휴대폰', label: '휴대폰', source: 'pii.휴대폰', order: 2, piiType: 'mobile' },
      ],
    };
    const surveyId = await newSurvey({ columns: scheme });
    const templateId = await newTemplate(surveyId);
    const both = await newTarget(
      surveyId,
      1,
      { '대표 전화': '010-0000-0011', 휴대폰: '010-0000-0022' },
      { fieldTypes: { '대표 전화': 'phone' } },
    );
    const phoneOnly = await newTarget(
      surveyId,
      2,
      { '대표 전화': '010-0000-0033' },
      { fieldTypes: { '대표 전화': 'phone' } },
    );

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: [both, phoneOnly],
    });
    expect(preflight.excluded).toEqual({ ...NO_EXCLUSIONS, missing: 1 });
    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [both, phoneOnly]),
      USER_ID,
    );
    expect(await recipientsOf(created.campaignId)).toEqual([[both, '휴대폰', '010-****-0022']]);
  });

  it('파티션마다 순서가 따로다 — 실 파티션과 테스트 파티션이 서로 다른 열로 보낸다', async () => {
    const surveyId = await newSurvey({
      testMode: true,
      columns: mobileScheme([['가 휴대폰', 1], ['나 휴대폰', 2]]),
      testColumns: mobileScheme([['가 휴대폰', 2], ['나 휴대폰', 1]]),
    });
    const templateId = await newTemplate(surveyId);
    const phones = { '가 휴대폰': '010-0000-0011', '나 휴대폰': '010-0000-0022' };
    const real = await newTarget(surveyId, 1, phones);
    const test = await newTarget(surveyId, 1, phones, { isTest: true });

    const realCampaign = await createSmsCampaign(createInput(surveyId, templateId, [real]), USER_ID);
    expect(await recipientsOf(realCampaign.campaignId)).toEqual([[real, '가 휴대폰', '010-****-0011']]);

    cookieState.testView = true;
    const testCampaign = await createSmsCampaign(createInput(surveyId, templateId, [test]), USER_ID);
    expect(await recipientsOf(testCampaign.campaignId)).toEqual([[test, '나 휴대폰', '010-****-0022']]);
  });

  it('컬럼 설정에서 순서를 바꾸면 그 파티션의 다음 발송부터 그 순서로 나가고 다른 파티션은 그대로다', async () => {
    const initial = mobileScheme([['가 휴대폰'], ['나 휴대폰']]);
    const surveyId = await newSurvey({ testMode: true, columns: initial, testColumns: initial });
    const templateId = await newTemplate(surveyId);
    const phones = { '가 휴대폰': '010-0000-0011', '나 휴대폰': '010-0000-0022' };
    const real = await newTarget(surveyId, 1, phones);
    const test = await newTarget(surveyId, 1, phones, { isTest: true });

    // 테스트 데이터 보기를 켠 화면에서 저장한다 — 테스트 파티션의 스킴만 바뀐다.
    cookieState.testView = true;
    await updateContactColumns({
      surveyId,
      scheme: mobileScheme([['가 휴대폰', 2], ['나 휴대폰', 1]]),
    });
    const testCampaign = await createSmsCampaign(createInput(surveyId, templateId, [test]), USER_ID);
    expect(await recipientsOf(testCampaign.campaignId)).toEqual([[test, '나 휴대폰', '010-****-0022']]);

    cookieState.testView = false;
    const realCampaign = await createSmsCampaign(createInput(surveyId, templateId, [real]), USER_ID);
    expect(await recipientsOf(realCampaign.campaignId)).toEqual([[real, '가 휴대폰', '010-****-0011']]);
  });

  it('명단을 교체 업로드해도 열 이름이 같은 휴대폰 열의 문자 발송 순서가 이어진다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const upload = async (rows: string[][]) => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('Sheet1');
      sheet.addRow(['업체명', '가 휴대폰', '나 휴대폰']);
      for (const row of rows) sheet.addRow(row);
      await ingestContactUpload({
        surveyId,
        file: new File([await workbook.xlsx.writeBuffer()], 'list.xlsx'),
        mapping: {
          systemFields: {},
          selectedAttrsKeys: ['업체명'],
          piiMapping: { '가 휴대폰': 'mobile', '나 휴대폰': 'mobile' },
          headerRow: 1,
          sheetName: 'Sheet1',
        },
      });
    };
    const readColumns = async () => {
      const [row] = await db
        .select({ columns: surveysTable.contactColumns })
        .from(surveysTable)
        .where(eq(surveysTable.id, surveyId));
      if (!row?.columns) throw new Error('컬럼 설정 없음');
      return row.columns;
    };

    await upload([['가나상사', '010-0000-0011', '010-0000-0022']]);
    const first = await readColumns();
    // 처음 업로드는 휴대폰 열에 표시 순서대로 순위를 미리 채운다(seedSmsOrder).
    expect(first.columns.map((c) => [c.key, c.smsOrder]).filter(([, rank]) => rank != null)).toEqual([
      ['가 휴대폰', 1],
      ['나 휴대폰', 2],
    ]);
    // 컬럼 설정에서 「나 휴대폰」을 1순위로 맞바꾼다 — 미리 채운 순서(가 → 나)와 반대다.
    await updateContactColumns({
      surveyId,
      scheme: {
        ...first,
        columns: first.columns.map((c) =>
          c.key === '나 휴대폰' ? { ...c, smsOrder: 1 } : c.key === '가 휴대폰' ? { ...c, smsOrder: 2 } : c,
        ),
      },
    });

    // 교체 업로드 — 조사 대상과 스킴이 다시 만들어진다. 이어받은 순위가 있으니 미리 채우기는 건너뛴다.
    await upload([['다라상사', '010-0000-0033', '010-0000-0044']]);
    const second = await readColumns();
    expect(second.columns.map((c) => [c.key, c.smsOrder]).filter(([, rank]) => rank != null)).toEqual([
      ['가 휴대폰', 2],
      ['나 휴대폰', 1],
    ]);

    const [target] = await db
      .select({ id: contactTargets.id })
      .from(contactTargets)
      .where(eq(contactTargets.surveyId, surveyId));
    const created = await createSmsCampaign(createInput(surveyId, templateId, [target!.id]), USER_ID);
    expect(await recipientsOf(created.campaignId)).toEqual([
      [target!.id, '나 휴대폰', '010-****-0044'],
    ]);
  });

  it('일반 전화 열에 문자 발송 순서를 주는 저장은 거부되고 스킴이 바뀌지 않는다', async () => {
    const initial = mobileScheme([['휴대폰']]);
    const surveyId = await newSurvey({ columns: initial });
    await expect(
      updateContactColumns({
        surveyId,
        scheme: {
          version: 1,
          headerRow: 1,
          columns: [
            { key: '대표 전화', label: '대표 전화', source: 'pii.대표 전화', order: 1, piiType: 'phone', smsOrder: 1 },
          ],
        },
      }),
    ).rejects.toThrow('문자 발송 순서는 휴대폰으로 암호화된 열에만 지정할 수 있습니다.');
    const [row] = await db
      .select({ columns: surveysTable.contactColumns })
      .from(surveysTable)
      .where(eq(surveysTable.id, surveyId));
    expect(row?.columns).toEqual(initial);
  });

  it('마법사 대상 표의 휴대폰 칸은 문자 발송 순서상 첫 열의 가린 값이다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([['가 휴대폰', 2], ['나 휴대폰', 1]]),
    });
    const both = await newTarget(surveyId, 1, {
      '가 휴대폰': '011-000-0011',
      '나 휴대폰': '010-0000-0022',
    });
    const secondOnly = await newTarget(surveyId, 2, { '가 휴대폰': '011-000-0033' });
    const unrankedOnly = await newTarget(surveyId, 3, { '다 휴대폰': '010-0000-0044' });

    const list = await listSmsCandidates({
      surveyId,
      scope: 'real',
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
      page: 1,
      pageSize: 20,
    });
    expect(list.rows.map((r) => [r.id, r.phoneMasked])).toEqual([
      [both, maskHint('mobile', '010-0000-0022')],
      [secondOnly, maskHint('mobile', '011-000-0033')],
      [unrankedOnly, ''],
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 제외 — 휴대폰 번호 아님 · 길이 초과 · 컨택 결과
  // ───────────────────────────────────────────────────────────────────────────

  it('휴대폰 번호 모양이 아닌 값은 「휴대폰 번호 아님」으로 빠지고 사전 점검이 건수를 센다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const ok = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const landline = await newTarget(surveyId, 2, { 휴대폰: '02-000-0001' });
    const short = await newTarget(surveyId, 3, { 휴대폰: '010-0000-00' });
    const none = await newTarget(surveyId, 4, {});
    const ids = [ok, landline, short, none];

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: ids,
    });
    expect(preflight).toMatchObject({
      selectedCount: 4,
      sendCount: 1,
      excluded: { ...NO_EXCLUSIONS, not_mobile: 2, missing: 1 },
    });
    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 3 });
    expect(await recipientsOf(created.campaignId)).toEqual([[ok, '휴대폰', '010-****-0001']]);
  });

  it('치환 뒤 최종 본문이 2,000byte 를 넘는 대상은 「길이 초과」로 빠진다 — 딱 2,000byte 는 나간다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId, { body: '{{소개}}' });
    // 링크 줄 · 수신거부 문구가 차지하는 바이트를 재서 본문에 쓸 수 있는 몫을 구한다.
    const probe = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }, { attrs: { 소개: 'a' } });
    const probeCampaign = await createSmsCampaign(createInput(surveyId, templateId, [probe]), USER_ID);
    const [probeRow] = await db
      .select({ sentBody: smsRecipients.sentBody })
      .from(smsRecipients)
      .where(eq(smsRecipients.campaignId, probeCampaign.campaignId));
    const overhead = eucKrByteLength(probeRow!.sentBody) - 1;
    const room = SMS_BODY_MAX_BYTES - overhead;

    const exact = await newTarget(surveyId, 2, { 휴대폰: '010-0000-0002' }, { attrs: { 소개: 'a'.repeat(room) } });
    const over = await newTarget(surveyId, 3, { 휴대폰: '010-0000-0003' }, { attrs: { 소개: 'a'.repeat(room + 1) } });
    // 한글은 2byte — 글자 수로는 절반이어도 넘는다
    const korean = await newTarget(
      surveyId,
      4,
      { 휴대폰: '010-0000-0004' },
      { attrs: { 소개: '가'.repeat(Math.floor(room / 2) + 1) } },
    );
    const ids = [exact, over, korean];

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: ids,
    });
    expect(preflight).toMatchObject({
      selectedCount: 3,
      sendCount: 1,
      excluded: { ...NO_EXCLUSIONS, too_long: 2 },
    });

    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 1, excludedCount: 2 });
    const rows = await db
      .select({ contactTargetId: smsRecipients.contactTargetId, sentBody: smsRecipients.sentBody })
      .from(smsRecipients)
      .where(eq(smsRecipients.campaignId, created.campaignId));
    expect(rows.map((r) => r.contactTargetId)).toEqual([exact]);
    expect(eucKrByteLength(rows[0]!.sentBody)).toBe(SMS_BODY_MAX_BYTES);
  });

  it('치환 뒤 제목이 40byte 를 넘는 대상도 「길이 초과」로 빠진다', async () => {
    const surveyId = await newSurvey();
    const templateId = await newTemplate(surveyId, { title: '{{업체명}} 설문 안내' });
    const short = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' }, { attrs: { 업체명: '가나상사' } });
    const long = await newTarget(
      surveyId,
      2,
      { 휴대폰: '010-0000-0002' },
      { attrs: { 업체명: '주식회사 가나다라마바사아자차카타파하 한국지사' } },
    );

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: [short, long],
    });
    expect(preflight.excluded).toEqual({ ...NO_EXCLUSIONS, too_long: 1 });
    const created = await createSmsCampaign(createInput(surveyId, templateId, [short, long]), USER_ID);
    expect((await recipientsOf(created.campaignId)).map((r) => r[0])).toEqual([short]);
  });

  it('테스트 회차도 제목을 쓴 그대로 잰다 — 실 파티션에서 나가는 40byte 제목이 테스트 파티션에서도 나간다(머리 [TEST] 없음)', async () => {
    const surveyId = await newSurvey({ testMode: true });
    // 한글 20자 = 40byte — 제목 한도 그대로다. 테스트 회차에도 머리가 붙지 않는다.
    const title = '가'.repeat(20);
    const templateId = await newTemplate(surveyId, { title });
    const real = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const test = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0002' }, { isTest: true });

    const realPreflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: [real],
    });
    expect(realPreflight).toMatchObject({ sendCount: 1, excluded: NO_EXCLUSIONS });

    cookieState.testView = true;
    const testPreflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: [test],
    });
    expect(testPreflight).toMatchObject({ sendCount: 1, excluded: NO_EXCLUSIONS });
    // 회차 만들기도 같은 판정이다 — 제목 스냅샷 · 보낸 제목 모두 쓴 그대로다
    const created = await createSmsCampaign(createInput(surveyId, templateId, [test]), USER_ID);
    const [campaign] = await db
      .select({ isTest: smsCampaigns.isTest, titleSnapshot: smsCampaigns.titleSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, created.campaignId));
    expect(campaign).toEqual({ isTest: true, titleSnapshot: title });
    const [row] = await db
      .select({ sentTitle: smsRecipients.sentTitle })
      .from(smsRecipients)
      .where(eq(smsRecipients.campaignId, created.campaignId));
    expect(row?.sentTitle).toBe(title);
  });

  it('컨택 결과코드가 「수신거부」인 대상은 문자 대상에서 빠진다 — 목록 · 전체 선택 · 사전 점검 · 발송 모두', async () => {
    const surveyId = await newSurvey({
      resultCodes: [
        { code: '3.비수신', label: '3.비수신', order: 1, tone: 'slate' },
        { code: '9.휴/폐업', label: '9.휴/폐업', order: 2, tone: 'slate', status: 'negative' },
        { code: '수신거부', label: '수신거부', order: 3, tone: 'rose', status: 'neutral' },
      ],
    });
    const templateId = await newTemplate(surveyId);
    const plain = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    // 최근 결과가 수신거부
    const refused = await newTarget(surveyId, 2, { 휴대폰: '010-0000-0002' });
    await addAttempt(refused, 1, '3.비수신');
    await addAttempt(refused, 2, '수신거부');
    // 수신거부였다가 최근 결과가 다른 코드 — 다시 대상이다(메일과 같은 「최근 결과」 축)
    const lifted = await newTarget(surveyId, 3, { 휴대폰: '010-0000-0003' });
    await addAttempt(lifted, 1, '수신거부');
    await addAttempt(lifted, 2, '3.비수신');
    // 부정적 컨택 결과는 한 번이라도 받았으면 빠진다
    const closed = await newTarget(surveyId, 4, { 휴대폰: '010-0000-0004' });
    await addAttempt(closed, 1, '9.휴/폐업');
    await addAttempt(closed, 2, '3.비수신');
    // 메일 수신거부는 문자 대상을 빼지 않는다 — 채널마다 따로다
    const mailUnsubscribed = await newTarget(surveyId, 5, { 휴대폰: '010-0000-0005' });
    await db
      .update(contactTargets)
      .set({ unsubscribedAt: new Date() })
      .where(eq(contactTargets.id, mailUnsubscribed));

    const listArgs = {
      surveyId,
      scope: 'real' as const,
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
    };
    const list = await listSmsCandidates({ ...listArgs, page: 1, pageSize: 20 });
    expect(list.rows.map((r) => r.id)).toEqual([plain, lifted, mailUnsubscribed]);
    expect(list.total).toBe(3);
    expect(list.excludedByContactResult).toBe(2);
    expect(await listSmsCandidateIds({ ...listArgs, limit: 100 })).toEqual([
      plain,
      lifted,
      mailUnsubscribed,
    ]);

    // 목록을 거치지 않고 id 를 직접 넘겨도 판정이 뺀다
    const ids = [plain, refused, lifted, closed, mailUnsubscribed];
    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds: ids,
    });
    expect(preflight).toMatchObject({
      selectedCount: 5,
      sendCount: 3,
      excluded: { ...NO_EXCLUSIONS, contact_refused: 1, negative_code: 1 },
    });
    const created = await createSmsCampaign(createInput(surveyId, templateId, ids), USER_ID);
    expect(created).toMatchObject({ recipientCount: 3, excludedCount: 2 });
    expect((await recipientsOf(created.campaignId)).map((r) => r[0])).toEqual([
      plain,
      lifted,
      mailUnsubscribed,
    ]);
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 사전 점검 = 회차 만들기
  // ───────────────────────────────────────────────────────────────────────────

  it('같은 입력이면 사전 점검의 건수와 실제로 만들어진 수신자가 같다', async () => {
    const surveyId = await newSurvey({
      columns: mobileScheme([['가 휴대폰', 2], ['나 휴대폰', 1]]),
    });
    const templateId = await newTemplate(surveyId, { body: '{{소개}}' });
    const attrs = { 소개: '안녕하세요.' };
    const ids = [
      await newTarget(surveyId, 1, { '나 휴대폰': '010-0000-0001' }, { attrs }),
      await newTarget(surveyId, 2, { '가 휴대폰': '010-0000-0002' }, { attrs }),
      await newTarget(surveyId, 3, { '가 휴대폰': '02-000-0003', '나 휴대폰': '' }, { attrs }),
      await newTarget(surveyId, 4, {}, { attrs }),
      await newTarget(surveyId, 5, { '다 휴대폰': '010-0000-0005' }, { attrs }),
      await newTarget(surveyId, 6, { '나 휴대폰': '010-0000-0006' }, { attrs: { 소개: '가'.repeat(1001) } }),
      await newTarget(surveyId, 7, { '나 휴대폰': '010-0000-0007' }, { attrs }),
    ];
    await addAttempt(ids[6]!, 1, '수신거부');

    const preflight = await preflightSmsCampaign({
      surveyId,
      smsTemplateId: templateId,
      // 같은 id 가 두 번 와도 한 명으로 센다
      contactTargetIds: [...ids, ids[0]!],
    });
    expect(preflight).toMatchObject({
      selectedCount: 7,
      sendCount: 2,
      excluded: {
        ...NO_EXCLUSIONS,
        not_mobile: 1,
        missing: 2,
        too_long: 1,
        contact_refused: 1,
      },
    });
    // 사전 점검은 아무것도 쓰지 않는다
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, surveyId))).toEqual([]);

    const created = await createSmsCampaign(
      createInput(surveyId, templateId, [...ids, ids[0]!]),
      USER_ID,
    );
    expect(created.recipientCount).toBe(preflight.sendCount);
    expect(created.excludedCount).toBe(totalSmsExclusions(preflight.excluded));
    expect(await recipientsOf(created.campaignId)).toEqual([
      [ids[0], '나 휴대폰', '010-****-0001'],
      [ids[1], '가 휴대폰', '010-****-0002'],
    ]);
  });

  it('사전 점검도 콘솔이 보는 파티션의 대상만 받는다 — 다른 파티션 · 다른 설문의 대상이 섞이면 거부한다', async () => {
    const surveyId = await newSurvey({ testMode: true });
    const otherSurveyId = await newSurvey();
    const templateId = await newTemplate(surveyId);
    const real = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });
    const test = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0002' }, { isTest: true });
    const foreign = await newTarget(otherSurveyId, 1, { 휴대폰: '010-0000-0003' });
    const input = (contactTargetIds: string[]) => ({
      surveyId,
      smsTemplateId: templateId,
      contactTargetIds,
    });

    await expect(preflightSmsCampaign(input([real, test]))).rejects.toBeInstanceOf(SmsCampaignInputError);
    await expect(preflightSmsCampaign(input([real, foreign]))).rejects.toBeInstanceOf(SmsCampaignInputError);
    expect((await preflightSmsCampaign(input([real]))).sendCount).toBe(1);

    cookieState.testView = true;
    expect((await preflightSmsCampaign(input([test]))).sendCount).toBe(1);
    await expect(preflightSmsCampaign(input([real]))).rejects.toBeInstanceOf(SmsCampaignInputError);
  });

  it('사전 점검은 다른 설문의 템플릿 · 지운 템플릿을 받지 않는다', async () => {
    const surveyId = await newSurvey();
    const otherSurveyId = await newSurvey();
    const foreignTemplate = await newTemplate(otherSurveyId);
    const deletedTemplate = await newTemplate(surveyId);
    await db
      .update(smsTemplates)
      .set({ deletedAt: new Date() })
      .where(eq(smsTemplates.id, deletedTemplate));
    const target = await newTarget(surveyId, 1, { 휴대폰: '010-0000-0001' });

    for (const smsTemplateId of [foreignTemplate, deletedTemplate]) {
      await expect(
        preflightSmsCampaign({ surveyId, smsTemplateId, contactTargetIds: [target] }),
      ).rejects.toThrow('선택한 문자 템플릿을 찾을 수 없습니다.');
    }
  });
});
