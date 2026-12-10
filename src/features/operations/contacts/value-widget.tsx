'use client';

import { useId } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  FILTER_NONE_LABEL,
  FILTER_NONE_TOGGLE_LABEL,
  FILTER_NONE_VALUE,
  FILTER_NOT_NONE_TOGGLE_LABEL,
  FILTER_NOT_NONE_VALUE,
  contactColumnChoices,
  contactColumnDefinitionOf,
  decodeMultiClauseValue,
  encodeMultiClauseValue,
  placeholderFor,
  type ContactColumnChoiceSource,
} from '@/lib/operations/filter-shared';
import { isIdListSource } from './id-list-paste';
import type { ContactResultCode } from '@/shared/contracts/contacts';
import type { ContactAssignmentOption } from '@/shared/contracts/contacts-io';

import { IdListInput } from './id-list-input';

interface Props {
  source: string;
  value: string;
  onChange: (v: string) => void;
  resultCodeOptions: ContactResultCode[];
  /** system.contact_owner 선택지 (컨택원 순서) — 끝에 「— (없음)」이 붙는다. */
  assignmentOptions?: ContactAssignmentOption[];
  inputId?: string;
  /** ID 목록 입력의 서버 조회(명단 열 홀짝 비숫자 인원)용. */
  surveyId?: string;
  /** ID 목록 입력칸이 입력한 만큼 끝없이 늘어난다 (컨택원 수정 화면). */
  idListAutoGrow?: boolean;
  /** ID 목록 붙여넣기의 연속 번호를 구간으로 합친다 (컨택원 수정 화면 — IdListInput compactOnPaste). */
  idListCompact?: boolean;
  /**
   * 명단 열·개인정보 열 아래에 「— 인 것만 보기」/「— 제외하고 보기」 토글 (컨택원 수정 화면).
   * 조사 대상 목록 열 머리 필터와 같은 빈 값 조건을 조건 줄로 만든다 — 「ID 값 있는 대상 전부」.
   */
  emptyToggles?: boolean;
}

/** 빈 값 토글 값 — 센티널 하나만 담긴 여러 값 형식이면 그 센티널. 아니면 null. */
function emptyModeOf(value: string): string | null {
  const decoded = decodeMultiClauseValue(value);
  if (!decoded || decoded.length !== 1) return null;
  const only = decoded[0]!;
  return only === FILTER_NONE_VALUE || only === FILTER_NOT_NONE_VALUE ? only : null;
}

/**
 * 컬럼 source 에 따라 다른 입력 위젯 — emptyToggles 를 켠 명단·개인정보 열은 입력칸 아래
 * 빈 값 토글을 붙인다. 토글이 켜지면 입력은 쓰지 않으므로 비우고 막는다(헤더 필터와 같다).
 */
