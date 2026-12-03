import { describe, expect, it } from 'vitest';

import {
  type VerdictMaterials,
  isQuestionAnswered,
  isQuestionRequired,
  judgeStep,
} from '@/features/survey-response/lib/blocking-verdict';
import { CHANGE_CONFIRM_KEY } from '@/lib/survey/change-confirmation';
import type { Question } from '@/types/survey';

function text(id: string, overrides: Partial<Question> = {}): Question {
  return { id, type: 'text', title: id, required: false, order: 0, ...overrides } as Question;
}

/** 10~100 숫자 단답 — 범위 밖이면 차단형 검증 이슈 */
function rangedNumber(id: string, overrides: Partial<Question> = {}): Question {
  return text(id, { inputType: 'number', numberFormat: { min: 10, max: 100 }, ...overrides });
}

/** 상세 기재가 필요한 보기 하나짜리 필수 radio */
function radioWithDetail(id: string): Question {
  return {
    id,
    type: 'radio',
    title: id,
    required: true,
    order: 0,
    options: [{ id: `${id}-other`, value: 'other', label: '기타', allowTextInput: true }],
  } as Question;
}

function materials(questions: Question[], overrides: Partial<VerdictMaterials> = {}): VerdictMaterials {
  return {
    questions,
    responses: {},
    optionTextsByQuestion: {},
    contactAttrs: {},
    answerQuotes: {},
    lookups: [],
    priorAnswers: null,
    confirmPriorAnswers: null,
    quotaGate: null,
    locale: 'ko',
    traversedQuestionIds: new Set(questions.map((q) => q.id)),
    ...overrides,
  };
}

describe('judgeStep — 순서', () => {
  it('막는 것이 없으면 통과다', () => {
    const qs = [text('a', { required: true }), rangedNumber('b')];
    const verdict = judgeStep(qs, materials(qs, { responses: { a: '답', b: '50' } }));
    expect(verdict.block).toBeNull();
  });

  it('변동 확인이 필수보다 먼저다', () => {
    const qs = [text('a', { required: true }), text('b')];
    const verdict = judgeStep(
      qs,
      materials(qs, { confirmPriorAnswers: { b: '작년' }, responses: {} }),
    );
    expect(verdict.block).toEqual({ kind: 'change-confirm', questionId: 'b' });
    expect(verdict.unansweredRequiredIds).toEqual(['a']);
  });

  it('필수가 차단형 검증보다 먼저고, 빠진 필수 전부를 낸다', () => {
    const qs = [rangedNumber('a'), text('b', { required: true }), text('c', { required: true })];
    const verdict = judgeStep(qs, materials(qs, { responses: { a: '5' } }));
    expect(verdict.block).toEqual({
      kind: 'required',
      questionIds: ['b', 'c'],
      withNumericNotice: false,
    });
    expect([...verdict.numericIssuesByQuestion.keys()]).toEqual(['a']);
  });

  it('필수에서 막힌 첫 문항에 차단형 검증 이슈도 있으면 그 안내를 함께 켠다(상세 기재 누락)', () => {
    const qs = [radioWithDetail('a')];
    const verdict = judgeStep(
      qs,
      materials(qs, { responses: { a: 'other' }, optionTextsByQuestion: { a: { 'a-other': '' } } }),
    );
    expect(verdict.block).toEqual({ kind: 'required', questionIds: ['a'], withNumericNotice: true });
  });

  it('차단형 검증은 첫 위반 문항을 낸다', () => {
    const qs = [text('a'), rangedNumber('b'), rangedNumber('c')];
    const verdict = judgeStep(qs, materials(qs, { responses: { b: '5', c: '500' } }));
    expect(verdict.block).toEqual({ kind: 'numeric', questionId: 'b' });
    expect([...verdict.numericIssuesByQuestion.keys()]).toEqual(['b', 'c']);
  });
});

describe('judgeStep — 확인 대기 문항', () => {
  it('확인 대기 문항은 필수와 차단형 검증의 대상이 아니다', () => {
    const qs = [rangedNumber('a', { required: true })];
    const responses = { a: '5' };
    const verdict = judgeStep(qs, materials(qs, { confirmPriorAnswers: { a: '5' }, responses }));
    expect([...verdict.awaitingConfirmationIds]).toEqual(['a']);
    expect(verdict.unansweredRequiredIds).toEqual([]);
    expect(verdict.numericIssuesByQuestion.size).toBe(0);
    expect(verdict.block).toEqual({ kind: 'change-confirm', questionId: 'a' });
  });

  it('밝히고 나면 두 검증의 대상으로 돌아온다', () => {
    const qs = [rangedNumber('a', { required: true })];
    const verdict = judgeStep(
      qs,
      materials(qs, {
        confirmPriorAnswers: { a: '5' },
        responses: { a: '5', [CHANGE_CONFIRM_KEY]: { a: 'changed' } },
      }),
    );
    expect(verdict.awaitingConfirmationIds.size).toBe(0);
    expect(verdict.block).toEqual({ kind: 'numeric', questionId: 'a' });
  });
});

describe('필수 · 충족 술어', () => {
  it('쿼터 게이트 문항은 필수로 친다', () => {
    const gate = { questionIds: ['a'] } as unknown as VerdictMaterials['quotaGate'];
    expect(isQuestionRequired(text('a'), null)).toBe(false);
    expect(isQuestionRequired(text('a'), gate)).toBe(true);
    expect(isQuestionRequired(text('b'), gate)).toBe(false);
  });

  it('상세 기재가 빈 보기는 답으로 치지 않는다', () => {
    const q = radioWithDetail('a');
    const m = materials([q], { responses: { a: 'other' } });
    expect(isQuestionAnswered(q, { ...m, optionTextsByQuestion: { a: { 'a-other': '' } } })).toBe(false);
    expect(isQuestionAnswered(q, { ...m, optionTextsByQuestion: { a: { 'a-other': '내용' } } })).toBe(
      true,
    );
  });
});
