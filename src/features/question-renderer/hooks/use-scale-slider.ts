'use client';

import type React from 'react';
import { useId, useRef, useState } from 'react';

import {
  useAnswerQuotes,
  useContactAttrs,
} from '@/features/question-renderer/contact-attrs-context';
import type {
  ScaleSliderModel,
  ScaleSliderTick,
} from '@/features/question-renderer/utils/scale-slider';
import { classifyScaleSliderGesture } from '@/features/question-renderer/utils/scale-slider-drag';
import { substituteTokens } from '@/lib/survey/substitute-tokens';
import { cn } from '@/lib/utils';

/**
 * 척도 슬라이더의 **규칙** — 상태(미리보기 눈금 · 끄는 중) · 손짓 판정 · 키보드 이동 · 라디오 묶음 · 잠금 읽기 ·
 * 낭독 이름 잇기. 얼굴(무엇을 어디에 그리는가)을 모른다. 두 얼굴이 이 훅 하나를 쓴다 —
 * 「타일 줄 + 트랙」(`scale-slider.tsx`)과 「표 안 트랙」(`scale-slider-in-table.tsx`).
 *
 * ── 배선과 규칙 ──
 * - 규칙의 정본은 `scale-slider.tsx` 머리 주석의 「배선과 규칙」이다(포인터 · 키보드 · 비활성 · 낭독 이름).
 *   **규칙을 고치면 여기 한 곳을 고친다** — 얼굴에 같은 판정을 다시 쓰지 않는다.
 * - 얼굴이 맡는 것은 셋뿐이다.
 *   1. **포인터 자리 → 눈금**(`locateTick`): 얼굴마다 눈금이 선 자리가 달라 얼굴이 제 배치를 재서 답한다.
 *      알 수 없으면 null(그 포인터는 눈금을 고르지 않는다).
 *   2. **마크업**: 라디오 묶음 요소에 `groupProps` 를(ref 포함), 손짓을 받는 요소에 `trackHandlers` 를,
 *      눈금·척도 밖 체크의 native radio 에 `radioProps(id)` 를 단다. 묶음 요소는 그 라디오를 전부 품어야 한다
 *      (포커스 옮기기 · 잠금 읽기가 묶음 안의 라디오를 찾는다).
 *   3. **화면 순서**: 라디오의 DOM 순서는 `choiceOrder` 와 같아야 한다(화살표가 그 순서로 옮긴다).
 * - **화면 순서**는 「눈금 앞의 척도 밖 보기 → 눈금 → 나머지 척도 밖 보기」다(`leadingOffScaleCount`, 기본 0 —
 *   타일 줄 얼굴은 척도 밖 체크를 늘 눈금 뒤에 둔다). Home · End 는 어느 경우에도 척도의 양끝 눈금이다.
 * - `memo` 컴포넌트 안에서 부른다 — `useEffectEvent` 를 쓰지 않는다(루트 AGENTS.md 주의사항 17).
 */

/** 타일·손잡이의 상태 — 고르지 않음 / 끄는 중 손잡이가 지나는 자리 / 고름 */
export type ScaleSliderShownState = 'idle' | 'preview' | 'selected';

