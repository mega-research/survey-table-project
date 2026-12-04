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
 * 분할 판정은 쪽 구조 기준(`resolveSplitSteps`)이고, 의견 짝은 화면처럼 보이는 문항의 이웃으로 잡는다.
 * 일반 화면(분할이 아닌 쪽)에 같은 모양의 문항이 있으면 그 문항은 일반 문항이라 변동 확인을 그대로 받는다.
 */
import type { PriorAnswers } from '@/lib/survey/prior-answers';
import { resolveJudgementShape, resolveOpinionPairs } from '@/lib/survey/judgement-item';
import type { Question } from '@/types/survey';

/**
 * 분할 화면 쪽의 판단 항목과 그 의견 짝의 문항 id. 인자는 분할 화면 쪽마다 **보이는 문항**(표시 순서)이다 —
 * 목록(`DemandChecklist`)이 보이는 문항끼리 이웃을 보고 짝을 짓으므로(`resolveOpinionPairs`) 같은 입력으로 같은
 * 규칙을 돌린다. 짝이 안 지어져 따로 그려지는 `_T` 장문형은 일반 문항이라 변동 확인을 그대로 받는다.
 */
export function collectSplitJudgementQuestionIds(
  visibleQuestionsOfSplitSteps: readonly (readonly Question[])[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const questions of visibleQuestionsOfSplitSteps) {
    for (const question of questions) {
      if (resolveJudgementShape(question)) ids.add(question.id);
    }
    for (const opinionId of resolveOpinionPairs(questions).opinionIds) ids.add(opinionId);
  }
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