export function ValueWidget(props: Props) {
  const { source, value, onChange, emptyToggles = false } = props;
  const toggleId = useId();
  const togglable =
    emptyToggles &&
    // 빈 값이 있을 수 있는 열 — 명단 열·개인정보 열.
    ['values', 'exact'].includes(contactColumnDefinitionOf(source)?.filterMode ?? '');
  if (!togglable) return <ValueInput {...props} />;

  const emptyMode = emptyModeOf(value);
  const toggles = [
    { sentinel: FILTER_NONE_VALUE, label: FILTER_NONE_TOGGLE_LABEL },
    { sentinel: FILTER_NOT_NONE_VALUE, label: FILTER_NOT_NONE_TOGGLE_LABEL },
  ];
  return (
    <div className="flex flex-col gap-1.5">
      <ValueInput {...props} value={emptyMode ? '' : value} disabled={emptyMode != null} />
      <div className="flex items-center gap-4 text-xs text-slate-600">
        {toggles.map((t) => (
          <span key={t.sentinel} className="flex items-center gap-1.5">
            <Checkbox
              id={`${toggleId}-${t.sentinel}`}
              checked={emptyMode === t.sentinel}
              // 둘은 서로를 끈다 — 동시에 켜면 0건이다.
              onCheckedChange={(c) =>
                onChange(c === true ? encodeMultiClauseValue([t.sentinel]) : '')
              }
            />
            <label htmlFor={`${toggleId}-${t.sentinel}`} className="cursor-pointer">
              {t.label}
            </label>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * 고정 선택지 열의 선택 상자 모양 — 값이 비면 자리표시자를 보인다. 값이 데이터에서 오는 목록(결과코드 · 컨택원)은
 * 길어질 수 있어 높이 상한을 둔다. 고정 어휘 셋은 열을 고른 직후 값이 조건 줄에 들어가(열 정의 표의 `defaultValue`)
 * 보통은 자리표시자가 보일 일이 없고, 값 목록에서 마지막 체크를 풀어 조건이 빠졌을 때만 보인다.
 */
const CHOICE_SELECT_LOOK: Record<ContactColumnChoiceSource, { placeholder: string; scroll?: boolean }> = {
  resultCodes: { placeholder: '결과코드 선택', scroll: true },
  assignments: { placeholder: '컨택원 선택', scroll: true },
  web: { placeholder: '응답 상태 선택' },
  mail: { placeholder: '메일 상태 선택' },
  linkClick: { placeholder: '링크 클릭 선택' },
  smsStatus: { placeholder: '문자 상태 선택' },
};

/**
 * 컬럼 source 에 따라 다른 입력 위젯 렌더.
 * - 고정 선택지 열(결과코드·응답·메일·링크 클릭·문자·컨택원) -> 선택 상자 (`contactColumnChoices`)
 * - system.resid / attrs.* -> ID 목록 입력 (IdListInput — 엑셀 붙여넣기·인식 개수·경고)
 * - 그 외 (pii.*) -> text input
 */
function ValueInput({
  source,
  value,
  onChange,
  resultCodeOptions,
  assignmentOptions = [],
  inputId,
  surveyId,
  idListAutoGrow = false,
  idListCompact = false,
  disabled = false,
}: Props & { disabled?: boolean }) {
  const choiceContext = { resultCodes: resultCodeOptions, assignmentOptions };
  // 여러 값(오른쪽 값 목록에서 체크한 값들) — 칩으로 보이고 × 로 하나씩 뺀다.
  const multi = decodeMultiClauseValue(value);
  if (multi) {
    // 고정 선택지 열은 그 선택지의 글자(응답 상태의 레거시 값도 그 의미의 글자로) — 그 밖은 값 그대로.
    // 선택지는 한 번만 만든다: 「전체 선택」은 컨택원 수백 명을 칩으로 만든다.
    const choiceLabels = new Map<string, string>();
    for (const o of contactColumnChoices(source, { ...choiceContext, current: multi }) ?? []) {
      // 같은 값이 둘이면(코드가 겹친 결과코드 어휘) 첫 글자를 쓴다 — 종전 find 와 같다.
      if (!choiceLabels.has(o.value)) choiceLabels.set(o.value, o.label);
    }
    const labelOf = (v: string): string => {
      if (v === FILTER_NONE_VALUE) return FILTER_NONE_LABEL;
      if (v === FILTER_NOT_NONE_VALUE) return FILTER_NOT_NONE_TOGGLE_LABEL;
      return choiceLabels.get(v) ?? v;
    };
    return (
      <div
        id={inputId}
        className="flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5"
      >
        {multi.map((v) => (
          <span
            key={v}
            className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-700"
          >
            {labelOf(v)}
            <button
              type="button"
              aria-label={`${labelOf(v)} 빼기`}
              className="text-blue-400 hover:text-blue-700"
              onClick={() => onChange(encodeMultiClauseValue(multi.filter((x) => x !== v)))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
    );
  }

  // 고정 선택지 열(결과코드·응답·메일·링크 클릭·컨택원) — 선택지와 고른 직후 값은 열 정의 표가 정한다.
  const choiceSource = contactColumnDefinitionOf(source)?.choices ?? null;
  const choices = contactColumnChoices(source, {
    ...choiceContext,
    // 레거시 값 노출 규칙은 webFilterOptionsFor 주석 참조. 사용자가 새 옵션을
    // 고르는 순간부터 레거시 항목은 목록에서 사라진다.
    current: value ? [value] : [],
  });
  if (choiceSource && choices) {
    const look = CHOICE_SELECT_LOOK[choiceSource];
    return (
      <Select
        items={choices}
        // 실제 값만 보인다 — 비어 있는데 기본값 글자를 보이면 화면에는 골라진 것처럼 보이는데 조건은 빠진다
        // (값 목록에서 마지막 체크를 푼 경우). 고른 직후 값은 조건 줄이 열을 고를 때 넣는다.
        value={value || null}
        onValueChange={(value) => {
          if (value !== null) onChange(value);
        }}
      >
        <SelectTrigger id={inputId} className="h-10 w-[260px]">
          <SelectValue placeholder={look.placeholder} />
        </SelectTrigger>
        <SelectContent {...(look.scroll ? { className: 'max-h-72' } : {})}>
          {choices.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (isIdListSource(source)) {
    // 시스템ID / attrs — 엑셀 열 붙여넣기 ID 목록 입력 (인식 개수·경고 표시)
    return (
      <IdListInput
        source={source}
        value={value}
        onChange={onChange}
        placeholder={placeholderFor(source)}
        {...(inputId !== undefined ? { inputId } : {})}
        {...(surveyId !== undefined ? { surveyId } : {})}
        autoGrow={idListAutoGrow}
        compactOnPaste={idListCompact}
        disabled={disabled}
      />
    );
  }

  return (
    <Input
      id={inputId}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholderFor(source)}
      disabled={disabled}
      className="h-10 w-[260px]"
    />
  );
}
