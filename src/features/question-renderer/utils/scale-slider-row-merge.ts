import type { ScaleSliderDirection } from '@/types/scale-slider';
import type { ChoiceGroup, HeaderCell, TableCell, TableColumn, TableRow } from '@/types/survey';
import { clampMobileDrilldownOmitLeadingColumns } from '@/utils/mobile-table-display-mode';

import { resolveChoiceGroupSliderDirection } from './choice-group-mobile-view';
import { getMobileOriginalRowLabelCandidate } from './mobile-original-row';
import {
  type RowScaleSlider,
  type UngroupedSelectionType,
  projectRowScaleSliders,
  projectRowSliderLayout,
} from './row-scale-bars';
import { isScaleVisibleCell } from './scale-header-reading';

/**
 * 표 안 슬라이더의 **행 병합 계획** — 원본 표(격자)의 한 행에서 슬라이더로 그려지는 묶음마다, 어느 칸 자리에서
 * 몇 열을 걸친 병합 칸 하나로 그리는가(CONTEXT.md 「표 안 슬라이더」). 표를 그리는 두 호스트(표 문항 · 보기
 * 소스 표)의 격자가 이 계획 하나를 읽는다.
 *
 * ── 배선과 규칙 ──
 * - **묶음 판정을 다시 쓰지 않는다.** 「이 행에서 슬라이더로 그려지는 묶음」은 행 배치 투영
 *   (`projectRowScaleSliders` — 표 배치 판정과 빌더 진단이 쓰는 그 함수)이 낸 것 그대로이고, 여기서는 그것을
 *   격자의 자리로 옮길 뿐이다. 폴백 묶음 · 슬라이더가 아닌 묶음은 계획에 없다(그 칸들은 원본 칸으로 남는다).
 * - **입력은 격자가 실제로 그리는 열과 행이다** — 표시 조건 · 열 차례로 열기로 걸러진 뒤의 열, 그 열에 맞춰
 *   칸이 걸러진 행, 같이 걸러진 머리글 격자. 행의 칸과 열은 인덱스가 맞아야 한다(행 단위 배치가 투영에 넘기는
 *   것과 같은 기준). 머리글 격자는 열 라벨을 숨긴 표에서도 그대로 넘긴다 — 그려지는 행의 판정이 표 배치 판정과
 *   갈리지 않게.
 * - **병합 칸 하나 = 묶음의 대상 칸 전체**(눈금 + 척도 밖 보기). 첫 대상 칸의 자리에서 칸 수만큼 걸친다.
 *   나머지 대상 칸은 격자에 따로 그리지 않는다. 걸치는 열 수는 모델의 「눈금 수 + 척도 밖 보기 수」와 같다
 *   (표 안 얼굴이 그 수만큼 열을 나눠 그린다).
 * - **병합할 수 없는 묶음은 계획에서 뺀다**(그 행의 그 묶음만 원본 칸 — 좁은 쪽).
 *   - 대상 칸이 병합 칸이다(가로 · 세로 병합, 표 안 버튼 줄을 가로지르는 칸) — 「이어진 열 = 칸 수」가 깨진다.
 *     끝 칸이 가로 병합이면 투영은 이어진 열로 보지만 병합 칸의 열 수가 칸 수와 맞지 않는다.
 *   - **좌측 고정 열 안에서 시작한다**(`stickyColumnCount`). 병합 칸에는 고정을 걸지 않는다 — 여러 열을 덮는
 *     칸이 고정되면 가로로 밀 때 뒤쪽 열 위를 덮으며 따라온다. 고정 열 판정(`computeStickyLeftColumns`)은
 *     그대로 두고, 그 영역에 걸치는 묶음은 원본 칸으로 남겨 고정된 머리글과 본문이 어긋나지 않게 한다.
 * - **눈금 앞에 선 척도 밖 보기 수**(`leadingOffScaleCount`): 모델의 `offScale` 은 행 순서라 앞 · 뒤를 싣지
 *   않는다. 대상 칸에서 첫 눈금 칸보다 앞에 선 「평균에서 제외」 칸을 세어 표 안 얼굴에 넘긴다.
 * - **행 제목**: 슬라이더 묶음의 낭독 이름이 가리킬 칸. 행 단위 배치가 행 제목을 고르는 것과 같은 판정
 *   (`getMobileOriginalRowLabelCandidate` — 앞쪽 열 제외 안의 글자 칸, 없으면 행 라벨과 그 출처 칸)을 쓴다.
 *   그 칸이 **이 행의 격자에 실제로 그려질 때만** 칸 id 를 낸다(위 행의 세로 병합에 가린 칸 · 병합에 들어간 보기
 *   칸은 문서에 없는 요소라 이름이 될 수 없다). 못 내면 글자만 낸다 — 호스트가 글자 이름으로 넘긴다.
 * - **그 행에 응답 묶음이 여럿인가**(`sharesRow`): 낭독 이름에 묶음 이름을 덧붙일지의 기준. 행 단위 배치의
 *   슬라이더가 쓰는 기준과 같다 — 넓은 화면의 행 단위 배치가 그 행을 조각(슬라이더 · 원본 조각) 여럿으로
 *   나누는가. 판정을 다시 쓰지 않고 같은 행 배치 투영(`projectRowSliderLayout`, 넓은 화면)을 불러 조각 수를
 *   센다 — 같은 표가 배치(행 단위 / 표 안)에 따라 다른 이름으로 읽히지 않게. 슬라이더가 아닌 보기 묶음 ·
 *   입력칸 같은 다른 응답 칸이 같은 행에 있으면 여럿이고(병합하지 못해 원본 칸으로 남은 슬라이더 묶음도 센다),
 *   글자 칸은 세지 않는다. 앞쪽 열 제외 안에 놓인 응답 칸(「기타」 행의 입력칸)은 행 단위 배치에서 조각 밖에
 *   그려지므로 세지 않는다. 위 행의 세로 병합이 이 행까지 내려온 응답 칸은 행 단위 배치와 달리 세지 않는다
 *   (격자에서 그 칸은 위 행의 것이다).
 * - 순수 함수다. 구조에만 의존하므로 호스트가 메모한다.
 */

