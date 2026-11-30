'use client';

import React from 'react';

import {
  useAnswerQuotes,
  useContactAttrs,
} from '@/features/question-renderer/contact-attrs-context';
import type {
  RowSliderMerge,
  RowSliderMergePlan,
  RowSliderMergeTitle,
} from '@/features/question-renderer/utils/scale-slider-row-merge';
import { substituteTokens } from '@/lib/survey/substitute-tokens';
import type { ChoiceGroup, TableCell } from '@/types/survey';

import { ScaleSliderInTable, type ScaleSliderInTableProps } from './scale-slider-in-table';
import { ScaleSliderMergedCell, scaleSliderRowTitleId } from './scale-slider-merged-cell';
import { useTableChoiceGroupSliderChoice } from './table-choice-group-scale-slider';

/**
 * 표 문항(보기 그룹 표) 격자의 **표 안 트랙** — 병합 칸 하나와 그 안의 표 안 트랙 얼굴에 이 문항의 선택 쓰기를
 * 잇는다(CONTEXT.md 「표 안 슬라이더」). 격자 본문 둘(보통 본문 · 가상화 본문)이 이 파일 하나로 그린다.
 *
 * ── 배선과 규칙 ──
 * - **무엇을 병합할지는 병합 계획이 정한다**(utils/scale-slider-row-merge). 격자의 행 칸 렌더는 칸마다
 *   `renderTableSliderTrackCell` 을 불러 — 묶음의 첫 칸이면 병합 칸을, 묶음의 나머지 칸이면 아무것도 그리지
 *   않고(null), 묶음 밖의 칸이면 원본 칸을 그린다(undefined). 두 본문이 같은 함수를 타므로 행이 많아 가상화로
 *   넘어가도 같은 칸이 병합된다.
 * - **선택 쓰기는 끈 표와 같다**: 보기 칸 · 세로 타일 · 척도 막대 · 행 단위 배치의 슬라이더와 같은 보기 그룹
 *   토글(`useTableChoiceGroupSliderChoice` → `useChoiceGroupToggle`)이다. 저장은 표 응답 안 예약 키
 *   `__choiceGroups[그룹키]` 에 고른 보기 칸 id 하나 — 응답 키 · 값 · 다시 눌러 풀기 · 단독 선택 · 따라 선택이
 *   달라질 수 없다. 끄는 동안에는 얼굴이 토글을 부르지 않는다(손을 뗄 때 한 번).
 * - **낭독 이름**: 그 행의 제목 칸 요소를 가리킨다(`scaleSliderRowTitleId` — 호스트가 같은 id 를 제목 칸에
 *   단다). 그 행에 응답 묶음이 여럿이면 묶음 이름을 덧붙인다(화면에는 그리지 않는다 — 머리글이 보인다). 기준은
 *   행 단위 배치의 슬라이더와 같고 병합 계획이 낸다(`plan.sharesRow` — 슬라이더가 아닌 보기 묶음 · 입력칸이 같은
 *   행에 있어도 여럿이다). 같은 표가 배치(행 단위 / 표 안)에 따라 다른 이름으로 읽히지 않는다.
 *   제목 칸이 격자에 없는 행은 글자 이름(행 제목 글자, 없으면 묶음 이름)으로 받는다.
 * - **머리글이 없는 표**(열 라벨 숨김): 호스트가 `headerShown: false` 를 넘기면 트랙이 머리에서 온 눈금 글자 ·
 *   척도 밖 보기 글자를 직접 적는다(얼굴의 규칙 — scale-slider-in-table 머리 주석). 넘기지 않으면 보이는 것으로 본다.
 * - **필수 강조**는 호스트의 오류 칸 집합에서 내린다 — 묶음의 칸이 하나라도 있으면 얼굴에 `invalid` 를 넘긴다.
 *   병합 칸 자체에는 링 · 외곽선을 그리지 않는다.
 * - **그룹 없는 묶음은 그리지 않는다.** 표 문항의 그룹 없는 보기 칸은 답할 수 없는 글자 칸이라 병합 계획에
 *   나오지 않는다(나오더라도 원본 칸으로 둔다). 그룹 없는 보기 소스 표는 그 호스트가 제 토글로 그린다.
 * - 입력 id 범위는 행이다 — 같은 문항의 트랙이 행마다 겹치지 않는다(행 단위 배치의 슬라이더와 같다).
 */

