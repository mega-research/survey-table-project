import { describe, expect, it } from 'vitest';

import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';

import {
  type ProjectScaleBarInput,
  projectScaleBar,
  resolveScaleBarBandTones,
  resolveSliderBarBandTones,
} from './choice-group-scale-bar';
import { projectScaleSlider } from './scale-slider';

/**
 * 척도 막대의 구간 띠 색 방향(CONTEXT.md 「표 안 슬라이더」).
 *
 * 막대의 띠는 방향 설정 없이 늘 왼쪽이 부정(붉은색)이고 막대의 칸 수 전체의 한가운데로 가른다. **슬라이더를
 * 대신하는 막대만** 슬라이더의 긍정 방향을 받고, 그 막대의 띠는 PC 의 머리글 쪽 색 · 슬라이더와 **같은 쪽**이다 —
 * 눈금만의 한가운데로 가르고 척도 밖 보기(「평균에서 제외」) 칸은 쪽이 없다. 방향을 받지 않은 막대는 지금
 * 출력과 같다.
 */

const DIRECTIONS: ScaleSliderDirection[] = ['positive-right', 'positive-left'];
const flip = (side: string) =>
  side === 'negative' ? 'positive' : side === 'positive' ? 'negative' : side;

const head = (id: string, label: string, colspan: number): HeaderCell => ({
  id,
  label,
  colspan,
  rowspan: 1,
});

interface Fixture {
  name: string;
  /** 척도 칸 — `off` 는 척도 밖 보기(「평균에서 제외」) */
  cells: Array<{ text: string; off?: boolean }>;
  /** 척도 칸이 선 열의 머리(구간 줄) — 없으면 머리글 격자 없는 표 */
  bands?: Array<[label: string, colspan: number]>;
}

/** 항목 | 척도 칸들 — 한 행짜리 표의 막대 · 슬라이더 투영 입력 */
function inputOf(fixture: Fixture): ProjectScaleBarInput {
  const cells: TableCell[] = fixture.cells.map(({ text, off }, n) => ({
    id: `c${n}`,
    type: 'choice_opt',
    content: text,
    ...(off ? { excludeFromMean: true } : {}),
  }));
  const row: TableRow = {
    id: 'r1',
    label: '항목',
    cells: [{ id: 'item', type: 'text', content: '항목' }, ...cells],
  };
  const columns: TableColumn[] = [
    { id: 'col-item', label: '항목' },
    ...cells.map((_, n) => ({ id: `col${n}`, label: '' })),
  ];
  const headerGrid = fixture.bands
    ? [
        [
          head('h-item', '항목', 1),
          ...fixture.bands.map(([label, colspan], n) => head(`h${n}`, label, colspan)),
        ],
      ]
    : undefined;
  return { selectionType: 'radio', columns, headerGrid, row, targetCells: cells };
}

const marks = (count: number, from = 1) =>
  Array.from({ length: count }, (_, n) => ({ text: `${n + from}` }));
const OFF = { text: '모름', off: true };

const FIXTURES: Fixture[] = [
  {
    name: '5점 + 척도 밖 한 칸(뒤) — 구간 줄',
    cells: [...marks(5), OFF],
    bands: [['불만족', 2], ['보통', 1], ['만족', 2], ['', 1]],
  },
  { name: '5점 + 척도 밖 한 칸(뒤) — 머리글 격자 없음', cells: [...marks(5), OFF] },
  {
    // 칸에는 번호만 두고 머리에 이름을 둔 척도 밖 칸 — 막대에는 그 칸만 덮는 구간이 하나 더 생긴다
    name: '5점 + 척도 밖 한 칸(뒤) — 척도 밖 칸에 머리 이름',
    cells: [...marks(5), { text: '9', off: true }],
    bands: [['불만족', 2], ['보통', 1], ['만족', 2], ['모름', 1]],
  },
  {
    name: '5점 + 척도 밖 한 칸(앞) — 구간 줄',
    cells: [OFF, ...marks(5)],
    bands: [['', 1], ['불만족', 2], ['보통', 1], ['만족', 2]],
  },
  { name: '5점 + 척도 밖 한 칸(앞) — 머리글 격자 없음', cells: [OFF, ...marks(5)] },
  {
    name: '10점 구간 5개',
    cells: marks(10),
    bands: [['매우 불만족', 2], ['불만족', 2], ['보통', 2], ['만족', 2], ['매우 만족', 2]],
  },
  {
    name: '10점 구간 5개 + 척도 밖 한 칸(뒤)',
    cells: [...marks(10), OFF],
    bands: [['매우 불만족', 2], ['불만족', 2], ['보통', 2], ['만족', 2], ['매우 만족', 2], ['', 1]],
  },
  {
    name: '11점 양끝 이름',
    cells: marks(11, 0),
    bands: [['전혀 그렇지 않다', 1], ['', 9], ['매우 그렇다', 1]],
  },
  {
    name: '11점 양끝 이름 + 척도 밖 한 칸(뒤)',
    cells: [...marks(11, 0), OFF],
    bands: [['전혀 그렇지 않다', 1], ['', 9], ['매우 그렇다', 1], ['', 1]],
  },
  {
    name: '7점 — 가운데를 비껴 걸친 구간',
    cells: marks(7),
    bands: [['낮음', 2], ['중간', 4], ['높음', 1]],
  },
];

