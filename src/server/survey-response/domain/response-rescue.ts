import * as z from 'zod';

import { MAX_ENTRY_PARAM_VALUE_LENGTH, MAX_PASS_PARAMS } from '@/lib/survey/end-redirect';
import { isConcludedResponseStatus, isOpenResponseStatus } from '@/shared/contracts/survey-response';
import type { RescueContextPayload } from '@/shared/types/rescue-context';

/**
 * 실패 보관함 — 응답 유실 방지 2단계(`.scratch/response-loss-guard/PRD-stage2.md`).
 *
 * 서버가 요청을 받고도 저장하지 못한 응답 시작·중간 저장·완료 제출을 암호화해 비공개 R2 버킷에 남긴다.
 * 이 파일은 순수 어휘만 — 무엇을 남기는지(파일 모양)와 어디에 남기는지(키). 쓰기·판정은 services/response-rescue.
 */

export const RESCUE_KINDS = ['create', 'draft', 'complete'] as const;
export type RescueKind = (typeof RESCUE_KINDS)[number];

/**
 * 복구 재료 — 화면이 중간 저장·완료 제출에 함께 싣는 진입 정보.
 *
 * 이 두 요청의 입력에는 응답 id 와 답만 있어서, 응답 행이 없으면 서버는 어느 설문의 누구인지 모른다
 * (2026-12-01 장애가 그 경우). 서버는 이 값을 **저장에 쓰지 않고 보관에만** 쓴다. 믿지도 않는다 —
 * 복구 스크립트가 정상 진입 경로로 초대 토큰·설문 상태를 다시 판정한다.
 *
 * 값이 이상해도 저장 요청 자체를 거부하면 안 된다(이 필드 때문에 멀쩡한 저장이 깨지면 본말전도) —
 * 입력 스키마는 이 스키마에 `.catch(undefined)` 를 걸어 쓴다.
 */
export const RescueContextSchema = z.object({
  surveyId: z.string().max(64),
  sessionId: z.string().max(128),
  versionId: z.string().max(64).nullable(),
  inviteToken: z.string().max(512).optional(),
  /** 테스트 링크 토큰 — 있으면 테스트 세션이라 보관하지 않는다. */
  testToken: z.string().max(512).optional(),
  entryParams: z
    .record(z.string().max(40), z.string().max(MAX_ENTRY_PARAM_VALUE_LENGTH))
    .refine((params) => Object.keys(params).length <= MAX_PASS_PARAMS)
    .optional(),
});
export type RescueContext = z.infer<typeof RescueContextSchema>;

// 화면이 쓰는 정적 모양(shared)과 zod 스키마의 드리프트를 컴파일 단계에서 막는다 — 양방향.
const _rescueContextFromShared: RescueContext = {} as RescueContextPayload;
const _rescueContextToShared: RescueContextPayload = {} as RescueContext;
void _rescueContextFromShared;
void _rescueContextToShared;

/** 저장 요청 입력에 붙이는 형태 — 없거나 모양이 틀리면 undefined 로 접는다(저장은 그대로 진행). */
export const OptionalRescueContextField = RescueContextSchema.optional().catch(undefined);

/** 보관 파일 본문(암호화 전). `v` 는 모양이 바뀔 때 올린다 — 복구 스크립트가 읽기 전에 본다. */
export const RescueRecordSchema = z.object({
  v: z.literal(1),
  kind: z.enum(RESCUE_KINDS),
  savedAt: z.string(),
  surveyId: z.string(),
  responseId: z.string().nullable(),
  sessionId: z.string().nullable(),
  failure: z.object({ code: z.string(), status: z.number().nullable() }),
  context: RescueContextSchema.nullable(),
  /** 그 procedure 의 입력 그대로(답 포함). 모양은 kind 마다 다르다 — 복구 스크립트가 kind 로 가른다. */
  input: z.unknown(),
});
export type RescueRecord = z.infer<typeof RescueRecordSchema>;

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * 보관 객체 키. 같은 응답의 파일은 한 접두어 아래 모인다 — 복구 스크립트가 응답 단위로 모아 판정한다.
 *
 * `<surveyId>/<responseId>/<kind>-<seq>-<시각>-<꼬리>.bin`, 응답 id 가 없으면(응답 시작) `<surveyId>/session-<세션 지문>/…`.
 * 세션 id 원문은 키에 넣지 않는다 — 공개 이어하기가 그 값으로 응답을 찾으므로(키는 로그·Sentry 에 남는다).
 * 지문은 `sessionFingerprint` 로 만든 값을 호출측이 `sessionId` 자리에 넘긴다.
 * seq·시각·무작위 꼬리를 모두 넣어 같은 요청의 재시도도 서로 덮지 않는다 — 지워지는 것보다 남는 것이 낫다.
 * 세그먼트는 키 문자로 쓸 수 있는 것만 받는다(무인증 입력이 키 경로를 꾸미지 못하게). 못 쓰면 null.
 */
