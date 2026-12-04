import { and, eq, ne } from 'drizzle-orm';

import { db } from '@/db';
import { responseEditLogs, surveyResponses, surveys } from '@/db/schema';
import { normalizePassParamNames, pickEntryParams } from '@/lib/survey/end-redirect';
import { findContactByInviteToken } from '@/server/read-models/invite-lookup';

import type { RescueContext, RescueJudgeInput, RescueRecord } from '../domain/response-rescue';
import { checkTrackA } from './check';
import {
  assertResponseCompletable,
  loadSurveyGateRow,
  loadValidatedVersionGateRow,
  SurveyNotAcceptingResponsesError,
} from './response-gate';

/**
 * 실패 보관함 복구 — 복구 스크립트(`scripts/response-rescue.ts`)만 부른다. 응답자 경로는 쓰지 않는다.
 *
 * 판정(`judgeRescue`)에 넣을 행 상태를 읽고, 「행 없음」이면 같은 응답 id 로 진행 중 행을 다시 만든다. 답 쓰기·완료는
 * 스크립트가 정상 서비스(`saveDraftResponse`·`completeResponse`)로 한다 — 숨은 답 지우기·개인정보 암호화·쿼터·자격미달이
 * 정상 응답과 같은 길을 탄다.
 */

export type RescueTargetState = Omit<RescueJudgeInput, 'records'> & {
  /** 조사 대상 응답이면 그 대상에 관리자 「응답 초기화」 줄이 있는가(미리보기 참고용). */
  contactResetMarker: boolean;
  /** 판정에 쓴 행의 id — 응답 시작 파일만 있던 묶음은 지난 실행이 만든 행을 세션으로 찾아 이어 간다. */
  rowId: string | null;
};

const ROW_COLUMNS = {
  id: true,
  surveyId: true,
  status: true,
  deletedAt: true,
  lastActivityAt: true,
  isTest: true,
  metadata: true,
} as const;

type LoadedRow = {
  id: string;
  surveyId: string;
  status: string;
  deletedAt: Date | null;
  lastActivityAt: Date;
  isTest: boolean;
  metadata: Record<string, unknown> | null;
};

function isRestoredByRescue(row: LoadedRow): boolean {
  return typeof row.metadata?.['rescueRestoredAt'] === 'string';
}

/** 보관 파일 묶음의 진입 정보 — 중간 저장·완료 제출의 복구 재료, 없으면 응답 시작 입력에서. */
export function entryOfRecords(records: readonly RescueRecord[]): RescueContext | null {
  for (const r of records) if (r.context) return r.context;
  for (const r of records) {
    if (r.kind !== 'create') continue;
    const i = r.input as Partial<RescueContext> & { surveyId?: unknown; sessionId?: unknown };
    if (typeof i.surveyId === 'string' && typeof i.sessionId === 'string') {
      return {
        surveyId: i.surveyId,
        sessionId: i.sessionId,
        versionId: typeof i.versionId === 'string' ? i.versionId : null,
        ...(typeof i.inviteToken === 'string' ? { inviteToken: i.inviteToken } : {}),
        ...(i.entryParams ? { entryParams: i.entryParams } : {}),
      };
    }
  }
  return null;
}

export async function loadRescueTargetState(args: {
  surveyId: string;
  responseId: string | null;
  sessionId: string | null;
  inviteToken: string | null;
  now: Date;
}): Promise<RescueTargetState> {
  const survey = await db.query.surveys.findFirst({
    where: eq(surveys.id, args.surveyId),
    columns: { id: true, piiRetentionUntil: true },
  });
  const surveyState = {
    exists: survey != null,
    retentionExpired:
      survey?.piiRetentionUntil != null && survey.piiRetentionUntil.getTime() < args.now.getTime(),
  };

  // 행은 응답 id 로만 찾는다 — 그 행의 실제 설문이 보관 파일의 설문과 다른지는 판정이 본다(sameSurvey).
  let row: LoadedRow | undefined =
    args.responseId != null
      ? await db.query.surveyResponses.findFirst({
          where: eq(surveyResponses.id, args.responseId),
          columns: ROW_COLUMNS,
        })
      : undefined;

  let otherRowForSession = false;
  if (args.sessionId != null) {
    const [other] = await db.query.surveyResponses.findMany({
      where: and(
        eq(surveyResponses.surveyId, args.surveyId),
        eq(surveyResponses.sessionId, args.sessionId),
        ...(args.responseId != null ? [ne(surveyResponses.id, args.responseId)] : []),
      ),
      columns: ROW_COLUMNS,
      limit: 1,
    });
    // 응답 시작 파일만 있던 묶음 — 지난 실행이 이 세션으로 만든 행이면 그 행을 이어 간다.
    if (other && args.responseId == null && isRestoredByRescue(other)) row = other;
    else otherRowForSession = other != null;
  }

  let contactResetMarker = false;
  if (args.inviteToken && survey) {
    const lookup = await findContactByInviteToken(args.surveyId, args.inviteToken);
    if (lookup.kind !== 'invalid' && lookup.kind !== 'invalid_test' && lookup.contactTargetId) {
      const marker = await db
        .select({ id: responseEditLogs.id })
        .from(responseEditLogs)
        .where(
          and(
            eq(responseEditLogs.contactTargetId, lookup.contactTargetId),
            eq(responseEditLogs.action, 'reset'),
          ),
        )
        .limit(1);
      contactResetMarker = marker.length > 0;
    }
  }

  return {
    survey: surveyState,
    row: row
      ? {
          status: row.status,
          deleted: row.deletedAt != null,
          lastActivityAt: row.lastActivityAt,
          sameSurvey: row.surveyId === args.surveyId,
          isTest: row.isTest,
          restoredByRescue: isRestoredByRescue(row),
        }
      : null,
    otherRowForSession,
    contactResetMarker,
    rowId: row?.id ?? null,
  };
}

