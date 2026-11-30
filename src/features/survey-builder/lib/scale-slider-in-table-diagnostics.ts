import {
  type ScaleBarFallbackReason,
  projectScaleBar,
} from '@/features/question-renderer/utils/choice-group-scale-bar';
import { projectChoiceGroupSectionViewWithSlider } from '@/features/question-renderer/utils/choice-group-section-view';
import {
  type UngroupedSelectionType,
  projectRowWiseSliderLayouts,
} from '@/features/question-renderer/utils/row-scale-bars';
import { isScaleVisibleCell } from '@/features/question-renderer/utils/scale-header-reading';
import { planTableSliderMerges } from '@/features/question-renderer/utils/scale-slider-row-merge';
import {
  type RenderedTableDisplayWithSliderShape,
  resolveRenderedTableDisplayWithSliderShape,
  tableHasScaleSliderRow,
} from '@/features/question-renderer/utils/scale-slider-table-layout';
import { computeStickyLeftColumns } from '@/features/question-renderer/utils/table-grid-utils';
import type { MobileTableDisplayMode } from '@/types/mobile-table-display';
import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup, HeaderCell, TableColumn, TableRow } from '@/types/survey';
import { groupChoiceCellsByGroup } from '@/utils/choice-group-helpers';

import {
  type ScaleBarIssue,
  collectRowWiseScaleFallbacks,
  collectScaleBarIssues,
  scaleRowLabelOf,
} from './scale-bar-diagnostics';

/**
 * 표 안 슬라이더의 빌더 진단 — 「PC 에서는 표 그대로 두기」를 켠 표에서 응답 화면이 조용히 다른 모양으로 그릴
 * 자리를 미리 알린다(CONTEXT.md 「표 안 슬라이더」). 슬라이더로 못 그리는 행은 기존 슬라이더 진단
 * (scale-slider-diagnostics)이 그대로 알리고, 여기는 켠 표에만 생기는 둘을 더한다.
 *
 * ── 배선과 규칙 ──
 * - **켜졌는지 · 어느 배치인지는 표 배치 판정이 낸 값으로만 가른다**(`resolveRenderedTableDisplayWithSliderShape`).
 *   응답 호스트가 읽는 것과 같은 값이다 — 좁은 화면의 모양이 척도 막대일 때만 막대 폴백을, 넓은 화면의 모양이
 *   표 안 트랙일 때만 고정 열을 본다. 문항 값(`scaleSliderInTable`)과 모바일 표시 방식을 여기서 다시 조합하지
 *   않는다. 그려지는 행이 없는 표는 켜 두어도 두 진단 모두 비어 있다(화면이 바뀌지 않는다).
 * - **막대 폴백**(`diagnoseSliderBarFallbacks`): 슬라이더로는 그려지는데 막대로는 못 그리는 묶음(13눈금 · 눈금과
 *   척도 밖 보기의 합이 12칸을 넘는 묶음). 응답 화면이 좁은 화면에서 부르는 투영을 「슬라이더 묶음을 막대로」
 *   (`sliderAsBar`)로 그대로 부른다 — 호스트와 같이 지금 유효한 표시 방식으로 갈래를 고른다.
 *   - 행 단위 배치: 행 배치 투영의 막대 폴백 가운데 슬라이더를 대신하는 막대의 것(`insteadOfSlider`)만 모은다.
 *     행별 원본 모델과 행 이름은 「행별 척도」 진단과 같은 것이다(scale-bar-diagnostics).
 *   - 「행 단위 그룹 카드」: 그룹 카드의 섹션 투영을 부른다. 그 투영은 이유를 싣지 않으므로, 막대를 못 세운
 *     섹션의 이유는 같은 재료로 막대 투영(`projectScaleBar`)을 한 번 더 불러 읽는다(그룹의 「척도 막대」
 *     진단과 같은 방식).
 *   - **슬라이더로도 못 그리는 묶음은 여기 나오지 않는다** — 두 투영 모두 그런 묶음에는 막대를 시도하지 않는다.
 *     저작자가 받는 경고가 슬라이더 폴백 하나로 유지된다. 척도 막대를 고른 묶음의 폴백도 나오지 않는다
 *     (「행별 척도」의 기존 막대 경고 몫).
 *   - 이유 문구는 척도 막대의 것 그대로다(`SCALE_BAR_FALLBACK_MESSAGES`).
 * - **고정 열**(`diagnoseStickyBlockedSliderTracks`): 좌측 고정 열을 직접 지정해(1~3) 척도 열이 고정 영역에
 *   들어간 행은 PC 에서 트랙이 서지 않는다 — 병합 계획이 고정 열 안에서 시작하는 묶음을 내지 않는다
 *   (scale-slider-row-merge). 같은 병합 계획을 고정 열이 있을 때와 없을 때 두 번 세워, 병합이 빠지는 행을 낸다.
 *   자동 판정(값 없음)은 보기 칸 열에서 멈추므로 보지 않는다.
 *   - **근사**: 응답 화면의 실제 고정 열 수는 화면 폭 가드(누적 폭이 화면의 60% 를 넘으면 줄인다)를 거치지만
 *     빌더에는 화면 폭이 없다. 저작한 수에 폭과 무관한 가드(열 수 · 가로 병합 경계)만 적용한다
 *     (`computeStickyLeftColumns` 를 폭 상한 없이) — 가장 넓은 화면에서 일어나는 일이다. 좁은 창에서 고정 열이
 *     줄어 트랙이 서는 경우에도 경고는 나온다. 「화면 폭에 맞춰 표 줄이기」가 패드 폭에서 고정을 끄는 것도 보지
 *     않는다.
 * - **표는 구조(저작한 행 · 열 · 헤더)로 본다** — 빌더에는 응답값이 없어 표시 조건으로 숨는 행 · 열은 보지 않는다
 *   (다른 진단과 같다).
 */

