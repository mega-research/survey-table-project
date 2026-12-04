'use client';

import { useState } from 'react';

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  Layers,
  Sparkles,
  SplitSquareHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';

import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { buildSafeFilename, downloadBlob } from '@/features/analytics/export-download';
import type { VarNameIssue } from '@/lib/spss/variable-name-guard';
import { useErrorDialogStore } from '@/stores/error-dialog-store';

interface Props {
  surveyId: string;
  surveyTitle: string;
}

interface SplitCandidateDTO {
  questionId: string;
  code: string;
  label: string;
  type: string;
  refCount: number;
  buckets: number;
  maxVars: number;
  recommended: boolean;
  note: string;
}

interface SplitSheetDTO {
  token: string;
  name: string;
  vars: number;
  resp: number;
}

interface SplitPlanDTO {
  basisQuestionId: string;
  basisCode: string;
  basisLabel: string;
  common: number;
  sheets: SplitSheetDTO[];
  maxVars: number;
  exceedsSoftLimit: boolean;
  exceedsExcelLimit: boolean;
}

interface PreviewSummary {
  totalVars: number;
  softLimit: number;
  excelLimit: number;
  candidates: SplitCandidateDTO[];
  /** 조사 대상이 있는 설문인지 — false 면 「조사 대상 중 미응답자 포함」 영역을 그리지 않는다 */
  hasContacts: boolean;
  /** 내려받기 옵션이 변수 수를 바꿀 수 있는가(행 반복 · 「안 쓰면 뺀다」가 있는 설문) — 아니면 옵션을 바꿔도 다시 세지 않는다 */
  varsDependOnRows: boolean;
}

interface SplitPlanResponse {
  plan: SplitPlanDTO;
  /** 「조사 대상 중 미응답자 포함」이 켜졌을 때만 온다 — 응답 행 + 미응답 조사 대상 행 */
  totalRows?: number;
  nonRespondentRows?: number;
}

interface ExportQueryOptions {
  includeNonRespondents: boolean;
  includePriorAnswers: boolean;
  basis?: string;
}

const fmtNum = (n: number) => n.toLocaleString('ko-KR');

/**
 * 내보내기 URL 쿼리 — 한 곳에서 만든다.
 * 미응답 행·이월 응답은 Raw Data 계열(raw/raw-split)과 .sps 에 붙는다 — .sps 는 Raw 를 SPSS 로 읽은 데이터의
 * 변수 사전이라 Raw 와 같은 옵션이어야 변수 집합이 같다. .sav 는 완료 전용 모수다.
 * 조사 대상 명단 열은 토글이 아니라 응답 내역 컬럼 설정을 서버가 읽어 항상 붙인다.
 */
function buildExportQuery(type: string, opts: ExportQueryOptions): string {
  const qs = new URLSearchParams({ type });
  if (opts.basis) qs.set('basis', opts.basis);
  const isRaw = type === 'raw' || type === 'raw-split' || type === 'sps';
  if (isRaw && opts.includeNonRespondents) qs.set('includeNonRespondents', '1');
  if (isRaw && opts.includePriorAnswers) qs.set('includePriorAnswers', '1');
  return qs.toString();
}

/**
 * 분할 미리보기 쿼리 — 옵션 둘(미응답자 · 이월 응답)은 워크북에 싣는 행을 바꿔 안 쓴 벌 · 열 판정과 변수 수가
 * 달라지므로(Q12) 내려받기와 같은 이름으로 싣는다. 조회 키에도 같은 둘을 넣는다.
 */
function buildPreviewQuery(opts: ExportQueryOptions): string {
  const qs = new URLSearchParams();
  if (opts.basis) qs.set('basis', opts.basis);
  if (opts.includeNonRespondents) qs.set('includeNonRespondents', '1');
  if (opts.includePriorAnswers) qs.set('includePriorAnswers', '1');
  const query = qs.toString();
  return query ? `?${query}` : '';
}

async function fetchSplitSummary(
  surveyId: string,
  opts: ExportQueryOptions,
): Promise<PreviewSummary> {
  const res = await fetch(`/api/surveys/${surveyId}/export/split-preview${buildPreviewQuery(opts)}`);
  if (!res.ok) throw new Error('미리보기 정보를 불러오지 못했습니다.');
  return res.json();
}

