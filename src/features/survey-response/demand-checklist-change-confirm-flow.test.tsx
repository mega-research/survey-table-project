import { render, screen } from '@testing-library/react';

import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Question, QuestionGroup, Survey } from '@/types/survey';

const {
  forResponse,
  attrsLookup,
  priorAnswersLookup,
  resume,
  stepVisit,
  createWithFirstAnswer,
  saveDraft,
  complete,
  createBlank,
  checkOnEntry,
} = vi.hoisted(() => ({
  forResponse: vi.fn(),
  attrsLookup: vi.fn(),
  priorAnswersLookup: vi.fn(),
  resume: vi.fn(),
  stepVisit: vi.fn(),
  createWithFirstAnswer: vi.fn(),
  saveDraft: vi.fn(),
  complete: vi.fn(),
  createBlank: vi.fn(),
  checkOnEntry: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// 조사표 판(PDF.js)은 jsdom 에서 열 수 없다 — 오른쪽 체크리스트만 보는 테스트라 빈 판으로 대체.
vi.mock('@/features/survey-response/response-document-pane', () => ({
  ResponseDocumentPane: () => <div data-testid="document-pane" />,
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    surveyBuilder: {
      publicRead: {
        bySlug: vi.fn(),
        byPrivateToken: vi.fn(async () => null),
        forResponse: (...args: unknown[]) => forResponse(...args),
      },
    },
    contacts: {
      attrs: { lookup: (...args: unknown[]) => attrsLookup(...args) },
      priorAnswers: { lookup: (...args: unknown[]) => priorAnswersLookup(...args) },
    },
    surveyResponse: {
      lifecycle: {
        stepVisit: (...args: unknown[]) => stepVisit(...args),
        resume: (...args: unknown[]) => resume(...args),
      },
      response: {
        createWithFirstAnswer: (...args: unknown[]) => createWithFirstAnswer(...args),
        createBlank: (...args: unknown[]) => createBlank(...args),
        saveDraft: (...args: unknown[]) => saveDraft(...args),
        complete: (...args: unknown[]) => complete(...args),
      },
      duplicate: { checkOnEntry: (...args: unknown[]) => checkOnEntry(...args) },
    },
    quota: { check: vi.fn() },
  },
}));

/**
 * 조사표 분할 화면의 판단 항목은 변동 확인 대상이 아니다(차단 판정 후속 Q2 — 12/04 사용자 결정).
 * 판단 줄은 「같음 / 달라짐」 컨트롤을 그리지 않으므로, 이월 값이 있어도 「다음」 · 제출을 막지 않는다.
 * 분할이 아닌 쪽의 일반 문항은 그대로 변동 확인을 받는다.
 */
const judgementOptions = [
  { id: 'j1-need', value: '1', label: '필요함' },
  { id: 'j1-drop', value: '2', label: '필요하지 않음' },
];
const groups: QuestionGroup[] = [{ id: 'g-block', surveyId: 'survey-demand', name: '블록 A', order: 0 }];
const questions: Question[] = [
  {
    id: 'q-j1',
    type: 'radio',
    title: '첫 판단 문항',
    required: false,
    order: 0,
    groupId: 'g-block',
    questionCode: 'J1',
    options: judgementOptions,
  },
  { id: 'q-j1-opinion', type: 'textarea', title: '첫 판단 문항 의견', required: false, order: 1, groupId: 'g-block', questionCode: 'J1_T' },
  { id: 'q-after', type: 'text', title: '조사표 다음 질문', required: false, order: 2, pageBreakBefore: true },
] as Question[];

function createSurvey(): Survey {
  return {
    id: 'survey-demand',
    title: '문항 수요조사',
    status: 'published',
    currentVersionId: 'version-1',
    groups,
    questions,
    settings: {
      isPublic: true,
      allowMultipleResponses: true,
      showProgressBar: true,
      shuffleQuestions: false,
      requireLogin: false,
      thankYouMessage: '감사합니다.',
      requireInviteToken: false,
    },
    lookups: [],
    createdAt: new Date('2026-12-04T00:00:00.000Z'),
    updatedAt: new Date('2026-12-04T00:00:00.000Z'),
  } as Survey;
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  window.localStorage.clear();
  useSurveyResponseStore.getState().resetResponseState();
  Element.prototype.scrollIntoView = vi.fn();
  forResponse.mockResolvedValue({
    survey: createSurvey(),
    versionId: 'version-1',
    control: {
      isPaused: false,
      pausedMessage: null,
      testSession: null,
      testSessionKind: null,
      priorWaveLabel: '2025년 조사',
      changeConfirmEnabled: true,
    },
    documentView: {
      url: 'https://example.test/doc.pdf',
      pageCount: 1,
      anchors: [{ ownerKind: 'question', ownerId: 'q-j1', page: 1, x: 0, y: 0, w: 1, h: 1 }],
    },
  });
  attrsLookup.mockResolvedValue({});
  priorAnswersLookup.mockResolvedValue({ 'q-j1': '1', 'q-j1-opinion': '작년 의견', 'q-after': '작년 답' });
  resume.mockResolvedValue(null);
  checkOnEntry.mockResolvedValue({ status: 'ok' });
  stepVisit.mockResolvedValue(undefined);
  saveDraft.mockResolvedValue({ applied: true });
  createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1', versionId: 'version-1', contactTargetId: 'contact-1' });
  createBlank.mockResolvedValue({ kind: 'created', id: 'response-1', versionId: 'version-1', contactTargetId: 'contact-1' });
  complete.mockResolvedValue({ id: 'response-1' });
});

describe('조사표 분할 화면의 판단 항목은 변동 확인 대상이 아니다', () => {
  it('이월 값이 있는 판단 항목에서 「다음」이 막히지 않는다 — 다음 쪽의 일반 문항은 변동 확인을 받는다', async () => {
    const user = userEvent.setup();
    render(<SurveyResponseFlow mode="public" surveyIdentifier="survey-demand" inviteToken="invite-1" />);
    await screen.findByText('첫 판단 문항');
    expect(screen.getByTestId('document-pane')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: '필요하지 않음' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText('조사표 다음 질문')).toBeTruthy();
    expect(screen.queryByText(/변동 여부를 선택해주세요/)).toBeNull();

    await user.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
    expect(complete).not.toHaveBeenCalled();
  });
});
