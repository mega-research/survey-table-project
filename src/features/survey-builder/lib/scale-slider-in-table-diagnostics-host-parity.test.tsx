import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { InteractiveTableResponse } from '@/features/question-renderer/interactive-table-response';
import {
  type ScaleSliderInTableInput,
  diagnoseSliderBarFallbacks,
  diagnoseStickyBlockedSliderTracks,
} from '@/features/survey-builder/lib/scale-slider-in-table-diagnostics';
import { MOBILE_TABLE_DISPLAY_MODES } from '@/types/mobile-table-display';
import type { ChoiceGroup, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 안 슬라이더의 빌더 경고 ↔ 응답 화면 — 같은 표를 응답 호스트(표 문항)로 실제로 그려, 빌더가 경고한 행과
 * 화면에서 막대 · 트랙이 서지 않은 행이 같은지 대조한다(CONTEXT.md 「표 안 슬라이더」).
 *
 * 순수 함수끼리의 대조는 옆 파일(`scale-slider-in-table-diagnostics.test.ts`)에 있다. 여기는 호스트의 배선까지
 * 거친 결과를 본다. 창 폭은 matchMedia 로 흉내 낸다(휴대폰 390 · PC 1280).
 */

vi.mock('@/features/question-renderer/contact-attrs-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/question-renderer/contact-attrs-context')>()),
  useContactAttrs: () => ({}),
  useAnswerQuotes: () => ({}),
}));

const PHONE = 390;
const DESKTOP = 1280;

let viewportWidth = PHONE;
function matchesQuery(query: string): boolean {
  const min = /\(min-width:\s*(\d+)px\)/.exec(query);
  const max = /\(max-width:\s*(\d+)px\)/.exec(query);
  if (min && viewportWidth < Number(min[1])) return false;
  if (max && viewportWidth > Number(max[1])) return false;
  return true;
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      get matches() {
        return matchesQuery(query);
      },
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});
beforeEach(() => {
  viewportWidth = PHONE;
});

/** 구분 열 + 척도 열 13개 */
const SCALE_WIDTH = 13;
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...Array.from({ length: SCALE_WIDTH }, (_, n) => ({ id: `s${n}`, label: `${n}점`, width: 40 })),
];

/** 행마다 제 보기 그룹(`g-<행 id>`)을 둔다 — 화면에서 묶음을 행별로 찾을 수 있게 */
function scaleRow(
  id: string,
  label: string,
  count: number,
  edit: (cell: TableCell, n: number) => TableCell = (cell) => cell,
): TableRow {
  return {
    id,
    label,
    cells: [
      { id: `${id}-item`, type: 'text', content: label },
      ...Array.from({ length: SCALE_WIDTH }, (_, n): TableCell => {
        if (n >= count) return { id: `${id}-pad${n}`, type: 'text', content: '' };
        return edit(
          { id: `${id}-c${n}`, type: 'choice_opt', content: `${n}`, choiceGroupId: `g-${id}` },
          n,
        );
      }),
    ],
  };
}

const rows: TableRow[] = [
  // 슬라이더로도 막대로도 그려진다
  scaleRow('r5', '주차 편의', 5),
  // 슬라이더로는 그려지지만 막대(12칸 상한)로는 못 그린다
  scaleRow('r13', '추천 의향', 13),
  // 눈금 12 + 척도 밖 보기 1 — 막대는 척도 밖 칸도 세어 13칸이다
  scaleRow('r12', '재이용 의향', 13, (cell, n) =>
    n === 12 ? { ...cell, excludeFromMean: true } : cell,
  ),
  // 상세 기재 보기가 끼어 슬라이더로도 못 그린다
  scaleRow('rf', '기타 시설', 5, (cell, n) => (n === 4 ? { ...cell, allowTextInput: true } : cell)),
];
/** 슬라이더로 그려지는 행 — 막대 · 트랙이 설 수 있는 행 */
const SLIDER_ROWS = rows.filter((row) => row.id !== 'rf');

const choiceGroups: ChoiceGroup[] = rows.map((row) => ({
  id: `g-${row.id}`,
  groupKey: `sat_${row.id}`,
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
}));

type HostProps = React.ComponentProps<typeof InteractiveTableResponse>;

function draw(extra: Partial<HostProps> = {}) {
  return render(
    <InteractiveTableResponse
      questionId="q1"
      columns={columns}
      rows={rows}
      choiceGroups={choiceGroups}
      mobileDrilldownOmitLeadingColumns={1}
      scaleSliderInTable
      value={{}}
      onChange={() => {}}
      {...extra}
    />,
  );
}

function builderInput(extra: Partial<ScaleSliderInTableInput> = {}): ScaleSliderInTableInput {
  return {
    rows,
    columns,
    choiceGroups,
    ungroupedSelectionType: null,
    inTable: true,
    mobileMode: 'auto',
    hideColumnLabels: false,
    omitLeadingColumns: 1,
    ...extra,
  };
}

const barOf = (rowId: string) => screen.queryByTestId(`choice-group-scale-bar-g-${rowId}`);
const trackOf = (rowId: string) => screen.queryByTestId(`scale-slider-g-${rowId}`);

describe('휴대폰 막대 폴백 경고 ↔ 응답 화면(표 문항, 좁은 화면)', () => {
  it.each(MOBILE_TABLE_DISPLAY_MODES)(
    '표시 방식 %s: 빌더가 경고한 행에만 막대가 서지 않는다',
    (mobileMode) => {
      const warned = diagnoseSliderBarFallbacks(builderInput({ mobileMode })).flatMap(
        (issue) => issue.rowLabels,
      );
      expect(warned).toEqual(['추천 의향', '재이용 의향']);

      draw({ mobileTableDisplayMode: mobileMode });
      for (const row of SLIDER_ROWS) {
        expect(barOf(row.id) !== null, row.label).toBe(!warned.includes(row.label!));
      }
      // 슬라이더로도 못 그리는 행은 막대가 없지만 막대 경고의 몫이 아니다(슬라이더 폴백 경고가 알린다)
      expect(barOf('rf')).toBeNull();
      expect(warned).not.toContain('기타 시설');
    },
  );

  it('끈 표: 빌더 경고가 없고 화면에도 막대가 없다(슬라이더다)', () => {
    expect(diagnoseSliderBarFallbacks(builderInput({ inTable: false }))).toEqual([]);
    draw({ scaleSliderInTable: false });
    for (const row of SLIDER_ROWS) {
      expect(barOf(row.id), row.label).toBeNull();
      expect(trackOf(row.id), row.label).not.toBeNull();
    }
  });
});

describe('좌측 고정 열 경고 ↔ 응답 화면(표 문항, 넓은 화면)', () => {
  beforeEach(() => {
    viewportWidth = DESKTOP;
  });

  it.each([null, 0, 1, 2, 3])('고정 열 %s: 빌더가 경고한 행에만 트랙이 서지 않는다', (count) => {
    const warned = diagnoseStickyBlockedSliderTracks(builderInput({ stickyColumnCount: count }));
    // 척도는 둘째 열부터라 고정 열이 둘 이상일 때만 걸린다
    expect(warned).toEqual(
      count !== null && count >= 2 ? SLIDER_ROWS.map((row) => row.label) : [],
    );

    draw({ stickyColumnCount: count });
    for (const row of SLIDER_ROWS) {
      expect(trackOf(row.id) !== null, row.label).toBe(!warned.includes(row.label!));
    }
  });
});
