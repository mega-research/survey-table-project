import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SCALE_BAR_FALLBACK_MESSAGES } from '@/features/survey-builder/lib/scale-bar-diagnostics';
import { DynamicTableEditor } from '@/features/survey-builder/table-editor/dynamic-table-editor';
import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 에디터가 표 안 슬라이더의 안내 · 경고를 편집 중인 표 구조로 낸다(CONTEXT.md 「표 안 슬라이더」).
 *
 * 스위치(문항 값 `scaleSliderInTable`)를 켠 표에서만 — 배치 안내가 「PC 는 표, 휴대폰은 막대」로 바뀌고,
 * 휴대폰에서 막대로 못 그리는 묶음(13눈금)과 좌측 고정 열 때문에 PC 에서 트랙이 서지 않는 행을 경고한다.
 * 슬라이더로도 못 그리는 묶음은 막대 경고를 중복해 내지 않는다.
 */

const store = vi.hoisted(() => ({
  question: null as unknown,
}));

vi.mock('@/features/survey-builder/stores/survey-store', () => ({
  useSurveyBuilderStore: <T,>(
    selector: (state: {
      currentSurvey: { questions: unknown[] };
      silentUpdateQuestion: (id: string, patch: Record<string, unknown>) => void;
    }) => T,
  ) =>
    selector({
      currentSurvey: { questions: [store.question] },
      silentUpdateQuestion: () => {},
    }),
}));

vi.mock('@/features/survey-builder/stores/ui-store', () => ({
  useSurveyUIStore: <T,>(selector: (state: { editingQuestionId: string | null }) => T) =>
    selector({ editingQuestionId: 'q1' }),
}));

/** 구분 열 + 척도 열 13개 */
const SCALE_WIDTH = 13;
const columns: TableColumn[] = [
  { id: 'item', label: '구분', width: 190 },
  ...Array.from({ length: SCALE_WIDTH }, (_, n) => ({ id: `s${n}`, label: `${n}점`, width: 40 })),
];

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
        return edit({ id: `${id}-c${n}`, type: 'choice_opt', content: `${n}`, choiceGroupId: 'g1' }, n);
      }),
    ],
  };
}

/** 슬라이더로도 막대로도 그려진다 */
const five = scaleRow('r5', '주차 편의', 5);
/** 슬라이더로는 그려지지만 막대(12칸 상한)로는 못 그린다 */
const thirteen = scaleRow('r13', '추천 의향', 13);
/** 상세 기재 보기가 끼어 슬라이더로도 못 그린다 */
const sliderFallback = scaleRow('rf', '기타 시설', 5, (cell, n) =>
  n === 4 ? { ...cell, allowTextInput: true } : cell,
);

const sliderGroup: ChoiceGroup = {
  id: 'g1',
  groupKey: 'rad1',
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
};

function renderEditor(question: Partial<Question>, rows: TableRow[]) {
  store.question = {
    id: 'q1',
    title: 'Q',
    required: false,
    order: 1,
    type: 'table',
    choiceGroups: [sliderGroup],
    ...question,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DynamicTableEditor columns={columns} rows={rows} onTableChange={() => {}} />
    </QueryClientProvider>,
  );
}

const note = () => screen.getByTestId('scale-slider-layout-note');
const barAlert = () =>
  screen
    .queryByText(/휴대폰에서는 척도 막대로 그릴 수 없는 행이 있어/)
    ?.closest<HTMLElement>('[role="alert"]') ?? null;
const stickyAlert = () =>
  screen
    .queryByText(/PC 에서 슬라이더가 아니라 원본 칸으로 그려지는 행이 있습니다/)
    ?.closest<HTMLElement>('[role="alert"]') ?? null;

afterEach(cleanup);

describe('DynamicTableEditor — 표 안 슬라이더의 배치 안내', () => {
  it('켠 문항: 「PC 는 표 그대로, 휴대폰은 척도 막대」로 알린다', () => {
    renderEditor({ scaleSliderInTable: true }, [five]);
    expect(note()).toHaveTextContent(
      'PC 에서는 표를 그대로 두고 척도 칸만 슬라이더로, 휴대폰에서는 척도 막대로 그립니다.',
    );
  });

  it('끈 문항: 지금의 문구 그대로다', () => {
    renderEditor({ scaleSliderInTable: false }, [five]);
    expect(note()).toHaveTextContent('척도 슬라이더가 켜져 있어 웹과 모바일 모두 행 단위로 그려집니다.');
  });
});

describe('DynamicTableEditor — 휴대폰 막대 폴백 경고', () => {
  it('13눈금 묶음이 있는 표: 켜면 행 이름 · 이유와 함께 나온다', () => {
    renderEditor({ scaleSliderInTable: true }, [five, thirteen]);
    expect(barAlert()).toHaveTextContent(SCALE_BAR_FALLBACK_MESSAGES['cell-count']);
    expect(barAlert()).toHaveTextContent('(행: 추천 의향)');
    expect(barAlert()).not.toHaveTextContent('주차 편의');
  });

  it('끄면 나오지 않는다', () => {
    renderEditor({ scaleSliderInTable: false }, [five, thirteen]);
    expect(barAlert()).toBeNull();
  });

  it('값이 없는 문항(기존 설문)에도 나오지 않는다', () => {
    renderEditor({}, [five, thirteen]);
    expect(barAlert()).toBeNull();
  });

  it('「행 단위 그룹 카드」를 고른 표에서도 나온다', () => {
    renderEditor({ scaleSliderInTable: true, mobileTableDisplayMode: 'row-group-cards' }, [
      five,
      thirteen,
    ]);
    expect(barAlert()).toHaveTextContent('(행: 추천 의향)');
  });

  it('슬라이더로도 못 그리는 묶음은 막대 경고를 내지 않는다', () => {
    renderEditor({ scaleSliderInTable: true }, [five, sliderFallback]);
    expect(barAlert()).toBeNull();
  });

  it('막대로 다 그려지는 표에는 없다', () => {
    renderEditor({ scaleSliderInTable: true }, [five]);
    expect(barAlert()).toBeNull();
  });
});

describe('DynamicTableEditor — 좌측 고정 열 경고', () => {
  it('고정 열 2개가 척도 열까지 들어온 켠 표: 그 행들과 고칠 곳을 알린다', () => {
    renderEditor({ scaleSliderInTable: true, stickyColumnCount: 2 }, [five, sliderFallback]);
    expect(stickyAlert()).toHaveTextContent('좌측 고정 열이 척도 열까지 들어와 있습니다');
    // 슬라이더로 못 그리는 행은 고정 열과 무관하게 원본 칸이라 세지 않는다
    expect(stickyAlert()).toHaveTextContent('(행: 주차 편의)');
  });

  it.each([null, 0, 1])('고정 열 %s: 척도 열이 고정 영역 밖이라 경고가 없다', (stickyColumnCount) => {
    renderEditor({ scaleSliderInTable: true, stickyColumnCount }, [five]);
    expect(stickyAlert()).toBeNull();
  });

  it('끈 표에는 없다', () => {
    renderEditor({ scaleSliderInTable: false, stickyColumnCount: 2 }, [five]);
    expect(stickyAlert()).toBeNull();
  });
});
