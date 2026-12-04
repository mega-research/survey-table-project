import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup } from '@/types/survey';

import {
  resolveChoiceGroupMobileView,
  resolveChoiceGroupSliderDirection,
} from './choice-group-mobile-view';
import {
  type ChoiceGroupOriginalLine,
  type ProjectChoiceGroupOriginalLineInput,
  projectChoiceCellsOriginalLine,
  projectChoiceGroupOriginalLine,
} from './choice-group-original-line';
import { type ScaleBarModel, projectScaleBar } from './choice-group-scale-bar';
import { type ScaleSliderModel, projectScaleSlider } from './scale-slider';

/**
 * 「행 단위 그룹 카드」의 보기 그룹 한 섹션을 무엇으로 그릴지 — 척도 막대 / 원본 한 줄 / 세로 타일.
 *
 * 폴백 사슬(척도 막대를 못 그리면 원본 한 줄, 원본 조각을 못 만들면 세로 타일)을 한 곳에 둔다.
 * 표 문항(mobile-row-group-cards)과 보기 소스 표(choice-table-response)가 같은 판정을 쓴다 —
 * 두 표면은 선택 쓰기 채널만 다르다.
 *
 * 척도 슬라이더(CONTEXT.md 「척도 슬라이더」)는 사슬의 맨 앞에 선다 — 슬라이더 → 원본 한 줄 → 세로 타일.
 * **슬라이더를 그리는 호출부는 `projectChoiceGroupSectionViewWithSlider`**, 그리지 않는 호출부는
 * `projectChoiceGroupSectionView` 를 부른다(뒤쪽에서 슬라이더 그룹은 처음부터 원본 한 줄이다). 종류를
 * 타입으로 갈라, 슬라이더를 그릴 줄 모르는 호출부가 슬라이더 섹션을 받는 일이 없다.
 *
 * **그룹 없는 섹션의 슬라이더는 문항 설정이 켠다**(`ungroupedSliderDirection` — 그룹 없는 보기 소스 표).
 * 종류가 따로다(`ungrouped-scale-slider`) — 그룹이 없어 머리 제목·키를 호출부가 달리 정해야 하고, 방향을
 * 넘기지 않는 호출부(표 문항)에는 생기지 않는다. 그룹 없는 섹션에는 원본 한 줄 설정이 없어, 그 행에서 못
 * 그리면 바로 세로 타일이다. 보기 그룹의 섹션은 이 값을 읽지 않는다.
 *
 * ── 슬라이더 묶음을 막대로 (`sliderAsBar`, CONTEXT.md 「표 안 슬라이더」) ──
 * - 「표 안 슬라이더」를 켠 표의 좁은 화면은 슬라이더가 서던 자리에 척도 막대를 그린다. 호스트는 표 배치
 *   판정이 낸 모양이 척도 막대일 때만 이 옵션을 켠다. 넘기지 않으면 출력이 지금과 같다.
 * - 켜면 슬라이더로 그려지는 섹션이 **보기 모양이 척도 막대인 묶음과 같은 사슬**을 탄다 — 막대 → 원본 한 줄
 *   → 세로 타일. 막대의 모델에는 슬라이더 방향과 띠 색이 실린다(`ScaleBarModel.bandDirection` · `bandTones` —
 *   띠의 쪽은 슬라이더 · PC 머리글과 같은 근거로 가른다).
 * - **슬라이더로도 못 그리는 섹션은 막대를 시도하지 않는다** — 옵션이 없을 때와 같은 사슬 그대로다.
 * - 그룹 없는 섹션(문항 설정으로 켠 슬라이더)의 막대는 종류가 따로다(`ungrouped-scale-bar` — 그룹 없는
 *   슬라이더와 같은 이유). 막대를 못 그리면 그 칸들의 원본 한 줄이다 — 그룹이 없어 보기 모양 설정을 묻지
 *   않고 조각을 낸다(13눈금을 세로 타일 13장으로 늘어놓지 않는다).
 * - 이 투영은 폴백 이유를 싣지 않는다(척도 막대 섹션과 같다). 빌더는 막대 투영(`projectScaleBar`)이나 행
 *   배치 투영의 막대 폴백(row-scale-bars 의 `fallbacks`)에서 이유를 읽는다.
 */
export type ChoiceGroupSectionView =
  | { kind: 'scale-bar'; group: ChoiceGroup; model: ScaleBarModel }
  | { kind: 'original-line'; line: ChoiceGroupOriginalLine }
  | { kind: 'tiles' };

/** 슬라이더를 그리는 호출부의 섹션 — 종전 셋에 슬라이더가 더 있다 */
export type ChoiceGroupSliderSectionView =
  | ChoiceGroupSectionView
  | { kind: 'scale-slider'; group: ChoiceGroup; model: ScaleSliderModel }
  /** 그룹 없는 섹션 — 문항 설정으로 켠 슬라이더 */
  | { kind: 'ungrouped-scale-slider'; model: ScaleSliderModel }
  /** 그룹 없는 섹션 — 문항 설정으로 켠 슬라이더를 대신하는 막대(`sliderAsBar` 를 켠 호출부에만 생긴다) */
  | { kind: 'ungrouped-scale-bar'; model: ScaleBarModel };

