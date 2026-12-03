import { resolveVisibleCells } from '@/lib/survey/visible-cells';
import type { Question } from '@/types/survey';
import type { BranchEvalCtx } from '@/utils/branch-eval';

/**
 * 완료 제출에 싣는 **노출된 행** — 응답 metadata `exposedRowIds`. 읽는 곳은 분석 화면 표 문항의 행별 요약 · 칸 통계
 * 분모(`lib/analytics/analyzer`) 하나다 — 이 행을 본 응답자만 분모에 센다.
 *
 * 「보이는 칸」 판정(`lib/survey/visible-cells`)의 격자 행이다 — 행 표시 조건 · 고르지 않은 동적 행과 그 소계 행 ·
 * 행 반복 블록 조건으로 숨은 행과, 값에서 파생해 닫힌 행(행 차례로 열기의 닫힌 묶음 행 · 열지 않은 반복 벌 — 접힌 첫 벌
 * 포함)이 빠진다. 「+」로 열어 둔 빈 행 · 벌은 화면 상태라 판정이 모른다 — 비어 있어 분모에서 빠진다(11/23 Q9 와 같은 결).
 * 열지 않은 차례 행 · 벌을 노출로 세던 시절 그 행의 분모가 부풀었다(아키텍처 리뷰 2026-12-03 D7).
 *
 * 대상은 보이는 표 문항뿐이다(보기 소스 표는 행별 요약이 없다). `evalCtx` 는 응답 화면이 조건을 푸는 것과 같은 재료다.
 */
export function collectExposedRowIds(
  visibleQuestions: readonly Question[],
  responses: Record<string, unknown>,
  allQuestions: Question[],
  evalCtx: BranchEvalCtx,
): string[] {
  return visibleQuestions
    .filter((question) => question.type === 'table' && question.tableRowsData)
    .flatMap(
      (question) =>
        resolveVisibleCells({
          question,
          response: responses[question.id],
          allResponses: responses,
          allQuestions,
          evalCtx,
        })?.rows.map((row) => row.id) ?? [],
    );
}
