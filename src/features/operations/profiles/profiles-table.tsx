'use client';

import { useMemo } from 'react';
import Link from 'next/link';

import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';

import { Badge } from '@/components/ui/badge';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useSearchParamsMutator } from '@/features/operations/hooks/use-search-params-mutator';
import { formatPlatformKo } from '@/lib/operations/parse-ua';
import {
  ENTRY_PARAM_DISPLAY_LEN,
  LINK_TYPE_FILTER_SOURCE,
  RESPONSE_LINK_TYPES,
  RESPONSE_LINK_TYPE_LABELS,
  answerKeyOf,
  entryKeyOf,
  formatResponseSignal,
  profileGroupText,
  responseLinkTypeOf,
} from '@/lib/operations/profile-columns-format';
import {
  type ProfilesView,
  type SortDir,
  type SortKey,
  type StatusPillResult,
  type StepLocation,
  formatTotalTime,
  mapStatusPill,
} from '@/lib/operations/profiles-format';
import { cn } from '@/lib/utils';
import type { ProfileColumnDef } from '@/shared/contracts/operations';
import type { ProfilesRow } from '@/shared/contracts/operations-io';

import { EmptyState } from '../empty-state';
import { HeaderFilterPopover } from '../filters/header-filter-popover';
import { ALIGN_CLASS, type CellAlign, SortIndicator, TablePagerFooter } from '../table-primitives';
import { ProfilesRowActions } from './profiles-row-actions';
import { StatusPill } from './status-pill';

interface ColumnMeta {
  align: CellAlign;
  sortable: boolean;
  /**
   * false = 자유 텍스트(attrs·pii) 컬럼 — 최대 폭 초과 시 말줄임 + title 노출.
   * true(기본) = 정형 값(날짜·숫자·상태 등) — 내용 폭 그대로. 모든 셀은 한 줄 고정.
   */
  nowrap?: boolean;
  /** 있으면 헤더에 깔때기 필터(HeaderFilterPopover)를 단다 — hcol 파라미터의 source. */
  filterSource?: string;
}

/** status 헤더 깔때기 고정 옵션 — StatusPill 라벨과 같은 상태 어휘. */
const STATUS_FUNNEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'completed', label: '완료' },
  { value: 'in_progress', label: '진행중' },
  { value: 'drop', label: '이탈' },
  { value: 'screened_out', label: '자격 미달' },
  { value: 'quotaful_out', label: '쿼터마감' },
  { value: 'bad', label: '불량' },
];

/** 응답 경로 헤더 깔때기 고정 옵션 — 칸에 적히는 글자와 같은 사전. */
const LINK_TYPE_FUNNEL_OPTIONS: Array<{ value: string; label: string }> = RESPONSE_LINK_TYPES.map(
  (value) => ({ value, label: RESPONSE_LINK_TYPE_LABELS[value] }),
);

interface Props {
  rows: ProfilesRow[];
  total: number;
  page: number;
  pageSize: number;
  sort: SortKey;
  dir: SortDir;
  /**
   * 진척 위치 N/M·Qx 표기용. currentStepId(=페이지 step ID, 'group:…'|'table:…') →
   * 그 step 대표 질문의 order/질문번호 맵. profiles.ts 의 buildStepLocationMap 결과.
   */
  stepLocations: Record<string, StepLocation>;
  /** 진척 분모 M — 전체 질문 수. */
  totalSteps: number;
  surveyId: string;
  view: ProfilesView;
  /** 설문에 컨택 타겟이 존재하는지 — false 면 시스템ID 열을 만들지 않는다 (엑셀 내보내기와 동일 규칙) */
  hasContacts: boolean;
  /**
   * 이 콘솔의 주소 접두 — 메뉴 모드에서는 행의 「수정」이 여는 응답 수정 화면이, 조회 모드에서는
   * 응답 조회 화면(`<basePath>/<행 id>`)이 이 아래에 있다.
   */
  basePath: string;
  /** 행 끝 칸 — {@link ProfilesRowAction}. */
  rowAction: ProfilesRowAction;
  /** 표시 컬럼 스킴 — visibleProfileColumns 결과 (order 순, hidden 제외). */
  columnScheme: ProfileColumnDef[];
  /** contactTargetId → columnKey → 복호화 평문. 표시 스킴의 pii.* 키만 채워진다. */
  piiByTarget: Record<string, Record<string, string>>;
  /** 응답 id → answer.* 열 키 → 표시 글자. 표시 스킴의 응답값 열만 채워진다. */
  answerValues?: Record<string, Record<string, string>>;
  /** 헤더 깔때기를 다는 응답값 열 키 — 암호화 저장 칸은 빠진다(암호문은 검색 불가). */
  filterableAnswerKeys?: string[];
}

