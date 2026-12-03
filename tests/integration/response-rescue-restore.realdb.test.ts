/**
 * 실패 보관함 복구 — 행 없음 응답을 같은 id 로 되살려 정상 완료 경로로 넣는다 (응답 유실 방지 2단계, 티켓 14).
 *
 * 2026-12-01 장애처럼 응답 행이 확정되지 않은 응답자의 제출이 보관됐을 때, 복구 스크립트가 쓰는 서비스
 * (`loadRescueTargetState`·`createRestoredRow`)와 정상 `completeResponse` 를 실제 DB 로 지난다.
 * 판정표 자체는 domain 단위 테스트(`response-rescue.test.ts`)가 본다.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { judgeRescue } from '@/server/survey-response/domain/response-rescue';
import { completeResponse } from '@/server/survey-response/services/response-completion';
import {
  createRestoredRow,
  loadRescueTargetState,
} from '@/server/survey-response/services/response-rescue-restore';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

const createdSurveyIds: string[] = [];
const NOW = new Date();
const COMPLETE_RECORDS = [{ kind: 'complete' as const, savedAt: NOW.toISOString() }];

async function createSurvey(
  label: string,
  opts: { retentionPast?: boolean; inviteOnly?: boolean } = {},
): Promise<string> {
  const surveyId = randomUUID();
  createdSurveyIds.push(surveyId);
  await db.execute(sql`
    INSERT INTO surveys (id,title,status,is_public,require_invite_token,test_mode_enabled,pii_retention_until)
    VALUES (${surveyId},${label},'published',true,${opts.inviteOnly === true},false,
      ${opts.retentionPast ? sql`now() - interval '1 day'` : sql`NULL`})
  `);
  return surveyId;
}

async function insertRow(args: {
  surveyId: string;
  responseId?: string;
  sessionId?: string;
  status?: string;
}): Promise<string> {
  const id = args.responseId ?? randomUUID();
  await db.execute(sql`
    INSERT INTO survey_responses (id,survey_id,question_responses,is_test,session_id,is_completed,status,started_at,last_activity_at)
    VALUES (${id},${args.surveyId},'{}'::jsonb,false,${args.sessionId ?? randomUUID()},false,
      ${args.status ?? 'in_progress'},now() - interval '1 hour', now() - interval '1 hour')
  `);
  return id;
}

function context(surveyId: string, sessionId: string) {
  return { surveyId, sessionId, versionId: null };
}

run('실패 보관함 복구 — 행 다시 만들기', () => {
  afterAll(async () => {
    for (const surveyId of createdSurveyIds) {
      await db.execute(sql`DELETE FROM survey_responses WHERE survey_id=${surveyId}`);
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });

  it('행 없음 → 같은 id 로 만들고 완료로 넣는다, 두 번째 실행은 버림(행 하나)', async () => {
    const surveyId = await createSurvey('rescue-restore-complete');
    const responseId = randomUUID();
    const sessionId = randomUUID();

    const before = await loadRescueTargetState({
      surveyId,
      responseId,
      sessionId,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...before, records: COMPLETE_RECORDS })).toEqual({
      action: 'create_and_complete',
      rowMissing: true,
    });

    expect(
      await createRestoredRow({
        responseId,
        context: context(surveyId, sessionId),
        currentStepId: null,
        now: NOW,
        lastSavedAt: NOW,
      }),
    ).toEqual({ ok: true });
    await completeResponse({ responseId });

    const rows = await db.execute<{ status: string; session_id: string; restored: string | null }>(sql`
      SELECT status, session_id, metadata->>'rescueRestoredAt' AS restored
      FROM survey_responses WHERE survey_id=${surveyId}
    `);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', session_id: sessionId });
    expect(rows[0]?.restored).not.toBeNull();

    // 두 번째 실행 — 판정은 버림, 행 만들기도 덮지 않는다.
    const again = await loadRescueTargetState({
      surveyId,
      responseId,
      sessionId,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...again, records: COMPLETE_RECORDS })).toEqual({
      action: 'discard',
      reason: 'already_concluded',
    });
    expect(
      await createRestoredRow({
        responseId,
        context: context(surveyId, sessionId),
        currentStepId: null,
        now: NOW,
        lastSavedAt: NOW,
      }),
    ).toEqual({ ok: false, reason: 'row_appeared' });
    const count = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM survey_responses WHERE survey_id=${surveyId}
    `);
    expect(count[0]?.n).toBe(1);
  });

  it('같은 설문·세션의 다른 행이 있으면 버림(응답자가 새로 시작)', async () => {
    const surveyId = await createSurvey('rescue-restore-session');
    const sessionId = randomUUID();
    await db.execute(sql`
      INSERT INTO survey_responses (id,survey_id,question_responses,is_test,session_id,is_completed,status,started_at)
      VALUES (${randomUUID()},${surveyId},'{}'::jsonb,false,${sessionId},false,'in_progress',now())
    `);
    const state = await loadRescueTargetState({
      surveyId,
      responseId: randomUUID(),
      sessionId,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...state, records: COMPLETE_RECORDS })).toEqual({
      action: 'discard',
      reason: 'session_restarted',
    });
  });

  it('보유기한이 지난 설문은 버림', async () => {
    const surveyId = await createSurvey('rescue-restore-retention', { retentionPast: true });
    const state = await loadRescueTargetState({
      surveyId,
      responseId: randomUUID(),
      sessionId: randomUUID(),
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...state, records: COMPLETE_RECORDS })).toEqual({
      action: 'discard',
      reason: 'retention_expired',
    });
  });

  it('보관 뒤 응답자가 이어서 답했으면 확인 필요', async () => {
    const surveyId = await createSurvey('rescue-restore-changed');
    const responseId = randomUUID();
    await db.execute(sql`
      INSERT INTO survey_responses (id,survey_id,question_responses,is_test,session_id,is_completed,status,started_at,last_activity_at)
      VALUES (${responseId},${surveyId},'{}'::jsonb,false,${randomUUID()},false,'in_progress',now(), now() + interval '1 minute')
    `);
    const state = await loadRescueTargetState({
      surveyId,
      responseId,
      sessionId: null,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...state, records: COMPLETE_RECORDS })).toEqual({
      action: 'review',
      reason: 'changed_after_rescue',
    });
  });

  it('설문이 없으면 행을 만들지 않는다', async () => {
    const result = await createRestoredRow({
      responseId: randomUUID(),
      context: context(randomUUID(), randomUUID()),
      currentStepId: null,
      now: NOW,
      lastSavedAt: NOW,
    });
    expect(result.ok).toBe(false);
  });

  it('초대 필수 설문에는 초대 토큰 없는 보관 파일로 행을 만들지 않는다', async () => {
    const surveyId = await createSurvey('rescue-restore-invite-only', { inviteOnly: true });
    const result = await createRestoredRow({
      responseId: randomUUID(),
      context: context(surveyId, randomUUID()),
      currentStepId: null,
      now: NOW,
      lastSavedAt: NOW,
    });
    expect(result).toEqual({ ok: false, reason: 'invite_required' });
    const count = await db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM survey_responses WHERE survey_id=${surveyId}
    `);
    expect(count[0]?.n).toBe(0);
  });

  it('응답 id 의 실제 설문이 보관 파일의 설문과 다르면 버린다', async () => {
    const realSurvey = await createSurvey('rescue-restore-real');
    const claimedSurvey = await createSurvey('rescue-restore-claimed');
    const responseId = await insertRow({ surveyId: realSurvey });
    const state = await loadRescueTargetState({
      surveyId: claimedSurvey,
      responseId,
      sessionId: null,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...state, records: COMPLETE_RECORDS })).toEqual({
      action: 'discard',
      reason: 'survey_mismatch',
    });
  });

  it('3시간 유휴로 drop 이 된 응답도 완료로 넣는다', async () => {
    const surveyId = await createSurvey('rescue-restore-drop');
    const responseId = await insertRow({ surveyId, status: 'drop' });
    const state = await loadRescueTargetState({
      surveyId,
      responseId,
      sessionId: null,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...state, records: COMPLETE_RECORDS })).toEqual({
      action: 'complete_existing',
    });
    await completeResponse({ responseId });
    const rows = await db.execute<{ status: string }>(sql`
      SELECT status FROM survey_responses WHERE id=${responseId}
    `);
    expect(rows[0]?.status).toBe('completed');
  });

  it('행만 만들고 멈춘 지난 실행은 다음 실행이 이어 간다(응답 id·세션 묶음 둘 다)', async () => {
    const surveyId = await createSurvey('rescue-restore-resume');
    const savedEarlier = new Date(NOW.getTime() - 60_000);
    const records = [{ kind: 'create' as const, savedAt: savedEarlier.toISOString() }];

    // 응답 id 가 있는 묶음
    const responseId = randomUUID();
    await createRestoredRow({
      responseId,
      context: context(surveyId, randomUUID()),
      currentStepId: null,
      now: NOW,
      lastSavedAt: savedEarlier,
    });
    const byId = await loadRescueTargetState({
      surveyId,
      responseId,
      sessionId: null,
      inviteToken: null,
      now: NOW,
    });
    expect(judgeRescue({ ...byId, records })).toEqual({ action: 'write_answers_existing' });

    // 응답 시작 파일만 있던 세션 묶음 — 지난 실행이 만든 행을 세션으로 찾는다(새로 시작으로 오판하지 않는다)
    const sessionId = randomUUID();
    const madeId = randomUUID();
    await createRestoredRow({
      responseId: madeId,
      context: context(surveyId, sessionId),
      currentStepId: null,
      now: NOW,
      lastSavedAt: savedEarlier,
    });
    const bySession = await loadRescueTargetState({
      surveyId,
      responseId: null,
      sessionId,
      inviteToken: null,
      now: NOW,
    });
    expect(bySession.rowId).toBe(madeId);
    expect(judgeRescue({ ...bySession, records })).toEqual({ action: 'write_answers_existing' });
  });
});
