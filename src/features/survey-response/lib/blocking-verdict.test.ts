import { describe, expect, it } from 'vitest';

import {
  type VerdictMaterials,
  buildValidationCtx,
  collectBlockedCellIds,
  isQuestionAnswered,
  isQuestionRequired,
  judgePath,
  judgeStep,
} from '@/features/survey-response/lib/blocking-verdict';
import { collectTableSoftWarnings } from '@/features/survey-response/lib/numeric-validation';
import { CHANGE_CONFIRM_KEY } from '@/lib/survey/change-confirmation';
import type { Question } from '@/types/survey';
import { buildRenderSteps } from '@/utils/group-ordering';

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

/** 쪽 나눔을 넣은 설문 — 각 배열이 한 쪽 */
function pages(...pageQuestions: Question[][]): Question[] {
  let order = 0;
  return pageQuestions.flatMap((page) =>
    page.map((q, i) => ({ ...q, order: order++, ...(i === 0 && order > 1 ? { pageBreakBefore: true } : {}) })),
  );
}
function scope(questions: Question[], adminEdit = false) {
  return {
    steps: buildRenderSteps(questions, []),
    groups: [],
    evalCtx: { responses: {}, contactAttrs: {}, lookups: [] },
    adminEdit,
  };
}

describe('judgePath — 제출도 지나온 쪽 전체에 「다음」과 같은 순서 (Q7)', () => {
  it('시나리오 A — 앞쪽의 밝히지 않은 변동 확인 문항으로 막는다', () => {
    const qs = pages([text('p1')], [text('p2')]);
    const m = materials(qs, { confirmPriorAnswers: { p1: '작년' }, responses: { p2: '답' } });
    expect(judgePath(scope(qs), m)).toEqual({
      stepIndex: 0,
      block: { kind: 'change-confirm', questionId: 'p1' },
    });
  });

  it('시나리오 B — 확인 대기인 빈 필수 문항은 필수가 아니라 변동 확인 사유로 나온다', () => {
    const qs = pages([text('p1', { required: true })], [text('p2')]);
    const m = materials(qs, { confirmPriorAnswers: { p1: '작년' } });
    expect(judgePath(scope(qs), m)?.block).toEqual({ kind: 'change-confirm', questionId: 'p1' });
  });

  it('확인 대기인 표 문항은 제출에서도 차단형 검증에 걸리지 않는다', () => {
    const qs = pages([rangedNumber('p1')], [text('p2')]);
    const m = materials(qs, {
      confirmPriorAnswers: { p1: '5' },
      responses: { p1: '5', [CHANGE_CONFIRM_KEY]: {} },
    });
    expect(judgePath(scope(qs), m)?.block.kind).toBe('change-confirm');
  });

  it('시나리오 C — 막힌 쪽의 빠진 필수 전부를 강조 대상으로 낸다', () => {
    const qs = pages([text('a', { required: true }), text('b', { required: true })], [text('c')]);
    expect(judgePath(scope(qs), materials(qs, { responses: { c: '답' } }))).toEqual({
      stepIndex: 0,
      block: { kind: 'required', questionIds: ['a', 'b'], withNumericNotice: false },
    });
  });

  it('처음 막히는 쪽을 낸다 — 뒤쪽의 빈 필수보다 앞쪽의 범위 위반이 먼저다', () => {
    const qs = pages([rangedNumber('a')], [text('b', { required: true })]);
    expect(judgePath(scope(qs), materials(qs, { responses: { a: '5' } }))).toEqual({
      stepIndex: 0,
      block: { kind: 'numeric', questionId: 'a' },
    });
  });

  it('여러 쪽에서 결과는 처음 막힌 쪽의 쪽 범위 결과와 같다', () => {
    const qs = pages([text('a')], [text('b', { required: true }), rangedNumber('c')], [text('d')]);
    const m = materials(qs, { responses: { a: '답', c: '500' } });
    const steps = buildRenderSteps(qs, []);
    const second = steps[1]!.items.map((item) => item.question);
    expect(judgePath(scope(qs), m)).toEqual({ stepIndex: 1, block: judgeStep(second, m).block });
  });

  it('한 쪽짜리 경로에서 두 범위의 결과가 같다', () => {
    const qs = [text('a', { required: true }), rangedNumber('b')];
    for (const responses of [{}, { a: '답', b: '5' }, { a: '답', b: '50' }]) {
      const m = materials(qs, { responses });
      expect(judgePath(scope(qs), m)?.block ?? null).toEqual(judgeStep(qs, m).block);
    }
  });

  it('표시 조건으로 숨은 문항은 대상이 아니다', () => {
    const hidden = text('h', {
      required: true,
      displayCondition: {
        logicType: 'AND',
        conditions: [
          {
            id: 'c',
            enabled: true,
            logicType: 'AND',
            conditionType: 'value-match',
            sourceQuestionId: 'a',
            requiredValues: ['보여줘'],
          },
        ],
      },
    } as Partial<Question>);
    const qs = pages([text('a')], [hidden]);
    expect(judgePath(scope(qs), materials(qs, { responses: { a: '아님' } }))).toBeNull();
  });
});

