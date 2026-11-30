'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { AlertTriangle, CheckCircle2, Send } from 'lucide-react';

import { SkeletonBlock, SkeletonFrame } from '@/components/loading/skeleton-frame';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { resultErrorMessage } from '@/lib/get-error-message';
import { TMP_ATTACHMENT_PREFIX } from '@/lib/mail/constants';
import { type PreviewSample, renderMailPreview } from '@/lib/mail/render-preview';
import { sanitizeRichHtml } from '@/lib/sanitize';
import type { MailAttachment } from '@/shared/contracts/mail';
import type { MailPreviewSample } from '@/shared/contracts/mail-io';
import { client } from '@/shared/lib/rpc';

import { previewSampleDescription, testSendInviteNote } from './test-send-invite-note';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  surveyId: string;
  subject: string;
  bodyHtml: string;
  fromName: string;
  fromLocal: string;
  fromDomain: string;
  replyTo: string;
  attachments: MailAttachment[];
  currentUserEmail: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type SendState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'sent'; to: string; id?: string; inviteLink?: 'live' | 'sandbox' }
  | { status: 'error'; message: string };

type FetchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; sample: MailPreviewSample | null }
  | { status: 'error'; error: string };

const IFRAME_RESET_CSS = `
  *, *::before, *::after { box-sizing: border-box; }
  html { background: #f9fafb; }
  html, body { margin: 0; padding: 0; }
  /* 실제 발송 메일의 컨테이너 폭을 그대로 시뮬레이션
     (template-wrapper.tsx container: maxWidth 900px, padding 24px 16px, 흰 배경 / main: 회색 배경).
     바깥 회색 + 가운데 900px 흰 컨테이너로 실제 받은편지함 폭감을 재현. */
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    font-size: 14px;
    line-height: 1.5;
    color: #1f2937;
    max-width: 900px;
    margin: 0 auto;
    padding: 24px 16px;
    background: #ffffff;
  }
  p { margin: 0 0 0.5em 0; }
  p:last-child { margin-bottom: 0; }
  ul { list-style: disc; padding-left: 24px; margin: 0.5em 0; }
  ol { list-style: decimal; padding-left: 24px; margin: 0.5em 0; }
  li { margin: 0.2em 0; }
  table { border-collapse: collapse; margin: 0.5em 0; }
  td, th { border: 1px solid #d1d5db; padding: 4px 8px; }
  img { max-width: 100%; height: auto; }
  /* 옛 데이터 안전망 — wrapperStyle 이 img inline style 로 직렬화되므로
     (extensions.ts 의 ImageResizeWithProxy.renderHTML 참조),
     기존 템플릿의 잔존 float 을 미리보기에서도 무력화. */
  p img { float: none !important; display: inline-block; vertical-align: top; }
  a { color: #2563eb; }
`;

