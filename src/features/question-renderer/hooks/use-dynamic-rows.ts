import { useMemo } from 'react';

import {
  type StagedControlPlacement,
  useDynamicRowLayout,
} from '@/features/question-renderer/hooks/use-dynamic-row-layout';
import { useDynamicRowState } from '@/features/question-renderer/hooks/use-dynamic-row-state';
import { useRowRepeat } from '@/features/question-renderer/hooks/use-row-repeat';
import { useStagedRows } from '@/features/question-renderer/hooks/use-staged-rows';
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
 * 동적 행 파이프라인 — 두 걸음이고 그 사이에 「보이는 칸」 판정(`lib/survey/visible-cells`)이 선다.
 *
 * 1. `useDynamicRowSession` — 화면 상태: 동적 행 선택 · 펼침 · 모달(useDynamicRowState), 행 반복 · 행 차례로 열기의
 *    열린 수(세션으로 「+」를 누른 것 포함). 판정이 읽을 「화면이 아직 닫아 둔 범위」(`hiddenRowIds`)가 여기서 나온다.
 * 2. `useDynamicRows` — **어디에 그리는가**만: 판정이 보인다고 낸 행(`visibleRowIds`)을 본문 격자 · 선택 줄 아래 펼친
 *    자리 · 버튼 줄로 나눠 놓고 grid 좌표와 행 완료 맵을 낸다. 「보이는가」(행 · 열 조건, 닫힌 범위, 그룹 조건)는
 *    판정이 정한다 — 이 훅은 거르지 않는다.
 *
 * 두 내부 훅(use-dynamic-row-state, use-dynamic-row-layout)은 이 모듈의 implementation 이다 — 컴포넌트는 이 모듈만
 * import 한다.
 */

interface UseDynamicRowSessionParams {
  questionId: string;
  /** 원본 전체 행 (셀렉터 앵커 역추적·그룹 소속 판정 · 벌 · 묶음 판정용) */
  rows: TableRow[];
  dynamicRowConfigs?: DynamicRowGroupConfig[] | undefined;
  /** 행 반복 설정 — 구조에 펼쳐진 벌 중 몇 벌을 열어 둘지 정하는 데만 쓴다 */
  rowRepeatConfig?: RowRepeatConfig | null | undefined;
  /** 행 반복 — 값이 없어도 열어 둘 벌 수(「처음엔 접어 두기」면 0). 호출부가 조건을 평가한다 */
  repeatMinOpen?: 0 | 1 | undefined;
  /** 행 반복 블록 표시 조건이 거짓 — 버튼을 내지 않는다(행은 행 조건으로 이미 숨는다) */
  repeatBlockHidden?: boolean | undefined;
  /** 행 차례로 열기 설정 — 저작된 행 묶음 중 몇 행을 열어 둘지 정하는 데만 쓴다 */
  stagedRowsConfig?: StagedRowsConfig | null | undefined;
  value?: Record<string, unknown> | undefined;
  onChange?: ((v: Record<string, unknown>) => void) | undefined;
}

export function useDynamicRowSession({
  questionId,
  rows,
  dynamicRowConfigs,
  rowRepeatConfig,
  repeatMinOpen,
  repeatBlockHidden,
  stagedRowsConfig,
  value,
  onChange,
}: UseDynamicRowSessionParams) {
  // 동적 행 상태 — store 구독, 선택/펼침 상태, 핸들러
  const state = useDynamicRowState({ questionId, rows, dynamicRowConfigs, value, onChange });

  // 행 반복 — 구조에 펼쳐진 벌 중 지금 열어 둔 벌.
  //      **구조 전체 행**을 넘긴다 — 열을 거른 행은 조건으로 숨은 열의 셀이 이미 빠진 목록이라, 그걸로 판정하면
  //      숨은 칸의 값이 벌 판정과 접기(값 비우기)에서 통째로 빠진다. 응답자가 지운 벌이 내보내기의 "쓰인 벌"로
  //      남고, 조건이 뒤집히면 지운 값이 되살아난다. 숨기는 것은 렌더의 일이고 값의 소재는 구조가 안다.
  const rowRepeat = useRowRepeat({
    questionId,
    rows,
    rowRepeatConfig,
    minOpenCount: repeatMinOpen,
    blockHidden: repeatBlockHidden,
    value,
    onChange,
  });

  // 행 차례로 열기 — 행 반복과 같은 층이고 같은 이유로 구조 전체 행을 넘긴다.
  //      다른 점은 행의 출처뿐이다: 저쪽은 복제된 벌, 이쪽은 저작된 평범한 행.
  const stagedRows = useStagedRows({ questionId, rows, stagedRowsConfig, value, onChange });

  return { ...state, rowRepeat, stagedRows };
}

