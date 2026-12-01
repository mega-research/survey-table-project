import { useMemo } from 'react';

import {
  type StagedControlPlacement,
  useDynamicRowLayout,
} from '@/features/question-renderer/hooks/use-dynamic-row-layout';
import { useDynamicRowState } from '@/features/question-renderer/hooks/use-dynamic-row-state';
import {
  type UseRowRepeatReturn,
  useRowRepeat,
} from '@/features/question-renderer/hooks/use-row-repeat';
import {
  type UseStagedRowsReturn,
  useStagedRows,
} from '@/features/question-renderer/hooks/use-staged-rows';
import { isTableRowCompleted } from '@/features/question-renderer/utils/table-row-completion';
import { collectTableCells } from '@/lib/survey/cell-gating';
import type {
  DynamicRowGroupConfig,
  RowRepeatConfig,
  StagedRowsConfig,
  TableRow,
} from '@/types/survey';
import { recalculateRowspansForVisibleRows } from '@/utils/table-merge-helpers';

/**
 * 동적 행 파이프라인 facade — 동적 행 기능의 단일 진입점.
 *
 * 상태(useDynamicRowState) → 가시 행 필터링(동적 그룹 제외 + rowspan 재계산) →
 * 레이아웃(useDynamicRowLayout) → 행 완료 맵까지의 호출 순서와 데이터 배선
 * (상태 출력 6개 → 필터 → 레이아웃 입력)을 이 모듈이 소유한다. 호출자는 파이프라인의
 * 존재를 모르고 렌더 계약(displayRows·gridMap·핸들러)만 소비한다.
 *
 * 두 내부 훅(use-dynamic-row-state, use-dynamic-row-layout)은 이 facade 의
 * implementation 이다 — 컴포넌트는 이 훅만 import 한다.
 *
 * displayCondition 평가(branch-logic, allResponses 의존)는 호출자 소유다:
 * - conditionVisibleRowIds: 행 displayCondition 평가 결과 (null = 필터 없음) — 본문 행과 펼친 그룹 행 둘 다 거른다
 * - hiddenGroupIds: 동적 그룹 displayCondition 평가 결과
 * 열 필터링(visibleColumns/columnFilteredRows)도 호출자 소유 — 결과만 주입받는다.
 */

interface UseDynamicRowsParams {
  questionId: string;
  /** 원본 전체 행 (셀렉터 앵커 역추적·그룹 소속 판정용) */
  rows: TableRow[];
  /** 열 displayCondition 필터 + colspan 재계산 후 행 (호출자 소유) */
  columnFilteredRows: TableRow[];
  /** 행 displayCondition 평가 결과 — null 이면 조건 필터 없음 (호출자 소유) */
  conditionVisibleRowIds?: Set<string> | null | undefined;
  /** 그룹 displayCondition 으로 숨길 그룹 ID (호출자 소유) */
  hiddenGroupIds?: Set<string> | undefined;
  dynamicRowConfigs?: DynamicRowGroupConfig[] | undefined;
  /** 행 반복 설정 — 구조에 펼쳐진 벌 중 몇 벌을 보일지 정하는 데만 쓴다 */
  rowRepeatConfig?: RowRepeatConfig | null | undefined;
  /** 행 반복 — 값이 없어도 열어 둘 벌 수(「처음엔 접어 두기」면 0). 호출부가 조건을 평가한다 */
  repeatMinOpen?: 0 | 1 | undefined;
  /** 행 반복 블록 표시 조건이 거짓 — 버튼을 내지 않는다(행은 행 조건으로 이미 숨는다) */
  repeatBlockHidden?: boolean | undefined;
  /** 행 차례로 열기 설정 — 저작된 행 묶음 중 몇 행을 보일지 정하는 데만 쓴다 */
  stagedRowsConfig?: StagedRowsConfig | null | undefined;
  value?: Record<string, unknown> | undefined;
  onChange?: ((v: Record<string, unknown>) => void) | undefined;
  headerRowCount: number;
}