export type RestoreRowResult = { ok: true } | { ok: false; reason: string };

/**
 * 보관된 응답의 행을 같은 응답 id 로 다시 만든다(진행 중, 답 없음 — 답은 호출측이 정상 서비스로 쓴다).
 *
 * 새 응답 접수 게이트(중단·마감·쿼터)는 보지 않는다 — 응답자는 열려 있을 때 시작했고, 이 행은 원래 있었어야 했다.
 * 완료 게이트는 이어서 부르는 `completeResponse` 가 본다. 초대 토큰은 정상 진입과 같은 판정(`checkTrackA`)으로 대상을
 * 찾는다 — 대상이 이미 응답을 마쳤으면(다른 경로로 완료) 만들지 않는다.
 */
export async function createRestoredRow(args: {
  responseId: string;
  context: RescueContext;
  currentStepId: string | null;
  now: Date;
  /** 마지막 보관 시각 — 행의 활동 시각으로 둔다(지금으로 두면 다음 실행이 「보관 뒤 변경」으로 오판한다). */
  lastSavedAt: Date;
}): Promise<RestoreRowResult> {
  const { surveyId, sessionId, versionId, inviteToken, entryParams } = args.context;
  let survey;
  try {
    survey = await loadSurveyGateRow(surveyId);
  } catch (err) {
    if (err instanceof SurveyNotAcceptingResponsesError) return { ok: false, reason: err.reason };
    throw err;
  }

  let contactTargetId: string | null = null;
  if (inviteToken) {
    const trackA = await checkTrackA(surveyId, inviteToken);
    if (trackA.blocked) return { ok: false, reason: trackA.reason };
    if (trackA.isTestTarget) return { ok: false, reason: 'test_target' };
    contactTargetId = trackA.contactTargetId ?? null;
  }

  let effectiveVersionId: string | null;
  try {
    const gate = await loadValidatedVersionGateRow(surveyId, versionId, survey);
    effectiveVersionId = gate.effectiveVersionId;
    // 완료 게이트와 같은 판정(미배포·중단·초대 필수) — 마감은 보지 않는다(진행 중이던 응답이다).
    // 초대 필수 설문에 대상 없는 행을 만들지 않는다: 보관 파일은 공개 요청으로도 생기므로 파일만으로 진입을 믿지 않는다.
    assertResponseCompletable(survey, gate.version, { contactTargetId, isTest: false });
  } catch (err) {
    if (err instanceof SurveyNotAcceptingResponsesError) return { ok: false, reason: err.reason };
    throw err;
  }

  const storedEntryParams = pickEntryParams(
    normalizePassParamNames(survey.endRedirects?.passParams),
    entryParams,
  );

  const inserted = await db
    .insert(surveyResponses)
    .values({
      id: args.responseId,
      surveyId,
      sessionId,
      versionId: effectiveVersionId,
      questionResponses: {},
      isCompleted: false,
      status: 'in_progress',
      currentStepId: args.currentStepId,
      pageVisits: [],
      contactTargetId,
      isTest: false,
      lastActivityAt: args.lastSavedAt,
      metadata: {
        ...(Object.keys(storedEntryParams).length > 0 ? { entryParams: storedEntryParams } : {}),
        // 실패 보관함에서 되살린 응답 — 나중에 「이 응답은 어디서 왔나」를 물을 때 답한다.
        rescueRestoredAt: args.now.toISOString(),
      },
    })
    .onConflictDoNothing()
    .returning({ id: surveyResponses.id });

  // 같은 id·같은 설문 세션·같은 대상의 활성 행 — 판정 뒤 사이에 생겼다. 덮지 않는다.
  if (inserted.length === 0) return { ok: false, reason: 'row_appeared' };
  return { ok: true };
}
