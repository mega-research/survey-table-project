import type { QuotaConfig } from '@/shared/contracts/quota';
import type { Question, QuestionGroup, TableRow } from '@/types/survey';
import { collectChoiceGroups, isGroupedChoiceQuestion } from '@/utils/choice-group-helpers';
import { resolveChoiceOptions } from '@/utils/choice-source';
import { resolveLanguageSetLocales } from '@/utils/survey-language';

import { choiceAnswerValues } from './matching';

/**
 * 다국어 설문의 쿼터 언어판 다리 (CONTEXT.md 「다국어 설문」 · 「공유 변수명」).
 *
 * 쿼터 조건은 문항 하나에 걸린다. 다국어 설문에서 영어·베트남어로 답한 응답자는 같은 문항의 다른
 * 언어판에 답이 있고 쿼터 문항은 숨어 비어 있으므로, 다리 없이는 전부 미분류가 된다. 언어판을 묶는
 * 규칙은 내보내기의 공유 변수명 열 합치기(`mergeLanguageSetColumns`)와 같다 — 같은 문항 코드(대소문자
 * 무시) · 모두 변수명 직접 지정(`isCustomSpssVarName`) · 모두 서로 다른 언어 묶음 · 같은 유형.
 * 하나라도 어긋나면 묶지 않는다(모호한 값은 붙이지 않는다). 다국어가 아닌 설문은 언제나 빈 다리다.
 *
 * 값 대응:
 * - 선택형(radio·select·checkbox): 보기 **코드 번호**로 맞춘다 — 내보내기가 같은 열에 쓰는 값이다.
 *   보기표 문항은 그룹 키 + 그룹 안 코드(`spssNumericCode ?? 그룹 안 순번`), 일반 보기는
 *   `spssNumericCode ?? 순번`(`resolveChoiceOptions`). 짝이 없는 보기는 버린다.
 * - 표: 행·칸 수가 같을 때만 칸을 자리로 맞춘다. 모양이 다르면 묶지 않는다.
 * - 그 밖(숫자·글자 단답): 값 그대로.
 *
 * 다리는 JSON 값이다 — 서버가 만들어 판정 직전에 답에 얹는다(`bridgeQuotaAnswers`). 응답 화면의 쿼터
 * 게이트도 같은 판정(`buildQuotaLanguageBridge`)으로 언어판 문항을 찾는다.
 */

export interface QuotaLanguageSibling {
  /** 언어판 문항 id */
  questionId: string;
  /** 선택형 — 언어판 보기 값(value·id·칸 id) → 쿼터 문항의 보기 값 */
  valueMap?: Record<string, string>;
  /** 표 — 언어판 칸 id → 쿼터 문항의 칸 id */
  cellMap?: Record<string, string>;
}

/** 쿼터 문항 id → 그 문항의 언어판들. 언어판이 없는 문항은 키가 없다. */
export type QuotaLanguageBridge = Record<string, QuotaLanguageSibling[]>;

const CHOICE_TYPES = new Set(['radio', 'select', 'checkbox']);

/** 쿼터 플랜에서 문항에 묶인 차원의 문항 id (조사 대상 속성형 제외) — 다리를 만들 대상. */
export function quotaQuestionIds(config: Pick<QuotaConfig, 'dimensions'> | null | undefined): string[] {
  const dimensions = Array.isArray(config?.dimensions) ? config.dimensions : [];
  return [
    ...new Set(dimensions.filter((d) => d?.kind !== 'attr' && d?.questionId).map((d) => d.questionId)),
  ];
}

function codeKey(question: Question): string | null {
  const code = question.questionCode?.trim();
  return question.isCustomSpssVarName && code ? code.toUpperCase() : null;
}

/** 보기 코드 → 보기 값 (그룹 문항은 `그룹키:코드`). 같은 키가 두 번 나오면 먼저 것. */
function choiceCodeIndex(question: Question): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const add = (key: string, values: string[]) => {
    if (!index.has(key)) index.set(key, values);
  };
  if (isGroupedChoiceQuestion(question)) {
    for (const group of collectChoiceGroups(question)) {
      group.cells.forEach((cell, idx) => {
        add(`${group.groupKey}:${cell.spssNumericCode ?? idx + 1}`, [cell.id]);
      });
    }
    return index;
  }
  resolveChoiceOptions(question).forEach((opt, idx) => {
    add(String(opt.spssNumericCode ?? idx + 1), [...new Set([opt.value, opt.id])]);
  });
  return index;
}

function buildValueMap(target: Question, sibling: Question): Record<string, string> | null {
  if (isGroupedChoiceQuestion(target) !== isGroupedChoiceQuestion(sibling)) return null;
  const targetIndex = choiceCodeIndex(target);
  const valueMap: Record<string, string> = {};
  for (const [key, siblingValues] of choiceCodeIndex(sibling)) {
    // 일반 보기는 value 를, 보기표는 칸 id 를 낸다 — 쿼터 편집 화면이 고르는 값과 같다(resolveChoiceOptions)
    const targetValue = targetIndex.get(key)?.[0];
    if (targetValue === undefined) continue;
    for (const v of siblingValues) valueMap[v] = targetValue;
  }
  return Object.keys(valueMap).length > 0 ? valueMap : null;
}

