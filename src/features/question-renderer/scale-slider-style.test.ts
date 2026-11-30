import { describe, expect, it } from 'vitest';

import {
  SCALE_SLIDER_HEADER_TINT_CLASS,
  SCALE_SLIDER_SIDE_STYLE,
} from '@/features/question-renderer/scale-slider-style';
import type { ScaleSliderSide } from '@/features/question-renderer/utils/scale-slider';

/**
 * 척도 슬라이더의 색 규칙 — 표 안 슬라이더의 머리글 쪽 색은 타일의 평상시 바탕과 같은 단계여야 한다
 * (CONTEXT.md 「표 안 슬라이더」 — 타일 줄이 하던 구실을 머리글이 한다). 두 값이 따로 적혀 있어 갈리지 않게 대조한다.
 */

const SIDES: ScaleSliderSide[] = ['negative', 'neutral', 'positive'];

describe('SCALE_SLIDER_HEADER_TINT_CLASS — 머리글 쪽 색', () => {
  it('쪽마다 타일의 평상시 바탕과 같은 바탕 클래스 하나다', () => {
    for (const side of SIDES) {
      const tileBackgrounds = SCALE_SLIDER_SIDE_STYLE[side].tile.idle
        .split(/\s+/)
        .filter((name) => name.startsWith('bg-'));
      expect(tileBackgrounds, side).toEqual([SCALE_SLIDER_HEADER_TINT_CLASS[side]]);
    }
  });

  it('바탕만 정한다 — 테두리 · 글자색 · 굵기 클래스를 싣지 않는다', () => {
    for (const side of SIDES) {
      expect(SCALE_SLIDER_HEADER_TINT_CLASS[side], side).toMatch(/^bg-[a-z]+-\d+$/);
    }
  });

  it('쪽마다 색이 다르다', () => {
    expect(new Set(SIDES.map((side) => SCALE_SLIDER_HEADER_TINT_CLASS[side])).size).toBe(3);
  });
});
