'use client';

import { useMemo, useRef, useState, useTransition } from 'react';

import { useRouter, useSearchParams } from 'next/navigation';

import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ContactsFilterBar } from '@/features/operations/contacts/contacts-filter-bar';
import {
  FallbackEnabledCheckbox,
  SMS_FALLBACK_DESCRIPTION,
} from '@/features/operations/fallback-enabled-checkbox';
import { FilterResetButton } from '@/features/operations/filters/filter-reset-button';
import { HeaderFilterPopover } from '@/features/operations/filters/header-filter-popover';
import {
  PAGER_ELLIPSIS_CLASS,
  PAGER_ITEM_CLASS,
  PAGER_ITEM_CURRENT_CLASS,
  PAGER_STATUS_CLASS,
} from '@/features/operations/pager-classes';
import { PagerJump } from '@/features/operations/pager-jump';
import {
  useCreateSmsCampaign,
  useFetchSmsCandidateIds,
  usePreflightSmsCampaign,
} from '@/features/operations/queries/use-sms-campaigns';
import { SendBar } from '@/features/operations/send-bar';
import { SmsPreviewPanel } from '@/features/operations/sms-template/sms-preview-panel';
import { buildPageItems, pageBlockNavTargets } from '@/features/operations/table-primitives';
import { type MailDisplayColumn, mailColumnValue } from '@/lib/contacts/mail-display-columns';
import { useLatestRef } from '@/hooks/use-latest-ref';
import { getErrorMessage } from '@/lib/get-error-message';
import { RESID_DEFAULT_LABEL } from '@/lib/operations/contacts-format';
import {
  type ColumnCandidate,
  HEADER_FILTER_VALUE_MAX_LENGTH,
} from '@/lib/operations/filter-shared';
import { FAKE_SMS_RESULT_GUIDE } from '@/lib/sms/fake-result';
import { SMS_LATEST_STATUS_SOURCE } from '@/lib/sms/latest-status-filter';
import {
  SMS_SIMULATED_CONFIRM_NOTICE,
  SMS_TEST_REAL_SEND_NOTICE,
} from '@/lib/sms/send-availability';
import type { ContactResultCode } from '@/shared/contracts/contacts';
import type { ContactAssignmentOption } from '@/shared/contracts/contacts-io';
import type {
  SmsCampaignFilterSnapshot,
  SmsDeliveryChannel,
  SmsLatestStatus,
} from '@/shared/contracts/sms';
import type { SmsCandidateRow, SmsPreviewSample, SmsTemplateRow } from '@/shared/contracts/sms-io';

import {
  SmsPreflightSummary,
  type SmsPreflightState,
  canSendAfterPreflight,
} from './sms-preflight-summary';
import { SmsResponseCell } from './sms-response-cell';
import {
  SMS_LATEST_STATUS_FILTER_OPTIONS,
  SMS_LATEST_STATUS_META,
  smsDeliveryChannelShort,
} from './sms-status';
import { internalOperationsPaths } from '@/utils/operations-paths';

/**
 * 지금 이 화면에서 보내면 어떻게 되는가 — 화면을 열 때의 발송 가능 판정. 막힘은 기다려도 풀리지 않는
 * 이유(연결 전 · 개인정보 보관기한)뿐이다. 야간 · 한도 · 잔액은 발송 확인 창의 사전 점검이 알린다.
 */
export type SmsWizardSendMode =
  | { kind: 'real' }
  | { kind: 'simulated' }
  | {
      kind: 'blocked';
      message: string;
      /** 테스트 모드에서는 가짜 발송으로 눌러 볼 수 있는 막힘인가(연결 전 운영의 실 파티션) */
      canTryInTestMode?: boolean;
    };