export interface ScaleSliderInTableInput {
  rows: TableRow[];
  /** 저작한 열 — 행의 셀과 인덱스가 맞는다 */
  columns: TableColumn[];
  headerGrid?: HeaderCell[][] | undefined;
  choiceGroups: readonly ChoiceGroup[];
  /** 그룹 없는 보기 칸의 선택 방식 — `resolveUngroupedSelectionType(문항 유형)` */
  ungroupedSelectionType: UngroupedSelectionType;
  /** 그룹 없는 묶음의 슬라이더 방향 — `resolveChoiceTableQuestionSliderDirection(문항)`. 표 문항은 넘기지 않는다 */
  ungroupedSliderDirection?: ScaleSliderDirection | null | undefined;
  /** 표 안 슬라이더 — 문항 값(`Question.scaleSliderInTable`) */
  inTable: boolean;
  /** 저작자가 고른 모바일 표시 방식 */
  mobileMode: MobileTableDisplayMode;
  hideColumnLabels: boolean;
  /** 원본 행 상세 설정 — 좁은 화면의 행 단위 배치가 읽는다 */
  omitLeadingColumns: number;
  repeatHeaderStartRow?: number | null | undefined;
  repeatHeaderEndRow?: number | null | undefined;
  /** 좌측 고정 열(저작 값) — 값 없음은 자동 판정, 0 은 고정 안 함 */
  stickyColumnCount?: number | null | undefined;
}

type BarFailure = { reason: ScaleBarFallbackReason; rowLabel: string };

/** 응답 호스트가 읽는 것과 같은 판정 — 그려지는 행은 표의 구조로 본다 */
function renderedDisplayOf(
  input: ScaleSliderInTableInput,
  narrow: boolean,
): RenderedTableDisplayWithSliderShape {
  return resolveRenderedTableDisplayWithSliderShape({
    hasSliderRow: tableHasScaleSliderRow(input),
    narrow,
    mobileMode: input.mobileMode,
    inTable: input.inTable,
  });
}

/** 행 단위 배치 — 행 배치 투영이 슬라이더를 대신하는 막대에 남긴 폴백 */
function collectRowWiseBarFailures(input: ScaleSliderInTableInput): BarFailure[] {
  return collectRowWiseScaleFallbacks(input, (model) => {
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
    return (rowId) =>
      (layouts.get(rowId)?.fallbacks ?? []).filter((fallback) => fallback.insteadOfSlider === true);
  });
}

/**
 * 「행 단위 그룹 카드」 — 카드의 섹션(보기 그룹마다 하나, 보기 소스 표는 그룹 없는 보기 칸도 한 섹션)마다
 * 섹션 투영을 부른다. 슬라이더로 그려지는 섹션이 「슬라이더 묶음을 막대로」에서 막대가 되지 못하면 폴백이다.
 */
