'use client';

import { useId, useState } from 'react';

import { Check } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  formatItemCardBlockColumns,
  normalizeItemCardBlockColumns,
  parseItemCardBlockColumnsText,
} from '@/features/question-renderer/utils/item-card-blocks';
import {
  type RenderedTableDisplayWithSliderShape,
  type ScaleSliderTableLayout,
  resolveRenderedTableDisplayWithSliderShape,
} from '@/features/question-renderer/utils/scale-slider-table-layout';
import type { MobilePieceIssue } from '@/features/survey-builder/lib/mobile-piece-diagnostics';
import type { ScaleBarIssue } from '@/features/survey-builder/lib/scale-bar-diagnostics';
import type { TableScaleSliderSummary } from '@/features/survey-builder/lib/scale-slider-diagnostics';
import { cn } from '@/lib/utils';
import type { MobileTableDisplayMode } from '@/types/mobile-table-display';
import {
  formatMobileDrilldownRepeatHeaderRange,
  parseMobileDrilldownRepeatHeaderText,
  resolveMobileDrilldownRepeatHeaderRange,
} from '@/utils/mobile-drilldown-repeat-header';
import {
  clampMobileDrilldownOmitLeadingColumns,
  isRowWiseMobileTableDisplayMode,
} from '@/utils/mobile-table-display-mode';

import { MobilePieceArrangementFields } from './mobile-piece-arrangement-fields';
import { ScaleBarIssueAlert } from './scale-bar-issue-alert';
import {
  ScaleSliderBarFallbackAlert,
  ScaleSliderInfoNote,
  ScaleSliderStickyTrackAlert,
} from './scale-slider-guidance';

interface MobileTableDisplaySettingsValue {
  mode: MobileTableDisplayMode;
  omitLeadingColumns: number;
  repeatHeaderStartRow: number | null;
  repeatHeaderEndRow: number | null;
  itemCardBlockColumns: number[] | null;
}

