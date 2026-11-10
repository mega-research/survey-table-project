import * as z from 'zod';

import { ORPCError } from '@orpc/server';

import { smsTemplateIssueMessage } from '@/lib/sms/template-validation';
import { assertSurveyWriteAccess, scoped } from '@/server/orpc';

import {
  CreateSmsTemplateInput,
  DeleteSmsTemplateInput,
  SavedSmsTemplateOutput,
  UpdateSmsTemplateInput,
} from '../domain/sms-template';
import * as svc from '../services/templates';
import { assertSmsNotGuest } from './guest-guard';

/**
 * service throw 를 사용자 문구가 실린 ORPCError 로 바꾼다.
 * - SmsTemplateInvalidError: 저장 검증 실패 → 문제마다 한 문장.
 * - SmsTemplateNotFoundError: 다른 설문 · 없는 · 지운 템플릿 → NOT_FOUND.
 */
function mapServiceError(err: unknown): never {
  if (err instanceof svc.SmsTemplateInvalidError) {
    throw new ORPCError('BAD_REQUEST', {
      message: err.issues.map(smsTemplateIssueMessage).join(' '),
    });
  }
  if (err instanceof svc.SmsTemplateNotFoundError) {
    throw new ORPCError('NOT_FOUND', { message: '템플릿을 찾을 수 없습니다' });
  }
  throw err;
}

const create = scoped
  .input(CreateSmsTemplateInput)
  .output(SavedSmsTemplateOutput)
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.createSmsTemplate(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

const update = scoped
  .input(UpdateSmsTemplateInput)
  .output(SavedSmsTemplateOutput)
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.updateSmsTemplate(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

const remove = scoped
  .input(DeleteSmsTemplateInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      await svc.deleteSmsTemplate(input);
      return { ok: true as const };
    } catch (err) {
      mapServiceError(err);
    }
  });

export const templates = {
  create,
  update,
  remove,
};
