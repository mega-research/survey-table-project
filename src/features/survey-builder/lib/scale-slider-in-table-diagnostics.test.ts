import { describe, expect, it } from 'vitest';

import { projectChoiceGroupSectionViewWithSlider } from '@/features/question-renderer/utils/choice-group-section-view';
import { DEFAULT_TABLE_ANSWERABLE_CELL_TYPES } from '@/features/question-renderer/utils/classify-table';
import { buildMobileRowWiseOriginalModel } from '@/features/question-renderer/utils/mobile-row-wise-original';
import { projectRowWiseSliderLayouts } from '@/features/question-renderer/utils/row-scale-bars';
import { planTableSliderMerges } from '@/features/question-renderer/utils/scale-slider-row-merge';
import { computeStickyLeftColumns } from '@/features/question-renderer/utils/table-grid-utils';
import {
  SCALE_BAR_FALLBACK_MESSAGES,
  diagnoseRowScaleBars,
} from '@/features/survey-builder/lib/scale-bar-diagnostics';
import { diagnoseTableScaleSliders } from '@/features/survey-builder/lib/scale-slider-diagnostics';
import {
  type ScaleSliderInTableInput,
  diagnoseSliderBarFallbacks,
  diagnoseStickyBlockedSliderTracks,
} from '@/features/survey-builder/lib/scale-slider-in-table-diagnostics';
import {
  MOBILE_TABLE_DISPLAY_MODES,
  type MobileTableDisplayMode,
} from '@/types/mobile-table-display';
import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 안 슬라이더의 빌더 진단(CONTEXT.md 「표 안 슬라이더」) — 스위치를 켠 표에서
 * ① 휴대폰에서 막대로 못 그리는 묶음(슬라이더로는 그려지는데 막대로는 안 되는 13눈금 등)과
 * ② 좌측 고정 열 때문에 PC 에서 트랙이 서지 않는 행을 낸다.
 *
 * 여기서 보는 것은 「응답 화면이 부르는 투영과 같은 행 · 같은 이유」다 — 진단이 규칙을 다시 쓰지 않는지를
 * 같은 입력의 투영 결과와 대조한다.
 */

/** 표의 폭 — 구분 열 + 척도 열 13개 */
const SCALE_WIDTH = 13;
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...Array.from({ length: SCALE_WIDTH }, (_, n) => ({ id: `s${n}`, label: `${n}점`, width: 40 })),
];

const slider: ChoiceGroup = {
  id: 'g-sat',
  groupKey: 'rad1',
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
};

/**
 * 구분 칸 + 보기 칸 `count` 개 + 남는 열은 빈 글자 칸. `groupId` 가 undefined 면 그룹 없는 보기 칸이다.
 */
function scaleRow(
  id: string,
  label: string,
  count: number,
  options: {
    groupId?: string | undefined;
    edit?: (cell: TableCell, n: number) => TableCell;
  } = {},
): TableRow {
  const groupId = 'groupId' in options ? options.groupId : 'g-sat';
  const edit = options.edit ?? ((cell: TableCell) => cell);
  return {
    id,
    label,
    cells: [
      { id: `${id}-item`, type: 'text', content: label },
      ...Array.from({ length: SCALE_WIDTH }, (_, n): TableCell => {
        if (n >= count) return { id: `${id}-pad${n}`, type: 'text', content: '' };
        return edit(
          {
            id: `${id}-c${n}`,
            type: 'choice_opt',
            content: `${n}`,
            ...(groupId ? { choiceGroupId: groupId } : {}),
          },
          n,
        );
      }),
    ],
  };
}

/** 13눈금 — 슬라이더(눈금 2~13)로는 그려지지만 막대(12칸 상한)로는 못 그린다 */
const thirteen = scaleRow('r13', '추천 의향', 13);
/** 5눈금 — 슬라이더로도 막대로도 그려진다 */
const five = scaleRow('r5', '주차 편의', 5);
/** 눈금 12 + 척도 밖 보기 1 — 슬라이더는 눈금만 세고(12) 막대는 척도 밖 칸도 센다(13) */
const twelvePlusOffScale = scaleRow('r12', '재이용 의향', 13, {
  edit: (cell, n) => (n === 12 ? { ...cell, excludeFromMean: true } : cell),
});
/** 상세 기재 보기가 낀 5눈금 — 슬라이더로도 못 그린다 */
const sliderFallback = scaleRow('rf', '기타 시설', 5, {
  edit: (cell, n) => (n === 4 ? { ...cell, allowTextInput: true } : cell),
});

function tableInput(
  rows: TableRow[],
  extra: Partial<ScaleSliderInTableInput> = {},
): ScaleSliderInTableInput {
  return {
    rows,
    columns,
    choiceGroups: [slider],
    ungroupedSelectionType: null,
    inTable: true,
    mobileMode: 'auto',
    hideColumnLabels: false,
    omitLeadingColumns: 1,
    ...extra,
  };
}

