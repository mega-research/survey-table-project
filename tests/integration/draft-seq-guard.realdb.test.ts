/**
 * draft seq 동시성 가드 실 DB integration test.
 *
 * claimDraftSeq(선점)와 답변 UPDATE 는 별개 문장이라, 그 사이에 더 큰 seq 가 선점·적용되면
 * (지연된 oRPC draft 와 pagehide beacon 의 역순 완료) 낡은 답변이 최신을 덮을 수 있었다.
 * 답변 UPDATE 의 WHERE 에 metadata.draftSeq = 요청 seq 조건을 걸어 0행이면 stale 로
 * 처리한다 — 이 테스트는 "선점은 했지만 적용 전에 추월당한" 상태를 metadata 직접 갱신으로
 * 재현해 가드를 고정한다.
 * 실행 조건: DATABASE_URL 이 로컬일 때만. 선행: pnpm db:setup-test.
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { questions, surveyResponses, surveys } from '@/db/schema';
import { applyDraftAnswersUpdate, saveDraftResponse } from '@/server/survey-response/services/response-draft';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');

describe.skipIf(!isLocalDb)('draft seq 동시성 가드 (real local DB)', () => {
  const createdSurveyIds: string[] = [];

  afterAll(async () => {
    for (const id of createdSurveyIds) {
      await db.delete(surveyResponses).where(eq(surveyResponses.surveyId, id));
      await db.delete(questions).where(eq(questions.surveyId, id));
      await db.delete(surveys).where(eq(surveys.id, id));
    }
  });

  async function seedResponse() {
    const [survey] = await db
      .insert(surveys)
      .values({ title: 'draft-seq-가드', isPublic: true })
      .returning({ id: surveys.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);

    // saveDraftResponse 의 소속 검증이 questions 를 UUID 로 조회한다 — 실제 질문 행 필요
    const [question] = await db
      .insert(questions)
      .values({ surveyId: survey.id, type: 'text', title: 'Q', required: false, order: 0 })
      .returning({ id: questions.id });
    if (!question) throw new Error('question 삽입 실패');

    const [response] = await db
      .insert(surveyResponses)
      .values({
        surveyId: survey.id,
        sessionId: `seq-guard-${Math.floor(Math.random() * 1e9)}`,
        questionResponses: { [question.id]: '최신값' },
        isCompleted: false,
        status: 'in_progress',
      })
      .returning({ id: surveyResponses.id });
    if (!response) throw new Error('response 삽입 실패');
    return { responseId: response.id, questionId: question.id };
  }

  it('선점 이후 더 큰 seq 가 끼어들면 낡은 답변을 쓰지 않고 stale 을 돌려준다', async () => {
    const { responseId, questionId } = await seedResponse();
    // 재현: 이 요청(seq=1)이 claim 을 마친 사이, 다른 요청(seq=2)이 선점+적용까지 끝난 상태
    await db.execute(sql`
      UPDATE survey_responses
      SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '2', true)
      WHERE id = ${responseId}
    `);

    const outcome = await applyDraftAnswersUpdate(db, responseId, [questionId], { [questionId]: '낡은값' }, 1);
    expect(outcome).toBe('stale');

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.questionResponses as Record<string, unknown>)[questionId]).toBe('최신값');
  });

  it('자기 seq 가 그대로면 정상 적용된다', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '3', true)
      WHERE id = ${responseId}
    `);

    const outcome = await applyDraftAnswersUpdate(db, responseId, [questionId], { [questionId]: '새값' }, 3);
    expect(outcome).toBe('applied');

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.questionResponses as Record<string, unknown>)[questionId]).toBe('새값');
  });

  it('종결(완료) 행에 대한 draft 는 stale 이 아니라 concluded 로 구분된다', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses SET status = 'completed', is_completed = true, completed_at = now()
      WHERE id = ${responseId}
    `);

    // 잔여 화면의 늦은 draft — 안내 화면 전환용 concluded 신호
    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: '늦은값' }, seq: 5 }),
    ).resolves.toEqual({ applied: false, concluded: true });

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.questionResponses as Record<string, unknown>)[questionId]).toBe('최신값');
  });

  // 아키텍처 리뷰 D4 — 지운 실응답은 순번이 밀렸어도 선점 전후 모두 저장 불가(CONFLICT)다. stale 로 오면 RPC 가 정상 반환해
  // 저장 불가 안내·실패 보관을 건너뛰고, 화면의 다시 보내기 채널이 그 재시도를 조용히 닫는다.
  it('삭제된 실응답 + 작은 순번 — 선점 단계에서 stale 이 아니라 CONFLICT, 답은 그대로', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET deleted_at = now(),
          metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '900', true)
      WHERE id = ${responseId}
    `);

    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: '늦은값' }, seq: 5 }),
    ).rejects.toThrow('응답을 수정할 수 없습니다.');

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses, metadata: surveyResponses.metadata })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.questionResponses as Record<string, unknown>)[questionId]).toBe('최신값');
    expect((row?.metadata as Record<string, unknown>)['draftSeq']).toBe(900);
  });

  // Codex 리뷰(네 번째 시도) — 지운 실응답이 큰 순번으로 선점에 성공하면 설문 중단 판정이 삭제 판정보다 먼저 와
  // 실패 보관에서 빠졌다. 선점이 지운 실응답을 잡지 않아 순번과 무관하게 저장 불가다.
  it('삭제된 실응답 + 큰 순번 + 설문 중단 — 중단이 아니라 CONFLICT(실패 보관 경로), 순번도 올리지 않는다', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET deleted_at = now(),
          metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '3', true)
      WHERE id = ${responseId}
    `);
    await db.execute(sql`
      UPDATE surveys SET is_paused = true
      WHERE id = (SELECT survey_id FROM survey_responses WHERE id = ${responseId})
    `);

    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: '늦은값' }, seq: 50 }),
    ).rejects.toThrow('응답을 수정할 수 없습니다.');

    const [row] = await db
      .select({ metadata: surveyResponses.metadata })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.metadata as Record<string, unknown>)['draftSeq']).toBe(3);
  });

  it('선점 뒤 추월 + 삭제 — 0행 판정은 삭제를 순번보다 먼저 봐 CONFLICT', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET deleted_at = now(),
          metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '2', true)
      WHERE id = ${responseId}
    `);

    await expect(
      applyDraftAnswersUpdate(db, responseId, [questionId], { [questionId]: '낡은값' }, 1),
    ).rejects.toThrow('응답을 수정할 수 없습니다.');
  });

  it('삭제된 테스트 행 + 작은 순번 — 선점 단계에서 종전대로 stale(시도 소유권을 보기 전)', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET is_test = true, deleted_at = now(),
          metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '900', true)
      WHERE id = ${responseId}
    `);

    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: '늦은값' }, seq: 5 }),
    ).resolves.toEqual({ applied: false });
  });

  it('완료 행 + 큰 순번이 앞섰으면 종전대로 stale — 종결 우선 판정은 하지 않는다(12/04 사용자 결정)', async () => {
    const { responseId, questionId } = await seedResponse();
    await db.execute(sql`
      UPDATE survey_responses
      SET status = 'completed', is_completed = true, completed_at = now(),
          metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), ARRAY['draftSeq'], '900', true)
      WHERE id = ${responseId}
    `);

    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: '늦은값' }, seq: 5 }),
    ).resolves.toEqual({ applied: false });
  });

  it('saveDraftResponse 왕복 — 사다리 정상 적용과 stale 거부가 그대로 동작한다', async () => {
    const { responseId, questionId } = await seedResponse();

    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: 'v-seq2' }, seq: 2 }),
    ).resolves.toEqual({ applied: true });
    await expect(
      saveDraftResponse({ responseId, answers: { [questionId]: 'v-seq1-late' }, seq: 1 }),
    ).resolves.toEqual({ applied: false });

    const [row] = await db
      .select({ questionResponses: surveyResponses.questionResponses })
      .from(surveyResponses)
      .where(eq(surveyResponses.id, responseId));
    expect((row?.questionResponses as Record<string, unknown>)[questionId]).toBe('v-seq2');
  });
});