describe('judgePath — 관리자 응답 수정 (완화 정책 무변경)', () => {
  it('빈 필수는 경고 없이 통과한다', () => {
    const qs = pages([text('a', { required: true })], [text('b', { required: true })]);
    expect(judgePath(scope(qs, true), materials(qs))).toBeNull();
  });

  it('형식 불일치처럼 완화할 수 있는 것은 통과한다', () => {
    const qs = [text('mail', { inputType: 'email' })];
    const m = materials(qs, { responses: { mail: '주소아님' } });
    expect(judgeStep(qs, m).block?.kind).toBe('numeric');
    expect(judgePath(scope(qs, true), m)).toBeNull();
  });

  it('값이 든 칸의 범위 위반은 막는다', () => {
    const qs = pages([text('a', { required: true })], [rangedNumber('b')]);
    expect(judgePath(scope(qs, true), materials(qs, { responses: { b: '5' } }))).toEqual({
      stepIndex: 1,
      block: { kind: 'numeric', questionId: 'b' },
    });
  });
});

describe('judgePath — 훅의 제출 검증에서 옮겨 온 것', () => {
  it('쿼터 게이트 문항도 제출 전에 필수로 막는다', () => {
    const qs = pages([text('gate')], [text('b')]);
    const gate = { questionIds: ['gate'] } as unknown as VerdictMaterials['quotaGate'];
    expect(judgePath(scope(qs), materials(qs, { quotaGate: gate, responses: { b: '답' } }))).toEqual({
      stepIndex: 0,
      block: { kind: 'required', questionIds: ['gate'], withNumericNotice: false },
    });
  });

  it('편집 중인 상세 기재를 경로 판정에도 쓴다 — 표의 필수 칸 상세 기재가 채워졌으면 통과', () => {
    const t = {
      id: 't',
      type: 'table',
      title: '선택 표',
      required: false,
      order: 0,
      tableRowsData: [
        {
          id: 'row-1',
          label: '행',
          cells: [
            {
              id: 'required-radio',
              type: 'radio',
              content: '',
              required: true,
              radioOptions: [
                { id: 'detail-option', value: 'detail-value', label: '기타', allowTextInput: true },
              ],
            },
          ],
        },
      ],
    } as Question;
    const responses = { t: { 'required-radio': 'detail-value' } };
    expect(
      judgePath(
        scope([t]),
        materials([t], { responses, optionTextsByQuestion: { t: { 'detail-option': '유효한 상세기입' } } }),
      ),
    ).toBeNull();
    expect(judgePath(scope([t]), materials([t], { responses }))?.block.kind).toBe('numeric');
  });

  it('관리자 수정 — 필수 셀 누락(required-cells)만 있으면 통과한다', () => {
    const t = {
      id: 't',
      type: 'table',
      title: '표',
      required: false,
      order: 0,
      tableRowsData: [
        {
          id: 'row-1',
          label: '행',
          cells: [
            { id: 'required-input', type: 'input', content: '', required: true },
            { id: 'note', type: 'input', content: '' },
          ],
        },
      ],
    } as Question;
    // 표를 건드렸고(다른 칸에 값) 필수 칸이 비었다 — 응답자에게는 required-cells 차단
    const m = materials([t], { responses: { t: { note: '메모' } } });
    expect(judgeStep([t], m).block?.kind).toBe('numeric');
    expect(judgePath(scope([t], true), m)).toBeNull();
  });
});

