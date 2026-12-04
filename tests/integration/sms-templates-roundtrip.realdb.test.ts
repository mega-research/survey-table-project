/**
 * sms.templates procedure 실 DB 왕복 — procedure → service → PostgreSQL.
 *
 * 0180 `sms_templates` 가 빈 DB 에서 재생된 뒤(`pnpm db:isolated sms-10`) 만들기 · 고치기 ·
 * 지우기와 저장 검증(한도 · 못 보내는 글자 · 링크 토큰)이 실제 표에서 도는지 고정한다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { createRouterClient } from '@orpc/server';

// 이 스위트는 저장 왕복(정규화 · 검증 · 소프트 삭제)을 본다 — 설문 관문(mail.send)은 procedure 단위 테스트가 본다.
vi.mock('@/server/rpc-survey-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rpc-survey-access')>()),
  assertSurveyCapabilityRpc: vi.fn(async () => undefined),
}));
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { surveys as surveysTable } from '@/db/schema';
import { smsTemplates as smsTemplatesTable } from '@/db/schema/sms';
import type { ORPCContext } from '@/server/context';
import { templates } from '@/server/sms/procedures/templates';
import { getSmsTemplate, getSmsTemplatesBySurvey } from '@/server/sms/services/templates';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

// 개인 링크 길이를 재는 데 쓰는 주소 — 실제 값은 필요 없다.
process.env['NEXT_PUBLIC_APP_URL'] ??= 'https://survey.example.kr';

function adminContext(): ORPCContext {
  return {
    db,
    user: {
      id: 'test-admin',
      email: 'test@local',
      name: '담당자',
      status: 'active',
      isSuperadmin: false,
      userType: 'internal',
    },
  };
}

function templateInput() {
  return {
    name: '  1차 안내  ',
    title: ' {{업체명 || DQ2}} 설문 안내 ',
    body: '{{담당자}}님, 안녕하세요.\r\n메가리서치입니다.\n\n',
    buttonLabel: '설문하러 가기',
  };
}

run('sms.templates procedure round-trip (real local DB)', () => {
  const client = createRouterClient({ templates }, { context: adminContext() });
  const createdSurveyIds: string[] = [];

  async function newSurvey(title: string): Promise<string> {
    const [survey] = await db
      .insert(surveysTable)
      .values({ title })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    return survey.id;
  }

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(smsTemplatesTable).where(eq(smsTemplatesTable.surveyId, id));
      await db.delete(surveysTable).where(eq(surveysTable.id, id));
    }
  });

  it('만들기 → 고치기 → 지우기: 정돈한 저장본과 쓰인 토큰 키가 남고, 지우면 목록에서 빠진다', async () => {
    const surveyId = await newSurvey('문자템플릿-왕복-테스트-설문');

    const created = await client.templates.create({ surveyId, input: templateInput() });
    expect(created).toEqual({
      id: expect.any(String),
      name: '1차 안내',
      title: '{{업체명 || DQ2}} 설문 안내',
      body: '{{담당자}}님, 안녕하세요.\n메가리서치입니다.',
      buttonLabel: '설문하러 가기',
    });

    const [afterCreate] = await db
      .select()
      .from(smsTemplatesTable)
      .where(eq(smsTemplatesTable.id, created.id));
    expect(afterCreate).toMatchObject({
      surveyId,
      name: '1차 안내',
      title: '{{업체명 || DQ2}} 설문 안내',
      body: '{{담당자}}님, 안녕하세요.\n메가리서치입니다.',
      buttonLabel: '설문하러 가기',
      variablesUsed: ['업체명', 'DQ2', '담당자'],
      deletedAt: null,
    });

    const updated = await client.templates.update({
      surveyId,
      templateId: created.id,
      input: { name: '2차 안내', title: '설문 안내', body: '본문만', buttonLabel: '참여하기' },
    });
    expect(updated).toMatchObject({ id: created.id, name: '2차 안내', buttonLabel: '참여하기' });

    const fetched = await getSmsTemplate(surveyId, created.id);
    expect(fetched).toMatchObject({ name: '2차 안내', title: '설문 안내', body: '본문만' });
    const [afterUpdate] = await db
      .select({ variablesUsed: smsTemplatesTable.variablesUsed })
      .from(smsTemplatesTable)
      .where(eq(smsTemplatesTable.id, created.id));
    expect(afterUpdate?.variablesUsed).toEqual([]);

    await expect(client.templates.remove({ surveyId, templateId: created.id })).resolves.toEqual({
      ok: true,
    });
    const [afterDelete] = await db
      .select({ deletedAt: smsTemplatesTable.deletedAt })
      .from(smsTemplatesTable)
      .where(eq(smsTemplatesTable.id, created.id));
    expect(afterDelete?.deletedAt).toBeInstanceOf(Date);
    expect(await getSmsTemplate(surveyId, created.id)).toBeNull();
    expect((await getSmsTemplatesBySurvey(surveyId)).map((t) => t.id)).not.toContain(created.id);

    // 지운 템플릿은 다시 고치거나 지울 수 없다
    await expect(
      client.templates.update({
        surveyId,
        templateId: created.id,
        input: { name: 'x', title: 'x', body: 'x', buttonLabel: 'x' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      client.templates.remove({ surveyId, templateId: created.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('한도 초과 · 이모지 · 링크 토큰은 저장되지 않는다', async () => {
    const surveyId = await newSurvey('문자템플릿-검증-테스트-설문');
    const base = { name: '안내', title: '안내', body: '본문', buttonLabel: '설문하러 가기' };

    await expect(
      client.templates.create({ surveyId, input: { ...base, title: `${'가'.repeat(20)}a` } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('40byte') });
    await expect(
      client.templates.create({ surveyId, input: { ...base, body: '가'.repeat(1000) } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('2,000byte') });
    await expect(
      client.templates.create({ surveyId, input: { ...base, body: '감사합니다 😀' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('😀') });
    await expect(
      client.templates.create({ surveyId, input: { ...base, body: '{{invite_link}}' } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('링크 토큰') });

    expect(await getSmsTemplatesBySurvey(surveyId)).toEqual([]);
  });

  it('다른 설문의 템플릿은 고치거나 지울 수 없다', async () => {
    const owner = await newSurvey('문자템플릿-소유-설문');
    const other = await newSurvey('문자템플릿-다른-설문');
    const created = await client.templates.create({
      surveyId: owner,
      input: { name: '안내', title: '안내', body: '본문', buttonLabel: '설문하러 가기' },
    });

    await expect(
      client.templates.update({
        surveyId: other,
        templateId: created.id,
        input: { name: '가로챔', title: '가로챔', body: '가로챔', buttonLabel: '가로챔' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      client.templates.remove({ surveyId: other, templateId: created.id }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(await getSmsTemplate(other, created.id)).toBeNull();
    expect(await getSmsTemplate(owner, created.id)).toMatchObject({ name: '안내', body: '본문' });
  });
});
