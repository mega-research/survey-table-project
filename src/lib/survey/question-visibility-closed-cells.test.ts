import { describe, expect, it } from 'vitest';

import { stripHiddenQuestionValues } from '@/lib/survey/question-visibility';
import type { Question, TableCell } from '@/types/survey';

import { q0, whenQ0Is1 } from '../../../tests/helpers/hidden-cell-scenarios';

/**
 * strip 은 「보이는 칸」 판정의 **구조로 숨은 칸** 갈래만 지운다 — 값에서 파생해 닫힌 칸(행 · 열 차례로 열기, 열지 않은
 * 벌)에 남는 계산 칸 값 · 빈 키와 병합에 덮인 칸의 잔존값은 그대로 둔다(보이는 칸 스펙 5절 「그대로 둔다」). 닫힌 범위에는
 * 응답자 값이 있을 수 없다 — 값이 있으면 파생이 그 범위를 연다.
 */
const text = (id: string): TableCell => ({ id, type: 'text', content: id });
const input = (id: string, more: Partial<TableCell> = {}): TableCell => ({ id, type: 'input', content: '', ...more });
const calc = (id: string): TableCell => ({ id, type: 'calc', content: '' }) as TableCell;

describe('strip 이 지우지 않는 칸', () => {
  // 열 조건(구조 숨김)과 행 차례로 열기(값 파생 숨김)가 함께 걸린 표 — 숨김이 생길 수 있어 strip 이 판정을 돈다
  const question = {
    id: 'q1',
    type: 'table',
    title: '표',
    required: false,
    order: 1,
    tableColumns: [
      { id: 'c0', label: '항목' },
      { id: 'c1', label: '값' },
      { id: 'c2', label: '조건 열', displayCondition: whenQ0Is1 },
    ],
    tableRowsData: [
      { id: 'r0', label: '앞', cells: [text('r0c0'), input('r0c1'), input('r0c2')] },
      { id: 's1', label: '묶음1', cells: [calc('s1sum'), input('s1c1'), text('s1c2')] },
      { id: 's2', label: '묶음2', cells: [calc('s2sum'), input('s2c1'), text('s2c2')] },
      {
        id: 'rm',
        label: '병합',
        cells: [text('rm0'), { ...text('A'), colspan: 2 }, input('B', { isHidden: true })],
      },
    ],
    stagedRowsConfig: { enabled: true, rowIds: ['s1', 's2'], initialVisibleCount: 1 },
  } as Question;

  it('닫힌 차례 행의 계산 칸 값 · 빈 키와 병합에 덮인 칸의 잔존값은 남고, 구조로 숨은 열의 값만 지운다', () => {
    const answers = { r0c1: '1', r0c2: '숨은 열', s2c1: '', s2sum: '0', B: '덮인 칸 잔존' };
    const out = stripHiddenQuestionValues([q0, question], { q1: answers });
    expect(out['q1']).toEqual({ r0c1: '1', s2c1: '', s2sum: '0', B: '덮인 칸 잔존' });
  });
});