export type DynamicRowSession = ReturnType<typeof useDynamicRowSession>;

interface UseDynamicRowsParams {
  /** 1걸음의 화면 상태 */
  session: DynamicRowSession;
  /** 원본 전체 행 (셀렉터 앵커 역추적·그룹 소속 판정용) */
  rows: TableRow[];
  /** 열만 투영한 행 — 판정의 `columnRows` */
  columnFilteredRows: TableRow[];
  /**
   * 보이는 행 — 판정의 `shownRowIds`(행 조건 · 닫힌 범위를 지난 행)에서 머리글로 올린 행을 뺀 것. null 이면 전부.
   * 본문 행과 펼친 그룹 행 둘 다 이것으로 고른다.
   */
  visibleRowIds?: ReadonlySet<string> | null | undefined;
  /** 그룹 표시 조건으로 숨은 그룹 ID — 판정의 `hiddenDynamicGroupIds` */
  hiddenGroupIds?: ReadonlySet<string> | undefined;
  /** 행 차례로 열기 설정 — 버튼 줄 앵커(묶음 행)를 찾는 데만 쓴다 */
  stagedRowsConfig?: StagedRowsConfig | null | undefined;
  headerRowCount: number;
}

interface UseDynamicRowsReturn extends DynamicRowSession {
  // 렌더 계약
  displayRows: TableRow[];
  rowGridMap: Map<string, number>;
  selectorGridMap: Map<string, number>;
  groupSelectedCountMap: Map<string, number>;
  expandedGroupRows: Map<string, TableRow[]>;
  rowCompletionMap: Map<string, boolean>;
  /** 표 안 버튼 줄의 자리 — 보이는 묶음 행이 없으면 null (호출부가 표 아래 버튼으로 폴백) */
  stagedControl: StagedControlPlacement | null;
}

export function useDynamicRows({
  session,
  rows,
  columnFilteredRows,
  visibleRowIds,
  hiddenGroupIds,
  stagedRowsConfig,
  headerRowCount,
}: UseDynamicRowsParams): UseDynamicRowsReturn {
  const {
    currentResponse,
    groupConfigMap,
    hasDynamicRows,
    selectedRowIds,
    expandedGroupIds,
    stagedRows,
  } = session;

  // 본문 격자의 행 — 판정이 보인다고 낸 행에서 동적 그룹 소속 행을 뺀다(선택 줄 아래 펼친 자리에 그린다)
  const bodyRows = useMemo(() => {
    if (columnFilteredRows.length === 0) return columnFilteredRows;
    let filtered = columnFilteredRows;

    if (visibleRowIds) {
      filtered = filtered.filter((row) => visibleRowIds.has(row.id));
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

    const bodyRowIds = new Set(filtered.map((r) => r.id));
    return recalculateRowspansForVisibleRows(columnFilteredRows, bodyRowIds);
  }, [columnFilteredRows, visibleRowIds, hasDynamicRows, groupConfigMap]);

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
    visibleRows: bodyRows,
    conditionVisibleRowIds: visibleRowIds,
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
    ...session,
    displayRows,
    rowGridMap,
    selectorGridMap,
    groupSelectedCountMap,
    expandedGroupRows,
    rowCompletionMap,
    stagedControl,
  };
}
