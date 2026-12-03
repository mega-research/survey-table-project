/**
 * 페이지 이동·이탈/복귀 기록이 지운 응답·끝난 응답을 건드리지 않는다 (응답 유실 방지 별건 티켓 90).
 *
 * 응답 화면은 페이지를 넘길 때(stepVisit)와 탭을 숨기거나 돌아올 때(segment) 기록을 보낸다. 관리자가 응답을 지웠거나
 * 응답이 이미 끝난 뒤에도 열려 있던 탭에서 이 기록이 늦게 오면, 전에는 그 행의 페이지 기록·멈춘 쪽·활동 시각이 바뀌었다
 * (이탈 판정·운영 현황이 흔들린다). 실 DB 인 이유: 막는 것이 UPDATE 의 WHERE 라 목으로는 보이지 않는다.
 */
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { surveyResponses, surveys } from '@/db/schema';
import {
  recordStepVisit,
  recordVisibilitySegment,
} from '@/server/survey-response/services/lifecycle';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;

const PAST = new Date('2026-12-01T00:00:00.000Z');
const OLD_VISITS = [{ stepId: 'page:q1', enteredAt: PAST.toISOString(), leftAt: PAST.toISOString() }];

run('페이지 이동·이탈/복귀 기록 — 지운 응답·끝난 응답은 그대로', () => {
  const surveyIds: string[] = [];

  afterAll(async () => {
    for (const id of surveyIds) {
      await db.delete(surveyResponses).where(eq(surveyResponses.surveyId, id));
      await db.delete(surveys).where(eq(surveys.id, id));
    }
  });

  async function seed(row: { status: string; deleted?: boolean; isCompleted?: boolean }): Promise<string> {
    const [survey] = await db
      .insert(surveys)
      .values({ title: '티켓 90', isPublic: true })
      .returning({ id: surveys.id });
    if (!survey) throw new Error('survey 삽입 실패');
    surveyIds.push(survey.id);
    const id = randomUUID();
    await db.execute(sql`
      INSERT INTO survey_responses
        (id, survey_id, session_id, question_responses, is_test, is_completed, status,
         current_step_id, page_visits, last_activity_at, deleted_at)
      VALUES (${id}, ${survey.id}, ${randomUUID()}, '{}'::jsonb, false, ${row.isCompleted === true}, ${row.status},
              'page:q1', ${JSON.stringify(OLD_VISITS)}::jsonb, ${PAST.toISOString()}::timestamptz,
              ${row.deleted ? sql`now()` : sql`NULL`})
    `);
    return id;
  }

  async function read(id: string) {
    const [row] = await db
      .select({
        currentStepId: surveyResponses.currentStepId,
        pageVisits: surveyResponses.pageVisits,
        lastActivityAt: surveyResponses.lastActivityAt,
      })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, id));
    return row;
  }

  it('지운 진행 중 응답 — 페이지 이동·복귀 기록이 아무것도 바꾸지 않는다', async () => {
    const id = await seed({ status: 'in_progress', deleted: true });
    await recordStepVisit({ responseId: id, nextStepId: 'page:q2' });
    await recordVisibilitySegment({ responseId: id, action: 'show' });
    const row = await read(id);
    expect(row?.currentStepId).toBe('page:q1');
    expect(row?.pageVisits).toEqual(OLD_VISITS);
    expect(row?.lastActivityAt.toISOString()).toBe(PAST.toISOString());
  });

  it('지운 진행 중 응답 — 이탈 기록도 마지막 방문을 닫지 않는다', async () => {
    const id = await seed({ status: 'in_progress', deleted: true });
    await db.execute(sql`
      UPDATE survey_responses SET page_visits = ${JSON.stringify([{ stepId: 'page:q1', enteredAt: PAST.toISOString() }])}::jsonb
      WHERE id = ${id}
    `);
    await recordVisibilitySegment({ responseId: id, action: 'hide' });
    const row = await read(id);
    expect((row?.pageVisits as Array<{ leftAt?: string }>)[0]?.leftAt).toBeUndefined();
  });

  it('끝난 응답 — 늦게 온 페이지 이동이 멈춘 쪽·기록·활동 시각을 바꾸지 않는다', async () => {
    const id = await seed({ status: 'completed', isCompleted: true });
    await recordStepVisit({ responseId: id, nextStepId: 'page:q2' });
    const row = await read(id);
    expect(row?.currentStepId).toBe('page:q1');
    expect(row?.pageVisits).toEqual(OLD_VISITS);
    expect(row?.lastActivityAt.toISOString()).toBe(PAST.toISOString());
  });

  it('열린 응답(진행 중·이탈)은 지금처럼 기록한다', async () => {
    for (const status of ['in_progress', 'drop']) {
      const id = await seed({ status });
      await recordStepVisit({ responseId: id, nextStepId: 'page:q2' });
      const row = await read(id);
      expect(row?.currentStepId).toBe('page:q2');
      expect((row?.pageVisits as unknown[]).length).toBe(2);
      expect(row!.lastActivityAt.getTime()).toBeGreaterThan(PAST.getTime());
    }
  });
});
