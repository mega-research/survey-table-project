import { describe, expect, it } from 'vitest';

import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { Question, TableCell } from '@/types/survey';

import {
  resolveChoiceTableRenderedDisplay,
  resolveRenderedTableDisplay,
  resolveRenderedTableDisplayWithSliderShape,
  resolveScaleSliderGroupShape,
  resolveScaleSliderTableLayout,
} from './scale-slider-table-layout';

/**
 * 표 배치 판정 — 「표 안 슬라이더」를 켠 표(CONTEXT.md 「표 안 슬라이더」, 스펙 「2. 표 배치 판정」의 표 일곱 줄).
 *
 * 입력에 문항 설정 하나(`inTable`)가 더해지고, 결과에 **슬라이더 묶음의 모양**이 실린다. 꺼진 표의 네 줄은
 * 기존 테스트(`scale-slider-table-layout.test.ts` · `-rendered-display.test.ts`)가 그대로 지킨다 — 여기서는
 * 켠 표의 세 줄과, 꺼진 표의 모양 값 · 「넘기지 않음 = 꺼짐」을 본다.
 */

const OTHER_MODES = MOBILE_TABLE_DISPLAY_MODES.filter((mode) => mode !== 'row-group-cards');

describe('표 배치 판정 — 스펙의 표 일곱 줄 (배치 × 슬라이더 묶음의 모양)', () => {
  it('① 그려지는 행이 없으면 설정 · 폭 · 표시 방식과 무관하게 지금과 같고 모양이 없다', () => {
    for (const inTable of [false, true]) {
      for (const narrow of [false, true]) {
        for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
          const input = { hasSliderRow: false, inTable, narrow, mobileMode };
          expect(resolveScaleSliderTableLayout(input)).toBe('unchanged');
          expect(resolveScaleSliderGroupShape(input)).toBeNull();
        }
      }
    }
  });

  it('② 꺼짐 · 넓음 — 행 단위 배치, 슬라이더', () => {
    for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
      const input = { hasSliderRow: true, inTable: false, narrow: false, mobileMode };
      expect(resolveScaleSliderTableLayout(input)).toBe('row-wise');
      expect(resolveScaleSliderGroupShape(input)).toBe('slider');
    }
  });

  it('③ 꺼짐 · 좁음 · 행 단위 그룹 카드 — 그 카드 안, 슬라이더', () => {
    const input = {
      hasSliderRow: true,
      inTable: false,
      narrow: true,
      mobileMode: 'row-group-cards',
    } as const;
    expect(resolveScaleSliderTableLayout(input)).toBe('row-group-cards');
    expect(resolveScaleSliderGroupShape(input)).toBe('slider');
  });

  it('④ 꺼짐 · 좁음 · 그 밖 — 행 단위 배치, 슬라이더', () => {
    for (const mobileMode of OTHER_MODES) {
      const input = { hasSliderRow: true, inTable: false, narrow: true, mobileMode };
      expect(resolveScaleSliderTableLayout(input)).toBe('row-wise');
      expect(resolveScaleSliderGroupShape(input)).toBe('slider');
    }
  });

  it('⑤ 켜짐 · 넓음 — 표시 방식과 무관하게 원본 표(격자), 표 안 트랙', () => {
    for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
      const input = { hasSliderRow: true, inTable: true, narrow: false, mobileMode };
      expect(resolveScaleSliderTableLayout(input)).toBe('grid');
      expect(resolveScaleSliderGroupShape(input)).toBe('in-table-track');
    }
  });

  it('⑥ 켜짐 · 좁음 · 행 단위 그룹 카드 — 그 카드 안, 척도 막대', () => {
    const input = {
      hasSliderRow: true,
      inTable: true,
      narrow: true,
      mobileMode: 'row-group-cards',
    } as const;
    expect(resolveScaleSliderTableLayout(input)).toBe('row-group-cards');
    expect(resolveScaleSliderGroupShape(input)).toBe('scale-bar');
  });

  it('⑦ 켜짐 · 좁음 · 그 밖 — 행 단위 배치, 척도 막대', () => {
    for (const mobileMode of OTHER_MODES) {
      const input = { hasSliderRow: true, inTable: true, narrow: true, mobileMode };
      expect(resolveScaleSliderTableLayout(input)).toBe('row-wise');
      expect(resolveScaleSliderGroupShape(input)).toBe('scale-bar');
    }
  });

  it('설정을 넘기지 않으면 꺼진 것이다 — 기존 호출부의 결과가 그대로다', () => {
    for (const hasSliderRow of [false, true]) {
      for (const narrow of [false, true]) {
        for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
          const base = { hasSliderRow, narrow, mobileMode };
          const off = { ...base, inTable: false };
          expect(resolveScaleSliderTableLayout(base)).toBe(resolveScaleSliderTableLayout(off));
          expect(resolveScaleSliderGroupShape(base)).toBe(resolveScaleSliderGroupShape(off));
          expect(resolveRenderedTableDisplay(base)).toEqual(resolveRenderedTableDisplay(off));
        }
      }
    }
  });
});

