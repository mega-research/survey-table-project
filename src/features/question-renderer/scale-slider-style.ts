import type { ScaleSliderShownState } from '@/features/question-renderer/hooks/use-scale-slider';
import type { ScaleSliderSide } from '@/features/question-renderer/utils/scale-slider';

/**
 * 척도 슬라이더의 **색과 글자 규칙** — 두 얼굴(타일 줄 + 트랙 `scale-slider.tsx` · 표 안 트랙
 * `scale-slider-in-table.tsx`)이 같은 값을 쓴다. 얼굴마다 색을 따로 정하면 같은 답이 화면에 따라 다른 색이 된다.
 * 색 계열은 척도 막대와 같다(붉은색 · 회색 · 푸른색). 표 안 슬라이더의 머리글 쪽 색(두 호스트의 머리글 렌더가
 * 입힌다)도 여기서 나온다.
 */

export interface ScaleSliderSideStyle {
  /** 채움 — 답이 정해진 뒤 */
  fill: string;
  /** 채움 — 끄는 중(흐리게) */
  fillPreview: string;
  /** 손잡이 테두리 */
  thumb: string;
  /** 끄는 중 손잡이 둘레의 테 */
  thumbHalo: string;
  /** 타일 — 상태별 바탕·테두리·글자 */
  tile: Readonly<Record<ScaleSliderShownState, string>>;
  /** 점 타일의 동그라미 — 상태별 */
  dot: Readonly<Record<ScaleSliderShownState, string>>;
  /** 고른 값 표시 · 이름 목록의 고른 줄 */
  pill: string;
  /** 강조 글자(고른 눈금 글자 · 글자로만 두는 구간 이름) */
  text: string;
}

/** 쪽 색 — 척도 막대와 같은 계열(붉은색 · 회색 · 푸른색) */
export const SCALE_SLIDER_SIDE_STYLE: Readonly<Record<ScaleSliderSide, ScaleSliderSideStyle>> = {
  negative: {
    fill: 'bg-red-600',
    fillPreview: 'bg-red-300',
    thumb: 'border-red-600',
    thumbHalo: 'ring-red-200',
    tile: {
      idle: 'border-red-100 bg-red-50 text-gray-900',
      preview: 'border-red-200 bg-red-100 text-gray-900',
      selected: 'border-red-600 bg-red-100 text-red-700 ring-1 ring-red-600 ring-inset',
    },
    dot: {
      idle: 'border-[1.5px] border-gray-500',
      preview: 'border-[1.5px] border-red-400',
      selected: 'border-[5px] border-red-600',
    },
    pill: 'bg-red-50 text-red-700',
    text: 'text-red-700',
  },
  neutral: {
    fill: 'bg-gray-500',
    fillPreview: 'bg-gray-300',
    thumb: 'border-gray-500',
    thumbHalo: 'ring-gray-200',
    tile: {
      idle: 'border-gray-200 bg-gray-50 text-gray-900',
      preview: 'border-gray-300 bg-gray-100 text-gray-900',
      selected: 'border-gray-600 bg-gray-100 text-gray-900 ring-1 ring-gray-600 ring-inset',
    },
    dot: {
      idle: 'border-[1.5px] border-gray-500',
      preview: 'border-[1.5px] border-gray-500',
      selected: 'border-[5px] border-gray-600',
    },
    pill: 'bg-gray-100 text-gray-800',
    text: 'text-gray-900',
  },
  positive: {
    fill: 'bg-blue-600',
    fillPreview: 'bg-blue-300',
    thumb: 'border-blue-600',
    thumbHalo: 'ring-blue-200',
    tile: {
      idle: 'border-blue-100 bg-blue-50 text-gray-900',
      preview: 'border-blue-200 bg-blue-100 text-gray-900',
      selected: 'border-blue-600 bg-blue-100 text-blue-700 ring-1 ring-blue-600 ring-inset',
    },
    dot: {
      idle: 'border-[1.5px] border-gray-500',
      preview: 'border-[1.5px] border-blue-400',
      selected: 'border-[5px] border-blue-600',
    },
    pill: 'bg-blue-50 text-blue-700',
    text: 'text-blue-700',
  },
};

/**
 * 표 안 슬라이더의 **머리글 쪽 색** — 쪽이 정해진 머리글 칸의 바탕(CONTEXT.md 「표 안 슬라이더」). 행마다 타일
 * 줄을 그리지 않는 대신 머리글이 쪽을 알리므로 긍정 · 부정은 **타일의 평상시 바탕과 같은 단계**다(위
 * `tile.idle` 의 바탕 — 둘이 갈리지 않게 옆 테스트가 대조한다). **중립만 한 톤 진하다**(`gray-200`): 타일의 중립
 * 바탕(`gray-50`)은 두 호스트의 머리글 기본 바탕과 같은 색이라 그대로 쓰면 「보통」 칸이 쪽 없는 칸(질문 ·
 * 「모름」)과 구별되지 않고, 한 단계(`gray-100`)로는 거의 차이가 나지 않는다(사용자 결정 2026-11-30). 슬라이더
 * 타일의 색(위 표)과 좁은 화면 막대의 띠 색은 이 값을 읽지 않는다.
 * 바탕만 바꾼다: 머리글의 테두리 · 글자색 · 굵기는 그대로 둔다. 머리글 칸의 기본 바탕 클래스 뒤에 클래스 병합
 * (`cn`)으로 붙여 덮는다 — 불투명한 색이라 좌측 고정 머리글 칸의 뒤가 비치지 않는다.
 * 어느 칸이 어느 쪽인지는 utils/scale-slider-header-sides 가 정한다.
 */
export const SCALE_SLIDER_HEADER_TINT_CLASS: Readonly<Record<ScaleSliderSide, string>> = {
  negative: 'bg-red-50',
  neutral: 'bg-gray-200',
  positive: 'bg-blue-50',
};

/**
 * 글자 접힘 — 낱말 단위로 접고(한국어 어절 보존), 한 낱말이 칸보다 길면 글자에서 끊는다. 조상의 설정을 물려받지
 * 않게 줄바꿈 허용까지 직접 적는다. 중국어판에서는 globals.css 가 `break-keep` 을 풀어 글자 단위가 된다.
 * 영어·베트남어의 긴 낱말은 `lang` 이 달린 자리에서 붙임표로 끊긴다.
 *
 * `overflow-wrap` 은 `wrap-break-word` 로 적는다 — 같은 뜻의 `break-words` 는 클래스 병합(tailwind-merge)이
 * `break-keep` 과 같은 묶음으로 보고 한쪽을 지운다(어절 보존이 조용히 빠진다).
 */
export const SCALE_SLIDER_WRAP_CLASS = 'whitespace-normal break-keep wrap-break-word hyphens-auto';

/**
 * 고른 것의 강제 색 모드 표시 — 바탕색과 box-shadow 가 사라지는 모드에서 고른 타일·줄이 굵은 글자만으로
 * 남지 않게 테두리를 그린다.
 */
export const SCALE_SLIDER_FORCED_COLORS_SELECTED_CLASS =
  'forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]';

/**
 * 잠긴 묶음 — 누를 수 있는 라디오가 하나도 없으면 회색으로 그리고 포인터를 받지 않는다. 조건을 CSS 가 안쪽
 * 라디오에서 읽으므로 문항을 감싼 fieldset 이 잠기면 prop 없이, 다시 그리지 않고 따라간다.
 */
export const SCALE_SLIDER_LOCKED_CLASS =
  '[&:not(:has(input:enabled))]:pointer-events-none [&:not(:has(input:enabled))]:grayscale';