/** 병합 칸 하나 — 슬라이더로 그려지는 묶음 하나 */
export interface RowSliderMerge {
  /** 행 배치 투영이 낸 슬라이더 — 그룹(그룹 없는 묶음이면 없음) · 대상 칸 · 모델 */
  slider: RowScaleSlider;
  /** 병합 칸이 시작하는 칸(묶음의 첫 대상 칸)의 id — 격자는 이 칸 자리에 병합 칸을 그린다 */
  startCellId: string;
  /** 시작 칸의 열 자리(0부터) — 행의 칸 · 열 인덱스 */
  startIndex: number;
  /** 걸치는 열 수 = 대상 칸 수 = 눈금 수 + 척도 밖 보기 수 */
  span: number;
  /** 병합 칸이 덮는 마지막 대상 칸 — 병합 칸의 오른쪽 선은 이 칸의 설정(`hideRightBorder`)을 따른다 */
  lastCell: TableCell;
  /** 격자에 따로 그리지 않을 칸의 id — 시작 칸을 뺀 나머지 대상 칸(행 순서) */
  absorbedCellIds: string[];
  /** 눈금 줄 앞 열에 선 척도 밖 보기 수 — 표 안 얼굴의 `leadingOffScaleCount` */
  leadingOffScaleCount: number;
}

/** 행 제목 — 슬라이더 묶음의 낭독 이름 재료 */
export interface RowSliderMergeTitle {
  /** 제목 칸의 id — 이 행의 격자에 실제로 그려지는 칸일 때만. 없으면 글자 이름을 쓴다 */
  cellId: string | undefined;
  /** 제목 글자 — 제목 칸이 없을 때의 낭독 이름. 못 찾으면 빈 글자 */
  text: string;
}

/** 한 행의 병합 계획 — 병합이 하나도 없는 행은 계획 자체가 없다(null) */
export interface RowSliderMergePlan {
  /** 병합 칸 — 열 순서 */
  merges: RowSliderMerge[];
  /** 대상 칸 id → 그 칸이 속한 병합. 시작 칸이면 병합 칸을 그리고, 아니면 그 칸은 그리지 않는다 */
  mergeByCellId: ReadonlyMap<string, RowSliderMerge>;
  title: RowSliderMergeTitle;
  /**
   * 그 행에 응답 묶음이 여럿인가 — 참이면 호스트가 낭독 이름에 묶음 이름을 덧붙인다. 행 단위 배치의 슬라이더가
   * 받는 `sharesRow`(넓은 화면의 조각이 둘 이상)와 같은 판정이다
   */
  sharesRow: boolean;
}

/** 행 제목 · 응답 묶음 수 판정의 재료 — 행 단위 배치가 쓰는 것과 같은 설정을 넘긴다 */
export interface RowSliderMergeTitleSource {
  /** 저작한 열 — 앞쪽 열 제외 수의 기준 */
  authoredColumns: TableColumn[];
  /**
   * 앞쪽 열 제외 수(원본 행 상세 설정) — 그 안의 글자 칸이 행 제목이다. 0이면 행 라벨로 본다. 그 안에 놓인
   * 응답 칸은 응답 묶음으로 세지 않는다(행 단위 배치에서 조각 밖에 그려진다)
   */
  omitLeadingAuthoredColumns: number;
  /** 보기 칸의 라벨 — 보기 소스 표에서 행 라벨의 출처가 보기 칸일 때 쓴다. 표 문항은 넘기지 않는다 */
  resolveChoiceLabel?: ((cellId: string) => string | undefined) | undefined;
}

