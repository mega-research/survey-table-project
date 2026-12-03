import { describe, expect, it } from 'vitest';

import { savBufferFor } from '@tests/helpers/export-variable-plan';

import { isSpssVarNameError } from '@/lib/spss/variable-name-guard';
import type { Question, QuestionGroup, SurveySubmission } from '@/types/survey';

/**
 * .sav 의 공유 변수명 (CONTEXT.md 「공유 변수명」, ADR 0034) — 언어 묶음 정보가 있으면 같은 변수명이
 * 한 변수가 되어 변수명 가드를 통과하고, 없으면 지금처럼 중복으로 막힌다.
 */

const text = (id: string, order: number, groupId: string): Question => ({
  id,
  groupId,
  type: 'text',
  title: id,
  required: false,
  order,
  questionCode: 'Q1',
  isCustomSpssVarName: true,
});

/** 언어 문항 — 내보내기 변수 계획이 이 문항과 그룹으로 언어 묶음을 푼다 */
const LANG = {
  id: 'lang',
  type: 'radio',
  title: '언어',
  required: false,
  order: 30,
  questionCode: 'LANG',
  options: [
    { id: 'l1', label: '한국어', value: '1', locale: 'ko' },
    { id: 'l2', label: '中文', value: '2', locale: 'zh' },
  ],
} as Question;
const QUESTIONS = [text('ko-q1', 1, 'g-ko'), text('zh-q1', 11, 'g-zh'), LANG];
const langMatch = (value: string) => ({
  id: `c-${value}`,
  sourceQuestionId: 'lang',
  conditionType: 'value-match',
  requiredValues: [value],
  logicType: 'AND',
});
const GROUPS = [
  { id: 'g-ko', surveyId: 's', name: 'ko', order: 1, displayCondition: { conditions: [langMatch('1')], logicType: 'AND' } },
  { id: 'g-zh', surveyId: 's', name: 'zh', order: 2, displayCondition: { conditions: [langMatch('2')], logicType: 'AND' } },
] as QuestionGroup[];

const SUBMISSIONS = [
  { id: 'r-ko', questionResponses: { 'ko-q1': '가' } },
  { id: 'r-zh', questionResponses: { 'zh-q1': '甲' } },
].map(
  (s) =>
    ({
      ...s,
      surveyId: 's',
      isCompleted: true,
      startedAt: new Date('2026-10-27T00:00:00Z'),
      updatedAt: new Date('2026-10-27T00:00:00Z'),
    }) as SurveySubmission,
);

describe('generateSavBuffer — 공유 변수명', () => {
  it('언어 묶음 정보가 있으면 같은 변수명이 한 변수로 만들어진다', async () => {
    const buffer = await savBufferFor(QUESTIONS, SUBMISSIONS, { groups: GROUPS });
    expect(buffer.length).toBeGreaterThan(0);
  });

  it('언어 묶음 정보가 없으면 중복 변수명으로 막힌다', async () => {
    const error = await savBufferFor(QUESTIONS, SUBMISSIONS).catch((e: unknown) => e);
    expect(isSpssVarNameError(error)).toBe(true);
  });
});
