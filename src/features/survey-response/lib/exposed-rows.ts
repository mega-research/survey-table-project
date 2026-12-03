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
    .flatMap((question) => {
      const verdict = resolveVisibleCells({
        question,
        response: responses[question.id],
        allResponses: responses,
        allQuestions,
        evalCtx,
      });
      if (!verdict) return [];
      const gridRowIds = new Set(verdict.rows.map((row) => row.id));
      // 숨거나 닫힌 행에서 시작해 아래 행으로 올라와 그려진 세로 병합 칸 — 분석은 칸을 **작성된 행**의 id 로 분모를 고르므로
      // 그 행도 노출로 센다(빼면 그 칸을 고른 응답자만 분모에 남아 선택률이 부푼다 — Codex 1차 high). 그 행의 다른 칸까지
      // 분모에 드는 것은 감수한다(칸 단위 노출은 분석 쪽 변경이다).
      return (question.tableRowsData ?? [])
        .filter(
          (row) =>
            gridRowIds.has(row.id) || row.cells.some((cell) => verdict.visibleCellIds.has(cell.id)),
        )
        .map((row) => row.id);
    });
}