interface Props {
  surveyId: string;
  templates: SmsTemplateRow[];
  initialTemplateId: string;
  candidates: {
    rows: SmsCandidateRow[];
    total: number;
    page: number;
    pageSize: number;
    /** 필터에는 걸리지만 컨택 결과(수신거부 · 부정적 결과)로 목록에서 빠진 인원 */
    excludedByContactResult: number;
  };
  currentFilter: SmsCampaignFilterSnapshot;
  initialClauses: { op: 'AND' | 'OR' | null; source: string; value: string }[];
  columnCandidates: ColumnCandidate[];
  resultCodeOptions: ContactResultCode[];
  assignmentOptions: ContactAssignmentOption[];
  /** 주소에 실렸지만 지금 해석되지 않아 빠진 조건 수 — 0 보다 크면 명단이 원래 조건보다 넓다 */
  unresolvedClauseCount: number;
  /**
   * 대상 표에 보일 열 — 컬럼 설정의 「발송 표 표시」를 켠 명단 열 · 개인정보 열(가린 값) · 컨택원.
   * 메일 위저드와 같은 해석(`resolveMailDisplayColumns`)이고, 외부 주체 화면이면 컨택원이 빠져 온다.
   */
  displayColumns: MailDisplayColumn[];
  showResid: boolean;
  sendMode: SmsWizardSendMode;
  /** 미리보기 샘플 대상 — 조사 대상이 없으면 null */
  previewSample: SmsPreviewSample | null;
  linkPlaceholder: string;
}

const fmt = (n: number) => n.toLocaleString('ko-KR');

/**
 * 대상 표의 「최근 문자」 칸 — 최근 문자 상태 배지(글자가 늘 있다 — 색만으로 뜻을 가르지 않는다), 받음이면 받은
 * 방식. 보낸 적 없으면 대시(조사 대상 목록 · 메일 표의 빈 칸과 같은 그림). 상태가 없는 행(옛 응답 모양)도 대시.
 */
function LatestSmsCell({
  status,
  channel,
}: {
  status: SmsLatestStatus | undefined;
  channel: SmsDeliveryChannel | null;
}) {
  if (!status || status === 'none') return <span className="text-slate-400">—</span>;
  const meta = SMS_LATEST_STATUS_META[status];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`rounded-full px-2 py-0.5 font-medium ${meta.tone}`}>{meta.label}</span>
      {status === 'delivered' && channel ? (
        <span className="text-slate-500">{smsDeliveryChannelShort(channel)}</span>
      ) : null}
    </span>
  );
}

/** 빈 필드를 걷은 조건 — 회차 스냅샷과 「전체 선택」이 같은 모양을 보낸다. */
function compactFilter(current: SmsCampaignFilterSnapshot): SmsCampaignFilterSnapshot {
  const out: SmsCampaignFilterSnapshot = {};
  if (current.clauses && current.clauses.length > 0) out.clauses = current.clauses;
  if (current.headerClauses && current.headerClauses.length > 0) {
    out.headerClauses = current.headerClauses;
  }
  if (current.unrespondedOnly) out.unrespondedOnly = true;
  return out;
}

