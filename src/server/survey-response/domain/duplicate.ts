import * as z from 'zod';

import {
  isConcludedResponseStatus,
  isOpenResponseStatus,
} from '@/shared/contracts/survey-response';
import type {
  BlockReason,
  CheckResult,
  ClientSignals,
} from '@/lib/duplicate-detection/types';

export type { BlockReason, CheckResult, ClientSignals };

/**
 * 클라이언트 신호. lib/duplicate-detection/types.ts 의 ClientSignals 형태를 그대로 모델링.
 * deviceId 는 nullable (LocalStorage 차단/시크릿 모드 시 null), 나머지는 문자열.
 * domain/response.ts 의 ClientSignalsSchema 와 동일 형태.
 */
export const ClientSignalsSchema = z.object({
  deviceId: z.string().nullable(),
  screen: z.string(),
  tz: z.string(),
  lang: z.string(),
  platform: z.string(),
});

// ─────────────────────────────────────────────────────────────────────────────
// checkDuplicateOnEntry
// ─────────────────────────────────────────────────────────────────────────────

export const CheckDuplicateOnEntryInput = z.object({
  surveyId: z.string(),
  inviteToken: z.string().optional(),
  // null 이면 클라이언트 신호 수집 실패 — Track B skip (통과 처리)
  clientSignals: ClientSignalsSchema.nullable(),
});
export type CheckDuplicateOnEntryInput = z.infer<typeof CheckDuplicateOnEntryInput>;

/**
 * BlockReason 은 lib/duplicate-detection/types.ts 의 union 을 z.enum 으로 그대로 모델링.
 */
export const BlockReasonSchema = z.enum([
  'invalid_token',
  'token_already_used',
  'device_already_responded',
  'quota_closed',
  'survey_paused',
  'invalid_test_token',
  'not_accepting',
]);

/**
 * checkDuplicateOnEntry 반환. lib 의 CheckResult union 을 그대로 모델링.
 * - blocked: true → reason 동봉
 * - blocked: false → Track A 통과 시 contactTargetId(optional) 동봉
 */
export const CheckResultSchema = z.union([
  z.object({
    blocked: z.literal(true),
    reason: BlockReasonSchema,
  }),
  z.object({
    blocked: z.literal(false),
    contactTargetId: z.string().optional(),
    isTestTarget: z.boolean().optional(),
  }),
]);
export type CheckResultOutput = z.infer<typeof CheckResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// 초대가 「이미 응답함」인가 (Track A)
// ─────────────────────────────────────────────────────────────────────────────

/** 대상의 완료 표식(respondedAt)을 남겼을 수 있는 응답 행 — 상태와 휴지통 여부만 본다. */
export type InviteMarkerResponse = { status: string; deleted: boolean };

/** 완료 표식을 남기는 종결 — 쿼터마감은 완료가 아니라 표식을 남기지 않는다(응답 시작이 다시 열기를 판정한다). */
function isCompletionMark(status: string): boolean {
  return isConcludedResponseStatus(status) && status !== 'quotaful_out';
}

/**
 * 완료 표식(`contact_targets.responded_at`)이 찍힌 실대상의 초대가 아직 「이미 응답함」인가.
 *
 * 휴지통 삭제는 표식을 지우지 않는다(초기화 물리 삭제는 지운다). 그래서 표식만 보면 완료 뒤 휴지통에 간 응답의
 * 대상이 같은 초대 링크로 다시 들어올 수 없다 — 12/04 사용자 결정: **대상의 응답이 휴지통에 간 완료 응답뿐이면
 * 막지 않고 새 응답으로 처음부터** 시작하게 한다(대기열 15번 · D4-spec 「Codex 3차 반영」).
 *
 * - 살아 있는 행 중 열린 상태(in_progress·drop)·쿼터마감이 아닌 것이 하나라도 있으면 막는다 — 알 수 없는 상태도 막는 쪽.
 * - 그런 행이 없고 휴지통에 간 완료 응답이 있으면 풀어 준다. 다시 들어와 진행 중인 새 응답은 열린 상태라 새로고침해도 이어 간다.
 * - 표식을 남긴 응답을 하나도 못 찾으면(옛 데이터) 지금처럼 막는다.
 *
 * 복원하면 같은 대상에 완료 응답이 둘이 될 수 있다 — 막지 않는다(사용자 결정에서 적기만 한 갈림).
 */
export function isInviteSpent(responses: readonly InviteMarkerResponse[]): boolean {
  const liveMark = responses.some(
    (r) => !r.deleted && !isOpenResponseStatus(r.status) && r.status !== 'quotaful_out',
  );
  if (liveMark) return true;
  return !responses.some((r) => r.deleted && isCompletionMark(r.status));
}