export interface ProjectChoiceGroupSectionViewInput extends ProjectChoiceGroupOriginalLineInput {
  /** 이 그룹의 선택 방식 — 쓰기와 같은 판정이어야 한다(복수 선택이면 막대 대신 폴백) */
  selectionType: ChoiceGroup['type'];
}

export interface ProjectChoiceGroupSliderSectionViewInput extends ProjectChoiceGroupSectionViewInput {
  /** 그룹 없는 섹션의 슬라이더 방향 — 그룹 없는 보기 소스 표의 문항 설정. 없음·null 이면 꺼짐이다 */
  ungroupedSliderDirection?: ScaleSliderDirection | null | undefined;
  /**
   * 슬라이더 묶음을 막대로 — 표 배치 판정의 모양이 척도 막대일 때. 슬라이더로 그려지는 섹션을 척도 막대 묶음과
   * 같은 사슬(막대 → 원본 한 줄 → 세로 타일)로 낸다. 넘기지 않으면 지금과 같다.
   */
  sliderAsBar?: boolean | undefined;
}

export function projectChoiceGroupSectionView(
  input: ProjectChoiceGroupSectionViewInput,
): ChoiceGroupSectionView {
  const { group } = input;
  if (group && resolveChoiceGroupMobileView(group) === 'scale-bar') {
    const scaleBar = projectScaleBar({
      selectionType: input.selectionType,
      columns: input.columns,
      headerGrid: input.headerGrid,
      row: input.row,
      targetCells: input.groupCells,
      middleBandLabel: group.mobileScaleBarMiddleLabel === true,
    });
    if (scaleBar.ok) return { kind: 'scale-bar', group, model: scaleBar.model };
  }
  const line = projectChoiceGroupOriginalLine(input);
  return line ? { kind: 'original-line', line } : { kind: 'tiles' };
}

/**
 * 슬라이더를 그리는 호출부의 사슬 — 슬라이더로 고른 그룹이 이 행에서 그려지면 슬라이더, 아니면 종전 사슬
 * 그대로다(슬라이더 그룹은 원본 한 줄 → 세로 타일).
 */
export function projectChoiceGroupSectionViewWithSlider(
  input: ProjectChoiceGroupSliderSectionViewInput,
): ChoiceGroupSliderSectionView {
  const { group } = input;
  // 보기 그룹은 그룹의 설정만, 그룹 없는 섹션은 문항 설정만 읽는다
  const direction = group
    ? resolveChoiceGroupSliderDirection(group)
    : (input.ungroupedSliderDirection ?? null);
  if (direction !== null) {
    const slider = projectScaleSlider({
      selectionType: input.selectionType,
      columns: input.columns,
      headerGrid: input.headerGrid,
      row: input.row,
      targetCells: input.groupCells,
      direction,
    });
    if (slider.ok) {
      if (input.sliderAsBar === true) return projectSliderSectionAsBar(input, direction);
      return group
        ? { kind: 'scale-slider', group, model: slider.model }
        : { kind: 'ungrouped-scale-slider', model: slider.model };
    }
  }
  return projectChoiceGroupSectionView(input);
}

/**
 * 슬라이더로 그려지는 섹션을 막대로 — 보기 모양이 척도 막대인 묶음과 같은 사슬이다(막대 → 원본 한 줄 → 세로
 * 타일). 막대에는 슬라이더의 긍정 방향을 싣는다.
 */
function projectSliderSectionAsBar(
  input: ProjectChoiceGroupSliderSectionViewInput,
  direction: ScaleSliderDirection,
): ChoiceGroupSliderSectionView {
  const { group } = input;
  const scaleBar = projectScaleBar({
    selectionType: input.selectionType,
    columns: input.columns,
    headerGrid: input.headerGrid,
    row: input.row,
    targetCells: input.groupCells,
    middleBandLabel: group?.mobileScaleBarMiddleLabel === true,
    bandDirection: direction,
  });
  if (scaleBar.ok) {
    return group
      ? { kind: 'scale-bar', group, model: scaleBar.model }
      : { kind: 'ungrouped-scale-bar', model: scaleBar.model };
  }
  // 슬라이더 그룹은 원본 한 줄을 낼 수 있는 보기 모양이다. 그룹 없는 섹션은 설정을 묻지 않고 그 칸들의 조각을 낸다
  const line = group ? projectChoiceGroupOriginalLine(input) : projectChoiceCellsOriginalLine(input);
  return line ? { kind: 'original-line', line } : { kind: 'tiles' };
}
