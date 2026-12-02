/**
 * 완료 제출이 「다시 보내도 안 되는 실패」를 500 이 아니라 404·409 로 돌려준다 (응답 유실 방지 1단계, 티켓 01).
 *
 * 응답 화면은 이 코드로 재시도 대상(네트워크·5xx)과 저장 불가(NOT_FOUND·CONFLICT)를 가른다. 500 이면 일시 장애로
 * 보고 10분 동안 헛되이 다시 보낸다. 2026-12-01 운영 장애에서 응답 행이 확정되지 않은 응답자의 제출이 500 이었다.
 * 단위 테스트(`complete-response-missing-row.test.ts`)는 목이 돌려준 행으로 갈래만 보므로, 실제 삭제·초기화 경로를
 * 지난 행으로 한 번 더 본다.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { completeResponse } from '@/server/survey-response/services/response-completion';
import {
  hardResetResponse,
  softDeleteResponse,
} from '@/server/survey-response/services/response-manage';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

const createdSurveyIds: string[] = [];

async function createOpenResponse(label: string): Promise<{ surveyId: string; responseId: string }> {
  const surveyId = randomUUID();
  const responseId = randomUUID();
  createdSurveyIds.push(surveyId);
  await db.execute(sql`
    INSERT INTO surveys (id,title,status,is_public,test_mode_enabled)
    VALUES (${surveyId},${label},'published',true,false)
  `);
  await db.execute(sql`
    INSERT INTO survey_responses (id,survey_id,question_responses,is_test,session_id,is_completed,status,started_at)
    VALUES (${responseId},${surveyId},'{}'::jsonb,false,${randomUUID()},false,'in_progress',now())
  `);
  return { surveyId, responseId };
}

run('완료 제출 — 행 없음·삭제·초기화 응답 코드', () => {
  afterAll(async () => {
    for (const surveyId of createdSurveyIds) {
      await db.execute(sql`DELETE FROM survey_responses WHERE survey_id=${surveyId}`);
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });

  it('처음부터 없는 응답 id 는 NOT_FOUND', async () => {
    await expect(completeResponse({ responseId: randomUUID() })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('관리자가 응답 초기화(행 삭제)한 뒤의 제출은 NOT_FOUND', async () => {
    const { surveyId, responseId } = await createOpenResponse('complete-after-hard-reset');
    await hardResetResponse({ surveyId, responseId });
    await expect(completeResponse({ responseId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('관리자가 삭제(휴지통)한 응답의 제출은 CONFLICT 이고 행은 되살아나지 않는다', async () => {
    const { surveyId, responseId } = await createOpenResponse('complete-after-soft-delete');
    await softDeleteResponse({ surveyId, responseId });
    await expect(completeResponse({ responseId })).rejects.toMatchObject({ code: 'CONFLICT' });
    const rows = await db.execute<{ status: string; deleted: boolean }>(sql`
      SELECT status, deleted_at IS NOT NULL AS deleted FROM survey_responses WHERE id=${responseId}
    `);
    expect(rows[0]).toMatchObject({ status: 'in_progress', deleted: true });
  });
});