interface UseDynamicRowsReturn {
  // 렌더 계약
  displayRows: TableRow[];
  rowGridMap: Map<string, number>;
  selectorGridMap: Map<string, number>;
  groupSelectedCountMap: Map<string, number>;
  expandedGroupRows: Map<string, TableRow[]>;
  rowCompletionMap: Map<string, boolean>;
  // 응답·선택 상태
  currentResponse: Record<string, unknown>;
  groupConfigMap: Map<string, DynamicRowGroupConfig>;
  dynamicRows: TableRow[];
  hasDynamicRows: boolean;
  selectedRowIds: string[];
  // 모달·펼침 상태와 핸들러
  activeGroupId: string | null;
  handleSelectGroup: (id: string) => void;
  handleDynamicRowSelect: (rowIds: string[]) => void;
  closeModal: () => void;
  expandedGroupIds: Set<string>;
  toggleGroupExpanded: (groupId: string) => void;
  // 행 반복 (구조에 펼쳐진 벌의 노출 제어)
  rowRepeat: UseRowRepeatReturn;
  // 행 차례로 열기 (저작된 행 묶음의 노출 제어)
  stagedRows: UseStagedRowsReturn;
  /** 표 안 버튼 줄의 자리 — 보이는 묶음 행이 없으면 null (호출부가 표 아래 버튼으로 폴백) */
  stagedControl: StagedControlPlacement | null;
}