interface SliderMergeStructureInput {
  /** 격자가 그리는 열 — 행의 칸과 인덱스가 맞는다(표시 조건으로 걸러진 뒤) */
  columns: readonly TableColumn[];
  /** columns 와 같이 걸러진 머리글 격자 — 열 라벨 숨김과 무관하게 넘긴다 */
  headerGrid: HeaderCell[][] | undefined;
  choiceGroups: readonly ChoiceGroup[];
  /** 그룹 없는 보기 칸의 선택 방식 — 행 배치 투영과 같은 값(`resolveUngroupedSelectionType`) */
  ungroupedSelectionType: UngroupedSelectionType;
  /** 그룹 없는 묶음의 슬라이더 방향 — 그룹 없는 보기 소스 표의 문항 설정. 표 문항은 넘기지 않는다 */
  ungroupedSliderDirection?: ScaleSliderDirection | null | undefined;
  /**
   * 좌측 고정 열 수(`computeStickyLeftColumns` 가 낸 값) — 이 안에서 시작하는 묶음은 병합하지 않는다.
   * 고정이 없으면 0 · 생략
   */
  stickyColumnCount?: number | undefined;
  /** 행 제목 · 응답 묶음 수 판정의 재료 — 없으면 앞쪽 열 제외 없이 본다(제목은 행 라벨) */
  title?: RowSliderMergeTitleSource | undefined;
}

export interface PlanRowSliderMergesInput extends SliderMergeStructureInput {
  /** 격자가 그리는 행 — 열에 맞춰 칸이 걸러진 뒤의 행 */
  row: TableRow;
}

export interface PlanTableSliderMergesInput extends SliderMergeStructureInput {
  /** 격자가 그리는 행들 */
  rows: readonly TableRow[];
}

/** 대상 칸이 격자에서 한 칸만 차지하는가 — 가로 · 세로 병합 칸과 버튼 줄을 가로지르는 칸은 아니다 */
function occupiesSingleGridCell(cell: TableCell): boolean {
  return (
    (cell.colspan ?? 1) <= 1 && (cell.rowspan ?? 1) <= 1 && (cell._gridRowSpanExtra ?? 0) === 0
  );
}

/** 슬라이더 하나를 병합 칸으로 — 병합할 수 없으면 null(그 묶음은 원본 칸으로 남는다) */
function mergeOf(
  slider: RowScaleSlider,
  row: TableRow,
  stickyColumnCount: number,
): RowSliderMerge | null {
  const { cells, model } = slider;
  const first = cells[0];
  const last = cells.at(-1);
  if (!first || !last) return null;
  // 병합 칸이 걸치는 열 수는 표 안 얼굴이 나누는 열 수와 같아야 한다
  if (cells.length !== model.ticks.length + model.offScale.length) return null;
  if (!cells.every(occupiesSingleGridCell)) return null;
  const startIndex = row.cells.findIndex((cell) => cell.id === first.id);
  if (startIndex < 0) return null;
  // 대상 칸이 시작 칸부터 빈틈 없이 이어진 열에 서 있는가 — 투영의 전제를 격자 자리로 다시 확인한다
  const contiguous = cells.every((cell, offset) => row.cells[startIndex + offset]?.id === cell.id);
  if (!contiguous) return null;
  if (startIndex < stickyColumnCount) return null;

  const firstTickOffset = cells.findIndex((cell) => cell.excludeFromMean !== true);
  return {
    slider,
    startCellId: first.id,
    startIndex,
    span: cells.length,
    lastCell: last,
    absorbedCellIds: cells.slice(1).map((cell) => cell.id),
    // 첫 눈금 칸보다 앞에 선 칸은 전부 척도 밖 보기다(눈금끼리는 이어져 있다 — 투영의 전제)
    leadingOffScaleCount: Math.max(firstTickOffset, 0),
  };
}