/** 그룹 없는 라디오 보기 소스 표 — 슬라이더는 문항 설정(방향)이 켠다 */
function ungroupedInput(
  rows: TableRow[],
  direction: ScaleSliderDirection | null,
  extra: Partial<ScaleSliderInTableInput> = {},
): ScaleSliderInTableInput {
  return tableInput(rows, {
    choiceGroups: [],
    ungroupedSelectionType: 'radio',
    ungroupedSliderDirection: direction,
    ...extra,
  });
}

const CELL_COUNT = {
  reason: 'cell-count',
  message: SCALE_BAR_FALLBACK_MESSAGES['cell-count'],
};

describe('diagnoseSliderBarFallbacks — 휴대폰에서 막대로 못 그리는 슬라이더 묶음', () => {
  it('13눈금 묶음: 켠 표는 행 이름 · 이유와 함께 낸다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([five, thirteen]))).toEqual([
      { ...CELL_COUNT, rowLabels: ['추천 의향'] },
    ]);
  });

  it('끈 표는 내지 않는다 — 휴대폰도 슬라이더라 막대를 그리지 않는다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([five, thirteen], { inTable: false }))).toEqual(
      [],
    );
  });

  it('막대로 그려지는 묶음뿐이면 문제가 없다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([five]))).toEqual([]);
  });

  it('눈금 12 + 척도 밖 보기 1 도 막대의 칸 수(13)를 넘어 같은 이유로 낸다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([twelvePlusOffScale]))).toEqual([
      { ...CELL_COUNT, rowLabels: ['재이용 의향'] },
    ]);
  });

  it('같은 이유의 행은 한 줄로 모은다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([thirteen, five, twelvePlusOffScale]))).toEqual([
      { ...CELL_COUNT, rowLabels: ['추천 의향', '재이용 의향'] },
    ]);
  });

  it('슬라이더로도 못 그리는 묶음은 막대 경고를 내지 않는다 — 슬라이더 폴백 경고 하나만 나온다', () => {
    const input = tableInput([five, sliderFallback]);
    expect(diagnoseSliderBarFallbacks(input)).toEqual([]);
    // 같은 행은 기존 슬라이더 진단이 이미 알린다
    expect(diagnoseTableScaleSliders(input).issues.map((issue) => issue.rowLabels)).toEqual([
      ['기타 시설'],
    ]);
  });

  it('슬라이더로 그려지는 행이 하나도 없는 표는 켜 두어도 내지 않는다 — 화면이 바뀌지 않는다', () => {
    expect(diagnoseSliderBarFallbacks(tableInput([sliderFallback]))).toEqual([]);
  });

  it.each(MOBILE_TABLE_DISPLAY_MODES)(
    '모바일 표시 방식 %s 에서도 13눈금 행을 같은 이유로 낸다',
    (mobileMode) => {
      expect(diagnoseSliderBarFallbacks(tableInput([five, thirteen], { mobileMode }))).toEqual([
        { ...CELL_COUNT, rowLabels: ['추천 의향'] },
      ]);
    },
  );

  it('척도 막대를 고른 묶음의 폴백은 여기 나오지 않는다 — 「행별 척도」의 기존 막대 경고 몫이다', () => {
    const bar: ChoiceGroup = {
      id: 'g-bar',
      groupKey: 'rad2',
      type: 'radio',
      label: '중요도',
      mobileScaleBar: true,
    };
    const barThirteen = scaleRow('rb', '가격 중요도', 13, { groupId: 'g-bar' });
    const input = tableInput([five, barThirteen], {
      choiceGroups: [slider, bar],
      mobileMode: 'row-wise-scale',
    });
    expect(diagnoseSliderBarFallbacks(input)).toEqual([]);
    expect(
      diagnoseRowScaleBars({
        rows: input.rows,
        columns: input.columns,
        choiceGroups: input.choiceGroups,
        ungroupedSelectionType: null,
        hideColumnLabels: false,
        omitLeadingColumns: 1,
      }).map((issue) => issue.rowLabels),
    ).toEqual([['가격 중요도']]);
  });

  describe('그룹 없는 라디오 보기 소스 표(문항 설정으로 켠 슬라이더)', () => {
    const rows = [
      scaleRow('r13', '추천 의향', 13, { groupId: undefined }),
      scaleRow('r5', '주차 편의', 5, { groupId: undefined }),
    ];

    it.each<MobileTableDisplayMode>(['auto', 'row-wise-scale', 'row-group-cards'])(
      '표시 방식 %s: 13눈금 행을 낸다',
      (mobileMode) => {
        expect(
          diagnoseSliderBarFallbacks(ungroupedInput(rows, 'positive-left', { mobileMode })),
        ).toEqual([{ ...CELL_COUNT, rowLabels: ['추천 의향'] }]);
      },
    );

    it('문항 설정이 꺼져 있으면 내지 않는다 — 슬라이더 묶음이 없다', () => {
      expect(diagnoseSliderBarFallbacks(ungroupedInput(rows, null))).toEqual([]);
    });
  });
});