/**
 * 행 끝 칸의 모양 (ADR-0047).
 *
 * - `menu` — 내부 콘솔·외주 링크. 「수정」 + `canManage`(`responses.manage`)면 삭제·초기화·복원. 외주
 *   링크(ADR-0027)는 수정만 갖는다 — 그 셋은 서버가 authed 베이스와 이 칸으로 이중으로 막는다.
 * - `view` — 클라이언트 링크의 「응답 조회」 칩. 칸은 `<basePath>/<행 id>?idx=` 링크다 — 행 id 는 서버 투영이
 *   응답 id 대신 넣은 조회 키다(응답 id 는 공개 답 저장의 쓰기 열쇠라 클라이언트에게 가지 않는다).
 * - `none` — 칩이 꺼진 클라이언트 링크. 끝 열 자체가 없다.
 */
export type ProfilesRowAction =
  | { kind: 'menu'; canManage: boolean }
  | { kind: 'view' }
  | { kind: 'none' };

interface DisplayRow {
  id: string;
  idx: number;
  /** 매칭 컨택의 resid (번호/systemID). 익명이면 null → '—' 표시 */
  resid: number | null;
  groupValue: string | null;
  platformKo: string;
  browser: string;
  /** 원본 status — 액션 메뉴의 이탈 응답 안내(수정 시 완료 전환) 분기용. pill 은 표시 전용. */
  status: string;
  pill: StatusPillResult;
  startedAt: Date | null;
  completedAt: Date | null;
  isInProgress: boolean;
  totalTimeText: string;
  isTest: boolean;
  /** 매칭 컨택의 attrs — 스킴의 attrs.* 컬럼 표시용 */
  attrs: Record<string, string> | null;
  /** pii.* 컬럼의 piiByTarget 조인 키 */
  contactTargetId: string | null;
  /** 접속 식별값 앞 8자 표시값 (전체 값은 렌더하지 않음) — IP 해시 · 브라우저 ID · 기기 사양 */
  ipHashText: string;
  deviceIdText: string;
  fpHashText: string;
  /** 들어온 링크의 이어 넘길 값 — 스킴의 entry.* 컬럼 표시용 */
  entryParams: Record<string, string> | null;
}

const EMPTY_ANSWER_VALUES: Record<string, Record<string, string>> = {};
const EMPTY_KEYS: string[] = [];

const meta = (align: CellAlign, sortable: boolean, nowrap = true): ColumnMeta => ({
  align,
  sortable,
  nowrap,
});

/**
 * 응답 내역 테이블. 컬럼 스킴(profile_columns) 기반 동적 컬럼 + URL state
 * sort/pagination + 검색 결과 EmptyState. 스킴 미설정 시 서버가 기본 스킴
 * (기존 9컬럼)을 넘긴다.
 */