interface MobileTableDisplaySettingsProps {
  mode: MobileTableDisplayMode;
  omitLeadingColumns: number;
  columnCount: number;
  repeatHeaderStartRow?: number | null | undefined;
  repeatHeaderEndRow?: number | null | undefined;
  /** 「항목 단위 카드」 블록 시작 열(1부터). 비면 블록 없음 */
  itemCardBlockColumns?: readonly number[] | null | undefined;
  /** 열마다의 헤더 글자(작성 열 순서) — 적은 블록 시작 열이 어느 열인지 되짚어 보인다 */
  columnHeaderLabels?: readonly string[] | undefined;
  onChange: (value: MobileTableDisplaySettingsValue) => void;
  /** 문항 유형 — 행 단위 카드는 보기-소스 표(radio/checkbox)에서만 의미가 있어 그때만 노출 */
  questionType?: 'table' | 'radio' | 'checkbox' | undefined;
  /** 테이블 유형에 보기 그룹이 있는가 — 있으면 행 단위 그룹 카드를 테이블 유형에도 노출 */
  hasChoiceGroups?: boolean | undefined;
  /**
   * 「행별 척도」에서 막대로 못 그려 원본 표 조각으로 보일 행과 이유(diagnoseRowScaleBars) —
   * 그 모드를 골랐을 때만 경고로 보인다.
   */
  rowScaleBarIssues?: readonly ScaleBarIssue[] | undefined;
  /**
   * 이 표에 척도 슬라이더가 켜져 있는지와 그려지는 행이 있는지(summarizeTableScaleSlider). 켜져 있으면
   * 고른 표시 방식보다 슬라이더의 배치가 앞선다는 안내를 보이고, 행 단위 배치의 설정(앞쪽 열 제외 수 ·
   * 반복 헤더 범위)을 표시 방식과 무관하게 보인다 — 슬라이더로 그려지는 행이 있는 표 전부다(넓은 화면이 행 단위
   * 배치이거나, 표 안 슬라이더를 켜 격자의 표 안 트랙일 때 — 「행 단위 그룹 카드」에서도 숨기지 않는다).
   * 표시 방식 선택은 막지 않는다. 없으면 지금 화면 그대로다.
   */
  scaleSlider?: TableScaleSliderSummary | undefined;
  /**
   * 표 안 슬라이더(「웹에서는 표 그대로 두기」, CONTEXT.md 「표 안 슬라이더」) — 문항 값과 그 쓰기.
   * `onScaleSliderInTableChange` 를 넘긴 호출자에게만, 그리고 이 표에 척도 슬라이더가 켜져 있을 때만
   * (`scaleSlider.enabled` — 배치 안내와 같은 조건) 스위치를 보인다. 슬라이더를 걷으면 스위치만 사라지고 값은
   * 남는다. 끄기는 false 를 올린다(null 이 아니다). 값은 `onChange` 와 따로 흐른다.
   *
   * 이 값은 표 배치 판정의 입력으로만 쓴다 — 배치 안내의 문구와 아래 두 경고를 보일지는 판정이 낸 결과
   * (넓음 · 좁음의 배치 × 슬라이더 묶음의 모양)로 정한다.
   */
  scaleSliderInTable?: boolean | undefined;
  onScaleSliderInTableChange?: ((next: boolean) => void) | undefined;
  /**
   * 표 안 슬라이더를 켠 표의 휴대폰에서 막대로 못 그리는 묶음과 이유(diagnoseSliderBarFallbacks) — 슬라이더로는
   * 그려지는데 막대로는 못 그리는 것(13눈금 등). 좁은 화면의 모양이 척도 막대일 때만 경고로 보인다.
   */
  sliderBarIssues?: readonly ScaleBarIssue[] | undefined;
  /**
   * 좌측 고정 열이 척도 열까지 들어와 PC 에서 트랙이 서지 않는 행의 이름(diagnoseStickyBlockedSliderTracks).
   * 넓은 화면의 모양이 표 안 트랙일 때만 경고로 보인다.
   */
  stickyBlockedTrackRows?: readonly string[] | undefined;
  /**
   * 조각 좌우 반전 · 조각 한 화면 칸 수 — 원본 행 상세 설정의 나머지 둘. `onPieceChange` 를 넘긴 호출자에게만
   * 입력 칸을 보인다(앞쪽 열 제외 수 · 반복 헤더 범위와 같은 자리, 같은 조건). 값은 `onChange` 와 따로 흐른다 —
   * 한쪽을 고칠 때 다른 쪽 값이 옛 값으로 다시 쓰이지 않게.
   */
  pieceReverseColumns?: boolean | undefined;
  pieceColumnsPerView?: number | null | undefined;
  /** 켰는데 적용되지 않는 행과 이유(diagnoseMobilePieceArrangement) */
  pieceIssues?: readonly MobilePieceIssue[] | undefined;
  onPieceChange?:
    | ((patch: { reverseColumns?: boolean; columnsPerView?: number | null }) => void)
    | undefined;
}

/**
 * 척도 슬라이더가 켜진 표의 배치 안내 — **응답 화면의 표 배치 판정을 넓음 · 좁음 두 번 불러, 그 결과
 * (배치 × 슬라이더 묶음의 모양)로 문구를 고른다**(scale-slider-table-layout). 문항 값(`scaleSliderInTable`)과
 * 고른 표시 방식은 판정의 입력일 뿐이고, 여기서 그 둘을 직접 견줘 문구를 고르지 않는다 — 판정이 바뀌면 안내도
 * 따라 바뀐다.
 *
 * 아래 표는 슬라이더 묶음이 슬라이더로 그려지는 표(표 안 슬라이더 꺼짐)의 첫 줄이다 — 좁은 화면의 배치마다
 * 한 줄이고, 넓은 화면은 그려지는 행이 있으면 언제나 행 단위 배치다. 격자(`grid`)는 넓은 화면에서만 나오는
 * 배치라 좁은 화면 기준의 이 표에는 줄이 없다.
 */
