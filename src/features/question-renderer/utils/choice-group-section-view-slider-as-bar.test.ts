import { describe, expect, it } from 'vitest';

import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

import { projectScaleBar } from './choice-group-scale-bar';
import {
  type ProjectChoiceGroupSliderSectionViewInput,
  projectChoiceGroupSectionView,
  projectChoiceGroupSectionViewWithSlider,
} from './choice-group-section-view';

/**
 * 「행 단위 그룹 카드」의 섹션 — 「슬라이더 묶음을 막대로」(`sliderAsBar`, CONTEXT.md 「표 안 슬라이더」).
 *
 * 슬라이더로 그려지는 묶음을 보기 모양이 척도 막대인 묶음처럼 그린다 — 막대 → 원본 한 줄 → 세로 타일.
 * 슬라이더로도 못 그리는 묶음은 막대를 시도하지 않고 종전 사슬 그대로다. 옵션을 넘기지 않으면 지금과 같다.
 */

const SLIDER: ChoiceGroup = {
  id: 'g',
  groupKey: 'rad1',
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
};
const SCALE_BAR: ChoiceGroup = {
  id: 'g',
  groupKey: 'rad1',
  type: 'radio',
  label: '만족도',
  mobileScaleBar: true,
};

/** 항목 | 눈금 n 칸 — `grouped` 가 거짓이면 그룹 없는 보기 칸이다 */
function tableOf(count: number, grouped = true, edit: (cell: TableCell, n: number) => TableCell = (c) => c) {
  const cells: TableCell[] = Array.from({ length: count }, (_, n) =>
    edit(
      {
        id: `c${n}`,
        type: 'choice_opt',
        content: `${n + 1}`,
        ...(grouped ? { choiceGroupId: 'g' } : {}),
      },
      n,
    ),
  );
  const row: TableRow = {
    id: 'r1',
    label: '항목',
    cells: [{ id: 'item', type: 'text', content: '항목' }, ...cells],
  };
  const columns: TableColumn[] = [
    { id: 'col-item', label: '항목' },
    ...cells.map((_, n) => ({ id: `col${n}`, label: '' })),
  ];
  return { cells, row, columns };
}

function sectionInput(
  count: number,
  overrides: Partial<ProjectChoiceGroupSliderSectionViewInput> = {},
  edit?: (cell: TableCell, n: number) => TableCell,
): ProjectChoiceGroupSliderSectionViewInput {
  const grouped = !('group' in overrides) || overrides.group !== undefined;
  const { cells, row, columns } = tableOf(count, grouped, edit);
  return {
    group: SLIDER,
    selectionType: 'radio',
    columns,
    row,
    groupCells: cells,
    hideColumnLabels: false,
    ...overrides,
  };
}