describe('슬라이더를 대신하는 막대의 띠 쪽 — 같은 묶음의 슬라이더와 같다', () => {
  describe.each(FIXTURES)('$name', (fixture) => {
    it.each(DIRECTIONS)('%s: 눈금 칸의 쪽은 그 눈금의 쪽, 척도 밖 칸은 쪽이 없다', (direction) => {
      const input = inputOf(fixture);
      const slider = projectScaleSlider({ ...input, direction });
      const bar = projectScaleBar({ ...input, bandDirection: direction });
      if (!slider.ok || !bar.ok) throw new Error('투영이 폴백했다');
      const tickSideById = new Map(slider.model.ticks.map((tick) => [tick.choiceId, tick.side]));
      const tones = bar.model.bandTones!.cells;
      expect(tones).toHaveLength(bar.model.cells.length);
      expect(tickSideById.size).toBe(fixture.cells.filter((cell) => !cell.off).length);
      bar.model.cells.forEach((cell, index) => {
        // 눈금이 아닌 칸(척도 밖 보기)은 슬라이더의 눈금 목록에 없다 — 중립
        expect(tones[index]!.side, cell.cellId).toBe(tickSideById.get(cell.cellId) ?? 'neutral');
      });
    });

    it.each(DIRECTIONS)('%s: 구간의 쪽은 슬라이더의 그 구간 쪽이다', (direction) => {
      const input = inputOf(fixture);
      const slider = projectScaleSlider({ ...input, direction });
      const bar = projectScaleBar({ ...input, bandDirection: direction });
      if (!slider.ok || !bar.ok) throw new Error('투영이 폴백했다');
      const lead = fixture.cells.findIndex((cell) => !cell.off);
      const tones = bar.model.bandTones!.bands;
      expect(tones).toHaveLength(bar.model.bands.length);
      // 슬라이더의 구간마다 막대에 같은 자리(척도 밖 칸만큼 밀린)의 구간이 있고 쪽이 같다
      const matched = new Set<number>();
      for (const band of slider.model.bands) {
        const index = bar.model.bands.findIndex(
          (barBand) => barBand.start === band.start + lead && barBand.span === band.span,
        );
        expect(index, band.label).toBeGreaterThanOrEqual(0);
        expect(tones[index]!.side, band.label).toBe(band.side);
        matched.add(index);
      }
      // 슬라이더에 없는 막대의 구간은 척도 밖 칸을 덮는 것뿐이고 쪽이 없다
      bar.model.bands.forEach((band, index) => {
        if (matched.has(index)) return;
        const coversOffScale = fixture.cells
          .slice(band.start, band.start + band.span)
          .some((cell) => cell.off);
        expect(coversOffScale, band.label).toBe(true);
        expect(tones[index]!.side, band.label).toBe('neutral');
      });
    });
  });

  it('긍정 방향을 뒤집으면 칸 · 구간의 쪽이 뒤바뀐다 — 가운데와 척도 밖 칸은 그대로 중립이다', () => {
    for (const fixture of FIXTURES) {
      const input = inputOf(fixture);
      const right = projectScaleBar({ ...input, bandDirection: 'positive-right' });
      const left = projectScaleBar({ ...input, bandDirection: 'positive-left' });
      if (!right.ok || !left.ok) throw new Error('투영이 폴백했다');
      for (const key of ['cells', 'bands'] as const) {
        expect(left.model.bandTones![key], `${fixture.name} ${key}`).toEqual(
          right.model.bandTones![key].map((tone) => ({ ...tone, side: flip(tone.side) })),
        );
      }
    }
  });
});

