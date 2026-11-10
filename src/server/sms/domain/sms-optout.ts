import * as z from 'zod';

import {
  type ListSmsOptoutInput,
  type RemoveSmsOptoutInput,
  type RemoveSmsOptoutResult,
  type SmsOptoutImportResult,
  type SmsOptoutList,
  type SmsOptoutRow,
  listSmsOptoutInputSchema,
  removeSmsOptoutInputSchema,
  removeSmsOptoutResultSchema,
  smsOptoutImportResultSchema,
  smsOptoutListSchema,
} from '@/shared/contracts/sms-io';

// 목록 · 결과 모양은 계약(@/shared/contracts/sms-io) 소관 — 여기서 다시 내보낸다.
export {
  listSmsOptoutInputSchema,
  removeSmsOptoutInputSchema,
  removeSmsOptoutResultSchema,
  smsOptoutImportResultSchema,
  smsOptoutListSchema,
};
export type {
  ListSmsOptoutInput,
  RemoveSmsOptoutInput,
  RemoveSmsOptoutResult,
  SmsOptoutImportResult,
  SmsOptoutList,
  SmsOptoutRow,
};

/**
 * 수신거부 엑셀 들여오기 입력. File 은 Node 20+/Next 런타임의 글로벌이라 따로 import 하지 않는다
 * (브라우저 쪽 직렬화가 multipart 로 싣는다 — 명단 업로드와 같은 길).
 */
export const importSmsOptoutInputSchema = z.object({ file: z.instanceof(File) });
export type ImportSmsOptoutInput = z.infer<typeof importSmsOptoutInputSchema>;