/**
 * 화면 테스트에서 옮겨 온 것 (Q4, 티켓 04) — 응답 화면 전체를 그려 「막는가 · 넘어가는가」만 보던 것들.
 * 막혔을 때의 안내 · 강조 · 착지 · 버튼은 남은 화면 테스트가 본다(옮긴 목록은 `.scratch/blocking-verdict/issues/04`).
 */
describe('변동 확인 — 옛 change-confirmation-flow 에서', () => {
  const prior = { p: '작년 답' };

  it('「같음」으로 밝힌 문항은 막지 않는다 — 응답 필수 여부와 무관하다', () => {
    const qs = [text('p'), text('n')];
    const m = materials(qs, {
      confirmPriorAnswers: prior,
      responses: { p: '작년 답', [CHANGE_CONFIRM_KEY]: { p: 'same' } },
    });
    expect(judgeStep(qs, m).block).toBeNull();
  });

  it('잠긴 필수 문항은 필수가 아니라 변동 확인으로 막는다', () => {
    const qs = [text('p', { required: true }), text('n')];
    const verdict = judgeStep(qs, materials(qs, { confirmPriorAnswers: prior }));
    expect(verdict.block).toEqual({ kind: 'change-confirm', questionId: 'p' });
    expect(verdict.unansweredRequiredIds).toEqual([]);
  });

  it('밝히고 나면 복사된 이월 값이 필수를 충족한다', () => {
    const qs = [text('p', { required: true })];
    const m = materials(qs, {
      confirmPriorAnswers: prior,
      responses: { p: '작년 답', [CHANGE_CONFIRM_KEY]: { p: 'same' } },
    });
    expect(judgeStep(qs, m).block).toBeNull();
  });

  it('스위치가 꺼져 있으면(확인용 이월 없음) 프리필된 이월 값을 밝히지 않아도 막지 않는다', () => {
    const qs = [text('p'), text('n')];
    const verdict = judgeStep(
      qs,
      materials(qs, { priorAnswers: prior, confirmPriorAnswers: null, responses: { p: '작년 답' } }),
    );
    expect(verdict.unconfirmedIds).toEqual([]);
    expect(verdict.block).toBeNull();
  });
});

describe('필수 보기의 상세 기재 — 옛 survey-response-flow-required-option-text 에서', () => {
  function detailRadio(required: boolean): Question {
    return { ...radioWithDetail('a'), required };
  }
  function withDetail(q: Question, detail: string) {
    return materials([q], { responses: { a: 'other' }, optionTextsByQuestion: { a: { 'a-other': detail } } });
  }

  it.each(['', '   '])('필수 보기의 상세 기재가 %j 이면 필수로 막는다', (detail) => {
    const q = detailRadio(true);
    expect(judgeStep([q], withDetail(q, detail)).block?.kind).toBe('required');
  });

  it('상세 기재가 유효하면 통과한다', () => {
    const q = detailRadio(true);
    expect(judgeStep([q], withDetail(q, '상세 내용')).block).toBeNull();
  });

  it('필수가 아닌 문항은 상세 기재가 공백이어도 통과한다', () => {
    const q = detailRadio(false);
    expect(judgeStep([q], withDetail(q, '   ')).block).toBeNull();
  });

  it('마지막 쪽(제출)도 공백 상세 기재를 필수로 막는다', () => {
    const q = detailRadio(true);
    expect(judgePath(scope([q]), withDetail(q, '   '))).toEqual({
      stepIndex: 0,
      block: { kind: 'required', questionIds: ['a'], withNumericNotice: true },
    });
  });
});

