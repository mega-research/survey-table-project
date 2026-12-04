/**
 * 조사표 분할 화면의 판단 항목은 변동 확인 대상이 아니다 (12/04 사용자 결정 — 차단 판정 후속 Q2).
 *
 * 분할 화면의 오른쪽 목록(`DemandChecklist`)은 판단 항목(`resolveJudgementShape`)과 그 의견 짝을 한 줄
 * (`JudgementRow`)로 그리고 「같음 / 달라짐」 컨트롤을 그리지 않는다. 그런데 이월 값이 있으면 변동 확인이
 * 그 문항을 미확인으로 잡아 「다음」 · 제출이 풀 수 없이 막혔다. 컨트롤을 그리는 대신 대상에서 뺀다 —
 * 변동 확인에 넘기는 이월(`confirmPriorAnswers`)에서 이 문항들을 걷으면 컨트롤 · 잠금 · 차단 · 되묻기가
 * 한꺼번에 무동작이 된다(그 술어들이 모두 이월 값 보유를 전제로 선다).
 *
 * 변동 확인이 켜진 설문은 이월 값을 확인으로만 깐다 — 걷은 문항에는 이월 값이 깔리지 않고 빈 줄에서 고른다.
 * 분할 판정은 쪽 구조 기준(`resolveSplitSteps`)이라 응답자가 답을 고쳐도 대상이 바뀌지 않는다.
 * 일반 화면(분할이 아닌 쪽)에 같은 모양의 문항이 있으면 그 문항은 일반 문항이라 변동 확인을 그대로 받는다.
 */
import type { PriorAnswers } from '@/lib/survey/prior-answers';
import { OPINION_CODE_SUFFIX, resolveJudgementShape } from '@/lib/survey/judgement-item';
import type { RenderStep } from '@/utils/group-ordering';

/**
 * 분할 화면 쪽의 판단 항목과 그 의견 짝(`부모코드_T` 장문형)의 문항 id.
 * 짝은 코드로만 잡는다 — 목록은 보이는 문항끼리 이웃을 보고 짝을 짓는데(`resolveOpinionPairs`), 사이 문항이
 * 조건으로 숨으면 이웃이 바뀐다. 어느 쪽으로 지어져도 빠지게 넓게 잡는다(짝이 안 지어져 일반 줄로 그려지면
 * 그 문항이 변동 확인을 덜 받을 뿐 막히지는 않는다).
 */
export function collectSplitJudgementQuestionIds(
  steps: readonly RenderStep[],
  splitSteps: readonly boolean[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  steps.forEach((step, index) => {
    if (!splitSteps[index]) return;
    const questions = step.items.map((item) => item.question);
    const opinionCodes = new Set<string>();
    for (const question of questions) {
      if (!resolveJudgementShape(question)) continue;
      ids.add(question.id);
      const code = question.questionCode?.trim();
      if (code) opinionCodes.add(`${code}${OPINION_CODE_SUFFIX}`);
    }
    for (const question of questions) {
      if (question.type === 'textarea' && opinionCodes.has(question.questionCode ?? '')) {
        ids.add(question.id);
      }
    }
  });
  return ids;
}

/** 이월에서 주어진 문항을 걷는다. 걷을 것이 없으면 원본을 그대로 돌려준다(참조 유지). */
export function omitPriorAnswers(
  prior: PriorAnswers | null,
  questionIds: ReadonlySet<string>,
): PriorAnswers | null {
  if (!prior || questionIds.size === 0) return prior;
  if (!Object.keys(prior).some((key) => questionIds.has(key))) return prior;
  return Object.fromEntries(Object.entries(prior).filter(([key]) => !questionIds.has(key)));
}