export function SmsCampaignWizard({
  surveyId,
  templates,
  initialTemplateId,
  candidates,
  currentFilter,
  initialClauses,
  columnCandidates,
  resultCodeOptions,
  assignmentOptions,
  unresolvedClauseCount,
  displayColumns,
  showResid,
  sendMode,
  previewSample,
  linkPlaceholder,
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const fetchCandidateIds = useFetchSmsCandidateIds();
  const createCampaign = useCreateSmsCampaign();
  const preflightCampaign = usePreflightSmsCampaign();

  const [templateId, setTemplateId] = useState(initialTemplateId);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 만들기 요청의 식별자 — 확인 창을 열 때 정한다. 창이 열려 있는 동안 몇 번을 눌러도, 응답이 끊겨
  // 다시 눌러도 같은 값이 가서 회차는 하나만 생긴다.
  const requestIdRef = useRef<string | null>(null);
  // 사전 점검 — 확인 창을 열 때마다 새로 받는다. 늦게 온 앞 응답은 번호가 달라 버린다.
  const [preflight, setPreflight] = useState<SmsPreflightState | null>(null);
  const preflightSeqRef = useRef(0);
  // 다음 순위로 보내기 — 기본 켜짐. 메일처럼 확인 창 안에서 고르고, 창을 닫았다 열어도 고른 값이 그대로다.
  const [fallbackEnabled, setFallbackEnabled] = useState(true);

  // 지금 화면의 조건 — 「필터 결과 전체 선택」의 응답이 늦게 왔을 때 요청한 조건과 같은지 본다.
  const filterKeyRef = useLatestRef(JSON.stringify(compactFilter(currentFilter)));

  const template = templates.find((t) => t.id === templateId) ?? templates[0] ?? null;
  const unrespondedOnly = currentFilter.unrespondedOnly === true;
  const totalPages = Math.max(1, Math.ceil(candidates.total / candidates.pageSize));
  const nav = pageBlockNavTargets(candidates.page, totalPages);
  const selectedCount = selectedIds.size;
  const visibleIds = useMemo(() => candidates.rows.map((r) => r.id), [candidates.rows]);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
  const blocked = sendMode.kind === 'blocked';
  // 테스트 회차가 실제로 나가는가 — 솔라피에는 무료 테스트가 없어 요금이 든다.
  const testRealSend =
    preflight?.status === 'done' && preflight.result.isTest && preflight.result.send.kind === 'real';
  const columnCount = 5 + (showResid ? 1 : 0) + displayColumns.length;

  function pushParams(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(searchParams?.toString() ?? '');
    mutate(next);
    router.push(`?${next.toString()}`);
  }

  function changeTemplate(id: string) {
    setTemplateId(id);
    pushParams((next) => next.set('templateId', id));
  }

  function toggleUnresponded(checked: boolean) {
    pushParams((next) => {
      if (checked) next.set('unresponded', '1');
      else next.delete('unresponded');
      next.delete('page');
    });
  }

  function changePage(page: number) {
    pushParams((next) => next.set('page', String(page)));
  }

  function toggleRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function togglePage() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleIds) {
        if (allVisibleSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  function selectAllInFilter() {
    const filter = compactFilter(currentFilter);
    const requestedKey = JSON.stringify(filter);
    startTransition(async () => {
      try {
        const result = await fetchCandidateIds.mutateAsync({ surveyId, filter });
        // 기다리는 사이 조건이 바뀌었으면 버린다 — 앞 조건의 대상이 지금 화면의 선택을 덮으면
        // 담당자가 보고 있는 조건과 다른 사람들에게 문자가 나간다.
        if (filterKeyRef.current !== requestedKey) return;
        setSelectedIds(new Set(result.ids));
      } catch (err) {
        toast.error(getErrorMessage(err, '전체 선택에 실패했습니다.'));
      }
    });
  }

  /** 지금 고른 대상 · 템플릿으로 사전 점검 — 회차 만들기와 같은 판정으로 센 숫자를 받는다. */
  function runPreflight() {
    if (!template) return;
    const seq = ++preflightSeqRef.current;
    setPreflight({ status: 'loading' });
    preflightCampaign
      .mutateAsync({
        surveyId,
        smsTemplateId: template.id,
        contactTargetIds: Array.from(selectedIds),
      })
      .then((result) => {
        if (preflightSeqRef.current === seq) setPreflight({ status: 'done', result });
      })
      .catch((err: unknown) => {
        if (preflightSeqRef.current !== seq) return;
        setPreflight({
          status: 'error',
          message: getErrorMessage(err, '보낼 수 있는 대상을 확인하지 못했습니다.'),
        });
      });
  }

  function openConfirm() {
    if (selectedCount === 0) {
      toast.error('수신자를 선택하세요.');
      return;
    }
    requestIdRef.current = crypto.randomUUID();
    setConfirmOpen(true);
    runPreflight();
  }

  function changeConfirmOpen(open: boolean) {
    if (isPending) return;
    setConfirmOpen(open);
    // 닫으면 진행 중인 점검의 응답을 버린다 — 다음에 열 때 지난 숫자가 잠깐 보이지 않게.
    if (!open) {
      preflightSeqRef.current += 1;
      setPreflight(null);
    }
  }

  function submitSend() {
    const requestId = requestIdRef.current;
    if (!template || !requestId) return;
    startTransition(async () => {
      try {
        const result = await createCampaign.mutateAsync({
          surveyId,
          smsTemplateId: template.id,
          contactTargetIds: Array.from(selectedIds),
          filterSnapshot: compactFilter(currentFilter),
          fallbackEnabled,
          requestId,
        });
        if (result.excludedCount > 0) {
          toast.message(
            `보낼 수 없는 ${fmt(result.excludedCount)}명은 빠졌습니다. ${fmt(result.recipientCount)}명에게 보냅니다.`,
          );
        }
        router.push(internalOperationsPaths(surveyId).smsCampaign(result.campaignId));
      } catch (err) {
        // 창과 요청 식별자를 그대로 둔다 — 다시 누르면 같은 요청으로 이어진다.
        toast.error(getErrorMessage(err, '문자 회차를 만들지 못했습니다.'));
      }
    });
  }

  return (
    <div className="space-y-6">
      {blocked ? (
        <p
          role="alert"
          className="rounded-md border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          {sendMode.message} — 이 화면에서는 보낼 수 없습니다.
          {sendMode.canTryInTestMode
            ? ' 테스트 모드에서는 가짜 발송으로 흐름을 눌러 볼 수 있습니다.'
            : null}
        </p>
      ) : null}

      {/* ── 1. 회차 정보 — 메일 「캠페인 정보」와 같은 칸 ── */}
      <Card className="space-y-4 p-6">
        <h2 className="text-base font-semibold text-slate-900">회차 정보</h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="sms-template">문자 템플릿</Label>
            <Select
              items={templates.map((t) => ({ value: t.id, label: t.name }))}
              value={templateId || null}
              onValueChange={(id) => {
                if (id) changeTemplate(id);
              }}
            >
              <SelectTrigger id="sms-template" className="w-full">
                <SelectValue placeholder="템플릿 선택" />
              </SelectTrigger>
              <SelectContent>
                {templates.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            {/* 문자 제목은 템플릿이 정한다 — 이 화면에서는 읽기만 한다 */}
            <p className="text-sm leading-none font-medium text-slate-900">문자 제목</p>
            <p className="flex h-9 items-center truncate rounded-md border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700">
              {template?.title || <span className="text-slate-400">(제목 없음)</span>}
            </p>
          </div>
        </div>
        <p className="text-xs text-slate-500">
          개인 링크 줄과 수신거부 문구는 대상마다 자동으로 붙습니다. 대상에게 나갈 모습은 「발송
          시작」을 누르면 뜨는 확인 창에서 봅니다.
        </p>
      </Card>

      {/* ── 2. 필터 ── */}
      <Card className="space-y-4 p-6">
        <h2 className="text-base font-semibold text-slate-900">수신자 필터</h2>
        <ContactsFilterBar
          surveyId={surveyId}
          initialClauses={initialClauses}
          columnCandidates={columnCandidates}
          resultCodeOptions={resultCodeOptions}
          assignmentOptions={assignmentOptions}
          ariaLabel="수신자 필터"
          resetExtraParams={['unresponded']}
        />
        {unresolvedClauseCount > 0 ? (
          <p
            role="alert"
            className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800"
          >
            적용할 수 없는 조건 {unresolvedClauseCount}개가 빠져 아래 명단이 원래 조건보다 넓습니다
            (지워진 컨택원·열 등). 조건을 다시 걸어 주세요.
          </p>
        ) : null}
        <div className="flex items-center gap-2">
          <Checkbox
            id="sms-unresponded"
            checked={unrespondedOnly}
            onCheckedChange={(v) => toggleUnresponded(v === true)}
          />
          <Label htmlFor="sms-unresponded" className="cursor-pointer">
            미응답자만
          </Label>
        </div>
        {candidates.excludedByContactResult > 0 ? (
          <p className="text-xs text-slate-500">
            컨택 결과가 수신거부이거나 부정적 컨택 결과인{' '}
            {fmt(candidates.excludedByContactResult)}명은 아래 목록에서 이미 제외되었습니다.
          </p>
        ) : null}
      </Card>

      {/* ── 3. 미리보기 + 선택 ── */}
      <Card className="space-y-3 p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">미리보기 · 선택</h2>
            <p className="mt-1 text-sm text-slate-500">
              필터 결과 {fmt(candidates.total)}명 — 선택{' '}
              <span className="font-semibold text-blue-600">{fmt(selectedCount)}명</span>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <FilterResetButton
              size="sm"
              label="필터 초기화"
              clearParams={['col', 'q', 'op', 'hcol', 'hm', 'hv', 'unresponded', 'page']}
              activeParams={['col', 'q', 'op', 'hcol', 'hm', 'hv', 'unresponded']}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={selectAllInFilter}
              disabled={isPending || candidates.total === 0}
            >
              필터 결과 전체 선택 ({fmt(candidates.total)}명)
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelectedIds(new Set())}
              disabled={isPending || selectedCount === 0}
            >
              선택 해제
            </Button>
          </div>
        </div>

        {/* 표시 열이 늘면 가로로 넘친다 — 키보드로도 스크롤할 수 있게 초점을 받는 이름 붙은 영역으로 둔다. */}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="대상 목록 표">
          <table className="w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50/50 text-left text-xs font-medium tracking-wide text-gray-500 uppercase">
                <th scope="col" className="w-10 px-3 py-2">
                  <Checkbox
                    checked={allVisibleSelected}
                    onCheckedChange={togglePage}
                    aria-label="현재 페이지 전체 선택"
                  />
                </th>
                {showResid ? (
                  <th scope="col" className="px-3 py-2">
                    {RESID_DEFAULT_LABEL}
                  </th>
                ) : null}
                {displayColumns.map((c) => (
                  <th key={c.key} scope="col" className="px-3 py-2">
                    {c.kind === 'owner' ? (
                      // 컨택원은 메일 위저드처럼 머리글 깔때기로 거른다(시안 S1).
                      <span className="inline-flex items-center gap-1">
                        {c.label}
                        <HeaderFilterPopover
                          surveyId={surveyId}
                          source={c.source}
                          label={c.label}
                          maxValueLength={HEADER_FILTER_VALUE_MAX_LENGTH}
                          assignmentOptions={assignmentOptions}
                        />
                      </span>
                    ) : (
                      c.label
                    )}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2">
                  받는 번호
                </th>
                <th scope="col" className="px-3 py-2">
                  응답 상태
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="inline-flex items-center gap-1">
                    최근 문자
                    <HeaderFilterPopover
                      surveyId={surveyId}
                      source={SMS_LATEST_STATUS_SOURCE}
                      label="최근 문자"
                      // 조건은 회차 스냅샷 · 전체 선택으로 다시 나간다 — 스냅샷이 받는 길이까지만.
                      maxValueLength={HEADER_FILTER_VALUE_MAX_LENGTH}
                      fixedOptions={SMS_LATEST_STATUS_FILTER_OPTIONS}
                    />
                  </span>
                </th>
                <th scope="col" className="px-3 py-2">
                  최근 결과코드
                </th>
              </tr>
            </thead>
            <tbody>
              {candidates.rows.length === 0 ? (
                <tr>
                  <td colSpan={columnCount} className="px-3 py-10 text-center text-sm text-slate-500">
                    필터에 해당하는 조사 대상이 없습니다.
                  </td>
                </tr>
              ) : (
                candidates.rows.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b border-gray-100 text-sm last:border-b-0 hover:bg-gray-50/50"
                  >
                    <td className="px-3 py-2">
                      <Checkbox
                        checked={selectedIds.has(r.id)}
                        onCheckedChange={() => toggleRow(r.id)}
                        aria-label={`${RESID_DEFAULT_LABEL} ${r.resid} 선택`}
                      />
                    </td>
                    {showResid ? (
                      <td className="px-3 py-2 font-mono text-xs text-slate-600">#{r.resid}</td>
                    ) : null}
                    {displayColumns.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-slate-600">
                        {mailColumnValue(c, r.attrs, r.piiMasks ?? {}, r.assignmentName) || '—'}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-slate-900 tabular-nums">
                      {r.phoneMasked || <span className="text-slate-400">번호 없음</span>}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <SmsResponseCell status={r.responseStatus} progressPct={r.progressPct} />
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <LatestSmsCell status={r.latestSmsStatus} channel={r.latestSmsChannel ?? null} />
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">{r.latestResultCode ?? '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 ? (
          <div className="flex items-center justify-end gap-1 text-sm">
            <span className={PAGER_STATUS_CLASS}>
              {candidates.page} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => nav.prev !== null && changePage(nav.prev)}
              disabled={nav.prev === null}
              className={PAGER_ITEM_CLASS}
            >
              이전
            </button>
            {buildPageItems(candidates.page, totalPages).map((item, i) =>
              item === 'ellipsis' ? (
                <span key={`ellipsis-${i}`} className={PAGER_ELLIPSIS_CLASS}>
                  …
                </span>
              ) : item === candidates.page ? (
                <span key={item} aria-current="page" className={PAGER_ITEM_CURRENT_CLASS}>
                  {item}
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  onClick={() => changePage(item)}
                  className={PAGER_ITEM_CLASS}
                >
                  {item}
                </button>
              ),
            )}
            <button
              type="button"
              onClick={() => nav.next !== null && changePage(nav.next)}
              disabled={nav.next === null}
              className={PAGER_ITEM_CLASS}
            >
              다음
            </button>
            <PagerJump totalPages={totalPages} onJump={changePage} />
          </div>
        ) : null}
      </Card>

      {/* ── 4. 발송 — 메일 단체 발송과 같은 바닥 줄 ── */}
      <SendBar
        count={selectedCount}
        onSend={openConfirm}
        disabled={isPending || blocked || selectedCount === 0 || !template}
      />

      <Dialog open={confirmOpen} onOpenChange={changeConfirmOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>발송 확인</DialogTitle>
            <DialogDescription>
              선택한 {fmt(selectedCount)}명에게 「{template?.name ?? ''}」 문자를 보냅니다.
            </DialogDescription>
          </DialogHeader>

          {preflight ? <SmsPreflightSummary state={preflight} onRetry={runPreflight} /> : null}

          {template ? (
            <SmsPreviewPanel
              title={template.title}
              body={template.body}
              buttonLabel={template.buttonLabel}
              sample={previewSample}
              linkPlaceholder={linkPlaceholder}
            />
          ) : null}

          <div className="space-y-2 text-sm text-slate-700">
            {sendMode.kind === 'simulated' ? (
              <div
                role="status"
                className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900"
              >
                <p className="font-medium">{SMS_SIMULATED_CONFIRM_NOTICE}</p>
                <p className="mt-1 text-xs text-amber-800">{FAKE_SMS_RESULT_GUIDE}</p>
              </div>
            ) : null}
            {testRealSend ? (
              <p
                role="status"
                className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 font-medium text-amber-900"
              >
                테스트 회차 — {SMS_TEST_REAL_SEND_NOTICE}
              </p>
            ) : null}
          </div>

          <div className="border-t border-slate-200 pt-3">
            <FallbackEnabledCheckbox
              checked={fallbackEnabled}
              onCheckedChange={setFallbackEnabled}
              description={SMS_FALLBACK_DESCRIPTION}
              disabled={isPending}
            />
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => changeConfirmOpen(false)} disabled={isPending}>
              취소
            </Button>
            <Button
              onClick={submitSend}
              disabled={isPending || blocked || !canSendAfterPreflight(preflight)}
            >
              {isPending ? '발송 중…' : '발송 시작'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
