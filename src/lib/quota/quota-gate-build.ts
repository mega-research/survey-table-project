import type { QuotaConfig, QuotaGate } from '@/shared/contracts/quota';

import type { QuotaLanguageBridge } from './language-bridge';
import { quotaTotalTarget } from './normalize';

/**
 * 쿼터 플랜 → 게이트. 조사 대상 속성형 차원과 「완료」 조건은 문항이 없어 게이트 문항을 만들지 않는다.
 * 미설정·미집행이면 null.
 *
 * `languageBridge` — 다국어 설문의 언어판 다리. 넘기면 언어판 문항을 `alternativesByQuestion` 으로 싣는다 —
 * 영어판으로 답한 응답자는 한국어판 쿼터 문항이 숨어 비어 있어, 없으면 쿼터 확인이 끝내 발동하지 않는다.
 */
export function buildQuotaGate(
  config: QuotaConfig | null | undefined,
  languageBridge?: QuotaLanguageBridge | null,
): QuotaGate | null {
  if (!config?.enabled) return null;
  const dimensions = Array.isArray(config.dimensions) ? config.dimensions : [];
  const questionDims = dimensions.filter((d) => d.kind !== 'attr' && d.questionId);
  const questionIds = [...new Set(questionDims.map((d) => d.questionId))];

  const cellIdsByQuestion: Record<string, string[]> = {};
  for (const d of questionDims) {
    if (d.kind !== 'text' || !d.cellIds?.length) continue;
    cellIdsByQuestion[d.questionId] = [...(cellIdsByQuestion[d.questionId] ?? []), ...d.cellIds];
  }

  const alternativesByQuestion: Record<string, string[]> = {};
  for (const questionId of questionIds) {
    const siblings = languageBridge?.[questionId] ?? [];
    if (siblings.length === 0) continue;
    alternativesByQuestion[questionId] = siblings.map((s) => s.questionId);
    const targetCellIds = cellIdsByQuestion[questionId];
    if (!targetCellIds?.length) continue;
    // 언어판 표의 대상 칸 — 다리의 칸 대응(언어판 → 쿼터 문항)을 거꾸로 읽는다.
    const wanted = new Set(targetCellIds);
    for (const sibling of siblings) {
      const siblingCellIds = Object.entries(sibling.cellMap ?? {})
        .filter(([, targetCellId]) => wanted.has(targetCellId))
        .map(([siblingCellId]) => siblingCellId);
      if (siblingCellIds.length > 0) cellIdsByQuestion[sibling.questionId] = siblingCellIds;
    }
  }

  return {
    questionIds,
    ...(Object.keys(cellIdsByQuestion).length > 0 ? { cellIdsByQuestion } : {}),
    ...(Object.keys(alternativesByQuestion).length > 0 ? { alternativesByQuestion } : {}),
    // 문항에 묶인 조건이 없으면 기다릴 답이 없다 — 첫 전환에서 확인한다(속성형만, 또는 「완료」 조건만).
    ...(questionIds.length === 0 && (dimensions.length > 0 || quotaTotalTarget(config) !== null)
      ? { checkWithoutQuestions: true }
      : {}),
    // 진행 중 마감 — 집행 중(위 enabled 가드 통과)일 때만 표식이 실린다.
    ...(config.midSurveyClose ? { recheckOnEachStep: true } : {}),
  };
}
