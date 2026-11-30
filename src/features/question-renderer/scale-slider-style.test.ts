import { describe, expect, it } from 'vitest';

import {
  SCALE_SLIDER_HEADER_TINT_CLASS,
  SCALE_SLIDER_SIDE_STYLE,
} from '@/features/question-renderer/scale-slider-style';
import type { ScaleSliderSide } from '@/features/question-renderer/utils/scale-slider';

/**
 * 척도 슬라이더의 색 규칙 — 표 안 슬라이더의 머리글 쪽 색(CONTEXT.md 「표 안 슬라이더」 — 타일 줄이 하던 구실을
 * 머리글이 한다). 긍정 · 부정은 타일의 평상시 바탕과 같은 단계여야 하고, 중립만 한 톤 진하다 — 타일의 중립
 * 바탕은 머리글의 기본 바탕과 같은 회색이라 그대로 쓰면 「보통」 칸이 쪽 없는 칸과 구별되지 않는다(사용자 결정
 * 2026-11-30). 두 값이 따로 적혀 있어 갈리지 않게 대조한다.
 */

const SIDES: ScaleSliderSide[] = ['negative', 'neutral', 'positive'];

/** 타일의 평상시 바탕 클래스 */
const tileBackgroundsOf = (side: ScaleSliderSide) =>
  SCALE_SLIDER_SIDE_STYLE[side].tile.idle.split(/\s+/).filter((name) => name.startsWith('bg-'));

/** `bg-gray-200` → { hue: 'gray', step: 200 } */
function parseBackground(name: string) {
  const match = /^bg-([a-z]+)-(\d+)$/.exec(name);
  if (!match) throw new Error(`바탕 클래스가 아니다: ${name}`);
  return { hue: match[1]!, step: Number(match[2]) };
}

describe('SCALE_SLIDER_HEADER_TINT_CLASS — 머리글 쪽 색', () => {
  it.each<ScaleSliderSide>(['negative', 'positive'])(
    '%s: 타일의 평상시 바탕과 같은 바탕 클래스 하나다',
    (side) => {
      expect(tileBackgroundsOf(side)).toEqual([SCALE_SLIDER_HEADER_TINT_CLASS[side]]);
    },
  );

  it('중립은 타일의 평상시 바탕과 같은 회색 계열이되 한 톤 진하다 — 머리글의 기본 바탕과 구별된다', () => {
    const [tileBackground] = tileBackgroundsOf('neutral');
    // 타일의 중립 바탕은 두 호스트의 머리글 기본 바탕과 같은 단계다
    expect(tileBackground).toBe('bg-gray-50');
    expect(SCALE_SLIDER_HEADER_TINT_CLASS.neutral).toBe('bg-gray-200');

    const tile = parseBackground(tileBackground!);
    const header = parseBackground(SCALE_SLIDER_HEADER_TINT_CLASS.neutral);
    expect(header.hue).toBe(tile.hue);
    expect(header.step).toBeGreaterThan(tile.step);
  });

  it('슬라이더 타일의 색은 그대로다 — 머리글의 중립만 진해졌다', () => {
    expect(SCALE_SLIDER_SIDE_STYLE.neutral.tile.idle).toBe(
      'border-gray-200 bg-gray-50 text-gray-900',
    );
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
