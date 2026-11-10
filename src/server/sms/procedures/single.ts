import { assertSurveyAccess, assertSurveyWriteAccess, scoped } from '@/server/orpc';

import {
  sendSingleSmsInputSchema,
  sendSingleSmsResultSchema,
  singleSmsOptionsInputSchema,
  singleSmsOptionsResultSchema,
} from '../domain/sms-single';
import * as svc from '../services/single-send';
import { mapServiceError } from './campaigns';
import { assertSmsNotGuest } from './guest-guard';

/**
 * 단건 문자 — 조사 대상 상세의 「문자 보내기」 창.
 * 오류는 단체 발송과 같은 길로 바꾼다(`mapServiceError`) — 발송이 막힌 이유 · 입력 문제 · 큐 실패가
 * 같은 코드 · 같은 문구로 나간다.
 */

/** 단건 창을 열 때 읽는 것 — 번호 선택지(열 이름 + 가린 번호) · 미리보기 재료 · 발송 모드. 읽기만 한다. */
const options = scoped
  .input(singleSmsOptionsInputSchema)
  .output(singleSmsOptionsResultSchema)
  .handler(async ({ context, input }) => {
    assertSurveyAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.getSingleSmsOptions(input);
    } catch (err) {
      mapServiceError(err);
    }
  });

/** 단건 문자 발송 — 수신자 한 명짜리 회차를 만든다. */
const send = scoped
  .input(sendSingleSmsInputSchema)
  .output(sendSingleSmsResultSchema)
  .handler(async ({ context, input }) => {
    assertSurveyWriteAccess(context.user.id, input.surveyId);
    assertSmsNotGuest(context.user.id);
    try {
      return await svc.sendSingleSms(input, context.user.id);
    } catch (err) {
      mapServiceError(err);
    }
  });

export const single = {
  options,
  send,
};
