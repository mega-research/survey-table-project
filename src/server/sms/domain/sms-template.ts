import * as z from 'zod';

import { type SmsTemplateInput, type SmsTemplateRow, smsTemplateInputSchema } from '@/shared/contracts/sms-io';

// 입력 · 행 모양은 계약(@/shared/contracts/sms-io) 소관 — 여기서 다시 내보낸다.
export { smsTemplateInputSchema };
export type { SmsTemplateInput, SmsTemplateRow };

/** 생성 입력 */
export const CreateSmsTemplateInput = z.object({
  surveyId: z.string().uuid(),
  input: smsTemplateInputSchema,
});
export type CreateSmsTemplateInput = z.infer<typeof CreateSmsTemplateInput>;

/** 수정 입력 */
export const UpdateSmsTemplateInput = z.object({
  surveyId: z.string().uuid(),
  templateId: z.string().uuid(),
  input: smsTemplateInputSchema,
});
export type UpdateSmsTemplateInput = z.infer<typeof UpdateSmsTemplateInput>;

/** 삭제 입력 */
export const DeleteSmsTemplateInput = z.object({
  surveyId: z.string().uuid(),
  templateId: z.string().uuid(),
});
export type DeleteSmsTemplateInput = z.infer<typeof DeleteSmsTemplateInput>;

/**
 * 저장 결과 — 정돈(줄바꿈 통일 · 앞뒤 공백)된 저장본을 돌려줘 편집 화면이 그대로 맞춘다.
 * 저장 직후 화면의 바이트 수가 서버가 센 값과 같아야 한다.
 */
export const SavedSmsTemplateOutput = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  body: z.string(),
  buttonLabel: z.string(),
});
export type SavedSmsTemplateOutput = z.infer<typeof SavedSmsTemplateOutput>;
