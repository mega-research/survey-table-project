import { describe, expect, it } from 'vitest';

import type { TableCell, TableColumn, TableRow } from '@/types/survey';

import {
  type ProjectScaleBarInput,
  projectScaleBar,
  resolveScaleBarBandTones,
} from './choice-group-scale-bar';

/**
 * 척도 막대의 구간 띠 색 방향(CONTEXT.md 「표 안 슬라이더」).
 *
 * 막대의 띠는 방향 설정 없이 늘 왼쪽이 부정(붉은색)이다. 슬라이더를 대신하는 막대만 슬라이더의 긍정 방향을
 * 넘긴다 — 긍정이 왼쪽이면 쪽이 뒤집힌다(왼쪽이 푸른색). 넘기지 않으면 지금 출력과 같다.
 */

const band = (start: number, span: number) => ({ label: `${start}`, start, span });

describe('resolveScaleBarBandTones — 방향', () => {
  const ELEVEN = [band(0, 1), band(1, 4), band(5, 1), band(6, 4), band(10, 1)];

  it('긍정이 왼쪽이면 쪽이 뒤집힌다 — 왼쪽이 긍정, 오른쪽이 부정. 가운데와 양끝의 짙기는 그대로다', () => {
    expect(resolveScaleBarBandTones(ELEVEN, 11, 'positive-left')).toEqual([
      { side: 'positive', strong: true },
      { side: 'positive', strong: false },
      { side: 'neutral', strong: false },
      { side: 'negative', strong: false },
      { side: 'negative', strong: true },
    ]);
  });

  it('짝수 칸도 뒤집힌다 — 그쪽 구간이 하나뿐이면 짙게 하지 않는 것도 그대로다', () => {
    expect(resolveScaleBarBandTones([band(0, 3), band(3, 3)], 6, 'positive-left')).toEqual([
      { side: 'positive', strong: false },
      { side: 'negative', strong: false },
    ]);
  });

  it.each([
    ['11점', ELEVEN, 11],
    ['짝수 칸', [band(0, 3), band(3, 3)], 6],
    ['가운데를 걸친 구간', [band(0, 2), band(2, 3), band(5, 2)], 7],
    ['칸마다 띠 하나', [band(0, 1), band(1, 1), band(2, 1), band(3, 1), band(4, 1)], 5],
  ] as const)('%s: 방향을 넘기지 않거나 긍정이 오른쪽이면 지금 출력과 같다', (_name, bands, count) => {
    const current = resolveScaleBarBandTones(bands, count);
    // 지금 출력 — 왼쪽이 부정이다
    expect(current[0]!.side).toBe('negative');
    expect(current.at(-1)!.side).toBe('positive');
    expect(resolveScaleBarBandTones(bands, count, undefined)).toEqual(current);
    expect(resolveScaleBarBandTones(bands, count, 'positive-right')).toEqual(current);
  });
});

describe('projectScaleBar — 띠 색 방향을 모델에 싣는다', () => {
  const cells: TableCell[] = ['①', '②', '③', '④', '⑤'].map((content, n) => ({
    id: `c${n}`,
    type: 'choice_opt',
    content,
  }));
  const row: TableRow = { id: 'r1', label: '항목', cells };
  const columns: TableColumn[] = cells.map((_, n) => ({ id: `col${n}`, label: '' }));
  const input: ProjectScaleBarInput = { selectionType: 'radio', columns, row, targetCells: cells };

  it('방향을 넘기면 모델에 그대로 실린다', () => {
    const projected = projectScaleBar({ ...input, bandDirection: 'positive-left' });
    if (!projected.ok) throw new Error('막대를 못 그렸다');
    expect(projected.model.bandDirection).toBe('positive-left');
  });

  it('넘기지 않으면 모델에 필드가 없다 — 기존 막대의 모델은 그대로다', () => {
    const plain = projectScaleBar(input);
    const withDirection = projectScaleBar({ ...input, bandDirection: 'positive-right' });
    if (!plain.ok || !withDirection.ok) throw new Error('막대를 못 그렸다');
    expect(plain.model).not.toHaveProperty('bandDirection');
    expect(projectScaleBar({ ...input, bandDirection: undefined })).toEqual(plain);
    // 방향은 띠 색만 정한다 — 칸 · 구간 · 라벨은 같다
    const { bandDirection: _direction, ...rest } = withDirection.model;
    expect(rest).toEqual(plain.model);
  });

  it('못 그리는 묶음의 폴백 이유는 방향과 무관하다', () => {
    const tooMany: TableCell[] = Array.from({ length: 13 }, (_, n) => ({
      id: `c${n}`,
      type: 'choice_opt',
      content: `${n + 1}`,
    }));
    const wide: ProjectScaleBarInput = {
      selectionType: 'radio',
      columns: tooMany.map((_, n) => ({ id: `col${n}`, label: '' })),
      row: { id: 'r1', label: '항목', cells: tooMany },
      targetCells: tooMany,
    };
    expect(projectScaleBar({ ...wide, bandDirection: 'positive-left' })).toEqual({
      ok: false,
      reason: 'cell-count',
    });
  });
});
