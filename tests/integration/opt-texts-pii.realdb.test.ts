/**
 * 보기형 표의 개인정보 입력 칸 — 기타·상세 기재 사이드카(`__optTexts__`)에 실리는 값도 암호화·파기된다 (2026-12-03).
 *
 * 보기형 표(radio·checkbox 를 표로 그린 문항)의 입력 칸 값은 문항 답이 아니라 사이드카에 칸 id 로 실린다. 전에는 저장 암호화가
 * 최상위 문항 키만 봐서 평문으로 남았고, 파기 스윕(0143)도 그 깊이를 보지 않았다(0179 가 더한다).
 * 실 DB 인 이유: 대상 칸 조회(loadPiiTargets)와 스윕 함수가 SQL 이다.
 */
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import { contactPriorAnswers, contactTargets, questions, surveyResponses, surveys } from '@/db/schema';
import { decryptQuestionResponses, encryptAnswerValue, isEncryptedAnswerValue } from '@/lib/crypto/response-pii';
import { readPriorAnswerRow } from '@/server/read-models/contact-prior-answers';
import { saveDraftResponse } from '@/server/survey-response/services/response-draft';

const run = process.env['RUN_REALDB'] === '1' ? describe : describe.skip;
const MARKER = '[개인정보 파기됨]';

run('보기형 표 개인정보 입력 칸 — 사이드카 암호화·파기', () => {
  const surveyIds: string[] = [];

  afterAll(async () => {
    for (const id of surveyIds) {
      await db.delete(contactTargets).where(eq(contactTargets.surveyId, id));
      await db.delete(surveyResponses).where(eq(surveyResponses.surveyId, id));
      await db.delete(questions).where(eq(questions.surveyId, id));
      await db.delete(surveys).where(eq(surveys.id, id));
    }
  });

  it('중간 저장은 개인정보 칸 글자만 암호문으로 남기고, 읽으면 풀리며, 보관기한이 지나면 파기된다', async () => {
    const [survey] = await db
      .insert(surveys)
      .values({ title: '보기형 표 개인정보', isPublic: true })
      .returning({ id: surveys.id });
    if (!survey) throw new Error('survey 삽입 실패');
    surveyIds.push(survey.id);
    const [question] = await db
      .insert(questions)
      .values({
        surveyId: survey.id,
        type: 'radio',
        title: '연락 방법',
        required: false,
        order: 0,
        tableRowsData: [
          {
            id: 'r1',
            label: '전화',
            cells: [
              { id: 'c-phone', content: '', type: 'input', piiEncrypted: true },
              { id: 'c-note', content: '', type: 'input' },
            ],
          },
        ],
      })
      .returning({ id: questions.id });
    if (!question) throw new Error('question 삽입 실패');
    const [response] = await db
      .insert(surveyResponses)
      .values({
        surveyId: survey.id,
        sessionId: `opt-pii-${Math.floor(Math.random() * 1e9)}`,
        questionResponses: {},
        isCompleted: false,
        status: 'in_progress',
      })
      .returning({ id: surveyResponses.id });
    if (!response) throw new Error('response 삽입 실패');

    await saveDraftResponse({
      responseId: response.id,
      answers: { __optTexts__: { [question.id]: { 'c-phone': '010-1234-5678', 'c-note': '메모' } } },
    });

    const read = async () => {
      const [row] = await db
        .select({ questionResponses: surveyResponses.questionResponses })
        .from(surveyResponses)
        .where(eq(surveyResponses.id, response.id));
      return row?.questionResponses as Record<string, unknown>;
    };
    const stored = await read();
    const side = stored['__optTexts__'] as Record<string, Record<string, string>>;
    expect(isEncryptedAnswerValue(side[question.id]!['c-phone'])).toBe(true);
    expect(side[question.id]!['c-note']).toBe('메모');
    expect(decryptQuestionResponses(stored)['__optTexts__']).toEqual({
      [question.id]: { 'c-phone': '010-1234-5678', 'c-note': '메모' },
    });

    await db
      .update(surveys)
      .set({ piiRetentionUntil: new Date(Date.now() - 24 * 60 * 60 * 1000) })
      .where(eq(surveys.id, survey.id));
    await db.execute(sql`SELECT sweep_expired_pii()`);
    expect((await read())['__optTexts__']).toEqual({
      [question.id]: { 'c-phone': MARKER, 'c-note': '메모' },
    });
  });

  it('이월 응답의 사이드카 칸·문항 자리 암호문도 파기되고, 이월 조회는 파기 표식을 넘기지 않는다', async () => {
    const [survey] = await db
      .insert(surveys)
      .values({ title: '이월 사이드카 파기', isPublic: true, piiRetentionUntil: new Date(Date.now() - 86_400_000) })
      .returning({ id: surveys.id });
    if (!survey) throw new Error('survey 삽입 실패');
    surveyIds.push(survey.id);
    const [target] = await db
      .insert(contactTargets)
      .values({ surveyId: survey.id, resid: 1, isTest: false, inviteCode: crypto.randomUUID() })
      .returning({ id: contactTargets.id });
    if (!target) throw new Error('target 삽입 실패');
    await db.insert(contactPriorAnswers).values({
      contactTargetId: target.id,
      answers: {
        __optTexts__: {
          'q-choice': { 'c-phone': encryptAnswerValue('010-1234-5678'), 'c-note': '메모' },
          'q-odd': encryptAnswerValue('문항 자리 암호문'),
          // 접두사만 같은 평문 기재 — 암호문이 아니라 파기하지 않는다.
          'q-plain': { 'opt-1': 'v2: 기존 포장을 유지' },
        },
      },
    });

    await db.execute(sql`SELECT sweep_expired_pii()`);
    const [row] = await db
      .select({ answers: contactPriorAnswers.answers, updatedAt: contactPriorAnswers.updatedAt })
      .from(contactPriorAnswers)
      .where(eq(contactPriorAnswers.contactTargetId, target.id));
    expect(row?.answers).toEqual({
      __optTexts__: {
        'q-choice': { 'c-phone': MARKER, 'c-note': '메모' },
        'q-odd': MARKER,
        'q-plain': { 'opt-1': 'v2: 기존 포장을 유지' },
      },
    });
    // 두 번째 스윕은 행을 건드리지 않는다(표식은 암호문이 아니다).
    await db.execute(sql`SELECT sweep_expired_pii()`);
    const [again] = await db
      .select({ updatedAt: contactPriorAnswers.updatedAt })
      .from(contactPriorAnswers)
      .where(eq(contactPriorAnswers.contactTargetId, target.id));
    expect(again?.updatedAt.getTime()).toBe(row?.updatedAt.getTime());

    expect(readPriorAnswerRow(row?.answers)).toEqual({
      __optTexts__: { 'q-choice': { 'c-note': '메모' }, 'q-plain': { 'opt-1': 'v2: 기존 포장을 유지' } },
    });
  });
});
