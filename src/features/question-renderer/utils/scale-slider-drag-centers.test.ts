import { describe, expect, it } from 'vitest';

import {
  resolveNearestScaleSliderTick,
  resolveNearestScaleSliderTickByCenters,
} from './scale-slider-drag';

/**
 * 표 안 트랙의 끌기 계산 — 눈금 열의 **실제 가운데 자리**에서 가장 가까운 눈금을 정한다
 * (CONTEXT.md 「표 안 슬라이더」). 표의 열 폭이 곧 눈금 간격이라 같은 폭 전제를 쓰지 않는다.
 * 같은 폭 트랙의 판정(resolveNearestScaleSliderTick)은 옆 파일 scale-slider-drag.test.ts 가 지킨다.
 */

// 열 폭이 서로 다른 표 — 60 · 60 · 200 · 60 · 60px 다섯 열이 100px 에서 시작한다.
// 열 경계는 100 · 160 · 220 · 420 · 480 · 540, 열 가운데는 130 · 190 · 320 · 450 · 510
const UNEVEN = [130, 190, 320, 450, 510];
const at = (x: number, isTickEnabled?: (index: number) => boolean) =>
  resolveNearestScaleSliderTickByCenters({ x, centers: UNEVEN, isTickEnabled });

describe('resolveNearestScaleSliderTickByCenters — 열 가운데 기준 가장 가까운 눈금', () => {
  it('눈금 바로 위는 그 눈금이다', () => {
    expect(UNEVEN.map((x) => at(x))).toEqual([0, 1, 2, 3, 4]);
  });

  it('열 폭이 달라도 가까운 쪽 가운데가 이긴다 — 넓은 열의 가장자리는 옆의 좁은 열 눈금에 더 가깝다', () => {
    // 넓은 가운데 열(220~420) 안이지만 왼쪽 열의 가운데(190)가 제 가운데(320)보다 가깝다
    expect(at(230)).toBe(1);
    expect(at(254)).toBe(1);
    expect(at(256)).toBe(2);
    // 오른쪽 가장자리도 같다 — 384 가 넷째 눈금(450)과의 한가운데(385) 바로 왼쪽이다
    expect(at(384)).toBe(2);
    expect(at(386)).toBe(3);
  });

  it('같은 폭으로 나눈 판정과는 답이 다르다 — 열 폭이 다른 표에서 같은 폭 전제를 쓰면 눈금이 어긋난다', () => {
    // 440px 을 다섯으로 같게 나누면 칸 폭 88px 이라 370 은 넷째 칸(364~452)이다.
    // 실제 열로는 셋째 눈금(320)이 넷째 눈금(450)보다 가깝다
    const evenly = resolveNearestScaleSliderTick({
      x: 370,
      trackLeft: 100,
      trackWidth: 440,
      tickCount: 5,
    });
    expect(evenly).toBe(3);
    expect(at(370)).toBe(2);
  });

  it('두 눈금 사이 정확히 한가운데는 오른쪽 눈금이다', () => {
    expect(at(160)).toBe(1);
    expect(at(255)).toBe(2);
    expect(at(385)).toBe(3);
    expect(at(480)).toBe(4);
  });

  it('양끝 밖은 양끝 눈금으로 붙는다', () => {
    expect(at(-500)).toBe(0);
    expect(at(99)).toBe(0);
    expect(at(541)).toBe(4);
    expect(at(9000)).toBe(4);
  });

  it('누를 수 없는 눈금은 건너뛰고 포인터에서 가장 가까운 누를 수 있는 눈금이다', () => {
    const disabled = new Set([2]);
    const enabled = (index: number) => !disabled.has(index);
    // 넓은 가운데 열 위 — 왼쪽 눈금(190)과 오른쪽 눈금(450) 가운데 가까운 쪽
    expect(at(300, enabled)).toBe(1);
    expect(at(340, enabled)).toBe(3);
    // 똑같이 멀면 오른쪽이다
    expect(at(320, enabled)).toBe(3);
    // 누를 수 있는 눈금 위는 그대로다
    expect(at(130, enabled)).toBe(0);
  });

  it('한쪽 끝이 전부 누를 수 없으면 남은 쪽의 가장 가까운 눈금이다', () => {
    const onlyRight = (index: number) => index >= 3;
    expect(at(100, onlyRight)).toBe(3);
    const onlyLeft = (index: number) => index <= 1;
    expect(at(600, onlyLeft)).toBe(1);
  });

  it('누를 수 있는 눈금이 하나도 없으면 눈금을 정하지 않는다', () => {
    expect(at(300, () => false)).toBeNull();
  });

  it('열 자리를 알 수 없으면 눈금을 정하지 않는다 — 배치 전에는 모든 열이 같은 자리로 재진다', () => {
    const none = (centers: number[], x = 10) =>
      resolveNearestScaleSliderTickByCenters({ x, centers });
    expect(none([])).toBeNull();
    expect(none([0, 0, 0, 0, 0])).toBeNull();
    expect(none([130, 190, 190, 450])).toBeNull();
    expect(none([130, Number.NaN, 320])).toBeNull();
    expect(none([130, 190, Number.POSITIVE_INFINITY])).toBeNull();
    expect(none(UNEVEN, Number.NaN)).toBeNull();
  });

  it('눈금이 하나뿐이면 그 눈금이다', () => {
    expect(resolveNearestScaleSliderTickByCenters({ x: -3, centers: [40] })).toBe(0);
  });

  it('같은 폭 열에서는 같은 폭 판정과 같은 답이다 — 칸 경계가 곧 두 가운데의 한가운데다', () => {
    const even = [150, 250, 350, 450, 550];
    const evenAt = (x: number) => resolveNearestScaleSliderTickByCenters({ x, centers: even });
    expect([100, 199, 200, 201, 430, 600, 5000].map(evenAt)).toEqual([0, 0, 1, 1, 3, 4, 4]);
  });
});
