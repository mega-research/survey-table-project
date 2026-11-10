import {
  type SendSingleSmsInput,
  type SendSingleSmsResult,
  type SingleSmsNumberOptionRow,
  type SingleSmsOptionsInput,
  type SingleSmsOptionsResult,
  type SmsHistoryRow,
  sendSingleSmsInputSchema,
  sendSingleSmsResultSchema,
  singleSmsOptionsInputSchema,
  singleSmsOptionsResultSchema,
} from '@/shared/contracts/sms-io';

// 입력 · 결과 모양은 계약(@/shared/contracts/sms-io) 소관 — 여기서 다시 내보낸다.
export {
  sendSingleSmsInputSchema,
  sendSingleSmsResultSchema,
  singleSmsOptionsInputSchema,
  singleSmsOptionsResultSchema,
};
export type {
  SendSingleSmsInput,
  SendSingleSmsResult,
  SingleSmsNumberOptionRow,
  SingleSmsOptionsInput,
  SingleSmsOptionsResult,
  SmsHistoryRow,
};