async function fetchSplitPlan(
  surveyId: string,
  opts: ExportQueryOptions & { basis: string },
): Promise<SplitPlanResponse> {
  const res = await fetch(`/api/surveys/${surveyId}/export/split-preview${buildPreviewQuery(opts)}`);
  if (!res.ok) throw new Error('시트 미리보기를 불러오지 못했습니다.');
  return res.json();
}

type SplitStep = 'options' | 'candidates' | 'preview' | 'downloading' | 'done';

type ExportFetchResult =
  | { kind: 'file'; blob: Blob; filename: string }
  | { kind: 'varNameIssues'; issues: VarNameIssue[] };

/** Content-Disposition 에서 파일명을 뽑는다. 없거나 매칭 실패면 fallback. */
function resolveExportFilename(contentDisposition: string | null, fallback: string): string {
  if (!contentDisposition) return fallback;
  const match = contentDisposition.match(/filename="?([^"]+)"?/);
  if (match?.[1]) return decodeURIComponent(match[1]);
  return fallback;
}

/**
 * export 라우트 호출 + 실패 판정 + 파일명 해석.
 *
 * throw 와 optional chaining 을 컴포넌트 밖으로 옮긴다 — React Compiler 는 try/catch
 * 본문의 ThrowStatement 와 value block 을 낮추지 못해 컴포넌트 전체를 skip 한다.
 * 모듈 최상위 함수는 컴파일러 판정 대상이 아니라 이벤트조차 남기지 않는다.
 */
async function fetchExportFile(
  url: string,
  fallbackFilename: string,
  failureMessage: string,
): Promise<ExportFetchResult> {
  const response = await fetch(url);
  if (!response.ok) {
    const errorData = await response.json().catch(() => null);
    const issues = errorData?.issues as VarNameIssue[] | undefined;
    if (issues && issues.length > 0) return { kind: 'varNameIssues', issues };
    throw new Error(errorData?.error || failureMessage);
  }
  const blob = await response.blob();
  return {
    kind: 'file',
    blob,
    filename: resolveExportFilename(response.headers.get('Content-Disposition'), fallbackFilename),
  };
}

/** 분할 export 전용 — 실패는 항상 throw(변수명 이슈 분기 없음, 기존 동작 그대로). */
async function fetchSplitExportFile(
  url: string,
  fallbackFilename: string,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(url);
  if (!res.ok) {
    const e = await res.json().catch(() => null);
    throw new Error(e?.error || '분할 내보내기에 실패했습니다.');
  }
  const blob = await res.blob();
  return {
    blob,
    filename: resolveExportFilename(res.headers.get('Content-Disposition'), fallbackFilename),
  };
}