describe('diagnoseSliderBarFallbacks — 응답 화면의 투영과 같은 판정', () => {
  /** 표 문항 · 보기 소스 표 양쪽을 덮는 응답 칸(빌더의 행별 진단과 같은 재료) */
  const ANSWERABLE: readonly TableCell['type'][] = [
    ...DEFAULT_TABLE_ANSWERABLE_CELL_TYPES,
    'choice_opt',
  ];

  /** 응답 화면의 행 단위 배치가 「슬라이더 묶음을 막대로」에서 막대 폴백을 남기는 행 */
  function rowWiseFallbackRowIds(input: ScaleSliderInTableInput): string[] {
    const model = buildMobileRowWiseOriginalModel({
      authoredColumns: input.columns,
      authoredRows: input.rows,
      visibleColumns: input.columns,
      displayRows: input.rows,
      hideColumnLabels: input.hideColumnLabels,
      settings: { omitLeadingAuthoredColumns: input.omitLeadingColumns },
      answerableCellTypes: ANSWERABLE,
    });
    const layouts = projectRowWiseSliderLayouts(
      model,
      input.choiceGroups,
      input.ungroupedSelectionType,
      {
        wide: false,
        sliderAsBar: true,
        ungroupedSliderDirection: input.ungroupedSliderDirection,
      },
    );
    return input.rows
      .filter((row) =>
        (layouts.get(row.id)?.fallbacks ?? []).some((fallback) => fallback.insteadOfSlider),
      )
      .map((row) => row.id);
  }

  /** 응답 화면의 그룹 카드 섹션 투영이 슬라이더 자리에 막대를 못 세우는 행 */
  function groupCardFallbackRowIds(input: ScaleSliderInTableInput): string[] {
    return input.rows
      .filter((row) => {
        const cells = row.cells.filter((cell) => cell.type === 'choice_opt');
        if (cells.length === 0) return false;
        const group = input.choiceGroups.find((item) => item.id === cells[0]!.choiceGroupId);
        const selectionType = group?.type ?? input.ungroupedSelectionType;
        if (selectionType !== 'radio' && selectionType !== 'checkbox') return false;
        const section = {
          group,
          selectionType,
          columns: input.columns,
          headerGrid: input.headerGrid,
          hideColumnLabels: input.hideColumnLabels,
          row,
          groupCells: cells,
          ungroupedSliderDirection: input.ungroupedSliderDirection,
        };
        const asSlider = projectChoiceGroupSectionViewWithSlider(section).kind;
        if (asSlider !== 'scale-slider' && asSlider !== 'ungrouped-scale-slider') return false;
        const asBar = projectChoiceGroupSectionViewWithSlider({ ...section, sliderAsBar: true });
        return asBar.kind !== 'scale-bar' && asBar.kind !== 'ungrouped-scale-bar';
      })
      .map((row) => row.id);
  }

  const labelsOf = (input: ScaleSliderInTableInput, rowIds: readonly string[]) =>
    input.rows.filter((row) => rowIds.includes(row.id)).map((row) => row.label);
  const diagnosedLabels = (input: ScaleSliderInTableInput) =>
    diagnoseSliderBarFallbacks(input).flatMap((issue) => issue.rowLabels);

  const grouped = [five, thirteen, twelvePlusOffScale, sliderFallback];
  const ungrouped = grouped.map((row) => ({
    ...row,
    cells: row.cells.map(({ choiceGroupId: _group, ...cell }) => cell),
  }));
  const tables: Array<[string, (mobileMode: MobileTableDisplayMode) => ScaleSliderInTableInput]> = [
    ['보기 그룹이 있는 표', (mobileMode) => tableInput(grouped, { mobileMode })],
    [
      '그룹 없는 라디오 보기 소스 표',
      (mobileMode) => ungroupedInput(ungrouped, 'positive-right', { mobileMode }),
    ],
  ];

  describe.each(tables)('%s', (_name, inputOf) => {
    it.each(MOBILE_TABLE_DISPLAY_MODES.filter((mode) => mode !== 'row-group-cards'))(
      '표시 방식 %s: 행 단위 배치 투영이 막대 폴백을 남긴 행과 같다',
      (mobileMode) => {
        const input = inputOf(mobileMode);
        const expected = labelsOf(input, rowWiseFallbackRowIds(input));
        expect(expected).toEqual(['추천 의향', '재이용 의향']);
        expect(diagnosedLabels(input)).toEqual(expected);
      },
    );

    it('「행 단위 그룹 카드」: 그룹 카드 섹션 투영이 막대를 못 세운 행과 같다', () => {
      const input = inputOf('row-group-cards');
      const expected = labelsOf(input, groupCardFallbackRowIds(input));
      expect(expected).toEqual(['추천 의향', '재이용 의향']);
      expect(diagnosedLabels(input)).toEqual(expected);
    });
  });
});