export function useDynamicRows({
  questionId,
  rows,
  columnFilteredRows,
  conditionVisibleRowIds,
  hiddenGroupIds,
  dynamicRowConfigs,
  rowRepeatConfig,
  repeatMinOpen,
  repeatBlockHidden,
  stagedRowsConfig,
  value,
  onChange,
  headerRowCount,
}: UseDynamicRowsParams): UseDynamicRowsReturn {
  // 1) 동적 행 상태 — store 구독, 선택/펼침 상태, 핸들러
  const {
    currentResponse,
    groupConfigMap,
    dynamicRows,
    hasDynamicRows,
    selectedRowIds,
    activeGroupId,
    handleSelectGroup,
    handleDynamicRowSelect,
    closeModal,
    expandedGroupIds,
    toggleGroupExpanded,
  } = useDynamicRowState({
    questionId,
    rows,
    dynamicRowConfigs,
    value,
    onChange,
  });

  // 1-b) 행 반복 가시성 — 구조에 펼쳐진 벌 중 지금 보일 벌을 정한다.
  //      동적 그룹 필터·행 조건 필터와 같은 층이다 (행을 숨겼다 보였다 하는 일).
  //      **구조 전체 행**을 넘긴다 — columnFilteredRows 는 조건으로 숨은 열의 셀이 이미
  //      빠진 목록이라, 그걸로 판정하면 숨은 칸의 값이 벌 판정과 접기(값 비우기)에서
  //      통째로 빠진다. 응답자가 지운 벌이 내보내기의 "쓰인 벌"로 남고, 조건이 뒤집히면
  //      지운 값이 되살아난다. 숨기는 것은 렌더의 일이고 값의 소재는 구조가 안다.
  const rowRepeat = useRowRepeat({
    questionId,
    rows,
    rowRepeatConfig,
    minOpenCount: repeatMinOpen,
    blockHidden: repeatBlockHidden,
    value,
    onChange,
  });
  const hiddenRepeatRowIds = rowRepeat.hiddenRowIds;

  // 1-c) 행 차례로 열기 가시성 — 행 반복과 같은 층이고 같은 이유로 구조 전체 행을 넘긴다.
  //      다른 점은 행의 출처뿐이다: 저쪽은 복제된 벌, 이쪽은 저작된 평범한 행.
  const stagedRows = useStagedRows({
    questionId,
    rows,
    stagedRowsConfig,
    value,
    onChange,
  });
  const hiddenStagedRowIds = stagedRows.hiddenRowIds;

  // 2) 가시 행 필터링 — 행 displayCondition 결과 적용 + 동적 그룹 행 제외 + rowspan 재계산
  const visibleRows = useMemo(() => {
    if (columnFilteredRows.length === 0) return columnFilteredRows;
    let filtered = columnFilteredRows;

    if (conditionVisibleRowIds) {
      filtered = filtered.filter((row) => conditionVisibleRowIds.has(row.id));
    }

    if (hiddenRepeatRowIds.size > 0) {
      filtered = filtered.filter((row) => !hiddenRepeatRowIds.has(row.id));
    }

    if (hiddenStagedRowIds.size > 0) {
      filtered = filtered.filter((row) => !hiddenStagedRowIds.has(row.id));
    }

    if (hasDynamicRows) {
      // 동적 그룹 소속 행은 메인 그리드에서 제외 (아코디언에서 렌더)
      filtered = filtered.filter((row) => {
        if (row.dynamicGroupId && groupConfigMap.has(row.dynamicGroupId)) {
          return false;
        }
        if (row.showWhenDynamicGroupId && groupConfigMap.has(row.showWhenDynamicGroupId)) {
          return false;
        }
        return true;
      });
    }

    const visibleRowIds = new Set(filtered.map((r) => r.id));
    return recalculateRowspansForVisibleRows(columnFilteredRows, visibleRowIds);
  }, [
    columnFilteredRows,
    conditionVisibleRowIds,
    hasDynamicRows,
    groupConfigMap,
    hiddenRepeatRowIds,
    hiddenStagedRowIds,
  ]);

  // 버튼 줄 앵커 판정용 — 묶음의 행 id. 가려진 행은 visibleRows 에 없으므로 레이아웃은
  // "보이는 마지막 묶음 행"만 찾으면 된다.
  const stagedRowIds = useMemo(
    () =>
      stagedRows.isActive && stagedRowsConfig ? new Set(stagedRowsConfig.rowIds) : undefined,
    [stagedRows.isActive, stagedRowsConfig],
  );

  // 3) 동적 행 레이아웃 — displayRows, 셀렉터 배치, grid 좌표
  const {
    displayRows,
    rowGridMap,
    selectorGridMap,
    groupSelectedCountMap,
    expandedGroupRows,
    stagedControl,
  } = useDynamicRowLayout({
    rows,
    columnFilteredRows,
    visibleRows,
    conditionVisibleRowIds,
    groupConfigMap,
    selectedRowIds,
    hasDynamicRows,
    headerRowCount,
    expandedGroupIds,
    hiddenGroupIds,
    stagedRowIds,
  });

  // 4) 행별 완료 상태 맵 (displayRows + 펼친 그룹 행 포함)
  const rowCompletionMap = useMemo(() => {
    const map = new Map<string, boolean>();
    // 게이팅 컨트롤러는 다른 행일 수 있다 — 정의 탐색용으로 원본 rows 전체 셀을 넘긴다
    const tableCells = collectTableCells(rows);
    const checkRow = (row: TableRow) => {
      map.set(row.id, isTableRowCompleted(row, currentResponse, { tableCells }));
    };
    for (const row of displayRows) checkRow(row);
    for (const groupRows of expandedGroupRows.values()) {
      for (const row of groupRows) checkRow(row);
    }
    return map;
  }, [rows, displayRows, expandedGroupRows, currentResponse]);

  return {
    displayRows,
    rowGridMap,
    selectorGridMap,
    groupSelectedCountMap,
    expandedGroupRows,
    rowCompletionMap,
    currentResponse,
    groupConfigMap,
    dynamicRows,
    hasDynamicRows,
    selectedRowIds,
    activeGroupId,
    handleSelectGroup,
    handleDynamicRowSelect,
    closeModal,
    expandedGroupIds,
    toggleGroupExpanded,
    rowRepeat,
    stagedRows,
    stagedControl,
  };
}
