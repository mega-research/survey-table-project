import type { SPSSExportColumn } from '@/lib/analytics/spss-excel-export';
import type { Question, TableCell } from '@/types/survey';
import { resolveChoiceOptions } from '@/utils/choice-source';

/**
 * 「평균에서 제외」(CONTEXT.md) 보기의 값 코드 — 화면 척도 평균과 .sav 사용자 결측이 함께 보는 한 규칙.
 *
 * 둘이 따로 판정하면 화면 평균과 SPSS 평균이 갈린다(ADR 0046). 번호(97·98·99)가 아니라 보기에 붙은
 * 표시만 본다 — 원문 코드표가 99 를 기타로 정한 설문(유가공업)과 해당없음이 6 인 설문(여성기업 사전조사)이
 * 둘 다 맞게 나온다.
 */

function cellsById(question: Question): Map<string, TableCell> {
  const map = new Map<string, TableCell>();
  for (const row of question.tableRowsData ?? []) {
    for (const cell of row.cells) map.set(cell.id, cell);
  }
  return map;
}

/** 값 코드 목록 — [코드, 평균에서 제외 여부]. 단일값 선택 열이 아니면 null. */
export function scaleCodedValues(
  column: SPSSExportColumn,
  question: Question,
): Array<[number, boolean]> | null {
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

export type SpssUserMissing = { values: number[] } | { low: number; high: number };

/**
 * .sav 사용자 결측 — 「평균에서 제외」 보기의 값 코드. 없으면 undefined.
 *
 * SPSS 는 낱값을 변수당 3개까지만 받는다. 넘치면 범위(최소~최대)로 잡되, 그 범위 안에 제외되지 않은
 * 코드가 있으면 범위가 정상 응답까지 지우므로 작은 쪽 3개만 낱값으로 낸다.
 */
export function resolveSpssUserMissing(
  column: SPSSExportColumn,
  question: Question | undefined,
): SpssUserMissing | undefined {
  if (!question) return undefined;
  const coded = scaleCodedValues(column, question);
  if (!coded) return undefined;
  const excluded = [...new Set(coded.filter(([, ex]) => ex).map(([code]) => code))].sort(
    (a, b) => a - b,
  );
  if (excluded.length === 0) return undefined;
  if (excluded.length <= 3) return { values: excluded };
  const low = excluded[0]!;
  const high = excluded[excluded.length - 1]!;
  const kept = coded.some(([code, ex]) => !ex && code >= low && code <= high);
  return kept ? { values: excluded.slice(0, 3) } : { low, high };
}
