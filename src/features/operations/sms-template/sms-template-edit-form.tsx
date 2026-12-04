'use client';

import { useEffect, useId, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { CheckCircle2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Spinner } from '@/components/ui/spinner';
import { getErrorMessage } from '@/lib/get-error-message';
import { SMS_DEFAULT_BUTTON_LABEL } from '@/lib/sms/message';
import {
  SMS_BUTTON_LABEL_MAX_LENGTH,
  SMS_TEMPLATE_NAME_MAX_LENGTH,
  SMS_TEST_TITLE_MAX_BYTES,
  type SmsTemplateDraft,
  type SmsTemplateIssue,
  measureSmsTemplate,
  normalizeSmsTemplateDraft,
  smsTemplateIssueMessage,
  validateSmsTemplate,
} from '@/lib/sms/template-validation';
import { cn } from '@/lib/utils';
import type { SmsPreviewSample, SmsTemplateRow } from '@/shared/contracts/sms-io';
import type { VariableDef } from '@/shared/contracts/template-variables';
import { client } from '@/shared/lib/rpc';

import { SmsPreviewPanel } from './sms-preview-panel';
import { SmsTokenMenu } from './sms-token-menu';
import { internalOperationsPaths } from '@/utils/operations-paths';

interface Props {
  surveyId: string;
  /** 본문에 넣을 수 있는 일반 명단 열 */
  catalog: VariableDef[];
  /** 미리보기에 쓸 첫 조사 대상 — 없으면 null */
  sample: SmsPreviewSample | null;
  /** 실제 개인 링크와 길이가 같은 자리표시 링크 — 바이트 수를 재는 데 쓴다 */
  linkPlaceholder: string;
  template?: SmsTemplateRow;
}

function buildInitialState(template?: SmsTemplateRow): SmsTemplateDraft {
  return {
    name: template?.name ?? '',
    title: template?.title ?? '',
    body: template?.body ?? '',
    buttonLabel: template?.buttonLabel ?? SMS_DEFAULT_BUTTON_LABEL,
  };
}

type FieldKey = 'name' | 'title' | 'body' | 'buttonLabel';

/** 문제가 어느 칸의 것인가. 비어 있음(`*_required`)은 별표가 알리므로 문구를 띄우지 않는다. */
function issueField(issue: SmsTemplateIssue): FieldKey | null {
  switch (issue.code) {
    case 'name_required':
    case 'title_required':
    case 'body_required':
    case 'button_label_required':
      return null;
    case 'name_too_long':
      return 'name';
    case 'title_multiline':
    case 'title_too_long':
      return 'title';
    case 'body_too_long':
      return 'body';
    case 'button_label_multiline':
    case 'button_label_too_long':
      return 'buttonLabel';
    case 'unsupported_chars':
    case 'link_token':
    case 'quote_token':
      return issue.field;
  }
}

const formatBytes = (n: number) => n.toLocaleString('ko-KR');

export function SmsTemplateEditForm({ surveyId, catalog, sample, linkPlaceholder, template }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const ids = useId();

  const initial = useMemo(() => buildInitialState(template), [template]);
  const [state, setState] = useState<SmsTemplateDraft>(initial);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // 저장 직후 「저장됨」을 잠깐 띄운다 — 목록으로 나가지 않으므로 저장됐다는 표시가 필요하다.
  useEffect(() => {
    if (savedAt === null) return;
    const t = setTimeout(() => setSavedAt(null), 3000);
    return () => clearTimeout(t);
  }, [savedAt]);

  // 저장 서비스와 같은 정돈을 거친 값으로 세고 검증한다 — 화면과 서버의 바이트 수가 같아야 한다.
  const saveInput = normalizeSmsTemplateDraft(state);
  const measure = measureSmsTemplate(saveInput, linkPlaceholder);
  const issues = validateSmsTemplate(saveInput, linkPlaceholder);
  const messagesOf = (field: FieldKey) =>
    issues.filter((issue) => issueField(issue) === field).map(smsTemplateIssueMessage);

  const isDirty = useMemo(
    () => JSON.stringify(state) !== JSON.stringify(initial),
    [state, initial],
  );
  const canSave = issues.length === 0 && !pending;

  useEffect(() => {
    if (!isDirty) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);

  const set = <K extends FieldKey>(key: K, value: SmsTemplateDraft[K]) => {
    setState((prev) => ({ ...prev, [key]: value }));
  };

  const onSave = () => {
    setError(null);
    // 이 저장이 보낸 입력 — 응답이 왔을 때 그사이 더 고쳤는지 가린다.
    const requested = state;
    startTransition(async () => {
      try {
        if (template) {
          const saved = await client.sms.templates.update({
            surveyId,
            templateId: template.id,
            input: saveInput,
          });
          // 서버가 정돈한 저장본으로 맞춘다 — 다음 저장 전까지 「바뀐 것 없음」으로 본다.
          // 응답을 기다리는 동안 더 고친 입력이 있으면 덮지 않는다(그 글자가 조용히 사라진다) —
          // 그 입력은 「바뀐 것 있음」으로 남아 다음 저장에 실린다.
          setState((current) =>
            current === requested
              ? {
                  name: saved.name,
                  title: saved.title,
                  body: saved.body,
                  buttonLabel: saved.buttonLabel,
                }
              : current,
          );
          setSavedAt(Date.now());
          router.refresh();
        } else {
          const saved = await client.sms.templates.create({ surveyId, input: saveInput });
          setSavedAt(Date.now());
          // 새 id 의 편집 주소로 자리를 옮긴다 — 다음 저장은 고치기로 간다.
          router.replace(internalOperationsPaths(surveyId).smsTemplateEdit(saved.id));
        }
      } catch (err) {
        setError(getErrorMessage(err, '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
      }
    });
  };

  const onCancel = () => {
    if (isDirty && !confirm('변경사항이 저장되지 않습니다. 나가시겠습니까?')) return;
    router.back();
  };

  /** 고른 명단 열을 본문 커서 자리에 토큰으로 넣고 커서를 토큰 뒤로 옮긴다. */
  const insertToken = (key: string) => {
    const token = `{{${key}}}`;
    const el = bodyRef.current;
    const start = el?.selectionStart ?? state.body.length;
    const end = el?.selectionEnd ?? state.body.length;
    set('body', state.body.slice(0, start) + token + state.body.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const titleOver = measure.titleBytes > measure.titleLimit;
  // 실제 회차에는 나가지만 테스트 회차에서는 머리 `[TEST]` 때문에 한도를 넘는 제목 — 저장은 막지 않는다.
  const titleOverInTest = !titleOver && measure.testTitleBytes > measure.titleLimit;
  const bodyOver = measure.bodyBytes > measure.bodyLimit;
  const fieldId = (key: FieldKey) => `${ids}-${key}`;
  const noteId = (key: FieldKey) => `${ids}-${key}-note`;

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <Card>
        <CardContent className="space-y-6 p-8 pt-8">
          <Field
            id={fieldId('name')}
            noteId={noteId('name')}
            label="템플릿 이름"
            messages={messagesOf('name')}
          >
            <Input
              id={fieldId('name')}
              value={state.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="예: 1차 안내 문자"
              maxLength={SMS_TEMPLATE_NAME_MAX_LENGTH}
              aria-describedby={noteId('name')}
            />
          </Field>

          <Field
            id={fieldId('title')}
            noteId={noteId('title')}
            label="제목"
            counter={
              <ByteCounter bytes={measure.titleBytes} limit={measure.titleLimit} over={titleOver} />
            }
            hint={`테스트 회차에서는 제목 머리에 [TEST] 가 붙어 ${formatBytes(SMS_TEST_TITLE_MAX_BYTES)}byte 까지 들어갑니다.`}
            notice={
              titleOverInTest
                ? `지금 제목(${formatBytes(measure.titleBytes)}byte)은 테스트 회차에서는 「길이 초과」로 빠집니다. 실제 회차에는 그대로 나갑니다.`
                : null
            }
            messages={messagesOf('title')}
          >
            <Input
              id={fieldId('title')}
              value={state.title}
              onChange={(e) => set('title', e.target.value)}
              placeholder="예: 2026 실태조사 참여 안내"
              aria-invalid={messagesOf('title').length > 0}
              aria-describedby={noteId('title')}
            />
          </Field>

          <Field
            id={fieldId('body')}
            noteId={noteId('body')}
            label="본문"
            action={<SmsTokenMenu catalog={catalog} onPick={insertToken} />}
            counter={
              <ByteCounter bytes={measure.bodyBytes} limit={measure.bodyLimit} over={bodyOver} />
            }
            hint={`링크 줄과 수신거부 문구(${formatBytes(measure.fixedBytes)}byte)까지 더한 최종 본문 기준입니다. 한글은 2byte, 영문 · 숫자는 1byte 로 셉니다.`}
            messages={messagesOf('body')}
          >
            <Textarea
              id={fieldId('body')}
              ref={bodyRef}
              value={state.body}
              onChange={(e) => set('body', e.target.value)}
              rows={12}
              placeholder={
                '예: 안녕하세요, {{업체명}} 담당자님.\n메가리서치에서 2026 실태조사를 진행하고 있습니다.'
              }
              className="min-h-[240px] resize-y text-sm leading-relaxed"
              aria-invalid={messagesOf('body').length > 0}
              aria-describedby={noteId('body')}
            />
          </Field>

          <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
            <p>
              <span className="font-semibold text-gray-900">발신 기관명</span>(조사 수행 기관)을
              본문에 꼭 적어 주세요. 누가 보낸 문자인지 본문에서 알 수 있어야 합니다.
            </p>
            <p className="mt-1 text-gray-600">
              개인 링크와 무료 수신거부 안내는 본문 아래에 자동으로 붙으니 따로 적지 않습니다.
            </p>
          </div>

          <Field
            id={fieldId('buttonLabel')}
            noteId={noteId('buttonLabel')}
            label="버튼 이름"
            hint="문자에서는 「버튼 이름: 개인 링크」 한 줄로 붙습니다. RCS 버튼은 브랜드 심사 뒤에 붙습니다."
            messages={messagesOf('buttonLabel')}
          >
            <Input
              id={fieldId('buttonLabel')}
              value={state.buttonLabel}
              onChange={(e) => set('buttonLabel', e.target.value)}
              placeholder={SMS_DEFAULT_BUTTON_LABEL}
              maxLength={SMS_BUTTON_LABEL_MAX_LENGTH}
              className="max-w-xs"
              aria-invalid={messagesOf('buttonLabel').length > 0}
              aria-describedby={noteId('buttonLabel')}
            />
          </Field>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-gray-100 pt-6">
            {savedAt && (
              <span className="mr-2 inline-flex items-center gap-1 text-sm text-emerald-600">
                <CheckCircle2 className="h-4 w-4" aria-hidden />
                저장됨
              </span>
            )}
            <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
              취소
            </Button>
            <Button type="button" onClick={onSave} disabled={!canSave}>
              {pending ? (
                <>
                  <Spinner aria-hidden className="mr-1.5 size-3.5" />
                  저장 중...
                </>
              ) : (
                '저장'
              )}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="lg:sticky lg:top-6">
        <SmsPreviewPanel
          title={saveInput.title}
          body={saveInput.body}
          buttonLabel={saveInput.buttonLabel}
          sample={sample}
          linkPlaceholder={linkPlaceholder}
        />
      </div>
    </div>
  );
}

function ByteCounter({ bytes, limit, over }: { bytes: number; limit: number; over: boolean }) {
  return (
    <span className={cn('text-xs tabular-nums', over ? 'font-semibold text-red-600' : 'text-gray-500')}>
      {`${formatBytes(bytes)} / ${formatBytes(limit)}byte`}
    </span>
  );
}

function Field({
  id,
  noteId,
  label,
  action,
  counter,
  hint,
  notice,
  messages,
  children,
}: {
  id: string;
  noteId: string;
  label: string;
  action?: React.ReactNode;
  counter?: React.ReactNode;
  hint?: string;
  /** 저장을 막지 않는 주의 한 줄 — 색만이 아니라 글자로 알린다 */
  notice?: string | null;
  messages: string[];
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <Label htmlFor={id} className="text-sm font-medium text-gray-900">
          {label}
          <span className="ml-0.5 text-red-500" aria-hidden>
            *
          </span>
        </Label>
        {action}
      </div>
      {children}
      <div id={noteId} className="space-y-1">
        {(hint || counter) && (
          <div className="flex items-start justify-between gap-3">
            <p className="text-xs text-gray-500">{hint}</p>
            <span className="shrink-0">{counter}</span>
          </div>
        )}
        {/* 한도 초과 · 못 보내는 글자는 색만이 아니라 글자로 알린다 */}
        <div aria-live="polite" className="space-y-1">
          {notice ? <p className="text-xs font-medium text-amber-700">{notice}</p> : null}
          {messages.map((message) => (
            <p key={message} className="text-xs font-medium text-red-600">
              {message}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}