const SLIDER_LAYOUT_LEADS: Readonly<Record<Exclude<ScaleSliderTableLayout, 'grid'>, string>> = {
  'row-wise': '척도 슬라이더가 켜져 있어 웹과 모바일 모두 행 단위로 그려집니다.',
  'row-group-cards':
    '척도 슬라이더가 켜져 있어 모바일은 「행 단위 그룹 카드」 안에서, 웹은 행 단위로 그려집니다.',
  unchanged:
    '척도 슬라이더가 켜져 있지만 슬라이더로 그릴 수 있는 행이 없어 화면이 바뀌지 않습니다. 이유는 슬라이더를 켠 자리(보기 칸 편집의 보기 모양 · 문항 설정)의 경고에 있습니다.',
};

/**
 * 넓은 화면이 격자의 표 안 트랙이고 좁은 화면이 척도 막대인 표(표 안 슬라이더 켜짐)의 첫 문장.
 * 이 카드의 글자는 넓은 화면을 「웹」, 좁은 화면을 「모바일」로 부른다(기존 문구 · 설정 이름 「모바일 표시 방식」과
 * 같은 용어 — 「PC · 휴대폰」으로 섞어 쓰지 않는다).
 */
const IN_TABLE_SHAPE_LEAD =
  '척도 슬라이더가 켜져 있어 웹에서는 표를 그대로 두고 척도 칸만 슬라이더로, 모바일에서는 척도 막대로 그립니다.';
/** 그 뒤에 잇는 모바일의 배치 — 좁은 화면의 배치마다 한 문장 */
const IN_TABLE_NARROW_LAYOUT_LEADS: Readonly<Record<'row-wise' | 'row-group-cards', string>> = {
  'row-wise': '모바일의 막대는 행 단위로 그려집니다.',
  'row-group-cards': '모바일의 막대는 「행 단위 그룹 카드」 안에서 그려집니다.',
};

/** 배치 안내의 첫 줄 — 넓은 화면 · 좁은 화면의 판정 결과로 고른다 */
function resolveSliderLayoutLead(
  wide: RenderedTableDisplayWithSliderShape,
  narrow: RenderedTableDisplayWithSliderShape,
): string {
  // 슬라이더로 그려지는 행이 없다(좁은 화면 판정은 격자를 내지 않는다 — 타입만 좁힌다)
  if (narrow.layout === 'unchanged' || narrow.layout === 'grid') {
    return SLIDER_LAYOUT_LEADS.unchanged;
  }
  if (wide.sliderGroupShape === 'in-table-track' && narrow.sliderGroupShape === 'scale-bar') {
    return `${IN_TABLE_SHAPE_LEAD} ${IN_TABLE_NARROW_LAYOUT_LEADS[narrow.layout]}`;
  }
  return SLIDER_LAYOUT_LEADS[narrow.layout];
}

/**
 * 행 단위 배치 설정(앞쪽 열 제외 수 · 반복 헤더 범위) 위의 한 줄 — 슬라이더가 켜진 표에서 **그 값을 무엇이
 * 읽는가**. 이 줄이 있는 표는 고른 표시 방식과 무관하게 두 입력 칸을 보인다. 응답 화면이 실제로 읽는 자리를
 * 그대로 적는다(틀린 말을 적지 않는다):
 * - 넓은 화면이 행 단위 배치(표 안 슬라이더 꺼짐): 그 배치가 두 값을 다 읽는다.
 * - 넓은 화면이 격자의 표 안 트랙(켜짐): 격자는 **앞쪽 열 제외 수만** 읽는다 — 트랙의 낭독 이름이 될 행 제목을
 *   그 수로 고른다(scale-slider-row-merge 의 행 제목 판정). 반복 헤더 범위는 격자가 읽지 않는다.
 * - 좁은 화면이 행 단위 배치: 그 배치가 두 값을 다 읽는다. 「행 단위 그룹 카드」는 둘 다 읽지 않는다.
 * 켠 표에서 칸을 숨기지 않는 것은 사용자 결정이다(2026-11-30) — 그룹 카드에서도 웹의 행 제목이 그 값을 읽고,
 * 표시 방식을 바꾸면 바로 모바일이 읽게 된다.
 */
