import { describe, expect, it } from 'vitest';

import type { ChoiceGroup, HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';

import { projectScaleBar } from './choice-group-scale-bar';
import {
  type ProjectRowSliderLayoutInput,
  type RowSliderSegment,
  projectRowSliderLayout,
} from './row-scale-bars';

/**
 * 행 단위 배치의 한 행 — 「슬라이더 묶음을 막대로」(`sliderAsBar`, CONTEXT.md 「표 안 슬라이더」).
 *
 * 「표 안 슬라이더」를 켠 표의 좁은 화면은 슬라이더가 서던 자리에 척도 막대를 그린다. 슬라이더 방향이 있는
 * 묶음을 보기 모양이 척도 막대인 묶음처럼 막대 투영에 넘긴다 — 막대로 그려지면 막대 조각, 못 그리면 원본
 * 조각이고 막대 폴백 이유가 남는다. 슬라이더로도 못 그리는 묶음은 막대를 시도하지 않는다(지금처럼 원본 조각 +
 * 슬라이더 폴백 이유). 옵션을 넘기지 않으면 출력이 지금과 같다.
 */

const head = (id: string, label: string, colspan: number): HeaderCell => ({
  id,
  label,
  colspan,
  rowspan: 1,
});
const USE: ChoiceGroup = { id: 'g-use', groupKey: 'rad1', type: 'radio', label: '활용 여부' };
const SAT: ChoiceGroup = {
  id: 'g-sat',
  groupKey: 'rad2',
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
};
const useCells: TableCell[] = [
  { id: 'use1', type: 'choice_opt', content: '①', choiceGroupId: 'g-use' },
  { id: 'use2', type: 'choice_opt', content: '②', choiceGroupId: 'g-use' },
];
/** 눈금 n 개짜리 만족도 칸 — 칸 글자는 1부터의 번호 */
const satCells = (count: number, groupId: string | undefined = 'g-sat'): TableCell[] =>
  Array.from({ length: count }, (_, n) => ({
    id: `sat${n}`,
    type: 'choice_opt' as const,
    content: `${n + 1}`,
    ...(groupId ? { choiceGroupId: groupId } : {}),
  }));

/** 평가항목 | 활용 여부 2칸 | 만족도 칸들 */
function tableOf(sat: TableCell[], options: { withUse?: boolean } = {}) {
  const withUse = options.withUse ?? true;
  const columns: TableColumn[] = [
    { id: 'item', label: '평가항목' },
    ...(withUse
      ? [
          { id: 'u1', label: '활용함' },
          { id: 'u2', label: '활용 안함' },
        ]
      : []),
    ...sat.map((_, n) => ({ id: `s${n}`, label: '' })),
  ];
  const headerGrid: HeaderCell[][] = [
    [
      head('h-item', '평가항목', 1),
      ...(withUse ? [head('h-u1', '활용함', 1), head('h-u2', '활용 안함', 1)] : []),
      head('h-sat', '만족도', sat.length),
    ],
  ];
  const row: TableRow = {
    id: 'r1',
    label: '회의실 지원',
    cells: [
      { id: 'item-cell', type: 'text', content: '회의실 지원' },
      ...(withUse ? useCells : []),
      ...sat,
    ],
  };
  return { columns, headerGrid, row };
}

function input(
  sat: TableCell[],
  overrides: Partial<ProjectRowSliderLayoutInput> = {},
  options: { withUse?: boolean } = {},
): ProjectRowSliderLayoutInput {
  const { columns, headerGrid, row } = tableOf(sat, options);
  return {
    columns,
    barHeaderGrid: headerGrid,
    pieceHeaderGrid: headerGrid,
    showPieceHeader: true,
    row,
    choiceGroups: [USE, SAT],
    ungroupedSelectionType: null,
    wide: false,
    ...overrides,
  };
}

const kinds = (segments: RowSliderSegment[] | null) =>
  segments?.map((segment) =>
    segment.kind === 'bar'
      ? `bar:${segment.bar.key}`
      : segment.kind === 'slider'
        ? `slider:${segment.slider.key}`
        : segment.kind === 'tiles'
          ? `tiles:${segment.group.id}`
          : `original:${segment.piece.columns.map((c) => c.id).join(',')}`,
  ) ?? null;

const barOf = (segments: RowSliderSegment[] | null) => {
  const segment = segments?.find((s) => s.kind === 'bar');
  if (segment?.kind !== 'bar') throw new Error('막대 조각이 없다');
  return segment.bar;
};

describe('projectRowSliderLayout — 슬라이더 묶음을 막대로', () => {
  it('슬라이더 묶음이 막대 조각이 된다 — 칸은 그 묶음의 보기 칸 그대로이고 방향이 실린다', () => {
    const sat = satCells(5);
    const layout = projectRowSliderLayout(input(sat, { sliderAsBar: true }));
    expect(kinds(layout.segments)).toEqual(['tiles:g-use', 'bar:g-sat']);
    expect(layout.fallbacks).toEqual([]);
    expect(layout.sliderFallbacks).toEqual([]);
    const bar = barOf(layout.segments);
    expect(bar.group).toBe(SAT);
    expect(bar.cells.map((cell) => cell.id)).toEqual(sat.map((cell) => cell.id));
    // 막대 칸은 원래 보기 칸 id — 호스트의 토글이 받는 값 그대로다
    expect(bar.model.cells.map((cell) => cell.cellId)).toEqual(sat.map((cell) => cell.id));
    expect(bar.model.bandDirection).toBe('positive-right');
  });

  it('막대의 모델은 보기 모양이 척도 막대인 묶음의 것과 같다 — 방향과 띠 색만 더 실린다', () => {
    const sat = satCells(7);
    const asBar = barOf(projectRowSliderLayout(input(sat, { sliderAsBar: true })).segments);
    const scaleBarGroup: ChoiceGroup = { ...USE, id: 'g-sat', label: '만족도', mobileScaleBar: true };
    const plain = barOf(
      projectRowSliderLayout(input(sat, { choiceGroups: [USE, scaleBarGroup] })).segments,
    );
    expect(plain.model).not.toHaveProperty('bandDirection');
    expect(plain.model).not.toHaveProperty('bandTones');
    const { bandDirection, bandTones, ...rest } = asBar.model;
    expect(rest).toEqual(plain.model);
    expect(bandDirection).toBe('positive-right');
    // 띠 색은 칸마다 · 구간마다 하나씩 실린다(쪽의 근거는 choice-group-scale-bar-band-direction 테스트가 본다)
    expect(bandTones!.cells).toHaveLength(sat.length);
    expect(bandTones!.bands).toHaveLength(asBar.model.bands.length);
  });

  it('긍정 방향이 왼쪽인 묶음은 그 방향을 막대에 싣는다', () => {
    const layout = projectRowSliderLayout(
      input(satCells(5), {
        sliderAsBar: true,
        choiceGroups: [USE, { ...SAT, scaleSlider: 'positive-left' }],
      }),
    );
    expect(barOf(layout.segments).model.bandDirection).toBe('positive-left');
  });

  it('13눈금은 슬라이더로는 그려지지만 막대로는 못 그린다 — 원본 조각이고 막대 폴백 이유가 남는다', () => {
    const sat = satCells(13);
    // 옵션이 없으면 슬라이더다(슬라이더는 13눈금까지)
    expect(kinds(projectRowSliderLayout(input(sat)).segments)).toEqual([
      'tiles:g-use',
      'slider:g-sat',
    ]);
    const layout = projectRowSliderLayout(input(sat, { sliderAsBar: true }));
    expect(kinds(layout.segments)).toEqual([
      'tiles:g-use',
      `original:${sat.map((_, n) => `s${n}`).join(',')}`,
    ]);
    expect(layout.fallbacks).toEqual([
      { key: 'g-sat', group: SAT, reason: 'cell-count', insteadOfSlider: true },
    ]);
    // 슬라이더로는 그릴 수 있는 묶음이다 — 슬라이더 폴백 이유는 남지 않는다
    expect(layout.sliderFallbacks).toEqual([]);
  });

  it('묶음이 13눈금 하나뿐인 행은 행 전체를 원본 표 조각으로 그린다', () => {
    const layout = projectRowSliderLayout(
      input(satCells(13), { sliderAsBar: true, choiceGroups: [SAT] }, { withUse: false }),
    );
    expect(layout.segments).toBeNull();
    expect(layout.fallbacks.map((fallback) => fallback.reason)).toEqual(['cell-count']);
  });

  it('슬라이더로 못 그리는 묶음은 막대를 시도하지 않는다 — 원본 조각이고 슬라이더 폴백 이유만 남는다', () => {
    // 척도 밖 보기가 눈금 사이에 낀 묶음 — 슬라이더는 비연속이라 못 그리지만 막대는 그릴 수 있는 모양이다
    const sat = satCells(5).map((cell, n) => (n === 2 ? { ...cell, excludeFromMean: true } : cell));
    const base = input(sat, { sliderAsBar: true });
    expect(
      projectScaleBar({
        selectionType: 'radio',
        columns: base.columns,
        headerGrid: base.barHeaderGrid,
        row: base.row,
        targetCells: sat,
      }).ok,
    ).toBe(true);
    const layout = projectRowSliderLayout(base);
    expect(kinds(layout.segments)).toEqual(['tiles:g-use', 'original:s0,s1,s2,s3,s4']);
    expect(layout.sliderFallbacks).toEqual([
      { key: 'g-sat', group: SAT, reason: 'non-contiguous' },
    ]);
    expect(layout.fallbacks).toEqual([]);
    // 옵션이 없을 때와 같은 결과다
    expect(layout).toEqual(projectRowSliderLayout(input(sat)));
  });

  it('척도 밖 보기는 막대의 끝 칸으로 붙는다 — 칸을 떼지 않는다', () => {
    const sat: TableCell[] = [
      ...satCells(5),
      { id: 'na', type: 'choice_opt', content: '모름', choiceGroupId: 'g-sat', excludeFromMean: true },
    ];
    const layout = projectRowSliderLayout(input(sat, { sliderAsBar: true }));
    expect(kinds(layout.segments)).toEqual(['tiles:g-use', 'bar:g-sat']);
    const bar = barOf(layout.segments);
    expect(bar.model.cells.map((cell) => cell.cellId)).toEqual([
      'sat0',
      'sat1',
      'sat2',
      'sat3',
      'sat4',
      'na',
    ]);
    expect(bar.model.cells.at(-1)!.text).toBe('모름');
    // 띠의 쪽은 눈금만으로 가른다 — 가운데 눈금이 중립이고 척도 밖 칸은 쪽이 없다(슬라이더와 같다)
    expect(bar.model.bandTones!.cells.map((tone) => tone.side)).toEqual([
      'negative',
      'negative',
      'neutral',
      'positive',
      'positive',
      'neutral',
    ]);
  });

  it('슬라이더가 아닌 묶음은 제 보기 모양 그대로다 — 척도 막대 묶음의 막대에는 방향이 실리지 않는다', () => {
    const useAsBar: ChoiceGroup = { ...USE, mobileScaleBar: true };
    const layout = projectRowSliderLayout(
      input(satCells(5), { sliderAsBar: true, choiceGroups: [useAsBar, SAT] }),
    );
    expect(kinds(layout.segments)).toEqual(['bar:g-use', 'bar:g-sat']);
    const [use, sat] = layout.segments!;
    if (use?.kind !== 'bar' || sat?.kind !== 'bar') throw new Error('막대 조각이 아니다');
    expect(use.bar.model).not.toHaveProperty('bandDirection');
    expect(use.bar.model).not.toHaveProperty('bandTones');
    expect(sat.bar.model.bandDirection).toBe('positive-right');
  });

  it('넓은 화면에서는 읽지 않는다 — 막대는 좁은 화면의 모양이다', () => {
    const wide = input(satCells(5), { wide: true });
    expect(projectRowSliderLayout({ ...wide, sliderAsBar: true })).toEqual(
      projectRowSliderLayout(wide),
    );
  });
});

describe('projectRowSliderLayout — 그룹 없는 묶음(문항 설정의 방향)을 막대로', () => {
  const ungrouped = (count: number, overrides: Partial<ProjectRowSliderLayoutInput> = {}) =>
    input(
      satCells(count, undefined),
      {
        choiceGroups: [],
        ungroupedSelectionType: 'radio',
        ungroupedSliderDirection: 'positive-left',
        ...overrides,
      },
      { withUse: false },
    );

  it('문항 설정으로 켠 슬라이더의 이어진 묶음이 막대 조각이 된다 — 방향은 문항 설정의 것이다', () => {
    const layout = projectRowSliderLayout(ungrouped(5, { sliderAsBar: true }));
    expect(kinds(layout.segments)).toEqual(['bar:run:sat0']);
    const bar = barOf(layout.segments);
    expect(bar.group).toBeUndefined();
    expect(bar.model.bandDirection).toBe('positive-left');
    expect(layout.fallbacks).toEqual([]);
    expect(layout.sliderFallbacks).toEqual([]);
  });

  it('13눈금은 행 전체가 원본 표 조각이고 막대 폴백 이유가 남는다', () => {
    const layout = projectRowSliderLayout(ungrouped(13, { sliderAsBar: true }));
    expect(layout.segments).toBeNull();
    expect(layout.fallbacks).toEqual([
      { key: 'run:sat0', group: undefined, reason: 'cell-count', insteadOfSlider: true },
    ]);
    expect(layout.sliderFallbacks).toEqual([]);
  });

  it('문항 설정이 꺼진 표의 막대(그룹 없는 묶음의 기본)에는 방향이 실리지 않는다', () => {
    const layout = projectRowSliderLayout(
      ungrouped(5, { sliderAsBar: true, ungroupedSliderDirection: null }),
    );
    expect(kinds(layout.segments)).toEqual(['bar:run:sat0']);
    expect(barOf(layout.segments).model).not.toHaveProperty('bandDirection');
    expect(barOf(layout.segments).model).not.toHaveProperty('bandTones');
  });
});

describe('projectRowSliderLayout — 옵션을 넘기지 않으면 출력이 지금과 같다', () => {
  it.each([
    ['보기 그룹 5눈금', input(satCells(5))],
    ['보기 그룹 13눈금', input(satCells(13))],
    [
      '그룹 없는 묶음',
      input(
        satCells(5, undefined),
        { choiceGroups: [], ungroupedSelectionType: 'radio', ungroupedSliderDirection: 'positive-right' },
        { withUse: false },
      ),
    ],
  ] as const)('%s: 슬라이더 조각이고, false 는 넘기지 않은 것과 같다', (_name, base) => {
    const layout = projectRowSliderLayout(base);
    expect(layout.segments?.some((segment) => segment.kind === 'slider')).toBe(true);
    expect(layout.segments?.some((segment) => segment.kind === 'bar')).toBe(false);
    expect(layout.fallbacks).toEqual([]);
    expect(projectRowSliderLayout({ ...base, sliderAsBar: false })).toEqual(layout);
    expect(projectRowSliderLayout({ ...base, sliderAsBar: undefined })).toEqual(layout);
  });
});
