import type { QuestionVariant } from '@/lib/question';

/**
 * [일회성 예외 — 남겨 둔다]
 *
 * '게임 장르 콘텐츠가치평가 모형 개발을 위한 기초조사' 설문에서 실수로 추가됐다가
 * displayCondition 으로 숨김 처리된 행(eCPM/CPI/CVR/LTV/광고 제거 매출 비중)을 변수에서 뺀다.
 * DB 데이터는 그대로 유지된다. 납품이 끝나도 지우지 않는다 — 지우면 그 설문을 다시 내려받을 때 다섯 행이 나타난다.
 *
 * 적용은 내보내기 변수 계획(`export-variable-plan.ts` 의 준비 사슬) 한 곳이다 — Raw · 분할 · .sav · .sps · 발행 검사 ·
 * 응답 내역 응답값 열 · 이월 되읽기 · 척도 평균 · 저장본 구조 점검이 모두 같은 다섯 행을 뺀다(쓰임 표의 `rowExclusions`).
 *
 * 제외 판정은 아래 하드코딩 목록(surveyId → questionCode → rowCode)만 사용하며
 * displayCondition 존재 여부는 일절 참조하지 않는다 — 다른 설문/문항에 영향 없음.
 */
export const EXPORT_ROW_EXCLUSIONS: Record<string, Record<string, readonly string[]>> = {
  '6d9adc1c-d559-44d0-a51e-ce2662fd131f': {
    Q3_2: ['r11', 'r12', 'r13', 'r14', 'r15'],
    Q3_3: ['r11', 'r12', 'r13', 'r14', 'r15'],
  },
};

/** 제외 목록에 걸린 행만 tableRowsData 에서 제거한 사본을 반환한다 (그 외는 원본 참조 유지). */
export function applyExportRowExclusions(
  surveyId: string,
  questions: QuestionVariant[],
): QuestionVariant[] {
  // URL 경로에서 온 surveyId 는 대문자 UUID 표기여도 DB 조회는 통과하므로,
  // 목록 키(소문자 정규형)와 어긋나 제외가 조용히 비켜가지 않도록 정규화한다.
  const surveyExclusions = EXPORT_ROW_EXCLUSIONS[surveyId.toLowerCase()];
  if (!surveyExclusions) return questions;

  return questions.map((question) => {
    if (question.type !== 'table' || !question.questionCode || !question.tableRowsData) {
      return question;
    }
    const excludedRowCodes = surveyExclusions[question.questionCode];
    if (!excludedRowCodes) return question;

    return {
      ...question,
      tableRowsData: question.tableRowsData.filter(
        (row) => !row.rowCode || !excludedRowCodes.includes(row.rowCode),
      ),
    };
  });
}