describe('슬라이더를 대신하는 막대의 띠 쪽 — 구간이 슬라이더와 어긋나는 경우', () => {
  it('끝 눈금과 척도 밖 칸을 함께 덮는 머리 칸은 쪽이 없다 — 슬라이더는 그 구간을 눈금까지만 잘라 읽는다', () => {
    const input = inputOf({
      name: '5점 + 척도 밖 — 끝 눈금과 척도 밖 칸을 함께 덮는 머리 칸',
      cells: [...marks(5), OFF],
      bands: [['불만족', 2], ['보통', 1], ['만족', 1], ['기타', 2]],
    });
    const slider = projectScaleSlider({ ...input, direction: 'positive-right' });
    const bar = projectScaleBar({ ...input, bandDirection: 'positive-right' });
    if (!slider.ok || !bar.ok) throw new Error('투영이 폴백했다');
    // 슬라이더는 「기타」를 끝 눈금 한 칸짜리 구간으로 읽는다(긍정)
    expect(slider.model.bands.at(-1)).toMatchObject({ label: '기타', start: 4, span: 1 });
    expect(slider.model.bands.at(-1)!.side).toBe('positive');
    // 막대의 「기타」 구간은 척도 밖 칸까지 덮는다 — 좁은 쪽으로 중립이다(PC 머리글도 눈금 열만 덮는 칸에만 색을 입힌다)
    expect(bar.model.bands.at(-1)).toMatchObject({ label: '기타', start: 4, span: 2 });
    expect(bar.model.bandTones!.bands.map((tone) => tone.side)).toEqual([
      'negative',
      'neutral',
      'positive',
      'neutral',
    ]);
    // 나머지 구간은 슬라이더와 같다
    expect(bar.model.bandTones!.bands.slice(0, 3).map((tone) => tone.side)).toEqual(
      slider.model.bands.slice(0, 3).map((band) => band.side),
    );
  });
});

describe('resolveSliderBarBandTones — 쪽과 짙기', () => {
  const band = (start: number, span: number) => ({ label: `${start}`, start, span });
  const ticksOnly = (count: number) => Array.from({ length: count }, () => false);
  const ELEVEN = [band(0, 1), band(1, 4), band(5, 1), band(6, 4), band(10, 1)];

  it('11점: 왼쪽 부정 · 가운데 중립 · 오른쪽 긍정, 양끝 구간은 짙게 — 방향을 받지 않은 막대와 같은 모양이다', () => {
    const tones = resolveSliderBarBandTones({
      bands: ELEVEN,
      offScale: ticksOnly(11),
      direction: 'positive-right',
    });
    expect(tones.bands).toEqual([
      { side: 'negative', strong: true },
      { side: 'negative', strong: false },
      { side: 'neutral', strong: false },
      { side: 'positive', strong: false },
      { side: 'positive', strong: true },
    ]);
    // 척도 밖 칸이 없고 구간이 가운데에 대칭이면 기존 막대의 판정과 같다
    expect(tones.bands).toEqual(resolveScaleBarBandTones(ELEVEN, 11));
  });

  it('긍정이 왼쪽이면 쪽이 뒤집힌다 — 왼쪽이 긍정, 오른쪽이 부정. 가운데와 양끝의 짙기는 그대로다', () => {
    const tones = resolveSliderBarBandTones({
      bands: ELEVEN,
      offScale: ticksOnly(11),
      direction: 'positive-left',
    });
    expect(tones.bands).toEqual([
      { side: 'positive', strong: true },
      { side: 'positive', strong: false },
      { side: 'neutral', strong: false },
      { side: 'negative', strong: false },
      { side: 'negative', strong: true },
    ]);
  });

  it('짝수 눈금은 가운데 경계로 가르고, 그쪽 구간이 하나뿐이면 짙게 하지 않는다', () => {
    const tones = resolveSliderBarBandTones({
      bands: [band(0, 3), band(3, 3)],
      offScale: ticksOnly(6),
      direction: 'positive-left',
    });
    expect(tones.bands).toEqual([
      { side: 'positive', strong: false },
      { side: 'negative', strong: false },
    ]);
  });

  it('헤더에 구간이 없는 막대는 칸마다 띠 하나다 — 5점은 가운데 칸이 중립, 양끝 칸이 짙다', () => {
    const tones = resolveSliderBarBandTones({
      bands: [],
      offScale: ticksOnly(5),
      direction: 'positive-right',
    });
    expect(tones.cells).toEqual([
      { side: 'negative', strong: true },
      { side: 'negative', strong: false },
      { side: 'neutral', strong: false },
      { side: 'positive', strong: false },
      { side: 'positive', strong: true },
    ]);
    expect(tones.bands).toEqual([]);
  });

  it('척도 밖 칸은 한가운데 계산에서 빠진다 — 5점 + 척도 밖 한 칸의 「보통」은 중립이고, 짙은 띠는 끝 눈금이다', () => {
    const tones = resolveSliderBarBandTones({
      bands: [],
      offScale: [...ticksOnly(5), true],
      direction: 'positive-right',
    });
    expect(tones.cells).toEqual([
      { side: 'negative', strong: true },
      { side: 'negative', strong: false },
      { side: 'neutral', strong: false },
      { side: 'positive', strong: false },
      // 끝 눈금 — 막대의 끝 칸이 아니어도 눈금 줄의 끝이다
      { side: 'positive', strong: true },
      { side: 'neutral', strong: false },
    ]);
    // 방향을 받지 않은 막대의 판정은 칸 수 전체로 가른다 — 「보통」이 부정 쪽, 척도 밖 칸이 긍정 쪽이다
    const perCell = Array.from({ length: 6 }, (_, n) => band(n, 1));
    expect(resolveScaleBarBandTones(perCell, 6).map((tone) => tone.side)).toEqual([
      'negative',
      'negative',
      'negative',
      'positive',
      'positive',
      'positive',
    ]);
  });

  it('척도 밖 칸을 덮는 구간은 쪽이 없다 — 끝 눈금과 척도 밖 칸을 함께 덮는 구간도', () => {
    const tones = resolveSliderBarBandTones({
      // 눈금 5 + 척도 밖 1 — 마지막 구간이 끝 눈금(4)과 척도 밖 칸(5)을 함께 덮는다
      bands: [band(0, 2), band(2, 1), band(3, 1), band(4, 2)],
      offScale: [...ticksOnly(5), true],
      direction: 'positive-right',
    });
    expect(tones.bands.map((tone) => tone.side)).toEqual([
      'negative',
      'neutral',
      'positive',
      'neutral',
    ]);
  });

  it('가운데를 비껴 걸친 구간은 가운데 자리의 쪽이다 — 슬라이더의 규칙(기존 막대는 회색으로 본다)', () => {
    const bands = [band(0, 2), band(2, 4), band(6, 1)];
    const tones = resolveSliderBarBandTones({
      bands,
      offScale: ticksOnly(7),
      direction: 'positive-right',
    });
    expect(tones.bands.map((tone) => tone.side)).toEqual(['negative', 'positive', 'positive']);
    expect(resolveScaleBarBandTones(bands, 7).map((tone) => tone.side)).toEqual([
      'negative',
      'neutral',
      'positive',
    ]);
  });

  it('눈금이 이어져 있지 않으면(슬라이더로 그릴 수 없는 묶음) 전부 중립이다', () => {
    const tones = resolveSliderBarBandTones({
      bands: [band(0, 2), band(3, 2)],
      offScale: [false, false, true, false, false],
      direction: 'positive-right',
    });
    expect([...tones.cells, ...tones.bands].every((tone) => tone.side === 'neutral')).toBe(true);
    expect([...tones.cells, ...tones.bands].some((tone) => tone.strong)).toBe(false);
  });
});

