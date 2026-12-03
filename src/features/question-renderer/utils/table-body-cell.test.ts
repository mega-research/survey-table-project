import { describe, expect, it } from 'vitest';

import type { TableCell } from '@/types/survey';

import { resolveBodyCellPresentation, withInvalidRingShadow } from './table-body-cell';

const cell = (over: Partial<TableCell> = {}): TableCell => ({ id: 'c1', type: 'input', content: '', ...over });

const base = {
  cellIndex: 1,
  gridRow: 3,
  stickyInfo: undefined,
  applyCellBackground: false,
  outlineEdges: undefined,
  invalid: false,
};

describe('resolveBodyCellPresentation — 원본 표 본문 칸의 자리와 모양', () => {
  it('끼운 버튼 줄을 가로지르는 세로 병합 칸은 그 줄까지 덮는다', () => {
    const plain = resolveBodyCellPresentation({ ...base, cell: cell({ rowspan: 2 }) });
    expect(plain.style.gridRow).toBe('3 / span 2');
    const crossing = resolveBodyCellPresentation({
      ...base,
      cell: cell({ rowspan: 2, _gridRowSpanExtra: 1 }),
    });
    expect(crossing.style.gridRow).toBe('3 / span 3');
    // 낭독용 걸침은 저작한 칸 걸침이다
    expect(crossing.rowspan).toBe(2);
  });

  it('위반 칸은 칸 링을 두르고, 보기 그룹 외곽선이 있으면 링 대신 변 표시선을 그린다', () => {
    const ring = resolveBodyCellPresentation({ ...base, cell: cell(), invalid: true });
    expect(ring.className).toContain('ring-red-300');

    const outlined = resolveBodyCellPresentation({
      ...base,
      cell: cell(),
      invalid: true,
      outlineEdges: { top: true, right: false, bottom: true, left: false },
    });
    expect(outlined.className).not.toContain('ring-red-300');
    expect(outlined.style.boxShadow).toContain('inset');
  });

  it('좌측 고정 열은 sticky 이고 마지막 고정 열에 그림자를 둔다 — 외곽선은 그 뒤에 잇는다', () => {
    const stickyInfo = { stickyColCount: 2, leftOffsets: [0, 120], totalWidth: 240 } as never;
    const last = resolveBodyCellPresentation({
      ...base,
      cell: cell(),
      stickyInfo,
      outlineEdges: { top: true, right: false, bottom: false, left: false },
    });
    expect(last.style.position).toBe('sticky');
    expect(last.style.left).toBe(120);
    expect(String(last.style.boxShadow).startsWith('2px 0 4px')).toBe(true);
    expect(String(last.style.boxShadow)).toContain('inset');
  });

  it('마지막 고정 열의 위반 칸은 그림자에 링을 잇는다 — 인라인 그림자가 링 클래스를 덮지 않게', () => {
    const stickyInfo = { stickyColCount: 2, leftOffsets: [0, 120], totalWidth: 240 } as never;
    const lastSticky = resolveBodyCellPresentation({ ...base, cell: cell(), stickyInfo, invalid: true });
    expect(String(lastSticky.style.boxShadow)).toContain('2px 0 4px');
    expect(String(lastSticky.style.boxShadow)).toContain('inset 0 0 0 2px');

    // 그림자가 없는 칸은 링 클래스만으로 보인다
    const plain = resolveBodyCellPresentation({ ...base, cell: cell(), invalid: true });
    expect(plain.style.boxShadow).toBeUndefined();
    expect(plain.className).toContain('ring-red-300');
  });

  it('보기 그룹 한가운데 칸(바깥 변 없음)은 위반이어도 단독 링을 두르지 않는다 — 그룹 외곽선이 대신한다', () => {
    const interior = resolveBodyCellPresentation({
      ...base,
      cell: cell(),
      invalid: true,
      outlineEdges: { top: false, right: false, bottom: false, left: false },
    });
    expect(interior.className).not.toContain('ring-red-300');
    expect(interior.style.boxShadow).toBeUndefined();
  });

  it('withInvalidRingShadow — 인라인 그림자가 있을 때만 링을 잇는다(머리글 입력칸 공용)', () => {
    const plain = { position: 'sticky' as const };
    expect(withInvalidRingShadow(plain)).toBe(plain);
    const boundary = withInvalidRingShadow({ position: 'sticky', boxShadow: '2px 0 4px rgba(0,0,0,0.06)' });
    expect(String(boundary.boxShadow)).toBe(
      '2px 0 4px rgba(0,0,0,0.06), inset 0 0 0 2px var(--color-red-300, #fca5a5)',
    );
  });

  it('행 완료 초록 배경을 칠하지 않는다 — 배경은 늘 흰색이다(2026-08-06 피드백)', () => {
    const { className } = resolveBodyCellPresentation({ ...base, cell: cell() });
    expect(className).toContain('bg-white');
    expect(className).not.toMatch(/bg-green/);
  });
});