export function ProfilesTable({
  rows,
  total,
  page,
  pageSize,
  sort,
  dir,
  stepLocations,
  totalSteps,
  surveyId,
  view,
  hasContacts,
  basePath,
  rowAction,
  columnScheme,
  piiByTarget,
  answerValues = EMPTY_ANSWER_VALUES,
  filterableAnswerKeys = EMPTY_KEYS,
}: Props) {
  const pushParams = useSearchParamsMutator();
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const display = useMemo<DisplayRow[]>(
    () =>
      rows.map((r) => {
        const loc = r.currentStepId ? stepLocations[r.currentStepId] : undefined;
        const pill = mapStatusPill({
          status: r.status,
          visibleStepIndex: r.visibleStepIndex,
          visibleStepTotal: r.visibleStepTotal,
          totalQuestions: totalSteps,
          qNumber: loc?.qNumber ?? null,
        });
        if (r.status === 'completed' && r.completedAt === null) {
          // DB 일관성 깨짐 방어 — 행은 '—' 로 노출하되 운영자가 파악할 수 있게 로깅

          console.warn('[profiles-table] completed status with null completed_at', {
            id: r.id,
          });
        }
        return {
          id: r.id,
          idx: r.idx,
          resid: r.resid,
          groupValue: r.groupValue,
          platformKo: formatPlatformKo(r.platform),
          browser: r.browser ?? 'Other',
          status: r.status,
          pill,
          startedAt: r.startedAt,
          completedAt: r.completedAt,
          isInProgress: r.status === 'in_progress',
          totalTimeText: formatTotalTime(r.totalSeconds, r.status),
          isTest: r.isTest,
          attrs: r.attrs,
          contactTargetId: r.contactTargetId,
          ipHashText: formatResponseSignal(r.ipHash),
          deviceIdText: formatResponseSignal(r.deviceId),
          fpHashText: formatResponseSignal(r.fpHash),
          entryParams: r.entryParams,
        };
      }),
    [rows, stepLocations, totalSteps],
  );

  const columns = useMemo<ColumnDef<DisplayRow>[]>(() => {
    // 스킴 항목 → TanStack 컬럼. sys.* 는 고정 렌더, attrs./pii. 는 값 조회.
    const buildColumn = (c: ProfileColumnDef): ColumnDef<DisplayRow> | null => {
      if (c.key.startsWith('attrs.')) {
        const attrKey = c.key.slice('attrs.'.length);
        return {
          id: c.key,
          accessorFn: (r: DisplayRow) => r.attrs?.[attrKey] ?? '—',
          header: c.label,
          // 자유 텍스트 — wrap 허용해 정형 컬럼 대신 남는 폭을 흡수.
          // 정렬은 조사 대상과 같은 attrs 자연 정렬 (숫자 값은 숫자순).
          meta: { ...meta('left', true, false), filterSource: c.key },
        };
      }
      const entryName = entryKeyOf(c.key);
      if (entryName !== null) {
        return {
          id: c.key,
          accessorFn: (r: DisplayRow) => r.entryParams?.[entryName] ?? '',
          header: c.label,
          // 패널 회원 ID(UUID)는 길어 앞부분만 보인다. 올리면 툴팁으로 전체를 보이고, 글자는
          // 전부 화면에 두어 끌어 선택하면 전체가 복사된다 — 검색은 전체 검색·열 선택 검색이 맡는다.
          // 브라우저 기본 title 은 1초가량 멈춰야 떠서 쓰지 않는다.
          cell: ({ row }) => {
            const value = row.original.entryParams?.[entryName];
            if (!value) return '—';
            return (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      className="inline-block truncate align-bottom"
                      style={{ maxWidth: `${ENTRY_PARAM_DISPLAY_LEN + 1}ch` }}
                    />
                  }
                >
                  {value}
                </TooltipTrigger>
                <TooltipContent className="font-mono">{value}</TooltipContent>
              </Tooltip>
            );
          },
          meta: meta('left', false),
        };
      }
      if (answerKeyOf(c.key) !== null) {
        return {
          id: c.key,
          accessorFn: (r: DisplayRow) => answerValues[r.id]?.[c.key] || '—',
          header: c.label,
          // 응답 원문 — attrs 처럼 wrap 허용. 정렬은 응답 JSONB 를 뒤져야 해 받지 않고,
          // 깔때기는 부분일치·빈 값만(암호화 저장 칸은 없음).
          meta: {
            ...meta('left', false, false),
            ...(filterableAnswerKeys.includes(c.key) ? { filterSource: c.key } : {}),
          },
        };
      }
      if (c.key.startsWith('pii.')) {
        const piiKey = c.key.slice('pii.'.length);
        return {
          id: c.key,
          accessorFn: (r: DisplayRow) =>
            (r.contactTargetId && piiByTarget[r.contactTargetId]?.[piiKey]) || '—',
          header: c.label,
          meta: { ...meta('left', false, false), filterSource: c.key },
        };
      }
      switch (c.key) {
        case 'sys.idx':
          return { id: 'idx', accessorKey: 'idx', header: c.label, meta: meta('right', true) };
        case 'sys.resid':
          // 시스템ID 열은 컨택 있는 설문에만 — 엑셀 내보내기와 동일 규칙
          if (!hasContacts) return null;
          return {
            id: 'resid',
            accessorFn: (r: DisplayRow) => r.resid ?? '—',
            header: c.label,
            meta: meta('center', true),
          };
        case 'sys.group':
          return {
            id: 'group',
            // 그룹 값이 없어도 조사 대상과 이어진 응답은 「공개링크」로 적지 않는다(profileGroupText)
            accessorFn: (r: DisplayRow) => profileGroupText(r) ?? '—',
            header: c.label,
            meta: meta('left', true),
          };
        case 'sys.linkType':
          // 조사 대상이 없는 설문은 전부 공개 링크라 열을 그리지 않는다 — 시스템ID 열·엑셀과 같은 규칙
          if (!hasContacts) return null;
          return {
            id: 'linkType',
            accessorFn: (r: DisplayRow) => RESPONSE_LINK_TYPE_LABELS[responseLinkTypeOf(r)],
            header: c.label,
            meta: { ...meta('center', false), filterSource: LINK_TYPE_FILTER_SOURCE },
          };
        case 'sys.platform':
          return {
            id: 'platform',
            accessorKey: 'platformKo',
            header: c.label,
            meta: meta('left', true),
          };
        case 'sys.browser':
          return {
            id: 'browser',
            accessorKey: 'browser',
            header: c.label,
            meta: meta('left', true),
          };
        case 'sys.status':
          return {
            id: 'status',
            accessorKey: 'pill',
            header: c.label,
            cell: ({ row }) => (
              <div className="flex items-center justify-center gap-1.5">
                <StatusPill pill={row.original.pill} />
                {row.original.isTest && (
                  <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-700">
                    테스트
                  </Badge>
                )}
              </div>
            ),
            meta: { ...meta('center', true), filterSource: 'status' },
          };
        case 'sys.startedAt':
          return {
            id: 'startedAt',
            accessorKey: 'startedAt',
            header: c.label,
            cell: ({ row }) => <LocalDateTime value={row.original.startedAt} />,
            meta: meta('left', true),
          };
        case 'sys.completedAt':
          return {
            id: 'completedAt',
            accessorKey: 'completedAt',
            header: c.label,
            cell: ({ row }) =>
              row.original.isInProgress ? (
                '진행 중'
              ) : (
                <LocalDateTime value={row.original.completedAt} />
              ),
            meta: meta('left', true),
          };
        case 'sys.totalSeconds':
          return {
            id: 'totalSeconds',
            accessorKey: 'totalTimeText',
            header: c.label,
            meta: meta('right', true),
          };
        case 'sys.ipHash':
          return {
            id: 'ipHash',
            accessorKey: 'ipHashText',
            header: c.label,
            meta: meta('left', false),
          };
        case 'sys.deviceId':
          return {
            id: 'deviceId',
            accessorKey: 'deviceIdText',
            header: c.label,
            meta: meta('left', false),
          };
        case 'sys.fpHash':
          return {
            id: 'fpHash',
            accessorKey: 'fpHashText',
            header: c.label,
            meta: meta('left', false),
          };
        default:
          // 알 수 없는 키 (스킴 버전 차이 등) — 렌더에서 무시
          return null;
      }
    };

    const dataColumns = columnScheme
      .map(buildColumn)
      .filter((c): c is ColumnDef<DisplayRow> => c !== null);
    if (rowAction.kind === 'none') return dataColumns;
    if (rowAction.kind === 'view') {
      return [
        ...dataColumns,
        {
          id: 'actions',
          header: '조회',
          cell: ({ row }) => (
            <Link
              href={`${basePath}/${encodeURIComponent(row.original.id)}?idx=${row.original.idx}`}
              aria-label={`응답 ${row.original.idx}번 조회`}
              className="inline-flex h-[26px] items-center rounded-[8px] border border-[#E5E5EA] px-2.5 text-[12px] font-medium text-[#374151] hover:bg-[#F5F5F7] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              조회
            </Link>
          ),
          meta: meta('center', false),
        },
      ];
    }
    const canManage = rowAction.canManage;
    return [
      ...dataColumns,
      {
        id: 'actions',
        header: '편집',
        cell: ({ row }) => (
          <ProfilesRowActions
            surveyId={surveyId}
            responseId={row.original.id}
            idx={row.original.idx}
            view={view}
            basePath={basePath}
            canManage={canManage}
            status={row.original.status}
          />
        ),
        meta: meta('center', false),
      },
    ];
  }, [
    surveyId,
    view,
    hasContacts,
    basePath,
    rowAction,
    columnScheme,
    piiByTarget,
    answerValues,
    filterableAnswerKeys,
  ]);

  // TanStack Table useReactTable은 React Compiler 비호환 API라 국소 예외로 둔다.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: display,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const handleSortClick = (columnId: string) => {
    const newSort = columnId as SortKey;
    const newDir: SortDir = sort === newSort && dir === 'desc' ? 'asc' : 'desc';
    pushParams((p) => {
      p.set('sort', newSort);
      p.set('dir', newDir);
      p.delete('page');
    });
  };

  const handlePageChange = (newPage: number) => {
    pushParams((p) => {
      if (newPage <= 1) p.delete('page');
      else p.set('page', String(newPage));
    });
  };

  if (rows.length === 0) {
    return (
      <EmptyState
        message="검색 결과가 없습니다"
        description="필터를 초기화하거나 검색어를 바꿔 보세요"
      />
    );
  }

  return (
    <TooltipProvider delay={150}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="bg-slate-50">
                {headerGroup.headers.map((header) => {
                  const m = header.column.columnDef.meta as ColumnMeta | undefined;
                  const align = m?.align ?? 'left';
                  const sortable = m?.sortable ?? false;
                  const isActive = sortable && sort === (header.column.id as SortKey);
                  const ariaSort = isActive ? (dir === 'asc' ? 'ascending' : 'descending') : 'none';
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={ariaSort}
                      className={cn(
                        'px-3 py-2 text-xs font-medium tracking-wider whitespace-nowrap text-slate-600 uppercase',
                        ALIGN_CLASS[align],
                      )}
                    >
                      <span className="inline-flex items-center gap-1">
                        {sortable ? (
                          <button
                            type="button"
                            onClick={() => handleSortClick(header.column.id)}
                            className={cn(
                              'inline-flex items-center gap-1 rounded select-none hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400',
                              align === 'right' ? 'flex-row-reverse' : '',
                            )}
                          >
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            <SortIndicator direction={isActive ? dir : false} />
                          </button>
                        ) : (
                          flexRender(header.column.columnDef.header, header.getContext())
                        )}
                        {m?.filterSource && (
                          <HeaderFilterPopover
                            surveyId={surveyId}
                            source={m.filterSource}
                            label={String(header.column.columnDef.header ?? '')}
                            {...(m.filterSource === 'status'
                              ? {
                                  fixedOptions: STATUS_FUNNEL_OPTIONS,
                                  // 상단 상태 select 와 모순 AND 방지 — 깔때기 적용이 이긴다.
                                  // 단 status=deleted 는 삭제 뷰 선택이므로 보존.
                                  onApplyParams: (p: URLSearchParams) => {
                                    if (p.get('status') !== 'deleted') p.delete('status');
                                  },
                                }
                              : m.filterSource === LINK_TYPE_FILTER_SOURCE
                                ? { fixedOptions: LINK_TYPE_FUNNEL_OPTIONS }
                                : {})}
                          />
                        )}
                      </span>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} className="border-b border-slate-100">
                {row.getVisibleCells().map((cell) => {
                  const m = cell.column.columnDef.meta as ColumnMeta | undefined;
                  const align = m?.align ?? 'left';
                  const isFreeText = m?.nowrap === false;
                  return (
                    <td
                      key={cell.id}
                      // 자유 텍스트(attrs·pii)는 내용 폭만큼 한 줄 유지, 최대 폭 초과 시
                      // 말줄임 + title 로 전체 노출. 컬럼이 많아지면 내용 기준으로
                      // wrapper 의 overflow-x-auto 가로 스크롤이 생긴다.
                      title={isFreeText ? String(cell.getValue() ?? '') : undefined}
                      className={cn(
                        'px-3 py-2 whitespace-nowrap text-slate-700 tabular-nums',
                        isFreeText && 'max-w-60 truncate',
                        ALIGN_CLASS[align],
                      )}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>

        {totalPages > 1 && (
          <TablePagerFooter
            total={total}
            page={page}
            totalPages={totalPages}
            onPage={handlePageChange}
          />
        )}
      </div>
    </TooltipProvider>
  );
}
