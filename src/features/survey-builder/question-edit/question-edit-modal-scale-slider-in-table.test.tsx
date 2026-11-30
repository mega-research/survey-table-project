import { useState } from 'react';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { ensureSurveyMock, createQuestionMock, updateQuestionMock } = vi.hoisted(() => ({
  ensureSurveyMock: vi.fn(),
  createQuestionMock: vi.fn(),
  updateQuestionMock: vi.fn(),
}));

vi.mock('@/features/survey-builder/question-edit/question-basic-tab', () => ({
  QuestionBasicTab: () => null,
}));
vi.mock('@/features/survey-builder/condition/question-condition-editor', () => ({
  QuestionConditionEditor: () => null,
}));
vi.mock('@/features/survey-builder/question-edit/table-validation-editor', () => ({
  TableValidationEditor: () => null,
}));
vi.mock('@/features/survey-builder/hooks/use-ensure-survey-in-db', () => ({
  useEnsureSurveyInDb: () => ensureSurveyMock,
}));
// 옵션 value 리매핑이 있을 때만 호출되는 설문 저장 플로우 — 이 테스트는 렌더/저장 경로만 보므로 stub.
vi.mock('@/features/survey-builder/hooks/use-survey-sync', () => ({
  useSurveySync: () => ({ saveSurvey: vi.fn() }),
}));
vi.mock('@/shared/lib/rpc', () => ({
  client: {
    surveyBuilder: {
      questions: { create: createQuestionMock, update: updateQuestionMock },
    },
  },
}));
import { QuestionEditModal } from '@/features/survey-builder/question-edit/question-edit-modal';
import { useSurveyBuilderStore } from '@/features/survey-builder/stores/survey-store';

/**
 * 문항 편집 모달 — 표 안 슬라이더(`scaleSliderInTable`)의 저장 · 취소.
 *
 * 스위치는 표 에디터가 스토어에 바로 쓰고(silentUpdateQuestion) 문항 편집 폼은 이 값을 갖지 않는다. 그래서
 * 저장할 때 스토어 값을 payload 에 합쳐야 하고(빠뜨리면 켠 값이 조용히 버려진다), 취소하면 열기 전 값으로
 * 되돌려야 한다 — 모바일 표시 설정과 같은 이중 상태 경로다.
 */

function seedSurvey(extra: Record<string, unknown> = {}) {
  useSurveyBuilderStore.getState().setSurvey({
    id: 's1',
    title: 't',
    description: '',
    slug: '',
    privateToken: 'tok',
    groups: [],
    questions: [
      {
        id: 'q1',
        surveyId: 's1',
        type: 'table',
        title: '표 질문',
        required: false,
        order: 0,
        tableColumns: [],
        tableRowsData: [],
        ...extra,
      },
    ],
    lookups: [],
    settings: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
}

function getQuestion() {
  return useSurveyBuilderStore
    .getState()
    .currentSurvey.questions.find((question) => question.id === 'q1');
}

function ModalHarness() {
  const [isOpen, setIsOpen] = useState(true);
  return (
    <QuestionEditModal
      questionId={isOpen ? 'q1' : null}
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
    />
  );
}

/** 표 에디터의 스위치가 스토어에 바로 쓰는 경로를 재현한다 */
function writeFromTableEditor(value: boolean) {
  act(() => {
    useSurveyBuilderStore.getState().silentUpdateQuestion('q1', { scaleSliderInTable: value });
  });
}

describe('QuestionEditModal — 표 안 슬라이더', () => {
  beforeEach(() => {
    ensureSurveyMock.mockResolvedValue(undefined);
    createQuestionMock.mockResolvedValue({ id: 'q1' });
    updateQuestionMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('표 에디터가 스토어에 켠 값이 저장 payload 에 실린다', async () => {
    seedSurvey();
    render(<ModalHarness />);

    writeFromTableEditor(true);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(updateQuestionMock).toHaveBeenCalled());
    expect(updateQuestionMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scaleSliderInTable: true }) }),
    );
    expect(getQuestion()?.scaleSliderInTable).toBe(true);
  });

  it('끈 값(false)이 옛 값으로 되돌아가지 않고 저장된다', async () => {
    seedSurvey({ scaleSliderInTable: true });
    render(<ModalHarness />);

    writeFromTableEditor(false);
    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(updateQuestionMock).toHaveBeenCalled());
    expect(updateQuestionMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scaleSliderInTable: false }) }),
    );
    expect(getQuestion()?.scaleSliderInTable).toBe(false);
  });

  it('건드리지 않은 문항은 켜 둔 값이 저장을 지나도 남는다', async () => {
    seedSurvey({ scaleSliderInTable: true });
    render(<ModalHarness />);

    fireEvent.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(updateQuestionMock).toHaveBeenCalled());
    expect(updateQuestionMock).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ scaleSliderInTable: true }) }),
    );
    expect(getQuestion()?.scaleSliderInTable).toBe(true);
  });

  it('취소하면 없던 값은 없던 채로 돌아간다', () => {
    seedSurvey();
    render(<ModalHarness />);

    writeFromTableEditor(true);
    expect(getQuestion()?.scaleSliderInTable).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    expect(Object.hasOwn(getQuestion() ?? {}, 'scaleSliderInTable')).toBe(false);
  });

  it('취소하면 켜 둔 값은 켜진 채로 돌아간다', () => {
    seedSurvey({ scaleSliderInTable: true });
    render(<ModalHarness />);

    writeFromTableEditor(false);
    fireEvent.click(screen.getByRole('button', { name: '취소' }));

    expect(getQuestion()?.scaleSliderInTable).toBe(true);
  });
});