interface TableChoiceGroupScaleSliderInTableProps extends Omit<
  ScaleSliderInTableProps,
  'sliderId' | 'selectedChoiceId' | 'onToggleChoice'
> {
  group: ChoiceGroup;
  /** 눈금·척도 밖 보기가 된 원래 보기 칸 — 선택 쓰기 규칙(단독 선택·따라 선택) 판정에 셀 정의가 필요하다 */
  cells: readonly TableCell[];
  value?: Record<string, unknown> | undefined;
  onChange?: ((value: Record<string, unknown>) => void) | undefined;
}

/** 표 안 트랙 얼굴에 표 문항의 선택 쓰기를 이은 것 — 병합 칸의 유일한 자식으로 둔다 */
export const TableChoiceGroupScaleSliderInTable = React.memo(
  function TableChoiceGroupScaleSliderInTable({
    group,
    cells,
    value,
    onChange,
    ...sliderProps
  }: TableChoiceGroupScaleSliderInTableProps) {
    const { selectedChoiceId, onToggleChoice } = useTableChoiceGroupSliderChoice({
      questionId: sliderProps.questionId,
      group,
      cells,
      value,
      onChange,
    });
    return (
      <ScaleSliderInTable
        {...sliderProps}
        sliderId={group.id}
        // 제목 글자가 빈 행에서도 이름 없는 묶음이 되지 않게 묶음 이름으로 받는다
        ariaLabel={sliderProps.ariaLabel || group.label}
        selectedChoiceId={selectedChoiceId}
        onToggleChoice={onToggleChoice}
      />
    );
  },
);

interface TableSliderTrackCellProps {
  merge: RowSliderMerge;
  group: ChoiceGroup;
  title: RowSliderMergeTitle;
  /** 이 행에 응답 묶음이 여럿인가(병합 계획의 `sharesRow`) — 낭독 이름에 묶음 이름을 덧붙인다 */
  sharesRow: boolean;
  /** 행 제목 칸 id 의 범위 — 호스트가 제목 칸에 단 id 와 같은 값이어야 한다 */
  titleIdScope: string;
  /** 이 표의 머리글이 화면에 그려지는가 — 거짓이면 트랙이 머리에서 온 글자도 적는다 */
  headerShown: boolean;
  rowId: string;
  gridRow: number | undefined;
  questionId: string;
  value?: Record<string, unknown> | undefined;
  onChange?: ((value: Record<string, unknown>) => void) | undefined;
  /** 미충족 필수 — 묶음의 칸이 오류 칸 집합에 있다 */
  invalid: boolean;
  cellRef?: React.Ref<HTMLDivElement> | undefined;
  /** 가상화 본문의 화면 밖 행 — 트랙 대신 높이만 잡는 자리 표시. 주면 트랙을 그리지 않는다 */
  placeholder?: React.ReactNode;
}

/** 병합 칸 + 표 안 트랙 — 격자의 한 자리 */
const TableSliderTrackCell = React.memo(function TableSliderTrackCell({
  merge,
  group,
  title,
  sharesRow,
  titleIdScope,
  headerShown,
  rowId,
  gridRow,
  questionId,
  value,
  onChange,
  invalid,
  cellRef,
  placeholder,
}: TableSliderTrackCellProps) {
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  return (
    <ScaleSliderMergedCell merge={merge} rowId={rowId} gridRow={gridRow} cellRef={cellRef}>
      {placeholder ?? (
        <TableChoiceGroupScaleSliderInTable
          questionId={questionId}
          group={group}
          model={merge.slider.model}
          cells={merge.slider.cells}
          // 머리글이 이름을 보인다 — 그 행에 응답 묶음이 여럿일 때만 묶음 이름으로 가른다(낭독 전용)
          label={sharesRow ? substituteTokens(group.label, attrs, quotes) : ''}
          ariaLabelledBy={title.cellId ? scaleSliderRowTitleId(titleIdScope, title.cellId) : undefined}
          // 제목 칸이 격자에 없는 행 — 가리킬 요소가 없어 글자로 넘긴다
          ariaLabel={sharesRow ? group.label || title.text : title.text}
          invalid={invalid}
          leadingOffScaleCount={merge.leadingOffScaleCount}
          headerShown={headerShown}
          value={value}
          onChange={onChange}
          inputIdScope={rowId}
        />
      )}
    </ScaleSliderMergedCell>
  );
});