describe('projectChoiceGroupSectionViewWithSlider — 슬라이더 묶음을 막대로', () => {
  it('슬라이더 묶음이 척도 막대가 된다 — 칸은 그 묶음의 보기 칸 그대로이고 방향이 실린다', () => {
    const input = sectionInput(5, { sliderAsBar: true });
    const view = projectChoiceGroupSectionViewWithSlider(input);
    expect(view.kind).toBe('scale-bar');
    if (view.kind !== 'scale-bar') return;
    expect(view.group).toBe(SLIDER);
    expect(view.model.cells.map((cell) => cell.cellId)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
    expect(view.model.bandDirection).toBe('positive-right');
  });

  it('보기 모양이 척도 막대인 묶음과 같은 결과다 — 방향과 띠 색만 더 실린다', () => {
    const asBar = projectChoiceGroupSectionViewWithSlider(sectionInput(7, { sliderAsBar: true }));
    const plain = projectChoiceGroupSectionView(sectionInput(7, { group: SCALE_BAR }));
    if (asBar.kind !== 'scale-bar' || plain.kind !== 'scale-bar') throw new Error('막대가 아니다');
    expect(plain.model).not.toHaveProperty('bandDirection');
    expect(plain.model).not.toHaveProperty('bandTones');
    const { bandDirection, bandTones, ...rest } = asBar.model;
    expect(rest).toEqual(plain.model);
    expect(bandDirection).toBe('positive-right');
    expect(bandTones!.cells).toHaveLength(7);
  });

  it('긍정 방향이 왼쪽인 묶음은 그 방향을 막대에 싣는다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(
      sectionInput(5, { sliderAsBar: true, group: { ...SLIDER, scaleSlider: 'positive-left' } }),
    );
    if (view.kind !== 'scale-bar') throw new Error('막대가 아니다');
    expect(view.model.bandDirection).toBe('positive-left');
  });

  it('13눈금은 막대로 못 그려 원본 한 줄이다 — 척도 막대 묶음의 폴백과 같다', () => {
    // 옵션이 없으면 슬라이더다(슬라이더는 13눈금까지)
    expect(projectChoiceGroupSectionViewWithSlider(sectionInput(13)).kind).toBe('scale-slider');
    const view = projectChoiceGroupSectionViewWithSlider(sectionInput(13, { sliderAsBar: true }));
    expect(view.kind).toBe('original-line');
    if (view.kind !== 'original-line') return;
    expect(view.line.row.cells).toHaveLength(13);
    expect(view).toEqual(projectChoiceGroupSectionView(sectionInput(13, { group: SCALE_BAR })));
  });

  it('슬라이더로 못 그리는 묶음은 막대를 시도하지 않는다 — 종전 사슬 그대로 원본 한 줄이다', () => {
    // 척도 밖 보기가 눈금 사이에 낀 묶음 — 슬라이더는 못 그리지만 막대는 그릴 수 있는 모양이다
    const edit = (cell: TableCell, n: number) => (n === 2 ? { ...cell, excludeFromMean: true } : cell);
    const input = sectionInput(5, { sliderAsBar: true }, edit);
    expect(
      projectScaleBar({
        selectionType: 'radio',
        columns: input.columns,
        row: input.row,
        targetCells: input.groupCells,
      }).ok,
    ).toBe(true);
    const view = projectChoiceGroupSectionViewWithSlider(input);
    expect(view.kind).toBe('original-line');
    expect(view).toEqual(projectChoiceGroupSectionViewWithSlider(sectionInput(5, {}, edit)));
  });

  it('쓰기가 복수 선택이면 막대가 아니라 원본 한 줄이다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(
      sectionInput(5, { sliderAsBar: true, selectionType: 'checkbox' }),
    );
    expect(view.kind).toBe('original-line');
  });

  it('슬라이더가 아닌 묶음은 종전 사슬 그대로다 — 척도 막대 묶음의 막대에는 방향이 실리지 않는다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(
      sectionInput(5, { sliderAsBar: true, group: SCALE_BAR }),
    );
    if (view.kind !== 'scale-bar') throw new Error('막대가 아니다');
    expect(view.model).not.toHaveProperty('bandDirection');
    expect(view.model).not.toHaveProperty('bandTones');
    const tiles = projectChoiceGroupSectionViewWithSlider(
      sectionInput(5, { sliderAsBar: true, group: { ...SCALE_BAR, mobileScaleBar: false } }),
    );
    expect(tiles.kind).toBe('tiles');
  });
});

describe('projectChoiceGroupSectionViewWithSlider — 그룹 없는 섹션(문항 설정의 방향)을 막대로', () => {
  const ungrouped = (
    count: number,
    overrides: Partial<ProjectChoiceGroupSliderSectionViewInput> = {},
  ) =>
    sectionInput(count, {
      group: undefined,
      ungroupedSliderDirection: 'positive-left',
      ...overrides,
    });

  it('문항 설정으로 켠 슬라이더의 섹션이 그룹 없는 척도 막대가 된다 — 방향은 문항 설정의 것이다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(ungrouped(5, { sliderAsBar: true }));
    expect(view.kind).toBe('ungrouped-scale-bar');
    if (view.kind !== 'ungrouped-scale-bar') return;
    expect(view.model.cells.map((cell) => cell.cellId)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4']);
    expect(view.model.bandDirection).toBe('positive-left');
  });

  it('13눈금은 그 칸들의 원본 한 줄이다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(ungrouped(13, { sliderAsBar: true }));
    expect(view.kind).toBe('original-line');
    if (view.kind !== 'original-line') return;
    expect(view.line.columns.map((column) => column.id)).toEqual(
      Array.from({ length: 13 }, (_, n) => `col${n}`),
    );
  });

  it('문항 설정이 꺼진 섹션은 지금과 같이 세로 타일이다', () => {
    const view = projectChoiceGroupSectionViewWithSlider(
      ungrouped(5, { sliderAsBar: true, ungroupedSliderDirection: null }),
    );
    expect(view.kind).toBe('tiles');
  });
});

describe('projectChoiceGroupSectionViewWithSlider — 옵션을 넘기지 않으면 출력이 지금과 같다', () => {
  it.each([
    ['보기 그룹 5눈금', sectionInput(5), 'scale-slider'],
    ['보기 그룹 13눈금', sectionInput(13), 'scale-slider'],
    [
      '그룹 없는 섹션',
      sectionInput(5, { group: undefined, ungroupedSliderDirection: 'positive-right' }),
      'ungrouped-scale-slider',
    ],
  ] as const)('%s: 슬라이더이고, false 는 넘기지 않은 것과 같다', (_name, base, kind) => {
    const view = projectChoiceGroupSectionViewWithSlider(base);
    expect(view.kind).toBe(kind);
    expect(projectChoiceGroupSectionViewWithSlider({ ...base, sliderAsBar: false })).toEqual(view);
    expect(projectChoiceGroupSectionViewWithSlider({ ...base, sliderAsBar: undefined })).toEqual(
      view,
    );
  });
});
