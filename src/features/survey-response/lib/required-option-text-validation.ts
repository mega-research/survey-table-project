import { collectSelectedOptionIds } from '@/utils/option-text-migration';
import type { Question, QuestionOption, RankingAnswer, TableCell } from '@/types/survey';
import { collectRankingGroups, isGroupedRankingQuestion } from '@/utils/choice-group-helpers';
import { resolveChoiceOptions } from '@/utils/choice-source';
import { RANKING_OTHER_VALUE, parseRankingAnswers } from '@/utils/ranking-shared';
import { resolveRankingOptions } from '@/utils/ranking-source';

import { hasExplicitRequiredChoiceGroup } from './answer-validation';
import { isChoiceGroupTableQuestion, readTableChoiceGroups } from '@/lib/survey/choice-selection';
import {
  dropGroupSelectionsOutsideVisibleCells,
  dropSelectionsOutsideVisibleCells,
} from '@/lib/survey/table-cell-visibility';
import {
  collectVisibleTableCells as collectNumericVisibleTableCells,
  isRequiredCell,
} from './numeric-validation';
import { optionTextTargetId, rankingTextTargetId } from '@/features/question-renderer/utils/option-text-target';

export interface RequiredOptionTextIssues {
  questionMissing: boolean;
  cellIds: string[];
  /** 실제 상세 입력으로 이동하기 위한 안정 DOM 타깃 ID. 누락이 있을 때만 반환한다. */
  detailTargetIds?: string[];
  /** detailTargetIds를 소유한 테이블 셀. 실제 입력 미렌더 시 셀 폴백에 사용한다. */
  detailCellIds?: string[];
}

export interface RequiredOptionTextValidationContext {
  visibleCellIds?: ReadonlySet<string>;
}


export function collectVisibleTableCells(
  question: Question,
  response: unknown,
  context?: RequiredOptionTextValidationContext,
): TableCell[] {
  // 호출자가 조건 재료로 판정한 보이는 칸을 넘기면 그것이 정본이다 — 재료 없이 다시 투영하면 조건으로 숨은 열에서
  // 시작한 병합의 승격 칸(보이는 칸)이 빠진다. 작성된 칸에서 그 집합만 고른다(승격 칸은 원본에 덮인 표식이 있다).
  const ids = context?.visibleCellIds;
  if (ids) return (question.tableRowsData ?? []).flatMap((row) => row.cells.filter((cell) => ids.has(cell.id)));
  const cellValues =
    response && typeof response === 'object' ? (response as Record<string, unknown>) : {};
  return collectNumericVisibleTableCells(question, cellValues, undefined);
}

/**
 * 보이는 칸 집합에 든 칸은 원본의 「덮인 칸」 표식을 걷은 문항 — 보기 정의(`resolveChoiceOptions`)는 덮인 칸을 빼는데,
 * 조건으로 숨은 열에서 시작한 병합이 승격시킨 보기 칸은 화면에서 고르고 상세를 적는 보이는 칸이다(11/23 Q10).
 * 걷을 것이 없으면 입력 참조 그대로.
 */
function withPromotedCells(question: Question, visibleCellIds: ReadonlySet<string> | undefined): Question {
  if (!visibleCellIds) return question;
  const rows = question.tableRowsData ?? [];
  if (!rows.some((row) => row.cells.some((cell) => cell.isHidden && visibleCellIds.has(cell.id)))) return question;
  return {
    ...question,
    tableRowsData: rows.map((row) => ({
      ...row,
      cells: row.cells.map((cell) =>
        cell.isHidden && visibleCellIds.has(cell.id) ? { ...cell, isHidden: false } : cell,
      ),
    })),
  };
}

