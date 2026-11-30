import { describe, expect, it } from 'vitest';

import {
  resolveNearestScaleSliderTick,
  resolveScaleSliderTickByColumns,
  type ScaleSliderTickColumn,
} from './scale-slider-drag';

/**
 * 표 안 트랙의 끌기 계산 — **포인터가 든 열**의 눈금을 정한다(CONTEXT.md 「표 안 슬라이더」). 표의 열 폭이 곧
 * 눈금 간격이라 같은 폭 전제를 쓰지 않고, 넓은 열의 가장자리를 눌러도 옆 열의 눈금으로 넘어가지 않는다.
 * 같은 폭 트랙의 판정(resolveNearestScaleSliderTick)은 옆 파일 scale-slider-drag.test.ts 가 지킨다.
 */

// 열 폭이 서로 다른 표 — 60 · 60 · 200 · 60 · 60px 다섯 열이 100px 에서 시작한다.
// 열 경계는 100 · 160 · 220 · 420 · 480 · 540, 열 가운데는 130 · 190 · 320 · 450 · 510
const EDGES = [100, 160, 220, 420, 480, 540];
const columnsOf = (edges: number[]): ScaleSliderTickColumn[] =>
  edges.slice(0, -1).map((left, n) => ({ left, right: edges[n + 1]! }));
const UNEVEN = columnsOf(EDGES);
const at = (x: number, isTickEnabled?: (index: number) => boolean) =>
  resolveScaleSliderTickByColumns({ x, columns: UNEVEN, isTickEnabled });

describe('resolveScaleSliderTickByColumns — 포인터가 든 열의 눈금', () => {
  it('열 가운데는 그 열의 눈금이다', () => {
    expect([130, 190, 320, 450, 510].map((x) => at(x))).toEqual([0, 1, 2, 3, 4]);
  });

  it('넓은 열의 가장자리를 누르면 그 열의 눈금이다 — 옆 좁은 열의 가운데가 더 가까워도 넘어가지 않는다', () => {
    // 넓은 가운데 열(220~420)의 왼쪽 가장자리 — 왼쪽 열의 가운데(190)가 제 가운데(320)보다 가깝지만 제 열이다
    expect(at(221)).toBe(2);
    expect(at(230)).toBe(2);
    expect(at(254)).toBe(2);
    // 오른쪽 가장자리도 같다 — 넷째 눈금(450)이 더 가까워도 셋째 열 안이다
    expect(at(386)).toBe(2);
    expect(at(419)).toBe(2);
  });

  it('좁은 열의 가장자리도 그 열의 눈금이다', () => {
    expect(at(161)).toBe(1);
    expect(at(219)).toBe(1);
    expect(at(421)).toBe(3);
    expect(at(479)).toBe(3);
  });

  it('같은 폭으로 나눈 판정과는 답이 다르다 — 열 폭이 다른 표에서 같은 폭 전제를 쓰면 눈금이 어긋난다', () => {
    // 440px 을 다섯으로 같게 나누면 칸 폭 88px 이라 370 은 넷째 칸(364~452)이다. 실제로는 셋째 열(220~420) 안이다
    const evenly = resolveNearestScaleSliderTick({
      x: 370,
      trackLeft: 100,
      trackWidth: 440,
      tickCount: 5,
    });
    expect(evenly).toBe(3);
    expect(at(370)).toBe(2);
  });

  it('열 경계 바로 위는 오른쪽 열의 눈금이다', () => {
    expect(at(160)).toBe(1);
    expect(at(220)).toBe(2);
    expect(at(420)).toBe(3);
    expect(at(480)).toBe(4);
  });

  it('양끝 밖은 양끝 눈금으로 붙는다', () => {
    expect(at(-500)).toBe(0);
    expect(at(99)).toBe(0);
    expect(at(100)).toBe(0);
    expect(at(540)).toBe(4);
    expect(at(9000)).toBe(4);
  });

  it('열 사이에 틈이 있으면 틈은 왼쪽 열에 든다 — 어느 자리도 눈금 없이 남지 않는다', () => {
    const gapped: ScaleSliderTickColumn[] = [
      { left: 0, right: 40 },
      { left: 50, right: 90 },
    ];
    const gappedAt = (x: number) => resolveScaleSliderTickByColumns({ x, columns: gapped });
    expect([39, 40, 45, 49, 50].map(gappedAt)).toEqual([0, 0, 0, 0, 1]);
  });

  it('포인터가 든 열의 눈금을 누를 수 없으면 열 가운데 거리로 가장 가까운 누를 수 있는 눈금이다', () => {
    const disabled = new Set([2]);
    const enabled = (index: number) => !disabled.has(index);
    // 넓은 가운데 열 위 — 왼쪽 눈금(190)과 오른쪽 눈금(450) 가운데 가까운 쪽
    expect(at(300, enabled)).toBe(1);
    expect(at(340, enabled)).toBe(3);
    // 똑같이 멀면 오른쪽이다
    expect(at(320, enabled)).toBe(3);
    // 누를 수 있는 눈금의 열 위는 그 열 그대로다 — 가장자리여도 옆으로 넘어가지 않는다
    expect(at(130, enabled)).toBe(0);
    expect(at(219, enabled)).toBe(1);
    expect(at(421, enabled)).toBe(3);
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

  it('열 자리를 알 수 없으면 눈금을 정하지 않는다 — 배치 전에는 모든 열이 폭 0 으로 같은 자리에 재진다', () => {
    const none = (columns: ScaleSliderTickColumn[], x = 10) =>
      resolveScaleSliderTickByColumns({ x, columns });
    expect(none([])).toBeNull();
    // 폭 0
    expect(none(Array.from({ length: 5 }, () => ({ left: 0, right: 0 })))).toBeNull();
    expect(none([{ left: 100, right: 160 }, { left: 160, right: 160 }])).toBeNull();
    // 뒤집힌 열
    expect(none([{ left: 160, right: 100 }])).toBeNull();
    // 순서가 늘지 않는다
    expect(none([{ left: 100, right: 160 }, { left: 100, right: 160 }])).toBeNull();
    expect(none([{ left: 160, right: 220 }, { left: 100, right: 160 }])).toBeNull();
    // 잴 수 없는 값
    expect(none([{ left: 100, right: Number.NaN }])).toBeNull();
    expect(none([{ left: Number.NEGATIVE_INFINITY, right: 160 }])).toBeNull();
    expect(none(UNEVEN, Number.NaN)).toBeNull();
  });

  it('눈금이 하나뿐이면 그 눈금이다', () => {
    const single = [{ left: 20, right: 60 }];
    expect(resolveScaleSliderTickByColumns({ x: -3, columns: single })).toBe(0);
    expect(resolveScaleSliderTickByColumns({ x: 40, columns: single })).toBe(0);
    expect(resolveScaleSliderTickByColumns({ x: 900, columns: single })).toBe(0);
  });

  it('같은 폭 열에서는 같은 폭 판정과 같은 답이다 — 칸 경계가 곧 열 경계다', () => {
    const even = columnsOf([100, 200, 300, 400, 500, 600]);
    const xs = [100, 199, 200, 201, 430, 600, 5000];
    expect(xs.map((x) => resolveScaleSliderTickByColumns({ x, columns: even }))).toEqual(
      xs.map((x) =>
        resolveNearestScaleSliderTick({ x, trackLeft: 100, trackWidth: 500, tickCount: 5 }),
      ),
    );
  });
});
