import { render, screen, waitFor } from '@testing-library/react';
import { ORPCError } from '@orpc/client';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Question, Survey } from '@/types/survey';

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
 * 차단 판정 Q7 — 제출도 지나온 쪽 전체에 「다음」과 같은 순서 · 같은 안내로 막는다.
 * 재접속 복원은 저장된 쪽으로 바로 가서 앞쪽의 변동 확인 · 필수를 다시 지나지 않는다 — 그 상태에서 「제출」.
 */
let questions: Question[] = [];

function createSurvey(overrides: Partial<Survey> = {}): Survey {
  return {
    id: 'survey-tracking',
    title: '추적조사 설문',
    status: 'published',
    currentVersionId: 'version-1',
    groups: [],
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
    createdAt: new Date('2026-08-31T00:00:00.000Z'),
    updatedAt: new Date('2026-08-31T00:00:00.000Z'),
    ...overrides,
  } as Survey;
}

function page1(required: boolean): Question[] {
  return [
    { id: 'q-prior', type: 'text', title: '지난 회차에 답한 질문', required, order: 0 },
    { id: 'q-other', type: 'text', title: '첫 쪽 다른 질문', required, order: 1 },
  ] as Question[];
}
const lastPage = {
  id: 'q-last',
  type: 'text',
  title: '마지막 쪽 질문',
  required: false,
  order: 2,
  pageBreakBefore: true,
} as Question;

/** 마지막 쪽에서 이어 하도록 저장된 응답을 되살린다 */
function resumeOnLastPage(questionResponses: Record<string, unknown>) {
  window.localStorage.setItem('survey-session:survey-tracking:invite:invite-1', 'session-1');
  resume.mockResolvedValue({
    id: 'response-1',
    status: 'in_progress',
    questionResponses,
    currentStepId: 'page:q-last',
    draftSeq: 3,
    resumed: false,
    affectedQuestionIds: [],
  });
}

function renderFlow() {
  render(<SurveyResponseFlow mode="public" surveyIdentifier="survey-tracking" inviteToken="invite-1" />);
}

/** 검증 안내 착지 — 그 문항의 안내 요소로 scrollIntoView 가 불렸는가 */
function landedOnNotice(questionId: string): boolean {
  const calls = (Element.prototype.scrollIntoView as ReturnType<typeof vi.fn>).mock.contexts;
  return calls.some(
    (el) => el instanceof Element && el.getAttribute('data-validation-notice') === questionId,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  window.localStorage.clear();
  useSurveyResponseStore.getState().resetResponseState();
  Element.prototype.scrollIntoView = vi.fn();
  forResponse.mockResolvedValue({
    survey: createSurvey({ questions }),
    versionId: 'version-1',
    control: {
      isPaused: false,
      pausedMessage: null,
      testSession: null,
      testSessionKind: null,
      priorWaveLabel: '2025년 조사',
      changeConfirmEnabled: true,
    },
  });
  attrsLookup.mockResolvedValue({});
  priorAnswersLookup.mockResolvedValue({ 'q-prior': '작년 답' });
  resume.mockResolvedValue(null);
  checkOnEntry.mockResolvedValue({ status: 'ok' });
  stepVisit.mockResolvedValue(undefined);
  saveDraft.mockResolvedValue({ applied: true });
  createWithFirstAnswer.mockResolvedValue({
    kind: 'created',
    id: 'response-1',
    versionId: 'version-1',
    contactTargetId: 'contact-1',
  });
  createBlank.mockResolvedValue({
    kind: 'created',
    id: 'response-1',
    versionId: 'version-1',
    contactTargetId: 'contact-1',
  });
  complete.mockResolvedValue({ id: 'response-1' });
});


