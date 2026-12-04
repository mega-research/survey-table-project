import { ORPCError } from '@orpc/server';
import { sql, type SQL } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { CONTACT_COLUMN_SQL } from '@/lib/operations/contacts-filter-sql.server';
import {
  CONTACT_COLUMN_DEFINITIONS,
  FILTER_NONE_LABEL,
  FILTER_NONE_VALUE,
  FILTER_SOURCE,
  contactColumnChoices,
  contactColumnKindOf,
  shapeColumnValues,
} from '@/lib/operations/filter-shared';
import { testFlagForScope, type OperationsDataScope } from '@/server/data-scope';
import { listAssignmentOptions } from '@/server/read-models/contact-assignment-options';
import { getContactResultCodes } from '@/server/read-models/contacts';

import type { AssignmentFacetsOutput } from '../domain/contact-assignment';
import { ATTR_VALUES_CHECKBOX_LIMIT, assertAttrColumnAllowed } from './contact-attr-values';

/**
 * 컨택원 수정 화면 오른쪽 값 목록 — 조건 줄이 고른 열의 값과 값별 인원(명단 전체 기준).
 *
 * 체크박스로 그리는 열은 조사 대상 열 머리 필터와 같은 기준이다: 고정 선택지 열(결과코드·응답 상태·메일·
 * 현재 컨택원)은 열 정의 표의 선택지(`contactColumnChoices`), 명단 열은 값 종류가 체크박스 상한(20) 이하일 때만.
 * 그 밖(시스템ID·개인정보·값이 많은 명단 열)은 'many' 로 답해 화면이 조건에 맞는 대상 목록을 그린다.
 * 값 식은 서버 adapter(`CONTACT_COLUMN_SQL` 의 `facetValueExpr`)가, 이 화면이 받지 않는 열(링크 클릭)은
 * 열 정의 표의 `inAssignmentEditor` 가 정한다.
 */
export async function listAssignmentFacets(
  surveyId: string,
  scope: OperationsDataScope,
  source: string,
): Promise<AssignmentFacetsOutput> {
  const isTest = testFlagForScope(scope);
  const kind = contactColumnKindOf(source);
  const definition = kind ? CONTACT_COLUMN_DEFINITIONS[kind] : null;
  if (!kind || !definition?.inAssignmentEditor) {
    throw new ORPCError('BAD_REQUEST', { message: '값 목록을 낼 수 없는 열입니다.' });
  }
  const valueExprOf = CONTACT_COLUMN_SQL[kind].facetValueExpr;
  if (!valueExprOf) return { kind: 'many' };

  if (definition.filterMode === 'values') {
    await assertAttrColumnAllowed(surveyId, source.slice(FILTER_SOURCE.ATTRS_PREFIX.length), scope);
    const counts = await countBy(
      surveyId,
      isTest,
      valueExprOf(source),
      ATTR_VALUES_CHECKBOX_LIMIT + 2,
    );
    // 센티널과 같은 실제 값은 선택지에서 뺀다 — 파서가 빈 값으로 승격시킨다(shapeColumnValues).
    const shaped = shapeColumnValues(counts, { limit: ATTR_VALUES_CHECKBOX_LIMIT, overflow: 'flag' });
    if (shaped.overflowed) return { kind: 'many' };
    const values = shaped.values.map((c) => ({ value: c.value, label: c.value, count: c.count }));
    return withNone(values, counts);
  }

  const [resultCodes, assignmentOptions] = await Promise.all([
    definition.choices === 'resultCodes' ? getContactResultCodes(surveyId) : Promise.resolve([]),
    definition.choices === 'assignments'
      ? listAssignmentOptions(surveyId, scope)
      : Promise.resolve([]),
  ]);
  const counts = await countBy(surveyId, isTest, valueExprOf(source));
  return fixed(
    contactColumnChoices(source, { resultCodes, assignmentOptions }) ?? [],
    counts,
    definition.emptyChoiceValue ?? FILTER_NONE_VALUE,
  );
}

interface ValueCount {
  value: string | null;
  count: number;
}

async function countBy(
  surveyId: string,
  isTest: boolean,
  valueExpr: SQL,
  limit?: number,
): Promise<ValueCount[]> {
  const rows = await db.execute(sql`
    SELECT v, count(*)::int AS n FROM (
      SELECT ${valueExpr} AS v
      FROM contact_targets
      WHERE "contact_targets".survey_id = ${surveyId}
        AND "contact_targets".is_test = ${isTest}
    ) t
    GROUP BY v
    ORDER BY n DESC
    ${limit !== undefined ? sql`LIMIT ${limit}` : sql``}
  `);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    value: r['v'] == null ? null : String(r['v']),
    count: Number(r['n'] ?? 0),
  }));
}

/**
 * 고정 선택지 순서대로 인원을 붙인다. 빈 값(null)은 그 열의 빈 값 선택지(`emptyChoiceValue` — 응답 상태·메일은
 * 'none', 결과코드·컨택원은 FILTER_NONE_VALUE)의 인원이다.
 */
function fixed(
  options: Array<{ value: string; label: string }>,
  counts: ValueCount[],
  emptyValue: string,
): AssignmentFacetsOutput {
  const byValue = new Map(counts.map((c) => [c.value ?? emptyValue, c.count]));
  return {
    kind: 'values',
    values: options.map((o) => ({ ...o, count: byValue.get(o.value) ?? 0 })),
    total: counts.reduce((n, c) => n + c.count, 0),
  };
}

/** attrs 값 목록 끝에 빈 값 줄 — 빈 값 행이 실제로 있을 때만. */
function withNone(
  values: Array<{ value: string; label: string; count: number }>,
  counts: ValueCount[],
): AssignmentFacetsOutput {
  const empty = counts.find((c) => c.value === null)?.count ?? 0;
  return {
    kind: 'values',
    values: [
      ...values,
      ...(empty > 0 ? [{ value: FILTER_NONE_VALUE, label: FILTER_NONE_LABEL, count: empty }] : []),
    ],
    total: counts.reduce((n, c) => n + c.count, 0),
  };
}