describe('그 밖의 사유 — 옛 화면 테스트에서', () => {
  it('관리자 수정 — 형식이 맞으면 쪽에서도 저장에서도 막지 않는다 (input-format-admin-edit)', () => {
    const qs = [text('mobile', { inputType: 'mobile' })];
    const m = materials(qs, { responses: { mobile: '010-1234-5678' } });
    expect(judgeStep(qs, m).block).toBeNull();
    expect(judgePath(scope(qs, true), m)).toBeNull();
  });

  it('응답 품질 검사 — 비워 둔 선택 문항은 막지 않는다, 미입력은 필수 판정 소관이다 (text-quality-flow)', () => {
    const q = {
      ...text('opinion'),
      type: 'textarea',
      textValidation: { minLength: 10, rejectMeaningless: true },
    } as Question;
    expect(judgeStep([q], materials([q])).block).toBeNull();
    expect(judgeStep([q], materials([q], { responses: { opinion: 'ㅋㅋㅋ' } })).block).toEqual({
      kind: 'numeric',
      questionId: 'opinion',
    });
  });

  it('텍스트형 쿼터 대상 칸 — 다른 칸만 채우면 필수로 막고, 대상 칸을 채우면 통과한다 (quota-text-target-gate-flow)', () => {
    // 셀 필수가 없는 표 — 객체에 키가 하나라도 있으면 답한 것으로 보던 회귀를 막는다.
    const t = {
      id: 't',
      type: 'table',
      title: '일반 현황',
      required: false,
      order: 0,
      tableColumns: [{ id: 'col', label: '내용' }],
      tableRowsData: [
        { id: 'r-name', label: '기업명', cells: [{ id: 'c-name', type: 'input', content: '' }] },
        { id: 'r-addr', label: '주소', cells: [{ id: 'c-sido', type: 'input', content: '' }] },
      ],
    } as Question;
    const gate = { questionIds: ['t'], cellIdsByQuestion: { t: ['c-sido'] } };
    expect(
      judgeStep([t], materials([t], { quotaGate: gate, responses: { t: { 'c-name': '메가리서치' } } }))
        .block,
    ).toEqual({ kind: 'required', questionIds: ['t'], withNumericNotice: false });
    expect(
      judgeStep(
        [t],
        materials([t], { quotaGate: gate, responses: { t: { 'c-name': '메가리서치', 'c-sido': '경기도' } } }),
      ).block,
    ).toBeNull();
  });
});

describe('collectBlockedCellIds — 운영 도구가 싣는 막은 칸', () => {
  /** 텍스트형 쿼터 대상 칸(c-sido)과 필수 보기 그룹(g1)이 한 표에 있다 */
  function mixedTable(): Question {
    return {
      id: 't',
      type: 'radio',
      title: '혼합 표',
      required: true,
      order: 0,
      choiceGroups: [{ id: 'g1', type: 'radio', groupKey: 'rad1', label: '만족도' }],
      tableColumns: [
        { id: 'c0', label: '항목' },
        { id: 'c1', label: '1' },
        { id: 'c2', label: '2' },
      ],
      tableRowsData: [
        {
          id: 'r1',
          cells: [
            { id: 'r1c0', type: 'text', content: '만족' },
            { id: 'g1-a', type: 'choice_opt', content: '1', choiceGroupId: 'g1' },
            { id: 'g1-b', type: 'choice_opt', content: '2', choiceGroupId: 'g1' },
          ],
        },
        { id: 'r2', cells: [{ id: 'c-sido', type: 'input', content: '' }] },
      ],
    } as unknown as Question;
  }
  const gate = { questionIds: ['t'], cellIdsByQuestion: { t: ['c-sido'] } };

  it('쿼터 대상 칸을 채우고 보기 그룹을 비웠으면 그룹 칸만 낸다', () => {
    const t = mixedTable();
    const m = materials([t], { quotaGate: gate, responses: { t: { 'c-sido': '경기도' } } });
    const block = judgeStep([t], m).block;
    expect(block?.kind).toBe('required');
    expect(collectBlockedCellIds(block!, new Map(), m)).toEqual(['g1-a', 'g1-b']);
  });

  it('보기 그룹을 고르고 쿼터 대상 칸을 비웠으면 대상 칸만 낸다', () => {
    const t = mixedTable();
    const m = materials([t], { quotaGate: gate, responses: { t: { rad1: 'g1-a' } } });
    const block = judgeStep([t], m).block;
    expect(block?.kind).toBe('required');
    expect(collectBlockedCellIds(block!, new Map(), m)).toEqual(['c-sido']);
  });

  it('차단형 검증 사유는 그 문항의 이슈 칸을 낸다', () => {
    const qs = [rangedNumber('a')];
    const m = materials(qs, { responses: { a: '5' } });
    const verdict = judgeStep(qs, m);
    expect(collectBlockedCellIds(verdict.block!, verdict.numericIssuesByQuestion, m)).toEqual(
      (verdict.numericIssuesByQuestion.get('a') ?? []).flatMap((issue) => issue.cellIds ?? []),
    );
  });
});
