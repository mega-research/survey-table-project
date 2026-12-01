import type { SPSSExportColumn } from '@/lib/analytics/spss-excel-export';
import type { Question, TableCell } from '@/types/survey';
import { resolveChoiceOptions } from '@/utils/choice-source';

/**
 * 「평균에서 제외」(CONTEXT.md) 보기의 값 코드 — 화면 척도 평균과 .sav·.sps 사용자 결측이 함께 보는 한 규칙.
 *
 * 둘이 따로 판정하면 화면 평균과 SPSS 평균이 갈린다(ADR 0046). 번호(97·98·99)가 아니라 보기에 붙은
 * 표시만 본다 — 원문 코드표가 99 를 기타로 정한 설문(유가공업)과 해당없음이 6 인 설문(여성기업 사전조사)이
 * 둘 다 맞게 나온다.
 */

export type QuestionLookup = (questionId: string) => Question | undefined;

function cellsById(question: Question): Map<string, TableCell> {
  const map = new Map<string, TableCell>();
  for (const row of question.tableRowsData ?? []) {
    for (const cell of row.cells) map.set(cell.id, cell);
  }
  return map;
}

/** 열 하나의 값 코드 목록 — [코드, 평균에서 제외 여부]. 척도 줄이 될 수 있는 단일값 열이 아니면 null. */
function ownCodedValues(column: SPSSExportColumn, question: Question): Array<[number, boolean]> | null {
  switch (column.type) {
    case 'single':
      return resolveChoiceOptions(question).map((option, idx) => [
        option.spssNumericCode ?? idx + 1,
        option.excludeFromMean === true,
      ]);
    case 'choice-group':
    case 'radio-group': {
      const valueMap =
        column.type === 'choice-group'
          ? column.choiceGroupCellValueMap
          : column.radioGroupCellValueMap;
      if (!valueMap) return null;
      const cells = cellsById(question);
      return Object.entries(valueMap).map(([cellId, code]) => [
        code,
        cells.get(cellId)?.excludeFromMean === true,
      ]);
    }
    case 'table-cell':
      if (column.tableCellType !== 'radio' || !column.cellOptions) return null;
      return column.cellOptions.map((option, idx) => [
        option.spssNumericCode ?? idx + 1,
        option.excludeFromMean === true,
      ]);
    default:
      return null;
  }
}

/**
 * 언어판끼리 합친 열(CONTEXT.md 「공유 변수명」)은 구성원마다 제 코드로 값을 싣는다(`buildDataRow`) —
 * 대표 문항만 보면 다른 언어판에만 있는 「모름」이 유효값이 된다. 구성원 전부를 모으되, 한 언어판에서
 * 정상 코드인 번호는 다른 언어판이 제외로 표시했어도 빼지 않는다(정상 응답을 잃지 않는 쪽).
 */
function mergeCodedValues(lists: Array<Array<[number, boolean]>>): Array<[number, boolean]> {
  const kept = new Set<number>();
  const excluded = new Set<number>();
  const order: number[] = [];
  for (const list of lists)
    for (const [code, ex] of list) {
      if (!kept.has(code) && !excluded.has(code)) order.push(code);
      (ex ? excluded : kept).add(code);
    }
  return order.map((code) => [code, excluded.has(code) && !kept.has(code)]);
}

/** 값 코드 목록 — [코드, 평균에서 제외 여부]. 척도 줄이 될 수 있는 단일값 열이 아니면 null. */
export function scaleCodedValues(
  column: SPSSExportColumn,
  question: Question,
  questionOf: QuestionLookup = (id) => (id === question.id ? question : undefined),
): Array<[number, boolean]> | null {
  const own = ownCodedValues(column, question);
  if (!own) return null;
  const members = (column.languageMembers ?? []).flatMap((member) => {
    const memberQuestion = questionOf(member.questionId);
    const list = memberQuestion ? ownCodedValues(member, memberQuestion) : null;
    return list ? [list] : [];
  });
  return members.length > 0 ? mergeCodedValues([own, ...members]) : own;
}

/**
 * 보기 소스 표의 라디오 칸 — 파일에 나가는 값이 보기 키(`option.value`)다. 키가 모두 숫자일 때만
 * 숫자 변수라(variable-meta) 그때만 결측을 건다. 화면 척도 평균은 이 열을 척도 줄로 삼지 않는다.
 */
function choiceTableCellCodedValues(column: SPSSExportColumn): Array<[number, boolean]> | null {
  if (column.type !== 'choice-table-cell' || column.tableCellType !== 'radio') return null;
  const options = column.cellOptions ?? [];
  if (options.length === 0) return null;
  const pairs: Array<[number, boolean]> = [];
  for (const option of options) {
    const key = String(option.value ?? '');
    if (!/^-?\d+(\.\d+)?$/.test(key)) return null;
    pairs.push([Number(key), option.excludeFromMean === true]);
  }
  return pairs;
}

export type SpssUserMissing =
  | { values: number[] }
  | { low: number; high: number; value?: number };

/** 범위 [low, high] 안에 정상 코드가 없는가 */
function rangeIsClean(coded: Array<[number, boolean]>, low: number, high: number): boolean {
  return !coded.some(([code, ex]) => !ex && code >= low && code <= high);
}

/**
 * .sav·.sps 사용자 결측 — 「평균에서 제외」 보기의 값 코드. 없으면 undefined.
 *
 * SPSS 는 변수당 낱값 셋 · 범위 하나 · 범위 하나와 낱값 하나 중 하나만 받는다. 제외 코드를 정상 코드
 * 없이 그대로 담는 꼴을 고른다(1·97·98·99 → 97~99 + 1). 어느 꼴로도 정확히 담을 수 없을 때만(정상 코드
 * 사이에 흩어진 제외 코드 다섯 이상) 작은 쪽 셋을 낱값으로 낸다 — 정상 응답을 결측으로 만들지는 않는다.
 */
export function resolveSpssUserMissing(
  column: SPSSExportColumn,
  question: Question | undefined,
  questionOf?: QuestionLookup,
): SpssUserMissing | undefined {
  const coded =
    choiceTableCellCodedValues(column) ??
    (question ? scaleCodedValues(column, question, questionOf) : null);
  if (!coded) return undefined;
  const excluded = [...new Set(coded.filter(([, ex]) => ex).map(([code]) => code))].sort(
    (a, b) => a - b,
  );
  if (excluded.length === 0) return undefined;
  if (excluded.length <= 3) return { values: excluded };
  const low = excluded[0]!;
  const high = excluded[excluded.length - 1]!;
  if (rangeIsClean(coded, low, high)) return { low, high };
  // 낱값 하나를 범위 밖으로 빼면 담기는가 — 양 끝 중 하나만 후보다(가운데를 빼면 범위가 그대로다)
  for (const [single, rest] of [
    [low, excluded.slice(1)],
    [high, excluded.slice(0, -1)],
  ] as const) {
    const restLow = rest[0]!;
    const restHigh = rest[rest.length - 1]!;
    if (rangeIsClean(coded, restLow, restHigh)) return { low: restLow, high: restHigh, value: single };
  }
  return { values: excluded.slice(0, 3) };
}