function buildIframeSrcDoc(bodyHtml: string): string {
  const safe = sanitizeRichHtml(bodyHtml);
  const content =
    safe.trim() === '' ? '<div style="color:#9ca3af;font-style:italic;">(본문 없음)</div>' : safe;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${IFRAME_RESET_CSS}</style></head><body>${content}</body></html>`;
}

/** 발송 성공 응답의 선택적 id 를 스프레드 조각으로 만든다(값이 없으면 키 자체를 넣지 않는다). */
function sendIdPatch<T>(id: T | undefined): { id?: T } {
  return id !== undefined ? { id } : {};
}

export function MailPreviewDialog({
  open,
  onOpenChange,
  surveyId,
  subject,
  bodyHtml,
  fromName,
  fromLocal,
  fromDomain,
  replyTo,
  attachments,
  currentUserEmail,
}: Props) {
  const [fetchState, setFetchState] = useState<FetchState>({ status: 'idle' });
  const [iframeHeight, setIframeHeight] = useState(320);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [testTo, setTestTo] = useState(currentUserEmail);
  const [sendState, setSendState] = useState<SendState>({ status: 'idle' });

  // 다이얼로그 열릴 때마다 default 수신자를 본인 이메일로 리셋 + 발송 상태 초기화
  useEffect(() => {
    if (open) {
      queueMicrotask(() => {
        setTestTo(currentUserEmail);
        setSendState({ status: 'idle' });
      });
    }
  }, [open, currentUserEmail]);

  // 다이얼로그 열릴 때마다 fresh 하게 조사 대상 샘플 fetch
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setFetchState({ status: 'loading' });
    });
    client.mail.preview
      .sample({ surveyId })
      .then((sample) => {
        if (cancelled) return;
        setFetchState({ status: 'ready', sample });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFetchState({
          status: 'error',
          error: err instanceof Error ? err.message : '샘플 조사 대상을 불러오지 못했습니다',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [open, surveyId]);

  // 샘플 → PreviewSample (inviteUrl 은 서버에서 NEXT_PUBLIC_APP_URL 기준으로 빌드된 값)
  const previewSample = useMemo<PreviewSample | null>(() => {
    if (fetchState.status !== 'ready' || !fetchState.sample) return null;
    return {
      attrs: fetchState.sample.attrs,
      email: fetchState.sample.email,
      inviteUrl: fetchState.sample.inviteUrl,
    };
  }, [fetchState]);

  const rendered = useMemo(
    () =>
      renderMailPreview({
        subject,
        bodyHtml,
        fromName,
        sample: previewSample,
      }),
    [subject, bodyHtml, fromName, previewSample],
  );

  const srcDoc = useMemo(() => buildIframeSrcDoc(rendered.bodyHtml), [rendered.bodyHtml]);

  const fromEmail = fromLocal ? `${fromLocal}@${fromDomain}` : `(이메일 미설정)@${fromDomain}`;
  const toEmail = previewSample?.email ?? null;

  const onIframeLoad = () => {
    const ifr = iframeRef.current;
    if (!ifr || !ifr.contentDocument) return;
    // iframe 내부 스크롤이 생기지 않도록 콘텐츠 자연 높이로 늘리고
    // 외부 다이얼로그 컨테이너 한 곳에서만 스크롤 처리 (스크롤바 중첩 방지)
    const h = ifr.contentDocument.body.scrollHeight;
    setIframeHeight(Math.max(h + 16, 240));
  };

  const isReady = fetchState.status === 'ready';
  const isEmpty = isReady && fetchState.sample === null;

  const toIsValid = EMAIL_RE.test(testTo.trim());
  const hasUnpromotedAttachment = attachments.some((a) => a.key.startsWith(TMP_ATTACHMENT_PREFIX));
  // 샘플 fetch 실패 상태에서는 변수 치환이 불완전하므로 발송 차단.
  const sampleFetchFailed = fetchState.status === 'error';
  const canSend =
    toIsValid &&
    subject.trim().length > 0 &&
    fromLocal.trim().length > 0 &&
    fromName.trim().length > 0 &&
    // 회신 주소는 선택 입력이다(티켓 20) — 비면 발송 시점 소유자로 해석되므로
    // 적었을 때만 형식을 본다. 필수로 두면 비워 둔 템플릿이 테스트 발송을 못 한다.
    (replyTo.trim().length === 0 || EMAIL_RE.test(replyTo.trim())) &&
    !hasUnpromotedAttachment &&
    !sampleFetchFailed &&
    sendState.status !== 'sending';

  const onSendTest = async () => {
    setSendState({ status: 'sending' });
    // orpc 호출은 인증 만료/입력 검증 실패 시 throw 하므로 try/catch 로 sending 고착을 방지한다
    try {
      const res = await client.mail.preview.testSend({
        surveyId,
        to: testTo.trim(),
        subject,
        bodyHtml,
        fromName,
        fromLocal,
        replyTo,
        attachments,
      });
      if (res.ok) {
        setSendState({
          status: 'sent',
          to: testTo.trim(),
          ...sendIdPatch(res.id),
          ...(res.inviteLink !== undefined ? { inviteLink: res.inviteLink } : {}),
        });
      } else {
        setSendState({ status: 'error', message: resultErrorMessage(res.error, '발송 실패') });
      }
    } catch (err) {
      setSendState({
        status: 'error',
        message: err instanceof Error ? err.message : '발송 실패',
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* 발송 컨테이너(900px)가 잘리지 않도록 다이얼로그를 그보다 넓게 */}
      <DialogContent className="flex max-h-[90vh] max-w-[960px] flex-col gap-0 p-0">
        <DialogHeader className="border-b border-gray-200 px-6 pt-6 pb-4">
          <DialogTitle>받는 사람 기준 미리보기</DialogTitle>
          <DialogDescription>
            {isReady
              ? isEmpty
                ? '샘플 조사 대상이 없습니다. 모든 변수가 (없는 키)로 표시됩니다.'
                : previewSampleDescription(fetchState.sample!)
              : '조사 대상 샘플을 불러오는 중...'}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {fetchState.status === 'loading' && (
            // 다 불러온 뒤와 같은 자리 — 메일 머리(From·To·제목) 세 줄 + 본문.
            <SkeletonFrame label="샘플 조사 대상을 불러오는 중">
              <div className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-2.5 border-b border-gray-200 bg-gray-50 px-6 py-4">
                {['w-1/2', 'w-2/5', 'w-3/5'].map((width) => (
                  <div key={width} className="contents">
                    <SkeletonBlock className="h-3.5 w-10" />
                    <SkeletonBlock className={`h-3.5 ${width}`} />
                  </div>
                ))}
              </div>
              <div className="space-y-3 px-6 py-6">
                <SkeletonBlock className="h-5 w-2/3" />
                <SkeletonBlock className="h-3.5 w-full" />
                <SkeletonBlock className="h-3.5 w-11/12" />
                <SkeletonBlock className="h-3.5 w-4/5" />
                <SkeletonBlock className="h-40 w-full rounded-lg" />
              </div>
            </SkeletonFrame>
          )}

          {fetchState.status === 'error' && (
            <div className="m-6 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-medium">샘플 조사 대상을 불러오지 못했습니다</div>
                <div className="mt-0.5 text-xs">{fetchState.error}</div>
              </div>
            </div>
          )}

          {isReady && (
            <div className="space-y-0">
              {isEmpty && (
                <div className="flex items-start gap-2 border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>이 설문에 등록된 조사 대상이 없어 모든 변수가 (없는 키)로 표시됩니다.</span>
                </div>
              )}

              {/* 메일 헤더: From / To / 제목 */}
              <dl className="grid grid-cols-[64px_1fr] gap-x-3 gap-y-1.5 border-b border-gray-200 bg-gray-50 px-6 py-4 text-sm">
                <dt className="text-gray-500">From</dt>
                <dd className="text-gray-900">
                  <span
                    dangerouslySetInnerHTML={{
                      __html:
                        sanitizeRichHtml(rendered.fromName) ||
                        '<span style="color:#9ca3af;font-style:italic;">(이름 없음)</span>',
                    }}
                  />{' '}
                  <span className="text-gray-500">&lt;{fromEmail}&gt;</span>
                </dd>

                <dt className="text-gray-500">To</dt>
                <dd className="text-gray-900">
                  {toEmail ? toEmail : <span className="text-gray-400 italic">(이메일 없음)</span>}
                </dd>

                <dt className="text-gray-500">제목</dt>
                <dd
                  className="font-medium text-gray-900"
                  dangerouslySetInnerHTML={{
                    __html:
                      sanitizeRichHtml(rendered.subject) ||
                      '<span style="color:#9ca3af;font-style:italic;">(제목 없음)</span>',
                  }}
                />
              </dl>

              {/* 본문 — iframe 으로 페이지 CSS 격리 */}
              <iframe
                ref={iframeRef}
                title="메일 본문 미리보기"
                sandbox="allow-same-origin"
                srcDoc={srcDoc}
                onLoad={onIframeLoad}
                style={{ height: `${iframeHeight}px` }}
                className="w-full border-0"
              />
            </div>
          )}
        </div>

        {/* 테스트 발송 — 다이얼로그 하단 sticky 섹션 */}
        <div className="shrink-0 border-t border-gray-200 bg-gray-50 px-6 py-4">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-gray-900">
            <Send className="h-4 w-4 text-gray-500" />
            테스트 발송
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1 space-y-1">
              <Label htmlFor="test-to" className="text-xs text-gray-600">
                받는 사람
              </Label>
              <Input
                id="test-to"
                type="email"
                inputMode="email"
                autoComplete="off"
                placeholder="you@example.com"
                value={testTo}
                onChange={(e) => {
                  setTestTo(e.target.value);
                  if (sendState.status !== 'idle' && sendState.status !== 'sending') {
                    setSendState({ status: 'idle' });
                  }
                }}
                disabled={sendState.status === 'sending'}
                className="h-9 bg-white"
              />
            </div>
            <Button type="button" onClick={onSendTest} disabled={!canSend} className="h-9 shrink-0">
              {sendState.status === 'sending' ? (
                <>
                  <Spinner aria-hidden className="mr-1.5 size-3.5" />
                  발송 중…
                </>
              ) : (
                <>
                  <Send className="mr-1.5 h-3.5 w-3.5" />
                  테스트 발송
                </>
              )}
            </Button>
          </div>

          <p className="mt-2 text-xs text-gray-500">
            실제 발송과 동일한 제목으로 전송됩니다. 본문의 설문 링크에는 실제 조사 대상의 링크가
            들어가지 않습니다 — 테스트 모드를 켜고 테스트 조사 대상자를 만들어 둔 설문이면 첫 번째
            테스트 조사 대상자의 링크(눌러서 열림)가, 아니면 열리지 않는 견본 링크가 들어갑니다.
          </p>

          {hasUnpromotedAttachment && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div>
                저장하지 않은 첨부가 있어 발송할 수 없습니다. 다이얼로그를 닫고 먼저 저장해 주세요.
              </div>
            </div>
          )}

          {sendState.status === 'sent' && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <div>
                  <span className="font-medium">{sendState.to}</span> 로 발송 완료
                </div>
                {testSendInviteNote(sendState.inviteLink) && (
                  <div className="mt-0.5 text-xs text-emerald-700">
                    {testSendInviteNote(sendState.inviteLink)}
                  </div>
                )}
                {sendState.id && (
                  <div className="mt-0.5 font-mono text-[11px] break-all text-emerald-700">
                    id: {sendState.id}
                  </div>
                )}
              </div>
            </div>
          )}

          {sendState.status === 'error' && (
            <div className="mt-3 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="flex-1">
                <div className="font-medium">발송 실패</div>
                <div className="mt-0.5 text-xs">{sendState.message}</div>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
