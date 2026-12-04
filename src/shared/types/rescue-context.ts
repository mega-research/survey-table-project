/**
 * 복구 재료 — 응답 화면이 중간 저장·이탈 beacon·완료 제출에 함께 싣는 진입 정보(응답 유실 방지 2단계).
 * 서버는 저장에 쓰지 않고, 저장이 실패했을 때 실패 보관함에만 남긴다. zod 스키마는
 * `server/survey-response/domain/response-rescue.ts` 의 `RescueContextSchema` 이고, 그쪽이 이 모양과의 드리프트를 tsc 로 막는다.
 */
export interface RescueContextPayload {
  surveyId: string;
  sessionId: string;
  versionId: string | null;
  inviteToken?: string | undefined;
  testToken?: string | undefined;
  entryParams?: Record<string, string> | undefined;
}