describe('diagnoseStickyBlockedSliderTracks — 좌측 고정 열 때문에 PC 에서 트랙이 서지 않는 행', () => {
  const rows = [five, thirteen];

  it.each([null, undefined, 0])('고정 열을 직접 지정하지 않은 표(%s)는 내지 않는다', (count) => {
    expect(
      diagnoseStickyBlockedSliderTracks(tableInput(rows, { stickyColumnCount: count })),
    ).toEqual([]);
  });

  it('고정 열이 구분 열까지만이면 내지 않는다 — 척도 열은 고정 영역 밖이다', () => {
    expect(diagnoseStickyBlockedSliderTracks(tableInput(rows, { stickyColumnCount: 1 }))).toEqual(
      [],
    );
  });

  it.each([2, 3])('고정 열 %s개가 척도 열까지 들어오면 그 행들을 낸다', (count) => {
    expect(
      diagnoseStickyBlockedSliderTracks(tableInput(rows, { stickyColumnCount: count })),
    ).toEqual(['주차 편의', '추천 의향']);
  });

  it('끈 표는 내지 않는다 — PC 가 행 단위 배치라 고정 열을 쓰지 않는다', () => {
    expect(
      diagnoseStickyBlockedSliderTracks(
        tableInput(rows, { stickyColumnCount: 2, inTable: false }),
      ),
    ).toEqual([]);
  });

  it('슬라이더로 못 그리는 행은 세지 않는다 — 고정 열이 없어도 트랙이 서지 않는다', () => {
    expect(
      diagnoseStickyBlockedSliderTracks(
        tableInput([five, sliderFallback], { stickyColumnCount: 2 }),
      ),
    ).toEqual(['주차 편의']);
  });

  it('척도가 고정 영역 뒤에서 시작하는 행은 세지 않는다', () => {
    // 구분 | 비고(글자) | 척도 … — 둘째 열까지 고정해도 척도는 셋째 열부터다
    const shifted: TableRow = {
      ...five,
      id: 'rs',
      label: '안내 데스크',
      cells: [
        five.cells[0]!,
        { id: 'rs-note', type: 'text', content: '비고' },
        ...five.cells.slice(1, -1).map((cell) => ({ ...cell, id: `s-${cell.id}` })),
      ],
    };
    expect(
      diagnoseStickyBlockedSliderTracks(tableInput([five, shifted], { stickyColumnCount: 2 })),
    ).toEqual(['주차 편의']);
  });

  it('지정한 수가 열 수 이상이면 응답 화면이 고정을 쓰지 않으므로 내지 않는다', () => {
    const narrowColumns = columns.slice(0, 3);
    const narrowRows = [{ ...five, cells: five.cells.slice(0, 3) }];
    expect(
      diagnoseStickyBlockedSliderTracks(
        tableInput(narrowRows, { columns: narrowColumns, stickyColumnCount: 3 }),
      ),
    ).toEqual([]);
  });

  it('응답 화면의 병합 계획과 같은 판정이다 — 고정 열 수를 넣었을 때 병합이 빠지는 행', () => {
    for (const stickyColumnCount of [1, 2, 3]) {
      const input = tableInput([five, thirteen, sliderFallback], { stickyColumnCount });
      const structure = {
        columns: input.columns,
        headerGrid: undefined,
        rows: input.rows,
        choiceGroups: input.choiceGroups,
        ungroupedSelectionType: input.ungroupedSelectionType,
      };
      // 응답 화면의 격자가 넘기는 값 — 화면 폭을 재기 전(상한 없음)의 고정 열 수
      const sticky = computeStickyLeftColumns(
        input.columns,
        input.rows,
        undefined,
        stickyColumnCount,
      ).stickyColCount;
      const free = planTableSliderMerges({ ...structure, stickyColumnCount: 0 });
      const pinned = planTableSliderMerges({ ...structure, stickyColumnCount: sticky });
      const expected = input.rows
        .filter((row) => free.has(row.id) && !pinned.has(row.id))
        .map((row) => row.label);
      expect(diagnoseStickyBlockedSliderTracks(input), `고정 열 ${stickyColumnCount}`).toEqual(
        expected,
      );
    }
  });
});
