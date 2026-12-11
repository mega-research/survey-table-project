'use client';

import { useEffect, useRef, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { AlertTriangle, Send } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  FallbackEnabledCheckbox,
  SMS_FALLBACK_DESCRIPTION,
} from '@/features/operations/fallback-enabled-checkbox';
import { SmsPreviewPanel } from '@/features/operations/sms-template/sms-preview-panel';
import { getErrorMessage } from '@/lib/get-error-message';
import { FAKE_SMS_RESULT_GUIDE } from '@/lib/sms/fake-result';
import { SMS_SIMULATED_CONFIRM_NOTICE } from '@/lib/sms/send-availability';
import {
  SINGLE_SMS_CONTACT_RESULT_WARNING,
  SINGLE_SMS_NUMBER_STATE_LABEL,
} from '@/lib/sms/single-send';
import type { SingleSmsOptionsResult } from '@/shared/contracts/sms-io';
import { client } from '@/shared/lib/rpc';

import { SMS_NO_SENDER_HINT, SMS_NO_SENDER_REASON, SmsSenderLine } from '../sms-sender-line';

export interface SmsTemplateOption {
  id: string;
  name: string;
  title: string;
  body: string;
  buttonLabel: string;
}

interface Props {
  surveyId: string;
  contactTargetId: string;
  templates: SmsTemplateOption[];
  /** null 이면 발송 가능. 문자열이면 버튼 대신 사유만 표시. */
  disabledReason: string | null;
}

type FetchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; options: SingleSmsOptionsResult }
  | { status: 'error'; error: string };

/**
 * 조사 대상 상세에서 한 명에게 문자 한 통을 보내는 창 — 메일 단건 발송 창과 같은 뼈대다.
 *
 * 번호는 **열 이름 + 가린 번호**로만 보인다(평문 없음). 창을 열 때 서버가 번호 판정으로 고른 열이 미리
 * 골라져 있고 담당자가 다른 휴대폰 열로 바꿀 수 있다 — 이 설문에서 「없는 번호」인 열도 고를 수 있고,
 * 문자 수신거부 번호는 고를 수 없다. 고른 열 키만 서버로 간다.
 */