function collectGroupCardBarFailures(input: ScaleSliderInTableInput): BarFailure[] {
  const groupById = new Map(input.choiceGroups.map((group) => [group.id, group]));
  const failures: BarFailure[] = [];
  input.rows.forEach((row, index) => {
    const choiceCells = row.cells.filter(
      (cell) => cell.type === 'choice_opt' && isScaleVisibleCell(cell),
    );
    for (const { groupId, cells } of groupChoiceCellsByGroup(choiceCells)) {
      const group = groupId ? groupById.get(groupId) : undefined;
      // 섹션의 선택 방식 — 보기 그룹은 그룹의 것, 그룹 없는 섹션은 문항 유형(표 문항에는 그런 섹션이 없다)
      const selectionType = group ? group.type : input.ungroupedSelectionType;
      if (selectionType !== 'radio' && selectionType !== 'checkbox') continue;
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
      // 슬라이더로 못 그리는 섹션은 막대를 시도하지 않는다 — 슬라이더 폴백 경고의 몫이다
      const asSlider = projectChoiceGroupSectionViewWithSlider(section);
      if (asSlider.kind !== 'scale-slider' && asSlider.kind !== 'ungrouped-scale-slider') continue;
      const asBar = projectChoiceGroupSectionViewWithSlider({ ...section, sliderAsBar: true });
      if (asBar.kind === 'scale-bar' || asBar.kind === 'ungrouped-scale-bar') continue;
      // 섹션 투영은 이유를 싣지 않는다 — 같은 재료의 막대 투영에서 읽는다
      const bar = projectScaleBar({
        selectionType,
        columns: input.columns,
        headerGrid: input.headerGrid,
        row,
        targetCells: cells,
      });
      if (!bar.ok) failures.push({ reason: bar.reason, rowLabel: scaleRowLabelOf(row, index) });
    }
  });
  return failures;
}

/**
 * 휴대폰에서 막대로 못 그리는 슬라이더 묶음 — 이유별 문구와 그 행. 그 행의 묶음은 좁은 화면에서 원본 표
 * 조각(그룹 카드에서는 원본 한 줄)으로 그려진다. 표 안 슬라이더가 꺼진 표는 비어 있다.
 */
export function diagnoseSliderBarFallbacks(input: ScaleSliderInTableInput): ScaleBarIssue[] {
  const { sliderGroupShape, activeMode } = renderedDisplayOf(input, true);
  if (sliderGroupShape !== 'scale-bar') return [];
  // 호스트와 같이 지금 유효한 표시 방식으로 갈래를 고른다 — 그룹 카드는 섹션 투영, 그 밖은 행 배치 투영
  if (activeMode === 'row-group-cards') {
    return collectScaleBarIssues(collectGroupCardBarFailures(input));
  }
  return collectScaleBarIssues(collectRowWiseBarFailures(input));
}

/**
 * 좌측 고정 열이 척도 열까지 들어와 PC 에서 트랙이 서지 않는 행의 이름 — 고정 열이 없었다면 섰을 트랙이
 * 하나라도 빠지는 행이다. 그 행의 묶음은 원본 칸(라디오)으로 그려진다. 고정 열을 직접 지정하지 않았거나
 * 표 안 슬라이더가 꺼진 표는 비어 있다.
 */
export function diagnoseStickyBlockedSliderTracks(input: ScaleSliderInTableInput): string[] {
  const authored = input.stickyColumnCount ?? null;
  if (authored === null || authored <= 0) return [];
  if (renderedDisplayOf(input, false).sliderGroupShape !== 'in-table-track') return [];
  // 화면 폭과 무관한 가드만 적용한 고정 열 수 — 폭 상한 없이 부른다(머리 주석 「근사」)
  const stickyColumnCount = computeStickyLeftColumns(
    input.columns,
    input.rows,
    undefined,
    authored,
  ).stickyColCount;
  if (stickyColumnCount === 0) return [];
  const structure = {
    columns: input.columns,
    headerGrid: input.headerGrid,
    rows: input.rows,
    choiceGroups: input.choiceGroups,
    ungroupedSelectionType: input.ungroupedSelectionType,
    ungroupedSliderDirection: input.ungroupedSliderDirection,
  };
  const free = planTableSliderMerges({ ...structure, stickyColumnCount: 0 });
  const pinned = planTableSliderMerges({ ...structure, stickyColumnCount });
  const labels: string[] = [];
  input.rows.forEach((row, index) => {
    const freeCount = free.get(row.id)?.merges.length ?? 0;
    const pinnedCount = pinned.get(row.id)?.merges.length ?? 0;
    if (freeCount > pinnedCount) labels.push(scaleRowLabelOf(row, index));
  });
  return labels;
}