const ROW_SETTINGS_NOTE_WIDE_ROW_WISE = '척도 슬라이더의 행 단위 배치(웹 포함)도 이 두 값을 읽습니다.';
const ROW_SETTINGS_NOTE_GRID_TITLE =
  '웹의 표에서는 앞쪽 열 수로 슬라이더의 이름이 될 행 제목을 고릅니다(화면 낭독기가 읽습니다).';
const ROW_SETTINGS_NOTE_NARROW_ROW_WISE = '모바일의 행 단위 배치가 이 두 값을 읽습니다.';
const ROW_SETTINGS_NOTE_NARROW_GROUP_CARDS =
  '모바일의 「행 단위 그룹 카드」는 이 두 값을 읽지 않습니다.';

/** 슬라이더가 행 단위 배치 설정을 읽는 표의 도움말 — 읽는 자리가 없으면(그려지는 행 없음) null */
function resolveSliderRowSettingsNote(
  wide: RenderedTableDisplayWithSliderShape,
  narrow: RenderedTableDisplayWithSliderShape,
): string | null {
  if (wide.layout === 'row-wise') return ROW_SETTINGS_NOTE_WIDE_ROW_WISE;
  if (wide.layout !== 'grid') return null;
  if (narrow.layout === 'row-wise') {
    return `${ROW_SETTINGS_NOTE_NARROW_ROW_WISE} ${ROW_SETTINGS_NOTE_GRID_TITLE}`;
  }
  if (narrow.layout === 'row-group-cards') {
    return `${ROW_SETTINGS_NOTE_GRID_TITLE} ${ROW_SETTINGS_NOTE_NARROW_GROUP_CARDS}`;
  }
  return ROW_SETTINGS_NOTE_GRID_TITLE;
}

const OPTIONS: Array<{ value: MobileTableDisplayMode; label: string; description: string }> = [
  {
    value: 'auto',
    label: '자동 카드',
    description: '표 구조에 따라 카드 또는 드릴다운으로 표시합니다.',
  },
  {
    value: 'drilldown-original-row',
    label: '드릴다운 후 선택 행 원본',
    description: '항목을 고른 뒤 선택한 행만 원본 열 배치로 표시합니다.',
  },
  {
    value: 'row-wise-original',
    label: '행별 원본 문항',
    description: '각 응답 행을 원본 열 배치의 문항으로 만들어 한 화면에 세로로 표시합니다.',
  },
  {
    value: 'row-wise-scale',
    label: '행별 척도',
    description:
      '행별 원본 문항과 같이 행마다 문항을 세우고, 각 보기 그룹은 그룹 설정의 보기 모양(세로 타일 · 원본 한 줄 · 척도 막대 · 척도 슬라이더)대로 보여 줍니다 — 행 단위 그룹 카드와 같은 설정입니다. 척도 막대로 고른 그룹은 화면 폭에 맞춘 막대(칸 글자 + 헤더 구간)가 됩니다. 그룹이 없는 보기 소스 표는 보기 전체가 막대입니다. 11점 척도처럼 칸이 많아 가로로 넘치는 표에 맞습니다.',
  },
  {
    value: 'row-cards',
    label: '행 단위 카드',
    description:
      '행마다 카드 하나를 만들고 고정 헤더 아래에 열별 선택을 세로 타일로 둡니다. 행과 축을 바꾸지 않고 축 단위 카드와 같은 디자인으로 표시합니다.',
  },
  {
    value: 'row-group-cards',
    label: '행 단위 그룹 카드',
    description:
      '행마다 카드 하나를 만들고 그 안을 보기 그룹(축)별 섹션으로 나눕니다. 구분 셀은 제목과 설명으로 항상 보이고, 인지 여부·필요성·참여 의향처럼 행마다 여러 축을 하나씩 고르는 표에 맞습니다.',
  },
  {
    value: 'axis-cards',
    label: '축 단위 카드',
    description:
      '축마다 카드 하나를 만들고 그 안에 행을 나열합니다. 카드 제목은 열 헤더이고 화면 위에 고정되어 따라옵니다. 보기 소스 표는 보기 그룹이 축이고(현재 활용·활용 계획처럼 축마다 독립된 선택), 테이블 유형은 응답 칸이 놓인 열이 축입니다(2025년·2026년처럼 연도별로 같은 행을 채우는 입력 표).',
  },
  {
    value: 'item-cards',
    label: '항목 단위 카드',
    description:
      '글자 셀(라벨)마다 카드 하나를 만들고 다음 라벨 전까지의 입력 칸을 그 카드에 담습니다. 한 행에 「라벨 + 입력」이 여러 쌍 놓인 양식형 표에 맞습니다. 이어진 라벨은 상위 · 하위 제목이 되고, 세로 병합된 상위 라벨은 아래 행 카드에도 따라갑니다. 단위 · 주석처럼 제목이 아닌 글자 셀은 셀의 모바일 표시를 「숨김」(또는 「바로 표시」 · 「접기」로 카드 설명)으로 지정하세요.',
  },
  {
    value: 'original',
    label: '전체 원본 표',
    description: '모바일에서도 표 전체를 가로 스크롤로 표시합니다.',
  },
];

