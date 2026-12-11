'use client';

import { useId, useRef } from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { FIELD_HINT, FIELD_INPUT, FIELD_LABEL } from '../field-styles';

interface Props {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint: string;
  /** 저장이 거부된 이유(서버 문구) — 있으면 칸 아래에 보이고 칸을 그 문구와 잇는다 */
  error: string | null;
  inputRef?: React.Ref<HTMLInputElement>;
  autoFocus?: boolean;
  /** 지금 값을 아직 모를 때(현황 조회 중 · 실패) — 빈 칸을 「번호 없음」으로 읽고 저장하지 않게 잠근다 */
  disabled?: boolean;
}

/**
 * 발신번호 입력칸 하나 — 대표 발신번호 창 · 팀 설정 창이 함께 쓴다.
 *
 * 오류는 저장할 때 서버가 정한다(솔라피 대조). 오류가 보일 때만 `aria-invalid="true"` 이고 `aria-describedby` 에
 * 오류 문구를 넣는다 — 숨은 글자를 잇으면 오류가 없을 때도 읽힌다. 거부되면 부르는 쪽이 칸으로 초점을 돌려
 * 오류가 함께 읽히게 한다. 회사 전화번호라 브라우저 자동 완성(내 번호)을 끈다.
 */
export function SenderNumberField({
  label,
  value,
  onChange,
  placeholder,
  hint,
  error,
  inputRef,
  autoFocus,
  disabled,
}: Props) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = error ? `${hintId} ${errorId}` : hintId;
  const fallbackRef = useRef<HTMLInputElement>(null);

  return (
    <div className="space-y-2">
      <Label htmlFor={id} className={FIELD_LABEL}>
        {label}
      </Label>
      <Input
        id={id}
        ref={inputRef ?? fallbackRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        inputMode="tel"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={describedBy}
        className={`${FIELD_INPUT} ${error ? 'border-red-400 focus-visible:ring-red-400' : ''}`}
        autoFocus={autoFocus}
        disabled={disabled}
      />
      {error && (
        <p id={errorId} className="text-[12.5px] text-red-600">
          {error}
        </p>
      )}
      <p id={hintId} className={FIELD_HINT}>
        {hint}
      </p>
    </div>
  );
}