export function ExportDataModal({ surveyId, surveyTitle }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  // 옵션은 누른 순간의 값을 변수로 싣는다 — 재시도가 그 뒤 렌더의 옵션(닫으면 풀린다)으로 URL 을 다시 만들지 않게.
  const exportMutation = useMutation({
    mutationFn: ({ type, options }: { type: string; options: ExportQueryOptions }) => {
      const ext = type === 'sav' ? 'sav' : type === 'sps' ? 'sps' : 'xlsx';
      return fetchExportFile(
        `/api/surveys/${surveyId}/export?${buildExportQuery(type, options)}`,
        buildSafeFilename(surveyTitle, 'Export', ext),
        '내보내기에 실패했습니다.',
      );
    },
    onSuccess: (result) => {
      if (result.kind === 'varNameIssues') {
        useErrorDialogStore.getState().show({
          title: 'SPSS 변수명 오류로 내보내기가 중단되었습니다',
          description: '빌더에서 해당 변수명을 수정한 뒤 다시 시도하세요.',
          issues: result.issues,
        });
        return;
      }
      downloadBlob(result.blob, result.filename);
      // 다운로드 후 모달 닫기 여부는 선택사항 (연속 다운로드를 위해 유지)
    },
    onError: (error) => {
      console.error('Export error:', error);
      toast.error(
        error instanceof Error ? error.message : '데이터 내보내기 중 오류가 발생했습니다.',
      );
    },
  });
  // 진행 중인 형식 — variables 는 pending 동안의 호출 인자
  const exportingType: string | null = exportMutation.isPending
    ? (exportMutation.variables?.type ?? null)
    : null;
  const [step, setStep] = useState<SplitStep>('options');
  const [basis, setBasis] = useState<string | null>(null);
  // 「조사 대상 중 미응답자 포함」 — 다이얼로그를 닫으면 초기화. 설문 설정으로 저장되지 않는다.
  const [includeNonRespondents, setIncludeNonRespondents] = useState(false);
  // 「이월 응답 포함」 — 같은 수명(닫으면 함께 풀린다). 행 수는 그대로지만 이월 값이 안 쓴 열을 살려 변수 수가 달라질 수 있다.
  const [includePriorAnswers, setIncludePriorAnswers] = useState(false);

  // 기본 요약 — 옵션 없이 한 번. 옵션 영역(hasContacts)과 「옵션이 변수 수를 바꾸는가」는 이것으로 정한다.
  const baseSummary = useQuery({
    queryKey: ['split-summary', surveyId],
    queryFn: () =>
      fetchSplitSummary(surveyId, { includeNonRespondents: false, includePriorAnswers: false }),
    enabled: isOpen,
  });
  // 옵션이 행을 바꿔 안 쓴 벌 · 열 판정이 달라지는 설문만 옵션을 실어 다시 센다(Q12) — 그동안 앞 숫자를 둔다.
  const recount =
    baseSummary.data?.varsDependOnRows === true && (includeNonRespondents || includePriorAnswers);
  const optionSummary = useQuery({
    queryKey: ['split-summary', surveyId, includeNonRespondents, includePriorAnswers],
    queryFn: () => fetchSplitSummary(surveyId, { includeNonRespondents, includePriorAnswers }),
    enabled: isOpen && recount,
    placeholderData: (previous) => previous ?? baseSummary.data,
  });
  const summary = recount ? optionSummary : baseSummary;
  const planPrior = baseSummary.data?.varsDependOnRows === true && includePriorAnswers;
  const overLimit = !!summary.data && summary.data.totalVars > summary.data.softLimit;

  const planQuery = useQuery({
    // 이월 응답은 변수 수를 바꿀 수 있는 설문에서만 싣는다 — 아니면 같은 계획을 다시 읽지 않는다(미응답자는 행 수를 바꿔 늘 싣는다).
    queryKey: ['split-plan', surveyId, basis, includeNonRespondents, planPrior],
    queryFn: () =>
      fetchSplitPlan(surveyId, { basis: basis!, includeNonRespondents, includePriorAnswers: planPrior }),
    enabled: isOpen && !!basis && (step === 'preview' || step === 'downloading' || step === 'done'),
  });

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (!open) {
      setStep('options');
      setBasis(null);
      setIncludeNonRespondents(false);
      setIncludePriorAnswers(false);
    }
  };

  const handleExport = (type: string) =>
    exportMutation.mutate({ type, options: { includeNonRespondents, includePriorAnswers } });

  const handleSplitDownload = async () => {
    if (!basis) return;
    setStep('downloading');
    try {
      const { blob, filename } = await fetchSplitExportFile(
        `/api/surveys/${surveyId}/export?${buildExportQuery('raw-split', {
          includeNonRespondents,
          includePriorAnswers,
          basis,
        })}`,
        buildSafeFilename(surveyTitle, 'Split', 'xlsx'),
      );
      downloadBlob(blob, filename);
      setStep('done');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '분할 내보내기 중 오류가 발생했습니다.');
      setStep('preview');
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      <DialogTrigger render={<Button variant="outline" size="sm" className="gap-2" />}>
        <FileSpreadsheet className="h-4 w-4" />
        엑셀 다운로드
      </DialogTrigger>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>{step === 'options' ? '데이터 내보내기' : '분할 내보내기'}</DialogTitle>
          <DialogDescription>{surveyTitle}</DialogDescription>
        </DialogHeader>

        {step === 'options' && (
          <div className="grid grid-cols-1 gap-4 py-4">
            <ExportCard
              title="Raw Data 엑셀"
              description="응답 내역 + 변수별 코드값 + 코딩북 (3시트)"
              icon={<FileSpreadsheet className="h-5 w-5 text-blue-600" />}
              isLoading={exportingType === 'raw'}
              disabled={!!exportingType}
              onClick={() => handleExport('raw')}
            />

            {baseSummary.data?.hasContacts && (
              <div className="rounded-lg border p-4">
                <div className="mb-2 text-xs font-bold text-slate-500">Raw Data 옵션</div>
                <label className="flex cursor-pointer items-start gap-3">
                  <Checkbox
                    className="mt-0.5"
                    checked={includeNonRespondents}
                    onCheckedChange={(v) => setIncludeNonRespondents(v === true)}
                    disabled={!!exportingType}
                  />
                  <span>
                    <span className="block text-sm font-semibold text-slate-900">
                      조사 대상 중 미응답자 포함
                    </span>
                    <span className="block text-xs leading-relaxed text-slate-500">
                      링크를 열지 않은 조사 대상도 행으로 넣고 온라인 응답 상태를 미응답으로
                      표시합니다. 컨택결과코드가 1(조사완료)인 대상은 이 옵션과 관계없이 들어갑니다
                    </span>
                  </span>
                </label>
                <label className="mt-3 flex cursor-pointer items-start gap-3">
                  <Checkbox
                    className="mt-0.5"
                    checked={includePriorAnswers}
                    onCheckedChange={(v) => setIncludePriorAnswers(v === true)}
                    disabled={!!exportingType}
                  />
                  <span>
                    <span className="block text-sm font-semibold text-slate-900">
                      이월 응답 포함
                    </span>
                    <span className="block text-xs leading-relaxed text-slate-500">
                      이번 회차에 답이 없는 문항을 조사 대상의 지난 회차 답으로 채웁니다. 이번 회차
                      답이 있으면 그 답이 우선합니다. 문항 설정에서 「이월값 불러오기」를 끈 문항은
                      비워 두고, 그 밖의 문항은 이번 조사표의 조건에 맞지 않아도 지난 답을 싣습니다.
                    </span>
                  </span>
                </label>
                {recount && optionSummary.isError && (
                  <p className="mt-3 text-xs text-red-600">
                    선택한 옵션으로 변수 수를 다시 세지 못했습니다.{' '}
                    <button
                      type="button"
                      className="font-semibold underline"
                      onClick={() => void optionSummary.refetch()}
                    >
                      다시 세기
                    </button>
                  </p>
                )}
              </div>
            )}

            <ExportCard
              title="SPSS .sav 파일"
              description="SPSS에서 바로 열 수 있는 네이티브 파일입니다. 변수 라벨, 값 라벨, 결측, 측정 수준이 포함됩니다."
              icon={<FileDown className="h-5 w-5 text-red-600" />}
              isLoading={exportingType === 'sav'}
              disabled={!!exportingType}
              onClick={() => handleExport('sav')}
            />

            <ExportCard
              title="SPSS 변수 사전 문법 (.sps)"
              description="엑셀 Raw Data를 SPSS로 읽은 뒤(머리글 1·2행을 지우고 3행을 변수 이름으로) 실행하면 변수 라벨·값 라벨·결측·측정 수준·복수응답 세트가 들어갑니다."
              icon={<FileDown className="h-5 w-5 text-slate-600" />}
              isLoading={exportingType === 'sps'}
              disabled={!!exportingType}
              onClick={() => handleExport('sps')}
            />

            {overLimit && summary.data && (
              <div className="rounded-xl border border-amber-200 bg-gradient-to-b from-amber-50 to-white p-4">
                <div className="flex gap-3">
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-amber-100 text-amber-600">
                    <AlertTriangle className="h-[18px] w-[18px]" />
                  </div>
                  <div className="flex-1">
                    <div className="mb-1 text-sm font-bold text-amber-800">
                      변수가 {fmtNum(summary.data.totalVars)}개 — 한 시트에 담기 부담스러운 양입니다
                    </div>
                    <p className="text-[13px] leading-relaxed text-amber-700">
                      Excel 한 시트 열 한계는 {fmtNum(summary.data.excelLimit)}개입니다. 기준
                      문항으로 시트를 나누면 각 시트의 변수 수가 크게 줄어듭니다.
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setStep('candidates')}
                  className="mt-3 flex w-full items-center justify-between gap-2 rounded-lg border border-blue-600 bg-blue-600 px-4 py-3 text-white"
                >
                  <span className="flex items-center gap-2.5">
                    <SplitSquareHorizontal className="h-[18px] w-[18px]" />
                    <span className="text-sm font-bold">분할 내보내기 설정</span>
                  </span>
                  <ChevronRight className="h-[18px] w-[18px]" />
                </button>
              </div>
            )}
          </div>
        )}

        {step === 'candidates' && (
          <div className="py-4">
            <div className="mb-1 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-600" />
              <span className="text-[13px] font-bold text-slate-800">추천 분할 기준</span>
            </div>
            <p className="mb-3.5 text-xs leading-relaxed text-slate-500">
              응답자 분기를 가르는 문항을 분석했습니다. 기준 문항의 값마다 시트가 하나씩 생성됩니다.
            </p>
            {summary.isLoading && <p className="text-sm text-slate-400">분석 중…</p>}
            {summary.isError && (
              <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-600">
                {summary.error instanceof Error
                  ? summary.error.message
                  : '미리보기 정보를 불러오지 못했습니다.'}
              </p>
            )}
            {summary.data && summary.data.candidates.length === 0 && (
              <p className="rounded-lg border bg-slate-50 p-4 text-sm text-slate-500">
                분할 기준이 될 value-match 조건 문항이 없어 분할할 수 없습니다.
              </p>
            )}
            <div className="flex flex-col gap-2.5">
              {summary.data?.candidates.map((c) => {
                const on = basis === c.questionId;
                const safe = c.maxVars <= summary.data!.softLimit;
                return (
                  <button
                    key={c.questionId}
                    onClick={() => setBasis(c.questionId)}
                    className={`flex items-center gap-3 rounded-xl border-[1.5px] p-3.5 text-left transition-colors ${on ? 'border-blue-600 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}
                  >
                    <span
                      className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border-2 ${on ? 'border-blue-600 bg-blue-600' : 'border-slate-300 bg-white'}`}
                    >
                      {on && <Check className="h-2.5 w-2.5 text-white" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="mb-0.5 flex items-center gap-1.5">
                        <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-bold text-slate-600">
                          {c.code || '—'}
                        </code>
                        <span className="text-sm font-bold text-slate-900">{c.label}</span>
                        {c.recommended && (
                          <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                            권장
                          </span>
                        )}
                      </span>
                      <span className="block text-xs leading-snug text-slate-500">{c.note}</span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="mb-1 flex items-center justify-end gap-1">
                        <Layers className="h-3 w-3 text-slate-400" />
                        <span className="text-[13px] font-bold text-slate-700">
                          {c.buckets}개 시트
                        </span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${safe ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}
                      >
                        최대 {fmtNum(c.maxVars)}변수
                        {safe ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {step === 'preview' && (
          <div className="py-4">
            {planQuery.isLoading && <p className="text-sm text-slate-400">시트 구성 계산 중…</p>}
            {planQuery.isError && (
              <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-600">
                {planQuery.error instanceof Error
                  ? planQuery.error.message
                  : '시트 미리보기를 불러오지 못했습니다.'}
              </p>
            )}
            {planQuery.data &&
              (() => {
                const { plan, totalRows, nonRespondentRows } = planQuery.data;
                const softLimit = summary.data?.softLimit ?? 10000;
                const excelLimit = summary.data?.excelLimit ?? 16384;
                return (
                  <>
                    <div className="mb-3.5 flex items-center gap-2 rounded-lg bg-blue-50 px-3.5 py-2.5">
                      <SplitSquareHorizontal className="h-4 w-4 text-blue-600" />
                      <span className="text-[13px] text-blue-800">
                        <b>
                          {plan.basisCode || '—'} {plan.basisLabel}
                        </b>{' '}
                        기준 · {plan.sheets.length}개 시트로 분할
                      </span>
                    </div>
                    <div className="overflow-hidden rounded-xl border border-slate-200">
                      <div className="grid grid-cols-[1fr_92px_110px_56px] items-center border-b border-slate-200 bg-slate-50">
                        <div className="px-3.5 py-2 text-[11px] font-bold text-slate-500">
                          시트명
                        </div>
                        <div className="px-3.5 py-2 text-right text-[11px] font-bold text-slate-500">
                          응답 수
                        </div>
                        <div className="px-3.5 py-2 text-right text-[11px] font-bold text-slate-500">
                          변수(열)
                        </div>
                        <div className="px-3.5 py-2 text-center text-[11px] font-bold text-slate-500">
                          상태
                        </div>
                      </div>
                      <div className="max-h-[196px] overflow-y-auto">
                        {plan.sheets.map((s) => {
                          const safe = s.vars <= softLimit;
                          const pct = Math.min(100, Math.round((s.vars / excelLimit) * 100));
                          return (
                            <div
                              key={s.token}
                              className="grid grid-cols-[1fr_92px_110px_56px] items-center border-b border-slate-100 last:border-0"
                            >
                              <div className="truncate px-3.5 py-2.5 text-[13px] font-semibold text-slate-900">
                                {s.name}
                              </div>
                              <div className="px-3.5 py-2.5 text-right text-[13px] text-slate-500 tabular-nums">
                                {fmtNum(s.resp)}
                              </div>
                              <div className="px-3.5 py-2.5 text-right text-[13px] tabular-nums">
                                <div
                                  className={`font-bold ${safe ? 'text-slate-900' : 'text-red-700'}`}
                                >
                                  {fmtNum(s.vars)}
                                </div>
                                <div className="mt-1 h-[3px] overflow-hidden rounded bg-slate-100">
                                  <div
                                    className={`h-full ${safe ? 'bg-green-500' : 'bg-red-500'}`}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                              <div className="px-3.5 py-2.5 text-center">
                                {safe ? (
                                  <Check className="mx-auto h-4 w-4 text-green-500" />
                                ) : (
                                  <AlertTriangle className="mx-auto h-[15px] w-[15px] text-red-500" />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                    <div className="mt-3 flex gap-3.5 text-xs text-slate-500">
                      <span>
                        공통 변수 <b className="text-slate-700">{fmtNum(plan.common)}</b>개는 별도
                        공통 시트로
                      </span>
                      {totalRows != null && (
                        <span>
                          전체 <b className="text-slate-700">{fmtNum(totalRows)}</b>행 · 미응답{' '}
                          {fmtNum(nonRespondentRows ?? 0)}행
                        </span>
                      )}
                      <span className="ml-auto">
                        최대{' '}
                        <b
                          className={plan.maxVars <= softLimit ? 'text-green-700' : 'text-red-700'}
                        >
                          {fmtNum(plan.maxVars)}
                        </b>
                        변수
                      </span>
                    </div>
                    {plan.exceedsExcelLimit && (
                      <div className="mt-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        일부 시트가 Excel 열 한계(16,384)를 초과합니다. 다른 기준을 선택하세요.
                      </div>
                    )}
                  </>
                );
              })()}
          </div>
        )}

        {(step === 'downloading' || step === 'done') && (
          <div className="px-6 py-10 text-center">
            <div
              className={`mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full ${step === 'done' ? 'bg-green-50 text-green-500' : 'bg-blue-50 text-blue-600'}`}
            >
              {step === 'done' ? (
                <Check className="h-8 w-8" />
              ) : (
                <Spinner aria-hidden className="size-7" />
              )}
            </div>
            <div className="mb-1.5 text-[17px] font-bold">
              {step === 'done' ? '다운로드가 시작되었습니다' : '워크북 생성 중…'}
            </div>
            <p className="mx-auto max-w-[360px] text-[13px] leading-relaxed text-slate-500">
              {step === 'done'
                ? '브라우저 다운로드를 확인하세요.'
                : '기준 문항으로 시트를 나눠 생성하고 있습니다.'}
            </p>
          </div>
        )}

        <DialogFooter>
          {step === 'options' && (
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              닫기
            </Button>
          )}
          {step === 'candidates' && (
            <>
              <Button variant="ghost" onClick={() => setStep('options')}>
                <ArrowLeft className="mr-1 h-4 w-4" />
                뒤로
              </Button>
              <Button onClick={() => setStep('preview')} disabled={!basis}>
                시트 미리보기
                <ChevronRight className="ml-1 h-4 w-4" />
              </Button>
            </>
          )}
          {step === 'preview' && (
            <>
              <Button variant="ghost" onClick={() => setStep('candidates')}>
                <ArrowLeft className="mr-1 h-4 w-4" />
                기준 변경
              </Button>
              <Button
                onClick={handleSplitDownload}
                disabled={!planQuery.data || !!planQuery.data?.plan.exceedsExcelLimit}
              >
                <FileDown className="mr-1 h-4 w-4" />
                분할 다운로드
              </Button>
            </>
          )}
          {step === 'done' && (
            <Button
              onClick={() => {
                setStep('options');
                setBasis(null);
              }}
            >
              완료
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ExportCardProps {
  title: string;
  description: string;
  icon: React.ReactNode;
  isLoading: boolean;
  disabled?: boolean;
  onClick: () => void;
}

function ExportCard({ title, description, icon, isLoading, disabled, onClick }: ExportCardProps) {
  return (
    <div className="flex items-center justify-between rounded-lg border p-4 transition-colors hover:bg-slate-50">
      <div className="flex items-start gap-4">
        <div className="mt-1 rounded-md border bg-white p-2 shadow-sm">{icon}</div>
        <div className="space-y-1">
          <h4 className="text-sm leading-none font-semibold">{title}</h4>
          <p className="text-muted-foreground pr-4 text-sm">{description}</p>
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={onClick} disabled={isLoading || disabled}>
        {isLoading ? <Spinner aria-label="내려받는 중" /> : '다운로드'}
      </Button>
    </div>
  );
}