describe('제출도 지나온 쪽 전체에 「다음」과 같은 순서 · 같은 안내 (Q7)', () => {
  it('시나리오 A — 앞쪽의 밝히지 않은 변동 확인 문항으로 옮겨져 변동 확인 안내를 본다', async () => {
    questions = [...page1(false), lastPage];
    forResponse.mockResolvedValue({ ...(await forResponse()), survey: createSurvey({ questions }) });
    resumeOnLastPage({ 'q-last': '답' });
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('마지막 쪽 질문');

    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText('지난 회차에 답한 질문')).toBeTruthy();
    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
    await waitFor(() => expect(landedOnNotice('q-prior')).toBe(true));
    expect(complete).not.toHaveBeenCalled();
  });

  it('시나리오 B — 확인 대기인 빈 필수 문항이면 강조만이 아니라 변동 확인 안내가 바로 뜬다', async () => {
    questions = [...page1(true), lastPage];
    forResponse.mockResolvedValue({ ...(await forResponse()), survey: createSurvey({ questions }) });
    resumeOnLastPage({ 'q-other': '답', 'q-last': '답' });
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('마지막 쪽 질문');

    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
    expect(screen.queryByText('필수 질문에 답변해주세요.')).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  });

  it('시나리오 C — 앞쪽의 빠진 필수 전부가 강조되고 하단 안내가 뜨고 검증 안내로 착지한다', async () => {
    questions = [...page1(true), lastPage];
    forResponse.mockResolvedValue({ ...(await forResponse()), survey: createSurvey({ questions }) });
    priorAnswersLookup.mockResolvedValue({});
    resumeOnLastPage({ 'q-last': '답' });
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('마지막 쪽 질문');

    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText('지난 회차에 답한 질문')).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText('필수 질문에 답변해주세요.')).toHaveLength(2));
    expect(screen.getAllByText('* 필수 질문에 답변해주세요').length).toBeGreaterThan(0);
    await waitFor(() => expect(landedOnNotice('q-prior')).toBe(true));
    expect(complete).not.toHaveBeenCalled();
    // 방문 기록은 옮겨 간 쪽까지의 경로로 다시 만든다 — 첫 쪽에는 돌아갈 곳이 없어 「이전」이 서지 않는다
    for (const previous of screen.queryAllByRole('button', { name: /이전/ })) {
      expect((previous as HTMLButtonElement).disabled).toBe(true);
    }
  });
});

describe('제출이 서버에서 실패해 같은 쪽에 남으면 방문 기록은 그대로다 (Q5)', () => {
  const firstPage = { id: 'q-a', type: 'text', title: '첫 쪽 질문', required: false, order: 0, placeholder: '첫 답' } as Question;
  const secondPage = {
    id: 'q-b',
    type: 'text',
    title: '둘째 쪽 질문',
    required: false,
    order: 1,
    placeholder: '둘째 답',
    pageBreakBefore: true,
  } as Question;

  async function useSurvey(qs: Question[]) {
    questions = qs;
    forResponse.mockResolvedValue({ ...(await forResponse()), survey: createSurvey({ questions }) });
    priorAnswersLookup.mockResolvedValue({});
    complete.mockRejectedValue(new ORPCError('BAD_REQUEST', { status: 400 }));
  }

  it('한 쪽짜리 설문 — 제출이 실패해도 「이전」이 켜지지 않는다', async () => {
    await useSurvey([firstPage]);
    const user = userEvent.setup();
    renderFlow();
    await user.type(await screen.findByPlaceholderText('첫 답'), '답');

    await user.click(screen.getByRole('button', { name: /다음/ }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    for (const previous of screen.queryAllByRole('button', { name: /이전/ })) {
      expect((previous as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('여러 쪽 설문 — 제출이 실패한 뒤 「이전」 한 번이 바로 앞 쪽으로 간다', async () => {
    await useSurvey([firstPage, secondPage]);
    const user = userEvent.setup();
    renderFlow();
    await user.type(await screen.findByPlaceholderText('첫 답'), '답');
    await user.click(screen.getByRole('button', { name: /다음/ }));
    await user.type(await screen.findByPlaceholderText('둘째 답'), '답');

    await user.click(screen.getByRole('button', { name: /다음/ }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(screen.getByPlaceholderText('둘째 답')).toBeTruthy();

    const previous = screen.getAllByRole('button', { name: /이전/ }).find((b) => !(b as HTMLButtonElement).disabled);
    expect(previous).toBeTruthy();
    await user.click(previous!);
    expect(await screen.findByPlaceholderText('첫 답')).toBeTruthy();
  });
});
