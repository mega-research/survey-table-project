'use client';

import { type ChangeEvent, type FormEvent, useRef, useState } from 'react';

import { Loader2, Search, Upload } from 'lucide-react';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { LocalDateTime } from '@/components/ui/local-date-time';
import {
  PAGER_ITEM_CLASS,
  PAGER_STATUS_CLASS,
} from '@/features/operations/pager-classes';
import {
  useImportSmsOptout,
  useRemoveSmsOptout,
  useSmsOptoutList,
} from '@/features/operations/queries/use-sms-optout';
import { getErrorMessage } from '@/lib/get-error-message';
import {
  type OptoutImportResult,
  SMS_OPTOUT_CHANNEL_NOTICE,
  SMS_OPTOUT_IMPORT_ACCEPT,
  SMS_OPTOUT_REMOVE_NOTICE,
  SMS_OPTOUT_SOURCE_LABEL,
  formatOptoutImportResult,
  optoutImportFileProblem,
} from '@/lib/sms/optout-number';
import type { SmsOptoutRow } from '@/shared/contracts/sms-io';

const count = (n: number) => n.toLocaleString('ko-KR');

/**
 * 관리자 「문자 수신거부」 화면 — 전사 공통 수신거부 번호 목록을 보고 · 번호로 찾고 · 엑셀로
 * 들여오고 · 지운다(해제).
 *
 * 번호는 가린 표시로만 보인다. 찾는 번호는 이 컴포넌트의 상태에만 두고 주소 · 저장소에 싣지 않는다 —
 * 주소에 실으면 접속 기록 · 브라우저 기록에 번호가 평문으로 남는다. 서버가 그 입력을 해시로 바꿔
 * 대조하므로 번호 전체를 넣어야 찾는다.
 */
