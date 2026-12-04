/**
 * 완료 뒤 휴지통에 간 초대 응답의 재진입 — 12/04 사용자 결정(자동 진행 대기열 15번): 대상의 응답이 휴지통에 간 완료 응답뿐이면
 * 초대 링크를 「이미 응답함」으로 막지 않고 새 응답으로 처음부터 시작하게 한다.
 *
 * 휴지통 삭제는 대상의 완료 표식(respondedAt · responseId)을 지우지 않는다. 판정(`checkTrackA`)이 표식을 남긴 응답을
 * 정방향(contact_target_id)과 역방향(contact_targets.response_id)으로 찾아 상태 · 휴지통 여부를 본다 — 그 SQL 은 목으로
 * 보이지 않아 실 DB 로 본다.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { checkTrackA } from '@/server/survey-response/services/check';
import {
  restoreResponse,
  softDeleteResponse,
} from '@/server/survey-response/services/response-manage';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

const createdSurveyIds: string[] = [];

type Seed = { surveyId: string; contactId: string; inviteToken: string };

async function seedContact(label: string): Promise<Seed> {
  const surveyId = randomUUID();
  const contactId = randomUUID();
  const inviteToken = randomUUID();
  createdSurveyIds.push(surveyId);
  await db.execute(sql`
    INSERT INTO surveys (id,title,status,is_public,test_mode_enabled)
    VALUES (${surveyId},${label},'published',true,false)
  `);
  await db.execute(sql`
    INSERT INTO contact_targets (id,survey_id,resid,invite_token,invite_code,is_test)
    VALUES (${contactId},${surveyId},1,${inviteToken},${randomUUID()},false)
  `);
  return { surveyId, contactId, inviteToken };
}

/** 완료 제출이 남기는 모양 — 응답 행 + 대상의 완료 표식. forwardLink=false 는 역방향만 있는 옛 행. */
async function seedCompleted(
  seed: Seed,
  opts: { status?: 'completed' | 'screened_out'; forwardLink?: boolean } = {},
): Promise<string> {
  const responseId = randomUUID();
  const status = opts.status ?? 'completed';
  const forward = opts.forwardLink ?? true;
  await db.execute(sql`
    INSERT INTO survey_responses
      (id,survey_id,contact_target_id,question_responses,is_test,session_id,is_completed,status,started_at,completed_at)
    VALUES (${responseId},${seed.surveyId},${forward ? seed.contactId : null},'{}'::jsonb,false,${randomUUID()},
      ${status === 'completed'},${status},now(),now())
  `);
  await db.execute(sql`
    UPDATE contact_targets SET responded_at=now(), response_id=${responseId} WHERE id=${seed.contactId}
  `);
  return responseId;
}

run('초대 재진입 — 휴지통에 간 완료 응답', () => {
  afterAll(async () => {
    for (const surveyId of createdSurveyIds) {
      await db.execute(sql`UPDATE contact_targets SET response_id=NULL WHERE survey_id=${surveyId}`);
      await db.execute(sql`DELETE FROM survey_responses WHERE survey_id=${surveyId}`);
      await db.execute(sql`DELETE FROM contact_targets WHERE survey_id=${surveyId}`);
      await db.execute(sql`DELETE FROM surveys WHERE id=${surveyId}`);
    }
  });

  it('살아 있는 완료 응답이면 지금처럼 「이미 응답함」', async () => {
    const seed = await seedContact('invite-reentry-live');
    await seedCompleted(seed);
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toEqual({
      blocked: true,
      reason: 'token_already_used',
    });
  });

  it('완료 응답을 휴지통에 넣으면 같은 초대로 다시 들어온다 — 복원하면 다시 막힌다', async () => {
    const seed = await seedContact('invite-reentry-trash');
    const responseId = await seedCompleted(seed);
    await softDeleteResponse({ surveyId: seed.surveyId, responseId });
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toEqual({
      blocked: false,
      contactTargetId: seed.contactId,
    });
    // 표식은 그대로다(휴지통 삭제는 대상 행을 건드리지 않는다).
    const [contact] = await db.execute<{ responded: boolean }>(sql`
      SELECT responded_at IS NOT NULL AS responded FROM contact_targets WHERE id=${seed.contactId}
    `);
    expect(contact?.responded).toBe(true);

    await restoreResponse({ surveyId: seed.surveyId, responseId });
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({
      blocked: true,
      reason: 'token_already_used',
    });
  });

  it('휴지통에 간 자격미달 응답도 다시 들어온다', async () => {
    const seed = await seedContact('invite-reentry-screened');
    const responseId = await seedCompleted(seed, { status: 'screened_out' });
    await softDeleteResponse({ surveyId: seed.surveyId, responseId });
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({ blocked: false });
  });

  it('다시 들어와 진행 중인 새 응답이 있어도 막지 않는다(새로고침해도 이어 간다)', async () => {
    const seed = await seedContact('invite-reentry-new-open');
    const responseId = await seedCompleted(seed);
    await softDeleteResponse({ surveyId: seed.surveyId, responseId });
    await db.execute(sql`
      INSERT INTO survey_responses (id,survey_id,contact_target_id,question_responses,is_test,session_id,is_completed,status,started_at)
      VALUES (${randomUUID()},${seed.surveyId},${seed.contactId},'{}'::jsonb,false,${randomUUID()},false,'in_progress',now())
    `);
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({ blocked: false });
  });

  it('역방향 연결만 있는 옛 행도 휴지통 여부를 본다', async () => {
    const seed = await seedContact('invite-reentry-legacy');
    const responseId = await seedCompleted(seed, { forwardLink: false });
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({ blocked: true });
    await softDeleteResponse({ surveyId: seed.surveyId, responseId });
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({ blocked: false });
  });

  it('표식만 있고 그 응답을 못 찾으면 지금처럼 막는다', async () => {
    const seed = await seedContact('invite-reentry-orphan-mark');
    await db.execute(sql`UPDATE contact_targets SET responded_at=now() WHERE id=${seed.contactId}`);
    expect(await checkTrackA(seed.surveyId, seed.inviteToken)).toMatchObject({
      blocked: true,
      reason: 'token_already_used',
    });
  });
});
