import { describe, expect, it } from 'vitest';

import {
  collectSplitJudgementQuestionIds,
  omitPriorAnswers,
} from '@/features/survey-response/lib/split-judgement-confirm';
import type { Question } from '@/types/survey';
import type { RenderStep } from '@/utils/group-ordering';

function judgement(id: string, code: string): Question {
  return {
    id,
    type: 'radio',
    title: id,
    required: false,
    order: 0,
    questionCode: code,
    options: [
      { id: `${id}-1`, label: '필요함', value: '1' },
      { id: `${id}-2`, label: '필요하지 않음', value: '2' },
    ],
  } as Question;
}
function opinion(id: string, code: string): Question {
  return { id, type: 'textarea', title: id, required: false, order: 0, questionCode: code } as Question;
}
function text(id: string): Question {
  return { id, type: 'text', title: id, required: false, order: 0 } as Question;
}
function step(...questions: Question[]): RenderStep {
  return { kind: 'page', items: questions.map((question) => ({ question }) as RenderStep['items'][number]) };
}

describe('collectSplitJudgementQuestionIds', () => {
  it('분할 화면 쪽의 판단 항목과 의견 짝만 잡는다 — 일반 문항과 분할이 아닌 쪽은 그대로', () => {
    const steps = [
      step(judgement('j-plain', 'A1'), opinion('o-plain', 'A1_T')),
      step(judgement('j1', 'B1'), opinion('o1', 'B1_T'), text('t1'), judgement('j2', 'B2')),
    ];
    expect([...collectSplitJudgementQuestionIds(steps, [false, true])].sort()).toEqual(['j1', 'j2', 'o1']);
  });

  it('의견 짝은 이웃이 아니어도 코드로 잡는다 — 사이 문항이 숨으면 화면은 이웃을 다시 짓는다', () => {
    const steps = [step(judgement('j1', 'B1'), text('between'), opinion('o1', 'B1_T'))];
    expect([...collectSplitJudgementQuestionIds(steps, [true])].sort()).toEqual(['j1', 'o1']);
  });

  it('코드 없는 판단 항목은 짝을 만들지 않는다 — 코드 없는 `_T` 를 짝으로 잡지 않는다', () => {
    const steps = [step(judgement('j1', ''), opinion('o1', '_T'))];
    expect([...collectSplitJudgementQuestionIds(steps, [true])]).toEqual(['j1']);
  });
});

describe('omitPriorAnswers', () => {
  it('주어진 문항만 걷고, 걷을 것이 없으면 원본 참조를 돌려준다', () => {
    const prior = { j1: '1', t1: '작년' };
    expect(omitPriorAnswers(prior, new Set(['j1']))).toEqual({ t1: '작년' });
    expect(omitPriorAnswers(prior, new Set(['x']))).toBe(prior);
    expect(omitPriorAnswers(null, new Set(['j1']))).toBeNull();
  });
});