describe('projectScaleBar — 방향을 받지 않은 막대는 그대로다', () => {
  const plain = inputOf({ name: '5점', cells: marks(5) });

  it('방향을 넘기면 방향과 띠 색이 모델에 실린다', () => {
    const projected = projectScaleBar({ ...plain, bandDirection: 'positive-left' });
    if (!projected.ok) throw new Error('막대를 못 그렸다');
    expect(projected.model.bandDirection).toBe('positive-left');
    expect(projected.model.bandTones!.cells.map((tone) => tone.side)).toEqual([
      'positive',
      'positive',
      'neutral',
      'negative',
      'negative',
    ]);
  });

  it('넘기지 않으면 모델에 두 필드가 없다 — 기존 막대의 모델은 그대로다', () => {
    const without = projectScaleBar(plain);
    const withDirection = projectScaleBar({ ...plain, bandDirection: 'positive-right' });
    if (!without.ok || !withDirection.ok) throw new Error('막대를 못 그렸다');
    expect(without.model).not.toHaveProperty('bandDirection');
    expect(without.model).not.toHaveProperty('bandTones');
    expect(projectScaleBar({ ...plain, bandDirection: undefined })).toEqual(without);
    // 방향은 띠 색만 정한다 — 칸 · 구간 · 라벨은 같다
    const { bandDirection: _direction, bandTones: _tones, ...rest } = withDirection.model;
    expect(rest).toEqual(without.model);
  });

  it('척도 밖 칸이 낀 막대도 방향을 넘기지 않으면 칸 · 구간 · 라벨이 그대로다', () => {
    const input = inputOf(FIXTURES[0]!);
    const without = projectScaleBar(input);
    const withDirection = projectScaleBar({ ...input, bandDirection: 'positive-right' });
    if (!without.ok || !withDirection.ok) throw new Error('막대를 못 그렸다');
    const { bandDirection: _direction, bandTones: _tones, ...rest } = withDirection.model;
    expect(rest).toEqual(without.model);
  });

  it('못 그리는 묶음의 폴백 이유는 방향과 무관하다', () => {
    const tooMany = inputOf({ name: '13점', cells: marks(13) });
    expect(projectScaleBar({ ...tooMany, bandDirection: 'positive-left' })).toEqual({
      ok: false,
      reason: 'cell-count',
    });
  });
});