function buildCellMap(target: Question, sibling: Question): Record<string, string> | null {
  const targetRows: TableRow[] = target.tableRowsData ?? [];
  const siblingRows: TableRow[] = sibling.tableRowsData ?? [];
  if (targetRows.length === 0 || targetRows.length !== siblingRows.length) return null;
  const cellMap: Record<string, string> = {};
  for (let r = 0; r < targetRows.length; r++) {
    const targetCells = targetRows[r]!.cells;
    const siblingCells = siblingRows[r]!.cells;
    if (targetCells.length !== siblingCells.length) return null;
    siblingCells.forEach((cell, c) => {
      cellMap[cell.id] = targetCells[c]!.id;
    });
  }
  return cellMap;
}

function buildSibling(target: Question, sibling: Question): QuotaLanguageSibling | null {
  if (target.type === 'table') {
    const cellMap = buildCellMap(target, sibling);
    return cellMap ? { questionId: sibling.id, cellMap } : null;
  }
  if (CHOICE_TYPES.has(target.type)) {
    const valueMap = buildValueMap(target, sibling);
    return valueMap ? { questionId: sibling.id, valueMap } : null;
  }
  return { questionId: sibling.id };
}

/**
 * 쿼터 문항들의 언어판 다리. `questions`·`groups` 는 설문 구조 전체(언어 문항·언어 묶음 판정에 쓴다).
 */
export function buildQuotaLanguageBridge(
  questions: readonly Question[],
  groups: readonly QuestionGroup[],
  targetQuestionIds: Iterable<string>,
): QuotaLanguageBridge {
  const bridge: QuotaLanguageBridge = {};
  const localeByQuestion = resolveLanguageSetLocales(questions, groups);
  if (localeByQuestion.size === 0) return bridge;

  const byCode = new Map<string, Question[]>();
  for (const q of questions) {
    const key = codeKey(q);
    if (key === null || !localeByQuestion.has(q.id)) continue;
    const list = byCode.get(key);
    if (list) list.push(q);
    else byCode.set(key, [q]);
  }

  const byId = new Map(questions.map((q) => [q.id, q]));
  for (const targetId of new Set(targetQuestionIds)) {
    const target = byId.get(targetId);
    const key = target ? codeKey(target) : null;
    if (!target || key === null || !localeByQuestion.has(target.id)) continue;
    const members = byCode.get(key) ?? [];
    const locales = new Set(members.map((m) => localeByQuestion.get(m.id)));
    if (members.length < 2 || locales.size !== members.length) continue;
    const siblings = members
      .filter((m) => m.id !== target.id && m.type === target.type)
      .map((m) => buildSibling(target, m))
      .filter((s): s is QuotaLanguageSibling => s !== null);
    if (siblings.length > 0) bridge[target.id] = siblings;
  }
  return bridge;
}

function hasAnswer(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function translate(sibling: QuotaLanguageSibling, value: unknown): unknown {
  if (sibling.valueMap) {
    const valueMap = sibling.valueMap;
    const mapped = choiceAnswerValues(value)
      .map((v) => valueMap[v])
      .filter((v): v is string => v !== undefined);
    return mapped.length > 0 ? [...new Set(mapped)] : undefined;
  }
  if (sibling.cellMap) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const out: Record<string, unknown> = {};
    for (const [cellId, cellValue] of Object.entries(value as Record<string, unknown>)) {
      const targetCellId = sibling.cellMap[cellId];
      if (targetCellId !== undefined) out[targetCellId] = cellValue;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/**
 * 쿼터 문항이 비어 있으면 언어판의 답을 옮겨 얹은 사본을 돌려준다. 쿼터 판정 전용이다 — 저장하지 않는다.
 * 쿼터 문항에 답이 있으면 그대로 둔다(한 응답에서 답이 있는 언어판은 하나다 — 언어를 바꾸면 이전
 * 언어판은 숨은 문항 규칙대로 지워진다).
 */
export function bridgeQuotaAnswers(
  bridge: QuotaLanguageBridge | null | undefined,
  answers: Record<string, unknown>,
): Record<string, unknown> {
  if (!bridge) return answers;
  let out: Record<string, unknown> | null = null;
  for (const [targetId, siblings] of Object.entries(bridge)) {
    if (hasAnswer(answers[targetId])) continue;
    for (const sibling of siblings) {
      const value = answers[sibling.questionId];
      if (!hasAnswer(value)) continue;
      const translated = translate(sibling, value);
      if (translated === undefined) continue;
      out ??= { ...answers };
      out[targetId] = translated;
      break;
    }
  }
  return out ?? answers;
}
