'use client';

import { useId } from 'react';

import { eucKrByteLength } from '@/lib/sms/euc-kr';
import {
  SMS_BODY_MAX_BYTES,
  type SmsPreviewSegment,
  renderSmsPreview,
  smsPreviewText,
} from '@/lib/sms/message';
import { cn } from '@/lib/utils';
import type { SmsPreviewSample } from '@/shared/contracts/sms-io';

interface Props {
  title: string;
  body: string;
  buttonLabel: string;
  sample: SmsPreviewSample | null;
  linkPlaceholder: string;
  /**
   * 샘플이 누구인지 알리는 한 줄을 바꾼다 — 기본은 「첫 번째 조사 대상」(템플릿 편집 · 단체 발송).
   * 단건 발송 창은 받는 사람 본인의 값으로 그리므로 그 글자를 넘긴다.
   */
  sampleNote?: string;
  /** 감싼 창이 이미 「미리보기」 제목을 달았을 때 머리글을 화면에서 감춘다(영역 이름으로는 남는다). */
  hideHeading?: boolean;
}

const formatBytes = (n: number) => n.toLocaleString('ko-KR');

/**
 * 조각을 텍스트 노드로만 그린다 — 문자는 평문이라 템플릿 글자도 명단 값도 HTML 로 해석하지 않는다.
 * 이 대상에 없는 키 · 값이 빈 키는 실제로는 빈 글자로 나가므로 표식을 달아 구분한다.
 */
function Segments({ segments }: { segments: SmsPreviewSegment[] }) {
  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === 'missing' || segment.kind === 'empty') {
          return (
            <span
              key={index}
              title={
                segment.kind === 'missing'
                  ? '이 대상에 없는 키 — 실제 문자에서는 빈 글자로 나갑니다'
                  : '이 대상의 값이 비어 있습니다 — 실제 문자에서는 빈 글자로 나갑니다'
              }
              className={cn(
                'rounded-sm px-1 text-[0.9em]',
                segment.kind === 'missing'
                  ? 'bg-red-50 text-red-700 ring-1 ring-red-200 ring-inset'
                  : 'bg-gray-100 text-gray-500 ring-1 ring-gray-200 ring-inset',
              )}
            >
              {segment.text}
            </span>
          );
        }
        return <span key={index}>{segment.text}</span>;
      })}
    </>
  );
}

/** 샘플 대상으로 치환한 최종 모습 — 제목 + 본문 + 링크 줄 + 수신거부 문구. */
export function SmsPreviewPanel({
  title,
  body,
  buttonLabel,
  sample,
  linkPlaceholder,
  sampleNote,
  hideHeading = false,
}: Props) {
  // 한 화면에 패널이 둘 설 수 있다(템플릿 편집의 오른쪽 칸 + 좁은 화면의 창) — 머리글 id 를 겹치지 않게 만든다.
  const headingId = useId();
  const rendered = renderSmsPreview({ title, body, buttonLabel, sample, linkPlaceholder });
  const hasBlankTokens = [...rendered.title, ...rendered.body].some(
    (s) => s.kind === 'missing' || s.kind === 'empty',
  );
  const sentBodyBytes = eucKrByteLength(smsPreviewText(rendered.body));
  const sampleOverLimit = sample !== null && sentBodyBytes > SMS_BODY_MAX_BYTES;
  const titleIsEmpty = rendered.title.length === 0;

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div>
        <h2
          id={headingId}
          className={hideHeading ? 'sr-only' : 'text-sm font-semibold text-gray-900'}
        >
          미리보기
        </h2>
        <p className={cn('text-xs text-gray-500', !hideHeading && 'mt-1')}>
          {sample
            ? (sampleNote ?? `첫 번째 조사 대상(resid #${sample.resid})의 명단 값으로 바꿔 보였습니다.`)
            : '조사 대상이 없어 명단 토큰이 그대로 보입니다. 링크는 자리만 잡아 둔 주소입니다.'}
        </p>
      </div>

      <div className="rounded-xl bg-gray-100 p-4">
        <div className="rounded-2xl rounded-tl-md border border-gray-200 bg-white px-4 py-3 text-sm leading-relaxed text-gray-900">
          <p
            data-testid="sms-preview-title"
            className={cn(
              'font-semibold [overflow-wrap:anywhere]',
              titleIsEmpty && 'font-normal text-gray-400',
            )}
          >
            {titleIsEmpty ? '(제목 없음)' : <Segments segments={rendered.title} />}
          </p>
          <p
            data-testid="sms-preview-body"
            className="mt-2 [overflow-wrap:anywhere] break-normal whitespace-pre-wrap"
          >
            <Segments segments={rendered.body} />
          </p>
        </div>
      </div>

      <div className="space-y-1 text-xs text-gray-500">
        {sample && (
          <p>
            이 대상에게 나갈 본문은 <span className="tabular-nums">{formatBytes(sentBodyBytes)}</span>
            byte 입니다.
          </p>
        )}
        {sampleOverLimit && (
          <p className="text-red-600">
            이 대상은 명단 값을 넣으면 {formatBytes(SMS_BODY_MAX_BYTES)}byte 를 넘습니다. 발송할 때
            「길이 초과」로 빠집니다.
          </p>
        )}
        {hasBlankTokens && (
          <p>표식이 붙은 토큰은 이 대상에 값이 없어 실제 문자에서는 빈 글자로 나갑니다.</p>
        )}
        <p>링크 줄과 수신거부 문구는 모든 문자에 자동으로 붙습니다.</p>
      </div>
    </section>
  );
}
