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

async function createSurvey(label: string, opts: { retentionPast?: boolean } = {}): Promise<string> {
  const surveyId = randomUUID();
  createdSurveyIds.push(surveyId);
  await db.execute(sql`
    INSERT INTO surveys (id,title,status,is_public,test_mode_enabled,pii_retention_until)
    VALUES (${surveyId},${label},'published',true,false,
      ${opts.retentionPast ? sql`now() - interval '1 day'` : sql`NULL`})
  `);
  return surveyId;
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
    });
    expect(result.ok).toBe(false);
  });
});