export function rescueObjectKey(args: {
  surveyId: string;
  responseId: string | null;
  sessionId: string | null;
  kind: RescueKind;
  seq: number | null;
  now: Date;
  tail: string;
}): string | null {
  const owner =
    args.responseId != null
      ? args.responseId
      : args.sessionId != null
        ? `session-${args.sessionId}`
        : null;
  if (owner == null) return null;
  if (!SAFE_SEGMENT.test(args.surveyId) || !SAFE_SEGMENT.test(owner)) return null;
  if (!SAFE_SEGMENT.test(args.tail)) return null;
  const stamp = args.now.toISOString().replace(/[:.]/g, '-');
  const seq = args.seq != null && Number.isInteger(args.seq) && args.seq >= 0 ? args.seq : 0;
  return `${args.surveyId}/${owner}/${args.kind}-${seq}-${stamp}-${args.tail}.bin`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 복구 판정 — 복구 스크립트(`scripts/response-rescue.ts`)가 응답 하나의 보관 파일 묶음을 보고 고른다.
// 판정표는 PRD-stage2 「복구 스크립트」. 순수 함수라 갈래표를 단위 테스트로 고정한다.
// ─────────────────────────────────────────────────────────────────────────────

export type RescueRowState = {
  status: string;
  deleted: boolean;
  /** 응답자·저장이 마지막으로 이 행을 만진 시각. */
  lastActivityAt: Date;
  /** 행의 실제 설문이 보관 파일의 설문과 같은가 — 다르면 다른 설문의 행을 건드리게 된다. */
  sameSurvey: boolean;
  isTest: boolean;
  /** 복구 스크립트가 만든 행(`metadata.rescueRestoredAt`) — 지난 실행이 중간에 멈춘 것을 이어 간다. */
  restoredByRescue: boolean;
};

export type RescueJudgeInput = {
  /** 설문이 있는가, 개인정보 보유기한이 지났는가. */
  survey: { exists: boolean; retentionExpired: boolean };
  /** 보관 파일이 가리키는 응답 행(응답 id 가 없거나 행이 없으면 null). */
  row: RescueRowState | null;
  /** 같은 설문·세션의 **다른** 행이 있는가 — 응답자가 새로 시작했거나 응답 시작 재시도가 성공함. */
  otherRowForSession: boolean;
  /** 이 묶음의 보관 파일들(복호화·검증 뒤). 비어 있지 않다. */
  records: readonly Pick<RescueRecord, 'kind' | 'savedAt'>[];
};

export type RescueVerdict =
  | { action: 'discard'; reason: RescueDiscardReason }
  | { action: 'review'; reason: 'changed_after_rescue' | 'unknown_status' }
  | { action: 'complete_existing' }
  | { action: 'write_answers_existing' }
  | { action: 'create_and_complete'; rowMissing: true }
  | { action: 'create_in_progress'; rowMissing: true };

export type RescueDiscardReason =
  | 'survey_missing'
  | 'retention_expired'
  | 'already_concluded'
  | 'deleted'
  | 'session_restarted'
  | 'survey_mismatch'
  | 'test_response';

/** 판정을 미리보기 한 줄에 쓰는 말. */
export const RESCUE_VERDICT_LABEL: Record<RescueVerdict['action'], string> = {
  discard: '버림',
  review: '확인 필요(적용 안 함)',
  complete_existing: '완료로 넣기',
  write_answers_existing: '답 쓰기(진행 중 유지)',
  create_and_complete: '행 없음 → 만들고 완료로 넣기',
  create_in_progress: '행 없음 → 진행 중으로 만들기',
};

export function judgeRescue(input: RescueJudgeInput): RescueVerdict {
  if (!input.survey.exists) return { action: 'discard', reason: 'survey_missing' };
  if (input.survey.retentionExpired) return { action: 'discard', reason: 'retention_expired' };

  const hasComplete = input.records.some((r) => r.kind === 'complete');
  const { row } = input;

  if (row) {
    if (!row.sameSurvey) return { action: 'discard', reason: 'survey_mismatch' };
    if (row.isTest) return { action: 'discard', reason: 'test_response' };
    if (row.deleted) return { action: 'discard', reason: 'deleted' };
    if (isConcludedResponseStatus(row.status)) return { action: 'discard', reason: 'already_concluded' };
    // 열린 상태(진행 중·3시간 유휴로 drop)만 넣는다 — 정상 저장 서비스와 같은 술어. 모르는 상태는 사람이 본다.
    if (!isOpenResponseStatus(row.status)) return { action: 'review', reason: 'unknown_status' };
    // 마지막 보관 뒤에 행이 움직였다 — 응답자가 이어서 답했거나 그 뒤 저장이 성공했다. 옛 답으로 덮지 않는다.
    // 복구 스크립트가 만든 행은 지난 실행이 쓴 흔적이라 이 검사를 건너뛰고 이어 간다.
    const lastSaved = Math.max(...input.records.map((r) => Date.parse(r.savedAt)));
    if (!row.restoredByRescue && row.lastActivityAt.getTime() > lastSaved) {
      return { action: 'review', reason: 'changed_after_rescue' };
    }
    return hasComplete ? { action: 'complete_existing' } : { action: 'write_answers_existing' };
  }

  if (input.otherRowForSession) return { action: 'discard', reason: 'session_restarted' };
  return hasComplete
    ? { action: 'create_and_complete', rowMissing: true }
    : { action: 'create_in_progress', rowMissing: true };
}

/**
 * 중간 저장·응답 시작 파일을 순서대로 합친 답. 응답 시작의 첫 답이 바닥이고, 중간 저장은 seq 순(같으면 보관 시각 순)으로
 * 덮는다 — 실패한 동안 화면은 못 보낸 답을 버리지 않고 다음 요청에 다시 실으므로 뒤 파일이 앞 파일을 포함한다.
 */
export function mergeRescuedAnswers(
  records: readonly Pick<RescueRecord, 'kind' | 'savedAt' | 'input'>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const r of records) {
    if (r.kind !== 'create') continue;
    const input = r.input as { questionId?: unknown; value?: unknown } | null;
    if (input && typeof input.questionId === 'string' && 'value' in input) {
      merged[input.questionId] = input.value;
    }
  }
  const drafts = records
    .filter((r) => r.kind === 'draft')
    .map((r) => ({
      seq: Number((r.input as { seq?: unknown } | null)?.seq ?? 0) || 0,
      at: Date.parse(r.savedAt),
      answers: ((r.input as { answers?: unknown } | null)?.answers ?? {}) as Record<string, unknown>,
    }))
    .sort((a, b) => a.seq - b.seq || a.at - b.at);
  for (const d of drafts) Object.assign(merged, d.answers);
  return merged;
}

/** 가장 늦게 보관된 완료 제출 파일의 입력(없으면 null). */
export function latestCompleteInput(
  records: readonly Pick<RescueRecord, 'kind' | 'savedAt' | 'input'>[],
): unknown {
  const completes = records
    .filter((r) => r.kind === 'complete')
    .sort((a, b) => Date.parse(a.savedAt) - Date.parse(b.savedAt));
  return completes.at(-1)?.input ?? null;
}