export interface RenderTableSliderTrackCellInput {
  /** 이 행의 병합 계획 — 없으면 행 전체가 원본 칸이다 */
  plan: RowSliderMergePlan | undefined;
  cell: TableCell;
  rowId: string;
  gridRow: number | undefined;
  questionId: string;
  value?: Record<string, unknown> | undefined;
  onChange?: ((value: Record<string, unknown>) => void) | undefined;
  /** 이 묶음이 미충족 필수인가 — 호스트가 오류 칸 집합에서 내린다 */
  isInvalid: (merge: RowSliderMerge) => boolean;
  titleIdScope: string;
  /**
   * 이 표의 머리글이 화면에 그려지는가 — 기본 참. 열 라벨을 숨긴 표는 거짓을 넘긴다(트랙이 머리에서 온 눈금
   * 글자 · 척도 밖 보기 글자를 직접 적는다)
   */
  headerShown?: boolean | undefined;
  cellRef?: React.Ref<HTMLDivElement> | undefined;
  placeholder?: React.ReactNode;
}

/**
 * 격자의 한 칸 자리에 표 안 트랙을 그릴 것인가 — 격자 본문 둘(보통 · 가상화)의 행 칸 렌더가 칸마다 부른다.
 *
 * - 묶음의 첫 칸: 병합 칸(요소)
 * - 묶음의 나머지 칸: `null` — 병합 칸이 그 자리를 덮으므로 그리지 않는다
 * - 묶음 밖의 칸: `undefined` — 호스트가 원본 칸을 그린다
 */
export function renderTableSliderTrackCell({
  plan,
  cell,
  rowId,
  gridRow,
  questionId,
  value,
  onChange,
  isInvalid,
  titleIdScope,
  headerShown = true,
  cellRef,
  placeholder,
}: RenderTableSliderTrackCellInput): React.ReactNode | undefined {
  const merge = drawableMergeOf(plan, cell);
  const group = merge?.slider.group;
  if (!plan || !merge || !group) return undefined;
  if (merge.startCellId !== cell.id) return null;
  return (
    <TableSliderTrackCell
      key={cell.id}
      merge={merge}
      group={group}
      title={plan.title}
      sharesRow={plan.sharesRow}
      titleIdScope={titleIdScope}
      headerShown={headerShown}
      rowId={rowId}
      gridRow={gridRow}
      questionId={questionId}
      value={value}
      onChange={onChange}
      invalid={isInvalid(merge)}
      cellRef={cellRef}
      placeholder={placeholder}
    />
  );
}

/**
 * 이 칸이 든 묶음 가운데 이 호스트가 트랙으로 그리는 것 — 그룹 없는 묶음은 쓸 토글이 없어 원본 칸으로 둔다
 * (undefined).
 */
function drawableMergeOf(
  plan: RowSliderMergePlan | undefined,
  cell: Pick<TableCell, 'id'>,
): RowSliderMerge | undefined {
  const merge = plan?.mergeByCellId.get(cell.id);
  return merge?.slider.group ? merge : undefined;
}

/**
 * 이 칸 자리에 병합 칸(표 안 트랙)이 서는가 — `renderTableSliderTrackCell` 이 요소를 내는 칸과 같은 판정이다.
 * 가상화 본문이 「행의 첫 칸이 병합 칸인가」(높이 측정 · 자리 표시의 기준 칸)를 물을 때 쓴다.
 */
export function startsTableSliderTrack(
  plan: RowSliderMergePlan | undefined,
  cell: Pick<TableCell, 'id'>,
): boolean {
  return drawableMergeOf(plan, cell)?.startCellId === cell.id;
}

/** 묶음의 칸이 오류 칸 집합에 하나라도 있는가 — 필수 강조의 판정 */
export function isSliderMergeInvalid(
  merge: RowSliderMerge,
  errorCellIds: ReadonlySet<string> | undefined,
): boolean {
  if (!errorCellIds || errorCellIds.size === 0) return false;
  return merge.slider.cells.some((cell) => errorCellIds.has(cell.id));
}
