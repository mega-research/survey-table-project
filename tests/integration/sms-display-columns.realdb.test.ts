/**
 * 문자 두 화면의 「발송 표 표시」 열 — 대상 표(listSmsCandidates)와 회차 상세 수신자 표
 * (listSmsCampaignRecipients)가 메일 표와 같은 재료를 싣는다 (real local DB).
 *
 * - 개인정보 열은 가린 값(contact_pii.mask_hint)만. 평문은 어느 행에도 없다.
 * - 컨택원은 대상이 지금 맡겨진 컨택원 이름(외부 주체 화면은 호출부가 끈다 — 끄면 읽지 않는다).
 * - 회차 상세의 응답 칸은 대상 표와 같은 응답 매칭(완료 · 진행 % · 미응답).
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL (`pnpm db:isolated sdb02`). 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined }),
}));
// 실DB 테스트에는 요청 세션이 없어 담당자(게스트 아님)로 고정한다.
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import {
  contactAssignments,
  contactPii,
  contactTargets,
  surveyResponses,
  surveys as surveysTable,
} from '@/db/schema';
import { smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { maskHint } from '@/lib/crypto/mask-hint';
import { inngest } from '@/lib/inngest/client';
import { createSmsCampaign } from '@/server/sms/services/campaigns';
import { listSmsCampaignRecipients, listSmsCandidates } from '@/server/sms/services/campaigns-read';

import { resolvedFilterForTest } from '../helpers/resolved-contact-filter';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000ab';

run('문자 표의 표시 열 · 컨택원 · 응답 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://survey.example.kr');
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

  async function newSurvey(): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title: '문자-표시열-테스트-설문' })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  async function newAssignment(surveyId: string, name: string): Promise<string> {
    const [row] = await db
      .insert(contactAssignments)
      .values({ surveyId, name })
      .returning({ id: contactAssignments.id });
    if (!row) throw new Error('컨택원 삽입 실패');
    return row.id;
  }

  /** 조사 대상 + 휴대폰 열 「휴대폰」 + 개인정보 열 「담당자」(이름). */
  async function newTarget(
    surveyId: string,
    resid: number,
    opts: { phone: string; person: string; assignmentId?: string },
  ): Promise<string> {
    const [target] = await db
      .insert(contactTargets)
      .values({
        surveyId,
        resid,
        inviteCode: `d${randomUUID().replace(/-/g, '').slice(0, 9)}`,
        attrs: { 기관명: `${resid}번기관` },
        assignmentId: opts.assignmentId ?? null,
      })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    await db.insert(contactPii).values([
      {
        contactTargetId: target.id,
        fieldType: 'mobile',
        columnKey: '휴대폰',
        cipher: encryptPii(opts.phone),
        blindIndex: blindIndex('mobile', opts.phone),
        maskHint: maskHint('mobile', opts.phone),
      },
      {
        contactTargetId: target.id,
        fieldType: 'name',
        columnKey: '담당자',
        cipher: encryptPii(opts.person),
        blindIndex: blindIndex('name', opts.person),
        maskHint: maskHint('name', opts.person),
      },
    ]);
    return target.id;
  }

  async function newResponse(
    surveyId: string,
    contactTargetId: string,
    values: { status: 'completed' | 'in_progress'; progressPct: number },
  ): Promise<void> {
    await db.insert(surveyResponses).values({
      surveyId,
      contactTargetId,
      questionResponses: {},
      status: values.status,
      isCompleted: values.status === 'completed',
      progressPct: values.progressPct,
    });
  }

  async function seed() {
    const surveyId = await newSurvey();
    const owner = await newAssignment(surveyId, '이수진');
    const done = await newTarget(surveyId, 1, {
      phone: '010-0071-2381',
      person: '김한수',
      assignmentId: owner,
    });
    const inProgress = await newTarget(surveyId, 2, { phone: '010-0071-7710', person: '박지영' });
    const untouched = await newTarget(surveyId, 3, { phone: '010-0071-5519', person: '오세진' });
    await newResponse(surveyId, done, { status: 'completed', progressPct: 100 });
    await newResponse(surveyId, inProgress, { status: 'in_progress', progressPct: 42 });
    return { surveyId, done, inProgress, untouched };
  }

  function expectNoPlainPii(rows: unknown) {
    const json = JSON.stringify(rows);
    for (const plain of ['김한수', '박지영', '오세진', '0071-2381', '01000712381', '0071-7710']) {
      expect(json).not.toContain(plain);
    }
  }

  it('대상 표는 고른 개인정보 열의 가린 값과 컨택원 이름을 싣고, 평문은 싣지 않는다', async () => {
    const { surveyId, done, inProgress, untouched } = await seed();

    const result = await listSmsCandidates({
      surveyId,
      scope: 'real',
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
      page: 1,
      pageSize: 20,
      piiMaskKeys: ['담당자'],
      includeAssignment: true,
    });

    expect(result.rows.map((r) => [r.id, r.piiMasks, r.assignmentName])).toEqual([
      [done, { 담당자: maskHint('name', '김한수') }, '이수진'],
      [inProgress, { 담당자: maskHint('name', '박지영') }, null],
      [untouched, { 담당자: maskHint('name', '오세진') }, null],
    ]);
    // 고르지 않은 개인정보 열(휴대폰)은 표시 열 값으로 싣지 않는다 — 받는 번호 칸은 따로다.
    expect(result.rows[0]!.piiMasks).not.toHaveProperty('휴대폰');
    expectNoPlainPii(result.rows);
  });

  it('대상 표 — 컨택원을 끄면(외부 주체 화면) 이름을 읽지 않고, 표시 열이 없으면 가린 값도 싣지 않는다', async () => {
    const { surveyId } = await seed();

    const result = await listSmsCandidates({
      surveyId,
      scope: 'real',
      filter: resolvedFilterForTest(),
      unrespondedOnly: false,
      page: 1,
      pageSize: 20,
      piiMaskKeys: [],
      includeAssignment: false,
    });

    expect(result.rows.map((r) => [r.piiMasks, r.assignmentName])).toEqual([
      [{}, null],
      [{}, null],
      [{}, null],
    ]);
  });

  it('회차 상세 수신자 표는 가린 값 · 컨택원 · 응답(완료 · 진행 % · 미응답)을 싣고, 평문은 싣지 않는다', async () => {
    const { surveyId, done, inProgress, untouched } = await seed();
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId, name: '안내', title: '설문 안내', body: '안녕하세요.', buttonLabel: '설문하기' })
      .returning({ id: smsTemplates.id });
    const created = await createSmsCampaign(
      {
        surveyId,
        smsTemplateId: template!.id,
        contactTargetIds: [done, inProgress, untouched],
        requestId: randomUUID(),
      },
      USER_ID,
    );

    const page = await listSmsCampaignRecipients({
      campaignId: created.campaignId,
      page: 1,
      pageSize: 25,
      piiMaskKeys: ['담당자'],
      includeAssignment: true,
    });

    expect(
      page.rows.map((r) => [
        r.contactTargetId,
        r.piiMasks,
        r.assignmentName,
        r.responseStatus,
        r.progressPct,
      ]),
    ).toEqual([
      [done, { 담당자: maskHint('name', '김한수') }, '이수진', 'completed', 100],
      [inProgress, { 담당자: maskHint('name', '박지영') }, null, 'in_progress', 42],
      [untouched, { 담당자: maskHint('name', '오세진') }, null, null, null],
    ]);
    expectNoPlainPii(page.rows);
  });

  it('회차 상세 — 조사 대상이 지워진 수신자는 표시 열 · 컨택원 · 응답이 비어 있다', async () => {
    const { surveyId, done } = await seed();
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId, name: '안내', title: '설문 안내', body: '안녕하세요.', buttonLabel: '설문하기' })
      .returning({ id: smsTemplates.id });
    const created = await createSmsCampaign(
      { surveyId, smsTemplateId: template!.id, contactTargetIds: [done], requestId: randomUUID() },
      USER_ID,
    );
    await db.delete(contactTargets).where(eq(contactTargets.id, done));

    const page = await listSmsCampaignRecipients({
      campaignId: created.campaignId,
      page: 1,
      pageSize: 25,
      piiMaskKeys: ['담당자'],
      includeAssignment: true,
    });

    expect(page.rows.map((r) => [r.contactTargetId, r.piiMasks, r.assignmentName, r.responseStatus])).toEqual(
      [[null, {}, null, null]],
    );
  });
});