export function SendSingleSmsDialog({ surveyId, contactTargetId, templates, disabledReason }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [templateId, setTemplateId] = useState('');
  const [columnKey, setColumnKey] = useState<string | null>(null);
  const [fetchState, setFetchState] = useState<FetchState>({ status: 'idle' });
  const [sendError, setSendError] = useState<string | null>(null);
  // 다음 순위로 보내기 — 기본 켜짐. 창을 닫으면 다시 켜짐으로 돌아간다.
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [isPending, startTransition] = useTransition();
  // 발송 요청의 식별자 — 창을 열 때 정한다. 창이 열려 있는 동안 몇 번을 눌러도, 응답이 끊겨 다시 눌러도
  // 같은 값이 가서 회차는 하나만 생긴다.
  const requestIdRef = useRef<string | null>(null);

  // 창을 열 때마다 새로 읽는다 — 닫혀 있는 동안 명단 번호 · 수신거부 번호 · 운영 모드가 바뀔 수 있다.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setFetchState({ status: 'loading' });
    });
    client.sms.single
      .options({ surveyId, contactTargetId })
      .then((options) => {
        if (cancelled) return;
        setFetchState({ status: 'ready', options });
        setColumnKey(options.defaultColumnKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFetchState({
          status: 'error',
          error: getErrorMessage(err, '번호 정보를 불러오지 못했습니다.'),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [open, surveyId, contactTargetId]);

  /** 창을 닫고 다음에 다시 열 때 이전 선택 · 오류가 남지 않게 되돌린다. */
  function closeDialog() {
    setOpen(false);
    requestIdRef.current = null;
    setTemplateId('');
    setColumnKey(null);
    setSendError(null);
    setFallbackEnabled(true);
    setFetchState({ status: 'idle' });
  }

  function onOpenChange(next: boolean) {
    if (next) {
      setOpen(true);
      requestIdRef.current = crypto.randomUUID();
      return;
    }
    // 발송 요청이 가는 동안에는 닫지 않는다(단체 마법사의 확인 창과 같다) — 닫았다 다시 연 창을
    // 앞 요청의 늦은 응답이 닫거나, 앞 요청의 오류가 새 창에 뜨지 않게.
    if (isPending) return;
    closeDialog();
  }

  const options = fetchState.status === 'ready' ? fetchState.options : null;
  const selectedTemplate = templates.find((t) => t.id === templateId) ?? null;
  const selectedNumber = options?.numbers.find((n) => n.columnKey === columnKey) ?? null;
  const hasSelectableNumber = options?.numbers.some((n) => n.selectable) ?? false;
  const blocked = options?.sendMode.kind === 'blocked' || options?.sender.kind === 'blocked';
  const canSend =
    selectedTemplate !== null &&
    options !== null &&
    selectedNumber !== null &&
    selectedNumber.selectable &&
    !blocked &&
    !isPending;

  function handleSend() {
    const requestId = requestIdRef.current;
    if (!selectedTemplate || !selectedNumber || !requestId) return;
    const input = {
      surveyId,
      contactTargetId,
      smsTemplateId: selectedTemplate.id,
      columnKey: selectedNumber.columnKey,
      fallbackEnabled,
      requestId,
    };
    setSendError(null);
    startTransition(async () => {
      try {
        const result = await client.sms.single.send(input);
        toast.success(
          result.simulated
            ? '가짜 발송으로 보냈습니다 — 실제로 나가지 않습니다.'
            : '문자 발송을 시작했습니다.',
        );
        closeDialog();
        router.refresh();
      } catch (err) {
        setSendError(getErrorMessage(err, '문자를 보내지 못했습니다.'));
      }
    });
  }

  if (disabledReason) {
    return (
      <span className="text-xs text-slate-400" title={disabledReason}>
        {disabledReason}
      </span>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={(e) => {
              // 이 버튼은 <summary> 안에 그려진다 — 카드 머리에 걸릴 수 있는 다른 클릭 처리로 이벤트가
              // 새지 않게 막는다(메일 단건 창과 같은 방어). 창을 여는 것은 이 버튼 자신의 처리라 그대로다.
              e.stopPropagation();
            }}
          />
        }
      >
        문자 보내기
      </DialogTrigger>
      <DialogContent className="flex max-h-[90vh] max-w-[720px] flex-col gap-0 p-0">
        <DialogHeader className="border-b border-gray-200 px-6 pt-6 pb-4">
          <DialogTitle>단건 문자 발송</DialogTitle>
          <DialogDescription>
            이 조사 대상에게만 문자 한 통을 보냅니다. 문자 발송 현황에 &ldquo;단건&rdquo;으로
            기록됩니다.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <div className="space-y-1.5">
            <label htmlFor="single-sms-template" className="text-xs text-gray-600">
              템플릿
            </label>
            <select
              id="single-sms-template"
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              value={templateId}
              onChange={(e) => setTemplateId(e.target.value)}
            >
              <option value="">템플릿 선택</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          {/* 어느 번호로 나가는가 — 메일 단건 창의 「수신:」 자리. 발송할 때 서버가 다시 판정한다. */}
          {options ? <SmsSenderLine sender={options.sender} /> : null}

          {fetchState.status === 'loading' && (
            <div
              role="status"
              className="flex items-center justify-center gap-2 py-8 text-sm text-gray-500"
            >
              <Spinner aria-hidden className="size-4" />
              <span>번호 정보를 불러오는 중...</span>
            </div>
          )}

          {fetchState.status === 'error' && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <div>
                <div className="font-medium">번호 정보를 불러오지 못했습니다</div>
                <div className="mt-0.5 text-xs">{fetchState.error}</div>
              </div>
            </div>
          )}

          {options?.contactResult ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <div>{SINGLE_SMS_CONTACT_RESULT_WARNING[options.contactResult]}</div>
            </div>
          ) : null}

          {options && (
            <fieldset className="space-y-1.5">
              <legend className="text-xs text-gray-600">받는 번호</legend>
              {options.numbers.length === 0 ? (
                <p className="text-sm text-slate-500">휴대폰 열에 번호가 없습니다.</p>
              ) : (
                <ul className="divide-y divide-gray-100 rounded-md border border-gray-200">
                  {options.numbers.map((n) => {
                    const inputId = `single-sms-number-${n.columnKey}`;
                    const stateLabel = SINGLE_SMS_NUMBER_STATE_LABEL[n.state];
                    const isDefault = n.columnKey === options.defaultColumnKey;
                    return (
                      <li key={n.columnKey}>
                        <label
                          htmlFor={inputId}
                          className={`flex items-center gap-2.5 px-3 py-2 text-sm ${
                            n.selectable ? 'cursor-pointer hover:bg-gray-50' : 'cursor-not-allowed'
                          }`}
                        >
                          <input
                            id={inputId}
                            type="radio"
                            name="single-sms-number"
                            className="h-4 w-4 shrink-0 accent-blue-600"
                            checked={columnKey === n.columnKey}
                            disabled={!n.selectable || isPending}
                            onChange={() => setColumnKey(n.columnKey)}
                          />
                          <span className={n.selectable ? 'text-slate-900' : 'text-slate-400'}>
                            {n.label}
                          </span>{' '}
                          <span
                            className={`tabular-nums ${n.selectable ? 'text-slate-600' : 'text-slate-400'}`}
                          >
                            {n.phoneMask}
                          </span>{' '}
                          {stateLabel ? (
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                n.state === 'dead'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {stateLabel}
                            </span>
                          ) : null}{' '}
                          {isDefault ? (
                            <span className="ml-auto text-xs text-slate-500">
                              문자 발송 순서에 따라 고른 번호
                            </span>
                          ) : null}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {options.numbers.length > 0 && !hasSelectableNumber ? (
                <p role="alert" className="text-xs text-red-600">
                  보낼 수 있는 휴대폰 번호가 없습니다. 수신거부 번호와 휴대폰 번호가 아닌 값으로는
                  보낼 수 없습니다.
                </p>
              ) : null}
              {hasSelectableNumber && selectedNumber === null ? (
                <p className="text-xs text-amber-700">받는 번호를 고르세요.</p>
              ) : null}
              {selectedNumber?.state === 'dead' ? (
                <p className="text-xs text-amber-700">
                  이 설문에서 없는 번호로 확정된 번호입니다. 그대로 보내면 이 번호로 다시 보냅니다.
                </p>
              ) : null}
            </fieldset>
          )}

          {options && selectedTemplate && (
            <SmsPreviewPanel
              title={selectedTemplate.title}
              body={selectedTemplate.body}
              buttonLabel={selectedTemplate.buttonLabel}
              sample={options.sample}
              linkPlaceholder={options.sample.inviteUrl}
              sampleNote={`이 조사 대상(resid #${options.sample.resid})의 명단 값으로 바꿔 보였습니다.`}
            />
          )}

          {options?.sendMode.kind === 'blocked' && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {options.sendMode.message} — 지금은 보낼 수 없습니다.
            </div>
          )}
          {options?.sendMode.kind !== 'blocked' && options?.sender.kind === 'blocked' && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {SMS_NO_SENDER_REASON} — 지금은 보낼 수 없습니다. {SMS_NO_SENDER_HINT}
            </div>
          )}
          {options?.sendMode.kind === 'simulated' && (
            <div
              role="status"
              className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              <p className="font-medium">{SMS_SIMULATED_CONFIRM_NOTICE}</p>
              <p className="mt-1 text-xs text-amber-800">{FAKE_SMS_RESULT_GUIDE}</p>
            </div>
          )}
          {options?.sendMode.kind === 'real' && options.isTest && (
            <div
              role="status"
              className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              테스트 대상에게도 실제로 발송되며 요금이 나갑니다.
            </div>
          )}

          {sendError && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <div>{sendError}</div>
            </div>
          )}
        </div>

        <div className="shrink-0 border-t border-gray-200 bg-gray-50 px-6 py-4">
          <div className="flex items-center justify-between gap-4">
            <FallbackEnabledCheckbox
              checked={fallbackEnabled}
              onCheckedChange={setFallbackEnabled}
              description={SMS_FALLBACK_DESCRIPTION}
              disabled={isPending}
            />
            <Button type="button" className="shrink-0" onClick={handleSend} disabled={!canSend}>
              {isPending ? (
                <>
                  <Spinner aria-hidden className="mr-1.5 size-3.5" />
                  발송 중...
                </>
              ) : (
                <>
                  <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  발송
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
