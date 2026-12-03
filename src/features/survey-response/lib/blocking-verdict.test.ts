import { describe, expect, it } from 'vitest';

import {
  type VerdictMaterials,
  buildValidationCtx,
  isQuestionAnswered,
  isQuestionRequired,
  judgeStep,
} from '@/features/survey-response/lib/blocking-verdict';
import { collectTableSoftWarnings } from '@/features/survey-response/lib/numeric-validation';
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

/**
 * Q8 — 칸 조건을 화면과 같은 재료로. 명단 「지역」= 서울인데 앞 문항(인용 이름 「지역」)에서 부산을 골랐다.
 * 화면(useBranchEvalCtx)은 명단 값 위에 인용값을 얹어(인용 우선) 행 조건을 푼다.
 */
describe('judgeStep — 칸 조건의 재료 (Q8)', () => {
  const regionIs = (value: string) => ({
    logicType: 'AND' as const,
    conditions: [
      {
        id: `region-${value}`,
        sourceQuestionId: '',
        conditionType: 'expression' as const,
        expressionConfig: {
          clauses: [
            {
              kind: 'comparison' as const,
              comparison: {
                left: { kind: 'attr' as const, attrsKey: '지역' },
                op: '==' as const,
                right: { kind: 'literal' as const, value },
              },
            },
          ],
          joinOps: [],
        },
        logicType: 'AND' as const,
      },
    ],
  });
  function regionTable(rowCondition: ReturnType<typeof regionIs>): Question {
    return {
      id: 't',
      type: 'table',
      title: '표',
      required: false,
      order: 0,
      tableColumns: [{ id: 'col', label: '값' }],
      tableRowsData: [
        { id: 'r1', label: '항상', cells: [{ id: 'c1', type: 'input', content: '', required: true }] },
        {
          id: 'r2',
          label: '조건 행',
          displayCondition: rowCondition,
          cells: [{ id: 'c2', type: 'input', content: '', required: true }],
        },
      ],
    } as Question;
  }
  const seoulAttrsBusanQuote = { contactAttrs: { 지역: '서울' }, answerQuotes: { 지역: '부산' } };

  it('시나리오 D — 화면에 보이는 행(인용값이 맞힌 조건)의 빈 필수 칸을 검사한다', () => {
    const t = regionTable(regionIs('부산'));
    const verdict = judgeStep(
      [t],
      materials([t], { responses: { t: { c1: '값' } }, ...seoulAttrsBusanQuote }),
    );
    expect(verdict.block).toEqual({ kind: 'numeric', questionId: 't' });
    expect(verdict.numericIssuesByQuestion.get('t')?.[0]?.cellIds).toEqual(['c2']);
  });

  it('시나리오 E — 화면에 없는 행(명단 값만 맞힌 조건)의 빈 필수 칸으로 막지 않는다', () => {
    const t = regionTable(regionIs('서울'));
    const verdict = judgeStep(
      [t],
      materials([t], { responses: { t: { c1: '값' } }, ...seoulAttrsBusanQuote }),
    );
    expect(verdict.block).toBeNull();
  });

  it('경고만 하는 제약도 같은 조립으로 — 화면에 없는 행의 칸에는 노란 안내가 뜨지 않는다', () => {
    const t = {
      ...regionTable(regionIs('서울')),
      sumConstraints: [
        { id: 'w', cellIds: ['c2'], operator: 'gte', target: 10, severity: 'warn', errorMessage: '경고' },
      ],
    } as unknown as Question;
    const responses = { t: { c1: '값', c2: '5' } };
    const base = { questions: [t], responses, lookups: [] };
    expect(
      collectTableSoftWarnings(t, responses.t, buildValidationCtx({ ...base, ...seoulAttrsBusanQuote }, 't')),
    ).toEqual([]);
    // 인용값이 없으면 행이 보이므로 경고가 뜬다
    expect(
      collectTableSoftWarnings(
        t,
        responses.t,
        buildValidationCtx({ ...base, contactAttrs: { 지역: '서울' }, answerQuotes: {} }, 't'),
      ),
    ).toHaveLength(1);
  });

  it('인용값이 없으면 명단 값으로 푼다', () => {
    const t = regionTable(regionIs('서울'));
    const verdict = judgeStep(
      [t],
      materials([t], { responses: { t: { c1: '값' } }, contactAttrs: { 지역: '서울' } }),
    );
    expect(verdict.block).toEqual({ kind: 'numeric', questionId: 't' });
  });
});

describe('judgeStep — 수식 · 프리필 잠금은 명단 값만 (Q8)', () => {
  it('합계 제약의 수식은 인용값이 아니라 명단 값을 읽는다', () => {
    const t = {
      id: 't',
      type: 'table',
      title: '표',
      required: false,
      order: 0,
      tableRowsData: [
        {
          id: 'r1',
          cells: [
            { id: 'c1', type: 'input', content: '', inputType: 'number' },
            { id: 'c2', type: 'input', content: '', inputType: 'number' },
          ],
        },
      ],
      sumConstraints: [
        { id: 's1', cellIds: ['c1', 'c2'], operator: 'lte', target: 0, targetExpr: { kind: 'attr', attrsKey: '예산' } },
      ],
    } as unknown as Question;
    const responses = { t: { c1: '60', c2: '40' } };
    // 명단 예산 120 이면 통과 — 같은 이름의 인용값(50)이 끼어들면 막힌다
    expect(
      judgeStep([t], materials([t], { responses, contactAttrs: { 예산: '120' }, answerQuotes: { 예산: '50' } }))
        .block,
    ).toBeNull();
  });

  it('토큰 프리필 잠금은 인용값으로 생기지 않는다 — 명단 값이 없으면 형식 검사를 한다', () => {
    const q = text('mail', { inputType: 'email', defaultValueTemplate: '{{메일}}' });
    const responses = { mail: '주소아님' };
    expect(
      judgeStep([q], materials([q], { responses, answerQuotes: { 메일: '주소아님' } })).block,
    ).toEqual({ kind: 'numeric', questionId: 'mail' });
    // 명단 값이 있으면 잠긴 칸이라 검사하지 않는다(지금과 같다)
    expect(
      judgeStep([q], materials([q], { responses, contactAttrs: { 메일: '주소아님' } })).block,
    ).toBeNull();
  });
});
