// 문자 경계 계약 — 템플릿 입력 · 목록 행 · 미리보기 샘플.
// 서버와 UI 사이 경계를 건너는 모양만 둔다. client-safe — zod 밖 런타임 의존 없음.
import * as z from 'zod';

// ─────────────────────────────────────────────────────────────────────────────
// 문자 템플릿
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 문자 템플릿 저장 입력. 여기 상한은 요청 크기를 막는 넉넉한 선이다 — 바이트 한도 · 보낼 수 없는
 * 글자 · 링크 토큰은 저장 검증(`lib/sms/template-validation`)이 사람이 읽는 문구로 막는다.
 */
export const smsTemplateInputSchema = z.object({
  name: z.string().max(200),
  title: z.string().max(200),
  body: z.string().max(5000),
  buttonLabel: z.string().max(100),
});
export type SmsTemplateInput = z.infer<typeof smsTemplateInputSchema>;

/** 템플릿 목록 · 편집 화면에 넘기는 행 — RSC 가 props 로 넘긴다. */
export interface SmsTemplateRow {
  id: string;
  name: string;
  title: string;
  body: string;
  buttonLabel: string;
  updatedAt: Date;
}

// ─────────────────────────────────────────────────────────────────────────────
// 미리보기 — 샘플 대상 1건
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 문자 미리보기용 샘플 대상 — 일반 명단 값과 개인 링크뿐이다. 번호 · 이메일 같은 개인정보 열은
 * 싣지 않는다(문자 본문 치환 재료가 아니다). inviteUrl 은 서버가 NEXT_PUBLIC_APP_URL 로 만든다.
 */
export const SmsPreviewSampleSchema = z.object({
  attrs: z.record(z.string(), z.string()),
  inviteUrl: z.string(),
  resid: z.number(),
});
export type SmsPreviewSample = z.infer<typeof SmsPreviewSampleSchema>;
