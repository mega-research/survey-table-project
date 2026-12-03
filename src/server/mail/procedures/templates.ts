import * as z from 'zod';

import { ORPCError } from '@orpc/server';

import { scoped } from '@/server/orpc';
import { assertScopedSurveyCapabilityRpc } from '@/server/rpc-survey-access';

import {
  CheckReplyToInput,
  CheckReplyToOutput,
  CreateMailTemplateInput,
  CreateMailTemplateOutput,
  DeleteMailTemplateInput,
  UpdateMailTemplateInput,
  UpdateMailTemplateOutput,
} from '../domain/mail-template';
import { checkReplyToAccount } from '../services/reply-to';
import * as svc from '../services/templates';

/**
 * service throw 를 사용자 친화 ORPCError 로 변환.
 * - AttachmentPromoteError: 첨부 promote 부분 실패 → 재시도 안내 메시지(원본 의미론 보존).
 * - MailImagePromoteError: 본문 이미지 promote 부분 실패 → 재시도 안내 메시지.
 * - MailTemplateNotFoundError: 다른 설문/없는 템플릿 → NOT_FOUND.
 */
function mapServiceError(err: unknown): never {
  if (err instanceof svc.AttachmentPromoteError) {
    throw new ORPCError('BAD_REQUEST', {
      message: `첨부 파일을 저장하지 못했습니다 (${err.failedKeys.length}개). 잠시 후 다시 시도해 주세요.`,
    });
  }
  if (err instanceof svc.MailImagePromoteError) {
    throw new ORPCError('BAD_REQUEST', {
      message: `본문 이미지를 저장하지 못했습니다 (${err.failedKeys.length}개). 잠시 후 다시 시도해 주세요.`,
    });
  }
  if (err instanceof svc.MailTemplateNotFoundError) {
    throw new ORPCError('NOT_FOUND', { message: '템플릿을 찾을 수 없습니다' });
  }
  throw err;
}

const create = scoped
  .input(CreateMailTemplateInput)
  .output(CreateMailTemplateOutput)
  .handler(async ({ context, input }) => {
    // 템플릿 작성·수정·삭제는 발송 준비 행위라 mail.view 가 아니라 mail.send 를 따른다.
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    try {
      return await svc.createMailTemplate(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

const update = scoped
  .input(UpdateMailTemplateInput)
  .output(UpdateMailTemplateOutput)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    try {
      return await svc.updateMailTemplate(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

const remove = scoped
  .input(DeleteMailTemplateInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    try {
      await svc.deleteMailTemplate(input);
      return { ok: true as const };
    } catch (err) {
      mapServiceError(err);
    }
  });

/**
 * 「답장 받을 메일」 오타 알림 — 직원 계정 주소인지 답한다. 저장을 막지 않는다.
 * 템플릿 쓰기와 같은 문(mail.send)이다 — 그 칸을 쓰는 사람만 묻는다.
 */
const checkReplyTo = scoped
  .input(CheckReplyToInput)
  .output(CheckReplyToOutput)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    return checkReplyToAccount(input.address);
  });

export const templates = {
  create,
  update,
  remove,
  checkReplyTo,
};