export function MobileTableDisplaySettings({
  mode,
  omitLeadingColumns,
  columnCount,
  repeatHeaderStartRow,
  repeatHeaderEndRow,
  itemCardBlockColumns,
  columnHeaderLabels,
  onChange,
  questionType,
  hasChoiceGroups = false,
  rowScaleBarIssues = [],
  scaleSlider,
  scaleSliderInTable = false,
  onScaleSliderInTableChange,
  sliderBarIssues = [],
  stickyBlockedTrackRows = [],
  pieceReverseColumns = false,
  pieceColumnsPerView = null,
  pieceIssues,
  onPieceChange,
}: MobileTableDisplaySettingsProps) {
  const inTableSwitchId = useId();
  const isChoiceSourceTable = questionType === 'radio' || questionType === 'checkbox';
  const visibleOptions = OPTIONS.filter((option) => {
    if (option.value === 'row-cards') return isChoiceSourceTable;
    // 행 단위 그룹 카드는 보기 그룹이 있는 테이블 유형도 그린다(interactive-table-response 이식)
    if (option.value === 'row-group-cards') {
      return isChoiceSourceTable || (questionType === 'table' && hasChoiceGroups);
    }
    // 축 단위 카드 — 보기 소스 표는 축(보기 그룹)이 있어야 세울 수 있다(그룹 없는 표는 자동 카드가
    // 같은 모양). 테이블 유형은 응답 칸이 놓인 열이 축이라 그룹 없이도 된다.
    if (option.value === 'axis-cards') {
      return questionType === 'table' || (isChoiceSourceTable && hasChoiceGroups);
    }
    // 항목 단위 카드는 입력 칸이 셀 값인 테이블 유형 전용 — 보기 소스 표의 보기는 문항 응답이다
    if (option.value === 'item-cards') return questionType === 'table';
    return true;
  });
  // 척도 슬라이더가 켜진 표 — 응답 화면과 같은 표 배치 판정을 넓은 화면 · 좁은 화면 두 번 불러 배치와
  // 슬라이더 묶음의 모양을 읽는다. 표 안 슬라이더(문항 값)는 그 판정의 입력으로만 넘기고, 아래 문구 · 입력 ·
  // 경고의 조건은 전부 판정이 낸 값으로 가른다. 꺼진 표(재료 없음 · enabled 거짓)는 null 이라 지금 화면 그대로다.
  const sliderJudgeInput =
    scaleSlider?.enabled === true
      ? { hasSliderRow: scaleSlider.hasSliderRow, mobileMode: mode, inTable: scaleSliderInTable }
      : null;
  const sliderEnabled = sliderJudgeInput !== null;
  const wideSlider = sliderJudgeInput
    ? resolveRenderedTableDisplayWithSliderShape({ ...sliderJudgeInput, narrow: false })
    : null;
  const narrowSlider = sliderJudgeInput
    ? resolveRenderedTableDisplayWithSliderShape({ ...sliderJudgeInput, narrow: true })
    : null;
  // 슬라이더로 그려지는 행이 있는가 — 없으면 「화면이 바뀌지 않는다」 한 줄뿐이다
  const sliderChangesLayout = narrowSlider !== null && narrowSlider.layout !== 'unchanged';
  // 좁은 화면이 고른 표시 방식 대신 「행별 척도」처럼 그려지는가 — 행 단위 배치이고 유효한 방식이 고른 것과 다르다
  const narrowReplacesMode =
    narrowSlider?.layout === 'row-wise' && narrowSlider.activeMode !== mode;
  // 슬라이더의 배치가 앞쪽 열 제외 수 · 반복 헤더 범위를 읽는 표는 고른 표시 방식과 무관하게 두 입력 칸을
  // 보인다 — 넓은 화면이 행 단위 배치이거나 격자의 표 안 트랙(행 제목이 앞쪽 열 수를 읽는다)일 때다. 켠 표는
  // 「행 단위 그룹 카드」에서도 숨기지 않는다. 도움말은 무엇이 그 값을 읽는지 사실대로 적는다(위 함수)
  const wideDrawsRowWise = wideSlider?.layout === 'row-wise';
  const sliderRowSettingsNote =
    wideSlider !== null && narrowSlider !== null
      ? resolveSliderRowSettingsNote(wideSlider, narrowSlider)
      : null;
  // 표 안 슬라이더를 켠 표에만 생기는 경고 — 그 모양이 실제로 그려지는 폭이 있을 때만 보인다
  const showsSliderBarIssues = narrowSlider?.sliderGroupShape === 'scale-bar';
  const showsStickyTrackIssue = wideSlider?.sliderGroupShape === 'in-table-track';
  const normalizedCount = clampMobileDrilldownOmitLeadingColumns(omitLeadingColumns, columnCount);
  const committedRange = resolveMobileDrilldownRepeatHeaderRange({
    mobileDrilldownRepeatHeaderStartRow: repeatHeaderStartRow,
    mobileDrilldownRepeatHeaderEndRow: repeatHeaderEndRow,
  });
  const committedText = formatMobileDrilldownRepeatHeaderRange(committedRange);
  const [repeatHeaderDraft, setRepeatHeaderDraft] = useState(committedText);

  // 외부 값 변경 시 draft 동기화 — effect 대신 렌더 중 조정 패턴
  const [prevCommittedText, setPrevCommittedText] = useState(committedText);
  if (prevCommittedText !== committedText) {
    setPrevCommittedText(committedText);
    setRepeatHeaderDraft(committedText);
  }

  const committedBlockColumns = normalizeItemCardBlockColumns(itemCardBlockColumns, columnCount);
  const committedBlockText = formatItemCardBlockColumns(committedBlockColumns);
  const [blockDraft, setBlockDraft] = useState(committedBlockText);
  const [blockDraftInvalid, setBlockDraftInvalid] = useState(false);
  const [prevCommittedBlockText, setPrevCommittedBlockText] = useState(committedBlockText);
  if (prevCommittedBlockText !== committedBlockText) {
    setPrevCommittedBlockText(committedBlockText);
    setBlockDraft(committedBlockText);
    setBlockDraftInvalid(false);
  }

  const emit = (next: Partial<MobileTableDisplaySettingsValue>) =>
    onChange({
      mode,
      omitLeadingColumns: normalizedCount,
      repeatHeaderStartRow: committedRange?.startRow ?? null,
      repeatHeaderEndRow: committedRange?.endRow ?? null,
      itemCardBlockColumns: committedBlockColumns,
      ...next,
    });

  const commitBlockDraft = () => {
    const parsed = parseItemCardBlockColumnsText(blockDraft, columnCount);
    if (!parsed.ok) {
      setBlockDraftInvalid(true);
      return;
    }
    setBlockDraftInvalid(false);
    setBlockDraft(formatItemCardBlockColumns(parsed.value));
    emit({ itemCardBlockColumns: parsed.value });
  };

  const commitRepeatHeaderDraft = () => {
    const parsed = parseMobileDrilldownRepeatHeaderText(repeatHeaderDraft);
    if (!parsed.ok) {
      setRepeatHeaderDraft(committedText);
      return;
    }
    const nextText = formatMobileDrilldownRepeatHeaderRange(parsed.value);
    setRepeatHeaderDraft(nextText);
    emit({
      repeatHeaderStartRow: parsed.value?.startRow ?? null,
      repeatHeaderEndRow: parsed.value?.endRow ?? null,
    });
  };

  return (
    <div className="space-y-3 rounded-lg border border-gray-200 p-4">
      <div>
        <div id="mobile-table-display-mode-label" className="text-sm font-medium">
          모바일 표시 방식
        </div>
        <p className="text-xs text-gray-500">
          원본 배치가 중요한 척도형 표의 모바일 탐색 방식을 선택합니다.
        </p>
      </div>
      <div
        role="radiogroup"
        aria-labelledby="mobile-table-display-mode-label"
        className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4"
      >
        {visibleOptions.map((option) => {
          const selected = mode === option.value;

          return (
            <label
              key={option.value}
              className={cn(
                'cursor-pointer rounded-lg border p-3 text-left has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500 has-[:focus-visible]:ring-offset-2',
                selected ? 'border-blue-500 bg-blue-50' : 'border-gray-200 bg-white',
              )}
            >
              <input
                type="radio"
                name="mobile-table-display-mode"
                value={option.value}
                aria-label={option.label}
                checked={selected}
                onChange={() => emit({ mode: option.value })}
                className="sr-only"
              />
              <span className="block text-sm font-semibold text-gray-900">{option.label}</span>
              <span className="mt-1 block text-xs text-gray-500">{option.description}</span>
              <span
                aria-hidden="true"
                className="mt-2 inline-flex min-h-5 items-center gap-1 text-xs font-semibold text-blue-700"
              >
                {selected ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    선택됨
                  </>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
      {sliderEnabled && onScaleSliderInTableChange ? (
        // 표 안 슬라이더 — 배치 안내와 같은 조건(슬라이더가 켜진 표)에서만 보인다. 끄기는 false 다.
        // 설명 줄은 켜고 끄는 것과 무관하게 늘 보이는 글자라 스위치의 설명으로 바로 잇는다.
        <div className="max-w-xl space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor={inTableSwitchId}>웹에서는 표 그대로 두기</Label>
            <Switch
              id={inTableSwitchId}
              aria-describedby={`${inTableSwitchId}-help`}
              checked={scaleSliderInTable}
              onCheckedChange={(checked) => onScaleSliderInTableChange(checked)}
            />
          </div>
          <p id={`${inTableSwitchId}-help`} className="text-xs text-gray-500">
            끄면 웹에서도 행마다 타일 줄과 트랙으로 그립니다.
          </p>
        </div>
      ) : null}
      {wideSlider !== null && narrowSlider !== null ? (
        <div data-testid="scale-slider-layout-note" className="space-y-1">
          <ScaleSliderInfoNote>{resolveSliderLayoutLead(wideSlider, narrowSlider)}</ScaleSliderInfoNote>
          {sliderChangesLayout ? (
            // pl-5 — 줄 글자가 위 안내 글자(아이콘 폭 + 간격)와 같은 자리에서 시작하고 점은 아이콘 아래에 선다
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-600">
              {narrowReplacesMode ? (
                <li>
                  모바일은 고른 표시 방식 대신 「행별 척도」처럼 그려져, 슬라이더가 아닌 보기 그룹은
                  제 보기 모양(기본 세로 타일)으로 보입니다.
                </li>
              ) : null}
              {wideDrawsRowWise ? (
                <li>
                  웹의 행 단위 배치에는 좌측 고정 열 · 화면 폭에 맞춰 표 줄이기 · 상세 기재 입력칸을
                  표 아래에 · 머리글 입력칸이 적용되지 않고, 슬라이더가 아닌 보기 그룹은 원본 표
                  조각으로 보입니다.
                </li>
              ) : null}
              {wideSlider.layout === 'grid' ? (
                <li>
                  웹의 표에는 좌측 고정 열 · 화면 폭에 맞춰 표 줄이기 같은 표 설정이 그대로 적용되고,
                  슬라이더로 그릴 수 없는 행은 그 행만 원본 칸으로 보입니다.
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}
      {showsSliderBarIssues ? <ScaleSliderBarFallbackAlert issues={sliderBarIssues} /> : null}
      {showsStickyTrackIssue ? (
        <ScaleSliderStickyTrackAlert rowLabels={stickyBlockedTrackRows} />
      ) : null}
      {mode === 'row-wise-scale' ? (
        <ScaleBarIssueAlert
          title="척도 막대로 고른 그룹 중 막대로 그릴 수 없는 행이 있어 그 행에서는 원본 표 조각으로 보입니다."
          issues={rowScaleBarIssues}
        />
      ) : null}
      {mode === 'item-cards' ? (
        <div className="max-w-xl space-y-1.5">
          <Label htmlFor="mobile-item-card-block-columns">블록 시작 열</Label>
          <Input
            id="mobile-item-card-block-columns"
            type="text"
            inputMode="text"
            placeholder="예: 1, 5"
            aria-invalid={blockDraftInvalid}
            value={blockDraft}
            onChange={(event) => setBlockDraft(event.target.value)}
            onBlur={commitBlockDraft}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitBlockDraft();
              }
            }}
          />
          {blockDraftInvalid ? (
            <p className="text-xs text-red-600">
              1부터 {columnCount}까지의 열 번호를 쉼표로 구분해 적어 주세요.
            </p>
          ) : null}
          {!blockDraftInvalid && committedBlockColumns ? (
            <ul className="space-y-0.5 text-xs text-gray-700">
              {committedBlockColumns.map((start, index) => (
                <li key={start}>
                  블록 {index + 1} — {start}열
                  {columnHeaderLabels?.[start - 1] ? ` 「${columnHeaderLabels[start - 1]}」` : ''}
                  부터
                </li>
              ))}
            </ul>
          ) : null}
          {blockDraftInvalid ? null : (
            <p className="text-xs text-gray-500">
              표 두 벌을 좌우로 붙인 표에서 각 표가 시작하는 열 번호를 적습니다(예: 1, 6 —
              들여쓰기용 빈 열도 한 열로 셉니다). 블록마다 항목을 끝까지 세운 뒤 다음 블록으로
              넘어가고, 블록 제목(시작 열의 헤더)과 계산 칸만 있는 합계 행이 머리로 화면 위에
              고정됩니다. 입력 칸 이름은 열 헤더를 씁니다. 비우면 행 순서 그대로입니다.
            </p>
          )}
        </div>
      ) : null}
      {mode === 'drilldown-original-row' ||
      isRowWiseMobileTableDisplayMode(mode) ||
      sliderRowSettingsNote !== null ? (
        <div className="grid max-w-xl gap-3 sm:grid-cols-2">
          {sliderRowSettingsNote !== null ? (
            <p
              data-testid="scale-slider-row-settings-note"
              className="text-xs text-gray-600 sm:col-span-2"
            >
              {sliderRowSettingsNote}
            </p>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="mobile-drilldown-omit-leading">상세에서 제외할 앞쪽 열 수</Label>
            <Input
              id="mobile-drilldown-omit-leading"
              type="number"
              min={0}
              max={Math.max(0, columnCount - 1)}
              value={normalizedCount}
              onChange={(event) =>
                emit({
                  omitLeadingColumns: clampMobileDrilldownOmitLeadingColumns(
                    Number(event.target.value),
                    columnCount,
                  ),
                })
              }
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="mobile-drilldown-repeat-header">상세에서 반복할 헤더 행</Label>
            <Input
              id="mobile-drilldown-repeat-header"
              type="text"
              inputMode="text"
              value={repeatHeaderDraft}
              onChange={(event) => setRepeatHeaderDraft(event.target.value)}
              onBlur={commitRepeatHeaderDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitRepeatHeaderDraft();
                }
              }}
            />
            <p className="text-xs text-gray-500">
              비우면 반복하지 않습니다. 0은 진짜 헤더이며, 3 또는 0-2처럼 입력합니다.
            </p>
          </div>
          {onPieceChange ? (
            <MobilePieceArrangementFields
              reverseColumns={pieceReverseColumns}
              columnsPerView={pieceColumnsPerView}
              issues={pieceIssues}
              onChange={onPieceChange}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