/** 두 얼굴이 함께 받는 prop — 얼굴마다 제 것(좁은 화면 · 눈금 앞의 척도 밖 보기 수)을 더한다 */
export interface ScaleSliderCoreProps {
  questionId: string;
  /**
   * 문항 안에서 슬라이더를 가르는 id — 보기 묶음 id, 묶음 없는 행은 행 배치 투영의 묶음 키, 보통 라디오
   * 문항은 문항 id. 입력 name 과 테스트 id 에 쓴다.
   */
  sliderId: string;
  /** 투영이 돌려준 슬라이더 모델 */
  model: ScaleSliderModel;
  /**
   * 묶음 제목 글자 — 타일 줄 얼굴은 머리 줄에 보이고(고른 값 표시와 나란히), 표 안 트랙은 그리지 않고 낭독
   * 이름에만 잇는다. 비면 `ariaLabel` 이 묶음 이름이다
   */
  label: string;
  /**
   * 낭독용 이름 글자 — 이름이 될 제목이 화면에 없는 자리(제목을 숨긴 문항 · 제목 없는 행)에서만 쓰인다.
   * `label` 이나 `ariaLabelledBy` 가 있으면 쓰지 않는다
   */
  ariaLabel?: string | undefined;
  /**
   * 화면에 보이는 제목 요소의 id(행 제목 · 문항 제목). 주면 라디오 묶음이 그 요소를 이름으로 가리키고
   * `ariaLabel` 은 쓰지 않는다. `label` 이 있으면 「이 제목, 묶음 제목」 순서로 함께 가리킨다.
   * **문서에 실제로 있는 요소의 id 만 준다** — 없는 id 는 이름 없는 묶음이 된다
   */
  ariaLabelledBy?: string | undefined;
  /** 설명·오류 문구 요소의 id — 라디오 묶음의 설명으로 잇는다. 그 문구가 문서에 있는 동안만 준다 */
  ariaDescribedBy?: string | undefined;
  /** 고른 것의 id — 눈금이든 척도 밖 보기든. 없으면 답하기 전이다 */
  selectedChoiceId: string | undefined;
  /**
   * 눈금·점 타일·척도 밖 체크를 눌렀을 때(끌기는 손을 뗄 때 한 번, 화살표는 옮길 때마다). 고르기와 다시
   * 누르면 풀기는 호출부 문항의 선택 쓰기 규칙이다.
   */
  onToggleChoice: (choiceId: string) => void;
  /** 미충족 필수 — 얼굴이 강조하고 묶음을 오류 상태로 */
  invalid?: boolean | undefined;
  /**
   * 누를 수 없는 것의 id — 누르기·끌기 착지·화살표에서 건너뛴다. 묶음 전체의 잠금(이월 잠금)은 여기로 넘기지
   * 않는다 — 문항을 감싼 `fieldset disabled` 를 안쪽 라디오에서 읽는다.
   */
  disabledChoiceIds?: ReadonlySet<string> | undefined;
  /** 같은 문항이 여러 번 그려지는 자리에서 입력 id 가 겹치지 않게 */
  inputIdScope?: string | undefined;
}

/**
 * 포인터 자리의 눈금(0부터) — 얼굴이 제 배치로 답한다. `isTickEnabled` 를 받으면 누를 수 없는 눈금을 건너뛴
 * 가장 가까운 눈금(끄는 손잡이가 서는 자리), 안 받으면 포인터 자리의 눈금 그대로다. 알 수 없으면 null.
 */
export type LocateScaleSliderTick = (
  track: HTMLElement,
  clientX: number,
  isTickEnabled: ((index: number) => boolean) | undefined,
) => number | null;

export interface UseScaleSliderInput extends ScaleSliderCoreProps {
  locateTick: LocateScaleSliderTick;
  /**
   * 눈금 줄 앞(화면 왼쪽)에 선 척도 밖 보기 수 — 모델의 `offScale`(행 순서)에서 앞의 이만큼이 눈금 앞이다.
   * 화살표 순서와 `choiceOrder` 가 이 순서를 따른다. 기본 0
   */
  leadingOffScaleCount?: number | undefined;
}

/** 진행 중인 손짓 — 화면에 그리는 값이 아니라 손을 뗄 때의 판정 재료라 ref 에 둔다 */
interface SliderGesture {
  pointerId: number;
  startX: number;
  /** 누르기면 누른 눈금, 끌기가 되면 손잡이가 선 눈금. 비활성 눈금을 눌렀으면 아직 없다 */
  index: number | null;
  /** 한 번 끌기가 되면 끝까지 끌기다 — 누른 자리로 되돌아와 놓아도 누르기가 아니다 */
  dragging: boolean;
}

/** 키보드 이동 — 라디오 묶음의 관례대로 오른쪽·아래가 다음, 왼쪽·위가 이전이다 */
const SCALE_SLIDER_KEY_MOVES: Readonly<Record<string, 1 | -1 | 'first' | 'last'>> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  Home: 'first',
  End: 'last',
};

const NOOP = () => {};

