import * as z from 'zod';

import { MAX_ENTRY_PARAM_VALUE_LENGTH, MAX_PASS_PARAMS } from '@/lib/survey/end-redirect';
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
 * `<surveyId>/<responseId>/<kind>-<seq>-<시각>-<꼬리>.bin`, 응답 id 가 없으면(응답 시작) `<surveyId>/session-<sessionId>/…`.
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
