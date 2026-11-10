import { ORPCError } from '@orpc/server';

import { assertSurveyAccess, assertSurveyWriteAccess, scoped } from '@/server/orpc';

import {
  createSmsCampaignInputSchema,
  createSmsCampaignResultSchema,
  fetchSmsCandidateIdsInputSchema,
  fetchSmsCandidateIdsResultSchema,
  preflightSmsCampaignInputSchema,
  preflightSmsCampaignResultSchema,
  resendSmsCampaignInputSchema,
} from '../domain/sms-campaign';
import * as svc from '../services/campaigns';
import { assertSmsNotGuest } from './guest-guard';

/**
 * service throw 를 사용자 문구가 실린 ORPCError 로 바꾼다.
 * - SmsSendBlockedError: 발송 가능 판정이 막음(연결 전 · 보관기한 · 야간 · 한도 · 잔액 — 이유마다 문구) → FORBIDDEN
 * - SmsCampaignInputError: 고쳐서 다시 할 수 있는 입력 문제 → BAD_REQUEST
 * - SmsCampaignQueueError: 저장은 됐으나 발송 큐에 올리지 못함 → SERVICE_UNAVAILABLE(같은 요청으로 다시)
 */
export function mapServiceError(err: unknown): never {
  if (err instanceof svc.SmsSendBlockedError) {
    throw new ORPCError('FORBIDDEN', { message: err.message, data: { reason: err.reason } });
  }
  if (err instanceof svc.SmsCampaignInputError) {
    throw new ORPCError('BAD_REQUEST', { message: err.message });
  }
  if (err instanceof svc.SmsCampaignQueueError) {
    throw new ORPCError('SERVICE_UNAVAILABLE', { message: err.message });
  }
  throw err;
}

const create = scoped
  .input(createSmsCampaignInputSchema)
  .output(createSmsCampaignResultSchema)
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.createSmsCampaign(input, context.user.id);
    } catch (err) {
      mapServiceError(err);
    }
  });

const fetchCandidateIds = scoped
  .input(fetchSmsCandidateIdsInputSchema)
  .output(fetchSmsCandidateIdsResultSchema)
  .handler(({ context, input }) => {
    assertSurveyAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    return svc.fetchSmsCandidateIds(input);
  });

/** 발송 확인 창의 사전 점검 — 읽기만 한다(보낼 인원 · 이유별 제외 건수). */
const preflight = scoped
  .input(preflightSmsCampaignInputSchema)
  .output(preflightSmsCampaignResultSchema)
  .handler(async ({ context, input }) => {
    assertSurveyAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.preflightSmsCampaign(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

/** 접수 실패한 회차의 「같은 대상으로 다시 보내기」 — 새 단체 회차를 만든다(쓰기). */
const resend = scoped
  .input(resendSmsCampaignInputSchema)
  .output(createSmsCampaignResultSchema)
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.resendSmsCampaign(input, context.user.id);
    } catch (err) {
      mapServiceError(err);
    }
  });

export const campaigns = {
  create,
  fetchCandidateIds,
  preflight,
  resend,
};