export function SmsOptoutManager() {
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [imported, setImported] = useState<{ fileName: string; result: OptoutImportResult } | null>(
    null,
  );
  // 확인 창이 닫히는 동안에도 글자가 남게 대상과 열림을 따로 둔다.
  const [removeTarget, setRemoveTarget] = useState<SmsOptoutRow | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const listQuery = useSmsOptoutList(page, search);
  const importMutation = useImportSmsOptout();
  const removeMutation = useRemoveSmsOptout();

  const list = listQuery.data;
  const rows = list?.rows ?? [];
  const total = list?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / (list?.pageSize ?? 50)));
  // 앞 조건의 결과를 잠깐 보이는 중인가(쪽 · 찾는 값을 막 바꿨다)
  const stale = listQuery.isPlaceholderData;

  const onSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  };

  const onSearchReset = () => {
    setSearchInput('');
    setSearch('');
    setPage(1);
  };

  const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // 같은 파일을 다시 고를 수 있게 바로 비운다.
    event.target.value = '';
    if (!file || importMutation.isPending) return;
    const problem = optoutImportFileProblem(file.name, file.size);
    if (problem) {
      toast.error(problem);
      return;
    }
    setImported(null);
    importMutation.mutate(file, {
      onSuccess: (result) => {
        setImported({ fileName: file.name, result });
        setPage(1);
      },
      onError: (err) => toast.error(getErrorMessage(err, '들여오지 못했습니다')),
    });
  };

  const onRemoveConfirm = () => {
    if (!removeTarget || removeMutation.isPending) return;
    const wasLastOnPage = rows.length === 1 && page > 1;
    removeMutation.mutate(removeTarget.id, {
      onSuccess: ({ removed }) => {
        setRemoveOpen(false);
        if (wasLastOnPage) setPage(page - 1);
        if (removed) {
          toast.success('목록에서 지웠습니다. 이 번호는 다음 발송부터 다시 문자 대상입니다.');
        } else {
          toast.error('이미 목록에서 지워진 번호입니다.');
        }
      },
      onError: (err) => toast.error(getErrorMessage(err, '지우지 못했습니다')),
    });
  };

  const summary = listQuery.isPending || stale
    ? '읽는 중…'
    : search
      ? `찾은 번호 ${count(total)}건`
      : `전체 ${count(total)}건`;

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <header className="space-y-3 border-b border-gray-100 bg-gray-50/60 px-5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-3">
              <h2 className="text-base font-semibold text-gray-900">문자 수신거부 번호</h2>
              <span className="text-sm text-gray-500 tabular-nums">{summary}</span>
            </div>
          </div>
          <p className="max-w-4xl text-xs leading-relaxed text-gray-600">
            {SMS_OPTOUT_CHANNEL_NOTICE}
          </p>
        </header>

        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-gray-100 px-5 py-3">
          <form onSubmit={onSearchSubmit} className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="sms-optout-search" className="mb-1 block text-xs font-medium text-gray-600">
                번호로 찾기
              </label>
              <Input
                id="sms-optout-search"
                type="search"
                inputMode="tel"
                autoComplete="off"
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="010-1234-5678"
                className="h-9 w-56 px-3 py-1.5 text-sm"
              />
            </div>
            <Button type="submit" variant="outline" size="sm" className="h-9">
              <Search className="mr-1 h-3.5 w-3.5" aria-hidden />
              찾기
            </Button>
            {search ? (
              <Button type="button" variant="ghost" size="sm" className="h-9" onClick={onSearchReset}>
                전체 보기
              </Button>
            ) : null}
            <p className="basis-full text-xs text-gray-500">
              번호 전체를 넣어야 찾습니다 — 번호는 저장된 해시와 대조하고 화면에는 가린 번호만 보입니다.
            </p>
          </form>

          <div className="flex flex-col items-end gap-1">
            <input
              ref={fileRef}
              type="file"
              accept={SMS_OPTOUT_IMPORT_ACCEPT}
              aria-label="수신거부 엑셀 파일"
              className="sr-only"
              onChange={onFileChange}
              tabIndex={-1}
            />
            <Button
              type="button"
              size="sm"
              className="h-9"
              disabled={importMutation.isPending}
              onClick={() => fileRef.current?.click()}
            >
              {importMutation.isPending ? (
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Upload className="mr-1 h-3.5 w-3.5" aria-hidden />
              )}
              {importMutation.isPending ? '들여오는 중…' : '엑셀 들여오기'}
            </Button>
            <p className="text-xs text-gray-500">
              .xlsx · .csv · .txt — 번호가 든 열을 알아서 찾습니다. 여러 번 올려도 겹치지 않습니다.
            </p>
          </div>
        </div>

        {imported ? (
          <div
            role="status"
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-emerald-100 bg-emerald-50 px-5 py-2.5 text-sm text-emerald-900"
          >
            <span className="font-medium">들여오기 결과</span>
            <span className="tabular-nums">{formatOptoutImportResult(imported.result)}</span>
            <span className="text-xs text-emerald-800">{imported.fileName}</span>
          </div>
        ) : null}

        {list?.searchProblem ? (
          <p role="alert" className="border-b border-amber-100 bg-amber-50 px-5 py-2.5 text-sm text-amber-900">
            {list.searchProblem}
          </p>
        ) : null}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-white text-left text-xs font-medium tracking-wide text-gray-500">
                <th className="px-5 py-2.5">번호</th>
                <th className="px-3 py-2.5">출처</th>
                <th className="px-3 py-2.5">등록일</th>
                <th className="px-5 py-2.5 text-right">동작</th>
              </tr>
            </thead>
            <tbody className={stale ? 'opacity-60' : undefined}>
              {listQuery.isPending ? (
                <NoticeRow>
                  <Loader2 className="mx-auto h-5 w-5 animate-spin text-gray-300" aria-label="읽는 중" />
                </NoticeRow>
              ) : listQuery.isError ? (
                <NoticeRow>
                  <span>목록을 불러오지 못했습니다.</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="ml-3"
                    onClick={() => void listQuery.refetch()}
                  >
                    다시 읽기
                  </Button>
                </NoticeRow>
              ) : rows.length === 0 ? (
                <NoticeRow>
                  {list?.searchProblem
                    ? '찾을 번호를 다시 넣어 주세요.'
                    : search
                      ? '목록에 없는 번호입니다.'
                      : '수신거부 번호가 없습니다. 문자박사에서 내려받은 수신거부 엑셀을 들여오세요.'}
                </NoticeRow>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-gray-50 last:border-b-0 hover:bg-gray-50/40"
                  >
                    <td className="px-5 py-2.5 text-gray-900 tabular-nums">{row.phoneMask}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-gray-600">
                      {SMS_OPTOUT_SOURCE_LABEL[row.source]}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-gray-600 tabular-nums">
                      <LocalDateTime value={row.registeredAt} />
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`${row.phoneMask} 목록에서 지우기`}
                        onClick={() => {
                          setRemoveTarget(row);
                          setRemoveOpen(true);
                        }}
                      >
                        지우기
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {totalPages > 1 ? (
        <nav aria-label="수신거부 번호 페이지" className="flex items-center justify-end gap-1 text-sm">
          <span className={PAGER_STATUS_CLASS}>
            {page} / {totalPages}
          </span>
          <button
            type="button"
            className={PAGER_ITEM_CLASS}
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            이전
          </button>
          <button
            type="button"
            className={PAGER_ITEM_CLASS}
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            다음
          </button>
        </nav>
      ) : null}

      <AlertDialog
        open={removeOpen}
        onOpenChange={(open) => {
          if (!removeMutation.isPending) setRemoveOpen(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>수신거부 번호를 목록에서 지우시겠습니까?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-gray-600">
                <p>
                  <span className="font-medium text-gray-900 tabular-nums">
                    {removeTarget?.phoneMask}
                  </span>{' '}
                  을(를) 지웁니다. 이 번호는 다음 발송부터 다시 문자 대상이 됩니다.
                </p>
                <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">
                  {SMS_OPTOUT_REMOVE_NOTICE}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removeMutation.isPending}>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                onRemoveConfirm();
              }}
              disabled={removeMutation.isPending}
              className="bg-red-500 text-white hover:bg-red-600"
            >
              {removeMutation.isPending ? '지우는 중…' : '목록에서 지우기'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** 표 공통 안내 행(읽는 중 · 오류 · 빈 목록) */
function NoticeRow({ children }: { children: React.ReactNode }) {
  return (
    <tr>
      <td colSpan={4} className="px-3 py-10 text-center text-sm text-gray-500">
        {children}
      </td>
    </tr>
  );
}