describe('지금 유효한 표시 방식 — 표 안 슬라이더를 켠 표', () => {
  it('넓은 화면은 격자 표다 — 유효한 방식은 저작 값, 화면을 정하는 방식은 없다(슬라이더 없는 표와 같다)', () => {
    for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
      expect(
        resolveRenderedTableDisplay({ hasSliderRow: true, inTable: true, narrow: false, mobileMode }),
      ).toEqual({ layout: 'grid', mode: mobileMode, activeMode: null });
    }
  });

  it('좁은 화면의 배치는 꺼진 표와 같다 — 달라지는 것은 모양뿐이다', () => {
    for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
      const base = { hasSliderRow: true, narrow: true, mobileMode };
      expect(resolveRenderedTableDisplay({ ...base, inTable: true })).toEqual(
        resolveRenderedTableDisplay({ ...base, inTable: false }),
      );
    }
  });

  it('모양까지 싣는 판정은 표시 방식 판정에 모양 하나를 더한 것이다 — 두 값이 갈리지 않는다', () => {
    for (const hasSliderRow of [false, true]) {
      for (const inTable of [false, true]) {
        for (const narrow of [false, true]) {
          for (const mobileMode of MOBILE_TABLE_DISPLAY_MODES) {
            const input = { hasSliderRow, inTable, narrow, mobileMode };
            expect(resolveRenderedTableDisplayWithSliderShape(input)).toEqual({
              ...resolveRenderedTableDisplay(input),
              sliderGroupShape: resolveScaleSliderGroupShape(input),
            });
          }
        }
      }
    }
  });
});

const NAMES = ['매우 불만족', '불만족', '보통', '만족', '매우 만족'];
const CIRC = ['①', '②', '③', '④', '⑤'];

function choiceTable(extra: Partial<Question>, editCell: (cell: TableCell) => TableCell = (c) => c) {
  return {
    id: 'q1',
    type: 'radio',
    title: '만족도',
    required: false,
    order: 0,
    tableColumns: [
      { id: 'item', label: '구분' },
      ...NAMES.map((label, n) => ({ id: `s${n}`, label })),
    ],
    tableRowsData: [
      {
        id: 'r1',
        label: '주차',
        cells: [
          { id: 'r1-item', type: 'text', content: '주차' },
          ...CIRC.map((content, n) =>
            editCell({
              id: `r1-sat${n}`,
              type: 'choice_opt',
              content,
              choiceLabel: NAMES[n]!,
            }),
          ),
        ],
      },
    ],
    ...extra,
  } as unknown as Question;
}
const inGroup = (cell: TableCell): TableCell => ({ ...cell, choiceGroupId: 'g-sat' });
const SAT_GROUP = { id: 'g-sat', groupKey: 'rad1', type: 'radio' as const, label: '만족도' };

describe('보기 소스 표 — 호스트 밖(문항 카드)이 읽는 유효한 표시 방식', () => {
  it('문항의 표 안 슬라이더를 읽는다 — 넓은 화면은 격자 표, 좁은 화면은 꺼진 표와 같다', () => {
    const on = choiceTable(
      {
        mobileTableDisplayMode: 'axis-cards',
        scaleSliderInTable: true,
        choiceGroups: [{ ...SAT_GROUP, scaleSlider: 'positive-right' }],
      },
      inGroup,
    );
    expect(resolveChoiceTableRenderedDisplay(on, false)).toEqual({
      layout: 'grid',
      mode: 'axis-cards',
      activeMode: null,
    });
    expect(resolveChoiceTableRenderedDisplay(on, true).activeMode).toBe('row-wise-scale');
  });

  it('그룹 없는 라디오 표(문항 설정으로 켠 슬라이더)도 같다', () => {
    const on = choiceTable({ scaleSlider: 'positive-left', scaleSliderInTable: true });
    expect(resolveChoiceTableRenderedDisplay(on, false).layout).toBe('grid');
    expect(resolveChoiceTableRenderedDisplay(on, false).activeMode).toBeNull();
  });

  it('슬라이더로 그려지는 행이 없으면 켜 두어도 아무 일이 없다', () => {
    const plain = choiceTable(
      { mobileTableDisplayMode: 'axis-cards', choiceGroups: [SAT_GROUP] },
      inGroup,
    );
    const on = { ...plain, scaleSliderInTable: true } as Question;
    for (const narrow of [false, true]) {
      expect(resolveChoiceTableRenderedDisplay(on, narrow)).toEqual(
        resolveChoiceTableRenderedDisplay(plain, narrow),
      );
    }
  });

  it('꺼진 값(false · 없음)은 지금과 같다', () => {
    const base = choiceTable(
      { choiceGroups: [{ ...SAT_GROUP, scaleSlider: 'positive-right' }] },
      inGroup,
    );
    const off = { ...base, scaleSliderInTable: false } as Question;
    for (const narrow of [false, true]) {
      expect(resolveChoiceTableRenderedDisplay(off, narrow)).toEqual(
        resolveChoiceTableRenderedDisplay(base, narrow),
      );
      expect(resolveChoiceTableRenderedDisplay(base, narrow).activeMode).toBe('row-wise-scale');
    }
  });
});
