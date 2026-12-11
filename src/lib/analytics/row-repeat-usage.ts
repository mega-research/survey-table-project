/**
 * 반복 블록의 "쓰인 벌" 스캔 — 내보내기에서 뒤쪽 미사용 벌의 열을 빼기 위한 판정.
 *
 * 구조에는 문항마다 정한 벌 수(최대 50, 기본 20)이 박혀 있지만 실제로 3벌까지만 쓰였다면 r04 이후는 빈 열이다.
 * 설문 전체 응답을 1회 훑어 반복 블록별 최대 사용 벌을 구한다 — **파일별이 아니라
 * 설문 전체 기준**이어야 분할 내보내기의 파일 간 열 구성이 갈리지 않는다.
 *
 * 1벌은 아무도 채우지 않았어도 항상 낸다 (문항이 있었다는 사실 자체가 기록이다).
 */
import { repeatIndexOf } from '@/lib/question/row-repeat';
import type { Question, TableCell } from '@/types/survey';
import { hasRespondentValue } from '@/utils/table-cell-semantics';

/**
 * 응답 한 건에서 이 스캔이 보는 부분만 추린 모양 — 이름이 아니라 구조만 요구한다.
 * 제품 코드 호출부 세 곳의 행 타입이 서로 다르기 때문이다(전수):
 * 엑셀 워크북의 `RawExportResponseRow`(`raw-workbook.ts`), sav 빌더의
 * `SurveySubmission`(`lib/spss/sav-builder.ts`), 그리고 Raw 내보내기 라우트가 SQL 결과로
 * 그 자리에서 만드는 리터럴(`app/api/surveys/[surveyId]/export/raw-export-load.ts` —
 * 도메인 타입이 아예 없다).
 */
interface SubmissionLike {
  questionResponses: Record<string, unknown>;
}

/**
 * 반복 행을 가진 질문 id — 사용 벌 스캔이 필요한 질문만 추린다.
 * 이 목록이 비면 스캔 자체를 건너뛴다(반복을 쓰지 않는 설문 = 지금까지의 거의 전부).
 */
export function repeatQuestionIds(
  questions: readonly Pick<Question, 'id' | 'tableRowsData'>[],
): string[] {
  return questions
    .filter((question) =>
      (question.tableRowsData ?? []).some((row) => repeatIndexOf(row) !== undefined),
    )
    .map((question) => question.id);
}

/**
 * 질문 id → 내보낼 마지막 벌 번호 (반복 블록이 있는 질문만 담긴다).
 * 값이 들어간 최대 벌 번호이되 **하한이 1** 이다 — 아무도 채우지 않은 표라도 1벌은 열을 낸다.
 * 아예 빈 표가 열 없이 사라지면 그 문항이 내보내기에서 통째로 증발한 것처럼 보이기 때문이다.
 */
export function collectUsedRepeatCounts(
  questions: readonly Pick<Question, 'id' | 'tableRowsData'>[],
  submissions: readonly SubmissionLike[],
): Map<string, number> {
  const used = new Map<string, number>();

  // 반복 행을 가진 질문만 대상 — 벌 번호별 셀 id 목록을 미리 만든다.
  const bundleCellsByQuestion = new Map<string, Map<number, TableCell[]>>();
  for (const question of questions) {
    const byBundle = new Map<number, TableCell[]>();
    for (const row of question.tableRowsData ?? []) {
      const bundle = repeatIndexOf(row);
      if (bundle === undefined) continue;
      const cells = byBundle.get(bundle) ?? [];
      cells.push(...row.cells);
      byBundle.set(bundle, cells);
    }
    if (byBundle.size === 0) continue;
    bundleCellsByQuestion.set(question.id, byBundle);
    used.set(question.id, 1);
  }
  if (bundleCellsByQuestion.size === 0) return used;

  for (const submission of submissions) {
    for (const [questionId, byBundle] of bundleCellsByQuestion) {
      const answer = submission.questionResponses?.[questionId];
      if (typeof answer !== 'object' || answer === null) continue;
      const cellValues = answer as Record<string, unknown>;
      let max = used.get(questionId) ?? 1;
      for (const [bundle, cells] of byBundle) {
        if (bundle <= max) continue;
        // 계산 칸 값은 쓴 것이 아니다 — 저장 경계가 모든 벌에 넣는다(hasRespondentValue)
        if (cells.some((cell) => hasRespondentValue(cell, cellValues))) max = bundle;
      }
      used.set(questionId, max);
    }
  }

  return used;
}