/** 행 제목 — 행 단위 배치의 행 제목과 같은 판정. 칸 id 는 이 행의 격자에 그려지는 칸일 때만 낸다 */
function titleOf(
  row: TableRow,
  input: SliderMergeStructureInput,
  mergeByCellId: ReadonlyMap<string, RowSliderMerge>,
): RowSliderMergeTitle {
  const source = input.title;
  const candidate = getMobileOriginalRowLabelCandidate({
    authoredColumns: source?.authoredColumns ?? [],
    row,
    omitLeadingAuthoredColumns: source?.omitLeadingAuthoredColumns ?? 0,
    resolveChoiceLabel: source?.resolveChoiceLabel ?? (() => undefined),
    fallbackLabel: '',
  });
  const cell = candidate.sourceCellId
    ? row.cells.find((item) => item.id === candidate.sourceCellId)
    : undefined;
  const drawn = cell !== undefined && isScaleVisibleCell(cell) && !mergeByCellId.has(cell.id);
  return { cellId: drawn ? cell.id : undefined, text: candidate.label };
}

/**
 * 그 행에 응답 묶음이 여럿인가 — 넓은 화면의 행 단위 배치가 이 행을 조각 여럿으로 나누는가(머리 주석).
 * 앞쪽 열 제외로 조각에서 빠지는 칸은 빈 글자 칸으로 바꿔 넘긴다 — 열 · 머리글과 인덱스를 맞춘 채로 조각에서만
 * 뺀다(행 앞쪽의 글자 열은 조각이 되지 않는다).
 */
function sharesRowOf(row: TableRow, input: SliderMergeStructureInput): boolean {
  const source = input.title;
  const authoredColumns = source?.authoredColumns ?? [];
  const omit = source
    ? clampMobileDrilldownOmitLeadingColumns(
        source.omitLeadingAuthoredColumns,
        authoredColumns.length,
      )
    : 0;
  const omittedColumnIds = new Set(authoredColumns.slice(0, omit).map((column) => column.id));
  const pieceRow: TableRow =
    omittedColumnIds.size === 0
      ? row
      : {
          ...row,
          cells: row.cells.map((cell, index): TableCell => {
            const column = input.columns[index];
            return column && omittedColumnIds.has(column.id)
              ? { id: cell.id, type: 'text', content: '' }
              : cell;
          }),
        };
  const { segments } = projectRowSliderLayout({
    columns: input.columns,
    barHeaderGrid: input.headerGrid,
    // 조각의 머리글은 세는 데 쓰이지 않는다
    showPieceHeader: false,
    row: pieceRow,
    choiceGroups: input.choiceGroups,
    ungroupedSelectionType: input.ungroupedSelectionType,
    ungroupedSliderDirection: input.ungroupedSliderDirection,
    wide: true,
  });
  return (segments?.length ?? 0) > 1;
}

/** 한 행의 병합 계획 — 병합할 묶음이 없으면 null(그 행은 원본 칸 그대로다) */
export function planRowSliderMerges(input: PlanRowSliderMergesInput): RowSliderMergePlan | null {
  const { row } = input;
  const { sliders } = projectRowScaleSliders({
    columns: input.columns,
    barHeaderGrid: input.headerGrid,
    row,
    choiceGroups: input.choiceGroups,
    ungroupedSelectionType: input.ungroupedSelectionType,
    ungroupedSliderDirection: input.ungroupedSliderDirection,
  });
  const stickyColumnCount = Math.max(input.stickyColumnCount ?? 0, 0);
  const merges: RowSliderMerge[] = [];
  for (const slider of sliders) {
    const merge = mergeOf(slider, row, stickyColumnCount);
    if (merge) merges.push(merge);
  }
  if (merges.length === 0) return null;
  merges.sort((left, right) => left.startIndex - right.startIndex);

  const mergeByCellId = new Map<string, RowSliderMerge>();
  for (const merge of merges) {
    for (const cell of merge.slider.cells) mergeByCellId.set(cell.id, merge);
  }
  return {
    merges,
    mergeByCellId,
    title: titleOf(row, input, mergeByCellId),
    sharesRow: sharesRowOf(row, input),
  };
}

const NO_PLANS: ReadonlyMap<string, RowSliderMergePlan> = new Map();

/**
 * 표의 행마다 병합 계획 — 행 id → 계획. 병합이 없는 행은 싣지 않는다. 슬라이더 설정이 없는 표(대다수)는 행을
 * 돌지 않는다.
 */
export function planTableSliderMerges(
  input: PlanTableSliderMergesInput,
): ReadonlyMap<string, RowSliderMergePlan> {
  const { rows, ...structure } = input;
  if (
    (structure.ungroupedSliderDirection ?? null) === null &&
    !structure.choiceGroups.some((group) => resolveChoiceGroupSliderDirection(group) !== null)
  ) {
    return NO_PLANS;
  }
  const plans = new Map<string, RowSliderMergePlan>();
  for (const row of rows) {
    const plan = planRowSliderMerges({ ...structure, row });
    if (plan) plans.set(row.id, plan);
  }
  return plans;
}