export function useScaleSlider(input: UseScaleSliderInput) {
  const {
    questionId,
    sliderId,
    model,
    label,
    ariaLabel,
    ariaLabelledBy,
    ariaDescribedBy,
    selectedChoiceId,
    onToggleChoice,
    invalid,
    disabledChoiceIds,
    inputIdScope,
    locateTick,
  } = input;
  const attrs = useContactAttrs();
  const quotes = useAnswerQuotes();
  const text = (raw: string) => substituteTokens(raw, attrs, quotes);
  // 묶음 제목 요소의 id — 호스트가 준 제목과 함께 이름으로 가리킬 때만 단다(안 받은 자리의 마크업은 그대로다)
  const headerLabelId = useId();
  const labelledBy = ariaLabelledBy
    ? [ariaLabelledBy, label ? headerLabelId : ''].filter(Boolean).join(' ')
    : undefined;

  const { ticks, bands, offScale } = model;
  const count = ticks.length;
  const groupRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<SliderGesture | null>(null);
  // 누르는·끄는 동안 손잡이가 선 눈금 — 손을 떼거나 취소되면 버린다. 답은 호스트의 것 하나뿐이다
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  // 손짓이 끌기가 됐는가 — 커서(쥐는 손)만 정한다. 판정은 gestureRef 가 한다
  const [dragging, setDragging] = useState(false);

  const isEnabled = (choiceId: string) => !disabledChoiceIds?.has(choiceId);
  const isTickEnabled = (index: number) => isEnabled(ticks[index]!.choiceId);
  // 하나씩 흐리게 두는 것은 일부만 비활성일 때다. 전부 비활성이면(보통 라디오 문항의 프리필 잠금이 이 길로
  // 온다) 묶음의 회색 하나로 말한다 — 흐림이 겹치면 고른 답까지 반쯤 지워져 보이고, fieldset 잠금과 모양이 갈린다
  const dimsDisabled =
    ticks.some((tick) => isEnabled(tick.choiceId)) ||
    offScale.some((choice) => isEnabled(choice.choiceId));
  const dimClass = (enabled: boolean) => (!enabled && dimsDisabled ? 'opacity-50' : '');
  /** 누르는 라벨(점 타일 · 이름 목록 줄 · 척도 밖 체크)의 커서와 흐림 */
  const pressableClass = (choiceId: string) =>
    cn(isEnabled(choiceId) ? 'cursor-pointer' : 'cursor-default', dimClass(isEnabled(choiceId)));
  // 라디오를 직접 누른 것(낭독기 · 라벨 · 스페이스) — 비활성 라디오는 브라우저가 누르기를 보내지 않지만, 와도
  // 받지 않는다(fieldset 잠금은 prop 으로 오지 않아 React 가 걸러 주지 않는다)
  const toggleFromRadio = (event: React.MouseEvent<HTMLInputElement>, choiceId: string) => {
    if (event.currentTarget.matches(':disabled')) return;
    onToggleChoice(choiceId);
  };

  const selectedIndex = ticks.findIndex((tick) => tick.choiceId === selectedChoiceId);
  const previewing = previewIndex !== null;
  const shownIndex = previewIndex ?? (selectedIndex >= 0 ? selectedIndex : null);
  const shownTick = shownIndex === null ? undefined : ticks[shownIndex];
  const shownState: ScaleSliderShownState = previewing ? 'preview' : 'selected';
  const stateOf = (active: boolean): ScaleSliderShownState => (active ? shownState : 'idle');

  const idPrefix = inputIdScope ? `${inputIdScope}-` : '';
  const inputName = `${idPrefix}${questionId}-${sliderId}-slider`;
  const inputIdOf = (choiceId: string) => `${idPrefix}${questionId}-${choiceId}-slider`;
  // 묶음 안 라디오의 순서(화면 순서이자 DOM 순서다) — 눈금 앞의 척도 밖 보기, 눈금, 나머지 척도 밖 보기.
  // 눈금 앞에 선 것이 없으면(기본) 눈금 다음에 척도 밖 체크다
  const leadingCount = Math.min(
    Math.max(Math.trunc(input.leadingOffScaleCount ?? 0) || 0, 0),
    offScale.length,
  );
  const leadingOffScale = offScale.slice(0, leadingCount);
  const trailingOffScale = offScale.slice(leadingCount);
  const choiceOrder = [
    ...leadingOffScale.map((choice) => choice.choiceId),
    ...ticks.map((tick) => tick.choiceId),
    ...trailingOffScale.map((choice) => choice.choiceId),
  ];
  const radioOf = (choiceId: string) => {
    const id = inputIdOf(choiceId);
    const radios = groupRef.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    return [...(radios ?? [])].find((radio) => radio.id === id);
  };

  const bandLabelOf = (tick: ScaleSliderTick) =>
    tick.bandIndex === null ? '' : text(bands[tick.bandIndex]!.label);
  // 같은 글자가 칸 글자·타일 이름·구간 이름에서 겹쳐 오면 한 번만 읽는다
  const tickNameOf = (tick: ScaleSliderTick) =>
    [...new Set([text(tick.text), tick.name ? text(tick.name) : '', bandLabelOf(tick)])]
      .filter(Boolean)
      .join(' ');

  /** 포인터 자리의 눈금 — `skipDisabled` 면 비활성 눈금을 건너뛴 가장 가까운 눈금(끄는 손잡이가 서는 자리) */
  const tickAt = (track: HTMLElement, clientX: number, skipDisabled: boolean) =>
    locateTick(track, clientX, skipDisabled ? isTickEnabled : undefined);

  const endGesture = (track: HTMLElement, pointerId: number) => {
    gestureRef.current = null;
    setPreviewIndex(null);
    setDragging(false);
    releasePointer(track, pointerId);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (gestureRef.current !== null || event.button !== 0) return;
    // 잠긴 묶음은 손짓을 받지 않는다 — 트랙은 폼 컨트롤이 아니라 fieldset 이 막아 주지 않는다
    if (isRadioGroupDisabled(groupRef.current)) return;
    const under = tickAt(event.currentTarget, event.clientX, false);
    // 눈금 자리를 알 수 없으면 눈금을 고르지 않는다 — 첫 눈금으로 떨어뜨리면 누르지 않은 답이 찍힌다
    if (under === null) return;
    // 비활성 눈금을 누른 것은 아무것도 고르지 않는다(옆 눈금으로 떨어뜨리면 누르지 않은 답이 찍힌다).
    // 손짓은 받아 둔다 — 거기서 끌기 시작하면 누를 수 있는 눈금에 붙는다
    const index = isTickEnabled(under) ? under : null;
    gestureRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      index,
      dragging: false,
    };
    capturePointer(event.currentTarget, event.pointerId);
    setPreviewIndex(index);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (!gesture.dragging) {
      const kind = classifyScaleSliderGesture({ startX: gesture.startX, currentX: event.clientX });
      if (kind === 'press') return;
      gesture.dragging = true;
      setDragging(true);
    }
    const index = tickAt(event.currentTarget, event.clientX, true);
    if (index === null) return;
    gesture.index = index;
    setPreviewIndex(index);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const index = gesture.dragging
      ? (tickAt(event.currentTarget, event.clientX, true) ?? gesture.index)
      : gesture.index;
    endGesture(event.currentTarget, event.pointerId);
    // 끄는 사이에 잠겼으면 놓아도 답이 되지 않는다
    if (index === null || isRadioGroupDisabled(groupRef.current)) return;
    const choiceId = ticks[index]?.choiceId;
    if (choiceId === undefined) return;
    // 누른 눈금으로 포커스를 옮긴다 — 라벨을 누른 라디오와 같이, 이어서 누르는 화살표가 그 눈금에서 시작한다
    radioOf(choiceId)?.focus({ preventScroll: true });
    // 끌다가 고른 눈금에 다시 놓은 것은 「그대로」다 — 토글을 부르면 답이 풀린다
    if (gesture.dragging && choiceId === selectedChoiceId) return;
    onToggleChoice(choiceId);
  };

  const handlePointerAbort = (event: React.PointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    endGesture(event.currentTarget, event.pointerId);
  };

  // 키보드 — 눈금과 척도 밖 체크를 화면 순서대로 한 줄로 본다. 브라우저의 라디오 묶음 기본 이동은 양끝에서
  // 반대편으로 돌고 Home·End 가 없어 직접 맡는다. 순서는 DOM 이 아니라 모델에서 읽는다.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const from = choiceOrder.findIndex((choiceId) => inputIdOf(choiceId) === target.id);
    // 잠긴 라디오는 포커스를 받지 못해 키가 오지 않지만, 와도 받지 않는다
    if (from < 0 || target.matches(':disabled')) return;

    if (event.key === 'Delete' || event.key === 'Backspace') {
      // 고른 것으로 토글을 불러 푼다 — 고른 것이 없으면(이 척도의 것이 아니어도) 아무 일도 없다
      if (selectedChoiceId === undefined || !choiceOrder.includes(selectedChoiceId)) return;
      if (!isEnabled(selectedChoiceId)) return;
      event.preventDefault();
      onToggleChoice(selectedChoiceId);
      return;
    }

    const move = SCALE_SLIDER_KEY_MOVES[event.key];
    if (move === undefined) return;
    // 옮길 곳이 없어도 기본 동작은 막는다 — 두면 브라우저가 반대편 끝으로 돌려 답을 바꾼다
    event.preventDefault();
    // Home·End 는 척도의 양끝 눈금이다(척도 밖 체크가 아니다). 화살표는 양끝에서 멈춘다.
    // 비활성인 것은 가던 쪽으로 건너뛴다 — 누를 수 없는 눈금에 화살표로 답이 써지면 안 된다
    const firstTick = leadingCount;
    const endTick = leadingCount + count;
    const step = move === 'first' ? 1 : move === 'last' ? -1 : move;
    const start = typeof move === 'string' ? firstTick : 0;
    const end = typeof move === 'string' ? endTick : choiceOrder.length;
    let to = move === 'first' ? firstTick : move === 'last' ? endTick - 1 : from + move;
    while (to >= start && to < end && !isEnabled(choiceOrder[to]!)) to += step;
    if (to < start || to >= end || to === from) return;
    const next = choiceOrder[to]!;
    radioOf(next)?.focus();
    if (next !== selectedChoiceId) onToggleChoice(next);
  };

  /**
   * 눈금·척도 밖 체크의 native radio 에 다는 것 — 같은 묶음 이름, 고름·비활성 상태, 직접 누르기.
   * `tickName` 은 눈금 라디오의 낭독 이름이다(척도 밖 체크는 제 라벨 글자가 이름이라 주지 않는다).
   */
  const radioProps = (choiceId: string, tickName?: string) => ({
    type: 'radio' as const,
    id: inputIdOf(choiceId),
    name: inputName,
    'aria-label': tickName,
    checked: choiceId === selectedChoiceId,
    disabled: !isEnabled(choiceId),
    onChange: NOOP,
    onClick: (event: React.MouseEvent<HTMLInputElement>) => toggleFromRadio(event, choiceId),
  });

  return {
    /** 명단 토큰·인용을 푼 글자 */
    text,
    /**
     * 라디오 묶음 요소에 펼쳐 단다 — 눈금과 척도 밖 체크의 라디오를 전부 품는 요소다(`ref` 까지 들어 있다:
     * 포커스 옮기기와 잠금 읽기가 이 요소 안의 라디오를 찾는다)
     */
    groupProps: {
      ref: groupRef,
      role: 'radiogroup' as const,
      // 이름 — 보이는 제목을 받았으면 그 요소를 가리키고, 아니면 글자다. 둘을 겹쳐 쓰지 않는다
      'aria-labelledby': labelledBy,
      'aria-label': labelledBy ? undefined : label || text(ariaLabel ?? ''),
      // 「다음」 뒤 미충족 필수 — 문구는 문항 단위 안내가 내고, 호스트가 그 요소의 id 를 주면 설명으로 잇는다
      'aria-invalid': invalid || undefined,
      'aria-describedby': ariaDescribedBy || undefined,
      onKeyDown: handleKeyDown,
    },
    /** 묶음 제목 요소에 달 id — 호스트가 준 제목과 함께 가리킬 때만(`labelledBy` 가 있을 때) 단다 */
    headerLabelId,
    labelledBy,
    /** 손짓을 받는 요소(트랙)에 단다 */
    trackHandlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerAbort,
      onLostPointerCapture: handlePointerAbort,
    },
    radioProps,
    inputIdOf,
    /** 눈금 앞에 선 척도 밖 보기 — 화면·DOM 순서로 눈금보다 먼저 그린다 */
    leadingOffScale,
    /** 눈금 뒤에 선 척도 밖 보기 */
    trailingOffScale,
    /** 손잡이가 선 눈금(미리보기가 있으면 그것, 없으면 고른 눈금). 없으면 null */
    shownIndex,
    shownTick,
    shownState,
    stateOf,
    previewing,
    dragging,
    isEnabled,
    isTickEnabled,
    dimClass,
    pressableClass,
    bandLabelOf,
    tickNameOf,
  };
}

export type ScaleSliderController = ReturnType<typeof useScaleSlider>;

/**
 * 묶음 전체가 잠겼는가 — 안쪽 native radio 가 전부 비활성인가. `:disabled` 는 제 `disabled` 속성과 조상
 * `fieldset disabled` 를 함께 본다(이월 잠금은 문항을 감싼 fieldset 이라 prop 으로 오지 않는다). 회색을 그리는
 * CSS 조건(`:not(:has(input:enabled))`)과 같은 사실이다.
 */
function isRadioGroupDisabled(group: HTMLElement | null): boolean {
  if (!group) return false;
  const radios = group.querySelectorAll('input[type="radio"]');
  return radios.length > 0 && [...radios].every((radio) => radio.matches(':disabled'));
}

/** 포인터를 트랙에 붙잡는다 — 트랙 밖으로 나가 놓아도 놓기가 트랙에 온다. 이미 사라진 포인터면 무시한다 */
function capturePointer(element: HTMLElement, pointerId: number) {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // 붙잡지 못해도 트랙 안에서의 누르기·끌기는 그대로 동작한다
  }
}

function releasePointer(element: HTMLElement, pointerId: number) {
  try {
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
  } catch {
    // 이미 풀린 포인터
  }
}
