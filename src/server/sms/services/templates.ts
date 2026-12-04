import 'server-only';

import { and, desc, eq, isNull } from 'drizzle-orm';
import { cache } from 'react';

import { db } from '@/db';
import { smsTemplates } from '@/db/schema/sms';
import { extractSmsTokenKeys } from '@/lib/sms/message';
import {
  type SmsTemplateDraft,
  type SmsTemplateIssue,
  normalizeSmsTemplateDraft,
  validateSmsTemplate,
} from '@/lib/sms/template-validation';

import type {
  CreateSmsTemplateInput,
  DeleteSmsTemplateInput,
  SavedSmsTemplateOutput,
  SmsTemplateInput,
  SmsTemplateRow,
  UpdateSmsTemplateInput,
} from '../domain/sms-template';
import { getSmsLinkPlaceholder } from './link-base';
import { InternalFailure } from '@/server/internal-failure';

/** 저장 검증 실패 — procedure 가 문제마다 한 문장으로 바꿔 BAD_REQUEST 로 낸다. */
export class SmsTemplateInvalidError extends Error {
  constructor(readonly issues: SmsTemplateIssue[]) {
    super(`문자 템플릿 저장 검증 실패: ${issues.map((i) => i.code).join(', ')}`);
    this.name = 'SmsTemplateInvalidError';
  }
}

/** 템플릿을 찾지 못했을 때 — procedure 가 NOT_FOUND 로 낸다. */
export class SmsTemplateNotFoundError extends Error {
  constructor() {
    super('템플릿을 찾을 수 없습니다');
    this.name = 'SmsTemplateNotFoundError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROW_COLUMNS = {
  id: smsTemplates.id,
  name: smsTemplates.name,
  title: smsTemplates.title,
  body: smsTemplates.body,
  buttonLabel: smsTemplates.buttonLabel,
  updatedAt: smsTemplates.updatedAt,
};

const liveTemplate = (surveyId: string, templateId: string) =>
  and(
    eq(smsTemplates.id, templateId),
    eq(smsTemplates.surveyId, surveyId),
    isNull(smsTemplates.deletedAt),
  );

/**
 * 한 설문의 문자 템플릿 목록(지운 것 제외, 최근 수정순).
 * React.cache — RSC 페이지가 같은 요청 안에서 여러 번 불러도 한 번만 읽는다.
 */
export const getSmsTemplatesBySurvey = cache(async (surveyId: string): Promise<SmsTemplateRow[]> => {
  if (!UUID_RE.test(surveyId)) return [];
  return await db
    .select(ROW_COLUMNS)
    .from(smsTemplates)
    .where(and(eq(smsTemplates.surveyId, surveyId), isNull(smsTemplates.deletedAt)))
    .orderBy(desc(smsTemplates.updatedAt));
});

/** 단건 조회. 다른 설문 소속 · 지운 템플릿 · 잘못된 id 는 null. */
export const getSmsTemplate = cache(
  async (surveyId: string, templateId: string): Promise<SmsTemplateRow | null> => {
    if (!UUID_RE.test(surveyId) || !UUID_RE.test(templateId)) return null;
    const rows = await db
      .select(ROW_COLUMNS)
      .from(smsTemplates)
      .where(liveTemplate(surveyId, templateId))
      .limit(1);
    return rows[0] ?? null;
  },
);

/** 입력을 저장 모양으로 정돈하고(`normalizeSmsTemplateDraft`) 검증한다. 실패는 SmsTemplateInvalidError. */
function prepareTemplate(input: SmsTemplateInput): SmsTemplateDraft & { variablesUsed: string[] } {
  const draft = normalizeSmsTemplateDraft(input);
  const issues = validateSmsTemplate(draft, getSmsLinkPlaceholder());
  if (issues.length > 0) throw new SmsTemplateInvalidError(issues);
  return { ...draft, variablesUsed: extractSmsTokenKeys([draft.title, draft.body]) };
}

/** 문자 템플릿 만들기. 검증 실패는 SmsTemplateInvalidError. */
export async function createSmsTemplate(
  params: CreateSmsTemplateInput,
): Promise<SavedSmsTemplateOutput> {
  const values = prepareTemplate(params.input);
  const inserted = await db
    .insert(smsTemplates)
    .values({ surveyId: params.surveyId, ...values })
    .returning({ id: smsTemplates.id });
  const row = inserted[0];
  if (!row) throw new InternalFailure('createSmsTemplate: 템플릿 생성 실패');
  return {
    id: row.id,
    name: values.name,
    title: values.title,
    body: values.body,
    buttonLabel: values.buttonLabel,
  };
}

/**
 * 문자 템플릿 고치기. 마지막 저장이 이긴다 — 행 하나를 통째로 덮는 쓰기라 잠금 · 낙관적 잠금을
 * 두지 않는다(메일 템플릿과 같다). 다른 설문 · 없는 · 지운 템플릿이면 SmsTemplateNotFoundError.
 */
export async function updateSmsTemplate(
  params: UpdateSmsTemplateInput,
): Promise<SavedSmsTemplateOutput> {
  const values = prepareTemplate(params.input);
  const updated = await db
    .update(smsTemplates)
    .set({ ...values, updatedAt: new Date() })
    .where(liveTemplate(params.surveyId, params.templateId))
    .returning({ id: smsTemplates.id });
  const row = updated[0];
  if (!row) throw new SmsTemplateNotFoundError();
  return {
    id: row.id,
    name: values.name,
    title: values.title,
    body: values.body,
    buttonLabel: values.buttonLabel,
  };
}

/**
 * 문자 템플릿 지우기 — 소프트 삭제. 문자 회차가 템플릿을 가리키게 되면(발송 이력) 행이 남아 있어야
 * 하므로 늘 행을 남긴다. 이미 지운 템플릿을 다시 지우면 SmsTemplateNotFoundError.
 */
export async function deleteSmsTemplate(params: DeleteSmsTemplateInput): Promise<void> {
  const deleted = await db
    .update(smsTemplates)
    .set({ deletedAt: new Date() })
    .where(liveTemplate(params.surveyId, params.templateId))
    .returning({ id: smsTemplates.id });
  if (deleted.length === 0) throw new SmsTemplateNotFoundError();
}
