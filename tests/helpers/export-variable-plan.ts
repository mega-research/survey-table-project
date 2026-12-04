import {
  type ExportVariablePlan,
  type PreparedExportQuestions,
  planExportVariables,
} from '@/lib/analytics/export-variable-plan';
import type { RawExportContext, RawExportResponseRow } from '@/lib/analytics/raw-workbook';
import { generateRawDataWorkbook } from '@/lib/analytics/raw-workbook';
import { buildSplitWorkbook } from '@/lib/analytics/split-workbook';
import { generateSavBuffer } from '@/lib/spss/sav-builder';
import type { Question, QuestionGroup, SurveySubmission } from '@/types/survey';

/**
 * 워크북 · .sav 빌더 테스트용 내보내기 변수 계획 — 라우트처럼 빌더에 싣는 행으로 계획을 세운다.
 * 픽스처 문항은 준비된 문항으로 본다(코드 채우기를 다시 하지 않는다 — 픽스처가 적은 코드 그대로 변수명이 된다).
 */
export interface ExportPlanForOptions {
  readonly use?: 'raw' | 'rawSplit' | 'sav';
  /** 언어 묶음을 푸는 그룹 — 없으면 언어판을 합치지 않는다 */
  readonly groups?: readonly QuestionGroup[];
  readonly changeConfirmQuestionIds?: ReadonlySet<string>;
}

export function exportPlanFor(
  questions: readonly Question[],
  rows: ReadonlyArray<{ questionResponses: Record<string, unknown> }>,
  options: ExportPlanForOptions = {},
): ExportVariablePlan {
  return planExportVariables({
    use: options.use ?? 'raw',
    prepared: questions as unknown as PreparedExportQuestions,
    groups: options.groups ?? [],
    facts: {
      changeConfirmQuestionIds: options.changeConfirmQuestionIds ?? new Set<string>(),
      columnUsage: { kind: 'rows', rows },
    },
  });
}

export function rawWorkbookFor(
  questions: readonly Question[],
  rows: RawExportResponseRow[],
  ctx: RawExportContext,
  options?: ExportPlanForOptions,
) {
  return generateRawDataWorkbook(exportPlanFor(questions, rows, options), rows, ctx);
}

export function splitWorkbookFor(
  questions: readonly Question[],
  rows: RawExportResponseRow[],
  basisQuestionId: string,
  ctx: RawExportContext,
  options?: ExportPlanForOptions,
) {
  return buildSplitWorkbook(
    exportPlanFor(questions, rows, { use: 'rawSplit', ...options }),
    rows,
    basisQuestionId,
    ctx,
  );
}

export function savBufferFor(
  questions: readonly Question[],
  submissions: SurveySubmission[],
  options?: ExportPlanForOptions,
) {
  return generateSavBuffer(
    exportPlanFor(questions, submissions, { use: 'sav', ...options }),
    submissions,
  );
}