function hasText(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * 이 보기를 고르면 글자를 꼭 적어야 하는가 — 상세 기재 보기이고 「내용 선택 입력」을 켜지 않았을 때.
 * 보기 소스 표·보기 그룹 표의 칸 플래그는 resolveChoiceOptions·resolveRankingOptions 가 보기로 옮겨 준다.
 */
function requiresOptionText(option: QuestionOption | undefined): boolean {
  return option?.allowTextInput === true && option.textInputOptional !== true;
}

function collectMissingSelectedOptionTextTargetIds(
  questionId: string,
  value: unknown,
  options: QuestionOption[],
  optionTexts: Record<string, string> | undefined,
): string[] {
  const selectedIds = collectSelectedOptionIds(value, options);
  return options
    .filter(
      (option) =>
        requiresOptionText(option) &&
        selectedIds.has(option.id) &&
        !hasText(optionTexts?.[option.id]),
    )
    .map((option) => optionTextTargetId(questionId, option.id));
}

function collectMissingSelectedRankingTextTargetIds(
  scopeId: string,
  value: unknown,
  options: QuestionOption[],
): string[] {
  const answers = parseRankingAnswers(value);
  return answers.flatMap((answer) => {
    const targetId = rankingTextTargetId(scopeId, answer.rank, answer.optionValue);
    if (answer.optionValue === RANKING_OTHER_VALUE) {
      return hasText(answer.otherText) ? [] : [targetId];
    }
    const option = options.find((candidate) => candidate.value === answer.optionValue);
    return requiresOptionText(option) && !hasText(answer.optionText) ? [targetId] : [];
  });
}

function rankingOptions(question: Question): QuestionOption[] {
  const textInputByCellId = new Map(
    (question.tableRowsData ?? [])
      .flatMap((row) => row.cells)
      .map((cell) => [cell.id, cell.allowTextInput] as const),
  );
  return resolveRankingOptions(question).map((option) => {
    const allowTextInput = textInputByCellId.get(option.id) ?? option.allowTextInput;
    return allowTextInput === undefined ? option : { ...option, allowTextInput };
  });
}

function collectMissingQuestionRankingTextTargetIds(question: Question, value: unknown): string[] {
  const options = rankingOptions(question);
  if (!isGroupedRankingQuestion(question)) {
    return collectMissingSelectedRankingTextTargetIds(question.id, value, options);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];

  const groupedValue = value as Record<string, unknown>;
  return collectRankingGroups(question).flatMap((group) => {
    const groupOptionIds = new Set(group.cells.map((cell) => cell.id));
    const groupOptions = options.filter((option) => groupOptionIds.has(option.id));
    return collectMissingSelectedRankingTextTargetIds(
      `${question.id}:${group.groupKey}`,
      groupedValue[group.groupKey],
      groupOptions,
    );
  });
}

function cellOptions(cell: TableCell): QuestionOption[] {
  if (cell.type === 'radio') return cell.radioOptions ?? [];
  if (cell.type === 'checkbox') return cell.checkboxOptions ?? [];
  if (cell.type === 'select') return cell.selectOptions ?? [];
  if (cell.type === 'ranking') return cell.rankingOptions ?? [];
  return [];
}

function collectMissingCellOptionTextTargetIds(
  questionId: string,
  cell: TableCell,
  value: unknown,
  optionTexts: Record<string, string> | undefined,
): string[] {
  const options = cellOptions(cell);
  return cell.type === 'ranking'
    ? collectMissingSelectedRankingTextTargetIds(cell.id, value, options)
    : collectMissingSelectedOptionTextTargetIds(questionId, value, options, optionTexts);
}

function tableOptionTextIssues(
  questionId: string,
  question: Question,
  response: Record<string, unknown>,
  optionTexts: Record<string, string> | undefined,
  context: RequiredOptionTextValidationContext | undefined,
): Array<{ cell: TableCell; targetIds: string[] }> {
  return collectVisibleTableCells(question, response, context).map((cell) => {
    const targetIds = collectMissingCellOptionTextTargetIds(
      questionId,
      cell,
      response[cell.id],
      optionTexts,
    );
    return { cell, targetIds };
  });
}

export function collectRequiredOptionTextIssues(
  question: Question,
  response: unknown,
  optionTexts: Record<string, string> | undefined,
  context?: RequiredOptionTextValidationContext,
): RequiredOptionTextIssues {
  const tableResponse =
    response && typeof response === 'object' ? (response as Record<string, unknown>) : {};
  const resolvedOptionTexts =
    optionTexts ??
    (typeof tableResponse['__optTexts__'] === 'object' && tableResponse['__optTexts__'] !== null
      ? (tableResponse['__optTexts__'] as Record<string, string>)
      : undefined);

  let questionMissing = false;
  let cellIds: string[] = [];
  let detailTargetIds: string[] = [];
  let detailCellIds: string[] = [];

  if (question.type === 'table') {
    const issues = tableOptionTextIssues(
      question.id,
      question,
      tableResponse,
      resolvedOptionTexts,
      context,
    );
    questionMissing =
      question.required === true && issues.some((issue) => issue.targetIds.length > 0);
    cellIds = issues
      .filter((issue) => isRequiredCell(issue.cell) && issue.targetIds.length > 0)
      .map((issue) => issue.cell.id);
    const blockingIssues = issues.filter(
      (issue) =>
        issue.targetIds.length > 0 && (question.required === true || isRequiredCell(issue.cell)),
    );
    detailTargetIds = blockingIssues.flatMap((issue) => issue.targetIds);
    detailCellIds = [...new Set(blockingIssues.map((issue) => issue.cell.id))];
    // 보기 그룹 표 — 고른 보기의 상세기재는 레거시 보기 소스 표와 같은 사이드카(보기 id)에
    // 있고, 선택은 표 응답 안 예약 키에 있다. 질문 필수이거나 명시 필수 그룹이 있을 때 막는다.
    if (
      isChoiceGroupTableQuestion(question) &&
      (question.required === true || hasExplicitRequiredChoiceGroup(question))
    ) {
      // 숨은 칸(행·열 조건, 고르지 않은 동적 행)의 선택은 답이 아니다 — 그 상세기재는 요구하지 않는다.
      const groupTargets = collectMissingSelectedOptionTextTargetIds(
        question.id,
        dropGroupSelectionsOutsideVisibleCells(
          question,
          readTableChoiceGroups(tableResponse),
          context?.visibleCellIds,
        ),
        resolveChoiceOptions(withPromotedCells(question, context?.visibleCellIds)),
        resolvedOptionTexts,
      );
      if (groupTargets.length > 0) {
        questionMissing = true;
        detailTargetIds = [...detailTargetIds, ...groupTargets];
      }
    }
  } else if (question.required === true) {
    if (question.type === 'ranking') {
      detailTargetIds = collectMissingQuestionRankingTextTargetIds(question, response);
    } else if (question.type === 'radio' || question.type === 'checkbox') {
      // 보기 소스 표 — 숨은 칸을 가리키는 선택의 상세기재는 화면에 입력칸이 없다. 요구하지 않는다.
      detailTargetIds = collectMissingSelectedOptionTextTargetIds(
        question.id,
        dropSelectionsOutsideVisibleCells(question, response, context?.visibleCellIds),
        resolveChoiceOptions(withPromotedCells(question, context?.visibleCellIds)),
        resolvedOptionTexts,
      );
    } else if (question.type === 'select') {
      detailTargetIds = collectMissingSelectedOptionTextTargetIds(
        question.id,
        response,
        question.options ?? [],
        resolvedOptionTexts,
      );
    }
    questionMissing = detailTargetIds.length > 0;
  }

  return {
    questionMissing,
    cellIds,
    ...(detailTargetIds.length > 0 ? { detailTargetIds } : {}),
    ...(detailCellIds.length > 0 ? { detailCellIds } : {}),
  };
}

export type { RankingAnswer };
