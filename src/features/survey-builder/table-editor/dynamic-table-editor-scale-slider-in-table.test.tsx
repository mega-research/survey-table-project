import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DynamicTableEditor } from '@/features/survey-builder/table-editor/dynamic-table-editor';
import type { ChoiceGroup, Question, TableCell, TableColumn, TableRow } from '@/types/survey';

/**
 * 표 에디터의 「PC 에서는 표 그대로 두기」 스위치 — 표 안 슬라이더(CONTEXT.md 「표 안 슬라이더」).
 *
 * 스위치는 척도 슬라이더가 켜진 표(표 문항 · 보기 소스 표)에서만 보이고, 값은 스토어의 문항 필드
 * (`scaleSliderInTable`)에 참 · 거짓으로 바로 쓰인다 — 모바일 표시 설정과 같은 경로(silentUpdateQuestion)다.
 */

const store = vi.hoisted(() => ({
  question: null as unknown,
  silentUpdateQuestion: (() => {}) as (id: string, patch: Record<string, unknown>) => void,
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
      silentUpdateQuestion: store.silentUpdateQuestion,
    }),
}));

vi.mock('@/features/survey-builder/stores/ui-store', () => ({
  useSurveyUIStore: <T,>(selector: (state: { editingQuestionId: string | null }) => T) =>
    selector({ editingQuestionId: 'q1' }),
}));

const columns: TableColumn[] = Array.from({ length: 6 }, (_, n) => ({
  id: `col${n}`,
  label: n === 0 ? '항목' : `${n}`,
  width: 100,
}));

const scaleRow = (groupId: string | undefined): TableRow => ({
  id: 'r1',
  label: '회의실 지원',
  cells: [
    { id: 'r1-item', type: 'text', content: '회의실 지원' },
    ...['①', '②', '③', '④', '⑤'].map(
      (content, n): TableCell => ({
        id: `r1-c${n}`,
        type: 'choice_opt',
        content,
        ...(groupId ? { choiceGroupId: groupId } : {}),
      }),
    ),
  ],
});

const sliderGroup: ChoiceGroup = {
  id: 'g1',
  groupKey: 'rad1',
  type: 'radio',
  label: '만족도',
  scaleSlider: 'positive-right',
};

function renderEditor(
  question: Partial<Question>,
  rows: TableRow[],
  props: Partial<Parameters<typeof DynamicTableEditor>[0]> = {},
) {
  const silentUpdateQuestion = vi.fn();
  store.question = { id: 'q1', title: 'Q', required: false, order: 1, ...question };
  store.silentUpdateQuestion = silentUpdateQuestion;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DynamicTableEditor columns={columns} rows={rows} onTableChange={() => {}} {...props} />
    </QueryClientProvider>,
  );
  return silentUpdateQuestion;
}

const inTableSwitch = () => screen.queryByRole('switch', { name: 'PC 에서는 표 그대로 두기' });

describe('DynamicTableEditor — 표 안 슬라이더 스위치', () => {
  afterEach(cleanup);

  it('슬라이더 그룹이 있는 표 문항: 스위치가 보이고 켜면 참이 쓰인다', () => {
    const silentUpdateQuestion = renderEditor({ type: 'table', choiceGroups: [sliderGroup] }, [
      scaleRow('g1'),
    ]);
    expect(inTableSwitch()).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(inTableSwitch()!);
    expect(silentUpdateQuestion).toHaveBeenCalledWith('q1', { scaleSliderInTable: true });
  });

  it('켜 둔 문항: 켜진 채로 보이고 끄면 거짓이 쓰인다 — 키를 지우지 않는다', () => {
    const silentUpdateQuestion = renderEditor(
      { type: 'table', choiceGroups: [sliderGroup], scaleSliderInTable: true },
      [scaleRow('g1')],
    );
    expect(inTableSwitch()).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(inTableSwitch()!);
    expect(silentUpdateQuestion).toHaveBeenCalledWith('q1', { scaleSliderInTable: false });
  });

  it('슬라이더 그룹이 있는 보기 소스 표(라디오 문항)에도 보인다', () => {
    renderEditor({ type: 'radio', choiceGroups: [sliderGroup] }, [scaleRow('g1')]);
    expect(inTableSwitch()).toBeInTheDocument();
  });

  it('그룹 없는 보기 소스 표는 문항 편집 폼의 슬라이더 방향이 켜져 있을 때 보인다', () => {
    renderEditor({ type: 'radio', choiceGroups: [] }, [scaleRow(undefined)]);
    expect(inTableSwitch()).toBeNull();
    cleanup();

    const silentUpdateQuestion = renderEditor({ type: 'radio', choiceGroups: [] }, [scaleRow(undefined)], {
      questionScaleSlider: 'positive-left',
    });
    fireEvent.click(inTableSwitch()!);
    expect(silentUpdateQuestion).toHaveBeenCalledWith('q1', { scaleSliderInTable: true });
  });

  it('슬라이더 설정이 없는 표에는 없다 — 값이 남아 있어도 스위치만 사라진다', () => {
    const { scaleSlider: _direction, ...tiles } = sliderGroup;
    renderEditor({ type: 'table', choiceGroups: [tiles], scaleSliderInTable: true }, [scaleRow('g1')]);
    expect(inTableSwitch()).toBeNull();
  });
});
