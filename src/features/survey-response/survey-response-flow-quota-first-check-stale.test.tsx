import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { QuotaGate } from '@/shared/contracts/quota';
import type { Survey } from '@/types/survey';


/**
 * 쿼터 첫 판정을 기다리는 사이 고친 답 — 그 판정은 클릭 때의 답으로 계산한 넘김이다.
 * 기다리는 동안 답이 바뀌었으면 낡은 넘김(분기 · 차단 판정 · 제출)을 버리고 지금 답으로 「다음」을
 * 다시 거친다(쿼터 판정부터). 언어 페이지 자동 넘김의 다시 고름(`LanguageAdvance.isSuperseded`)과 같은 규칙이다.
 */
const {
  stepVisit,
  resume,
  bySlug,
  forResponse,
  attrsLookup,
  createWithFirstAnswer,
  createBlank,
  saveDraft,
  complete,
  checkOnEntry,
  quotaCheck,
} = vi.hoisted(() => ({
  stepVisit: vi.fn(),
  resume: vi.fn(),
  bySlug: vi.fn(),
  forResponse: vi.fn(),
  attrsLookup: vi.fn(),
  createWithFirstAnswer: vi.fn(),
  createBlank: vi.fn(),
  saveDraft: vi.fn(),
  complete: vi.fn(),
  checkOnEntry: vi.fn(),
  quotaCheck: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    surveyBuilder: {
      publicRead: {
        bySlug: (...args: unknown[]) => bySlug(...args),
        byPrivateToken: vi.fn(),
        forResponse: (...args: unknown[]) => forResponse(...args),
      },
    },
    contacts: {
      attrs: { lookup: (...args: unknown[]) => attrsLookup(...args) },
      priorAnswers: { lookup: async () => null },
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
    quota: { check: (...args: unknown[]) => quotaCheck(...args) },
  },
}));

function onePageSurvey(quotaGate: QuotaGate): Survey {
  return {
    id: 'survey-1',
    title: '쿼터 첫 판정 설문',
    status: 'published',
    currentVersionId: 'version-1',
    groups: [],
    questions: [
      { id: 'q1', type: 'text', title: '쿼터 질문', description: '', required: false, order: 0, placeholder: '쿼터 답변' },
      { id: 'q2', type: 'text', title: '이름', description: '', required: true, order: 1, placeholder: '이름 답변' },
    ],
    quotaGate,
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

function renderFlow() {
  return render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

type QuotaResult = { blocked: boolean; closedMessage: string | null };

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  window.localStorage.clear();
  useSurveyResponseStore.getState().resetResponseState();
  Element.prototype.scrollIntoView = vi.fn();
  bySlug.mockResolvedValue({ id: 'survey-1' });
  attrsLookup.mockResolvedValue({});
  stepVisit.mockResolvedValue(undefined);
  saveDraft.mockResolvedValue({ ok: true, applied: true });
  createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
  complete.mockResolvedValue({ id: 'response-1', status: 'completed' });
  forResponse.mockResolvedValue({
    survey: onePageSurvey({ questionIds: ['q1'] }),
    versionId: 'version-1',
    control: { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const mock of [
    stepVisit, resume, bySlug, forResponse, attrsLookup,
    createWithFirstAnswer, createBlank, saveDraft, complete, checkOnEntry, quotaCheck,
  ]) {
    mock.mockReset();
  }
});

/** 두 문항에 답하고 응답 행이 만들어질 때까지 기다린다. */
async function answerBoth() {
  fireEvent.change(await screen.findByPlaceholderText('쿼터 답변'), { target: { value: '서울' } });
  fireEvent.change(screen.getByPlaceholderText('이름 답변'), { target: { value: '홍길동' } });
  await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
}

describe('쿼터 첫 판정을 기다리는 사이 답을 고치면 지금 답으로 다시 넘긴다', () => {
  it('기다리는 사이 필수 답을 지우면 낡은 판정으로 제출하지 않고 필수 안내로 막는다', async () => {
    const first = deferred<QuotaResult>();
    quotaCheck.mockImplementationOnce(() => first.promise);
    quotaCheck.mockResolvedValue({ blocked: false, closedMessage: null });
    renderFlow();
    await answerBoth();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(quotaCheck).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('이름 답변'), { target: { value: '' } });
    await act(async () => {
      first.resolve({ blocked: false, closedMessage: null });
    });

    expect((await screen.findAllByText('필수 질문에 답변해주세요.')).length).toBeGreaterThan(0);
    expect(complete).not.toHaveBeenCalled();
  });

  it('기다리는 사이 고친 답은 지금 답으로 쿼터를 다시 판정한 뒤 그 답으로 제출된다', async () => {
    const first = deferred<QuotaResult>();
    quotaCheck.mockImplementationOnce(() => first.promise);
    quotaCheck.mockResolvedValue({ blocked: false, closedMessage: null });
    renderFlow();
    await answerBoth();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(quotaCheck).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('쿼터 답변'), { target: { value: '부산' } });
    await act(async () => {
      first.resolve({ blocked: false, closedMessage: null });
    });

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(quotaCheck).toHaveBeenCalledTimes(2);
    expect(quotaCheck.mock.calls[1]?.[0]).toMatchObject({ answers: { q1: '부산' } });
    expect(complete.mock.calls[0]?.[0]).toMatchObject({
      data: { questionResponses: { q1: '부산', q2: '홍길동' } },
    });
  });

  it('마감 판정은 기다리는 사이 답을 고쳤어도 따른다 — 서버가 이미 그 응답을 쿼터마감으로 기록했다', async () => {
    const first = deferred<QuotaResult>();
    quotaCheck.mockImplementationOnce(() => first.promise);
    quotaCheck.mockResolvedValue({ blocked: false, closedMessage: null });
    renderFlow();
    await answerBoth();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(quotaCheck).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('쿼터 답변'), { target: { value: '부산' } });
    await act(async () => {
      first.resolve({ blocked: true, closedMessage: '서울 마감' });
    });

    expect(await screen.findByText('서울 마감')).toBeTruthy();
    expect(quotaCheck).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  });

  it('기다리는 사이 화면이 내려가면 돌아온 판정으로 다시 판정하거나 제출하지 않는다', async () => {
    const first = deferred<QuotaResult>();
    quotaCheck.mockImplementationOnce(() => first.promise);
    quotaCheck.mockResolvedValue({ blocked: false, closedMessage: null });
    const { unmount } = renderFlow();
    await answerBoth();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(quotaCheck).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('쿼터 답변'), { target: { value: '부산' } });
    unmount();
    await act(async () => {
      first.resolve({ blocked: false, closedMessage: null });
    });
    await act(async () => {});

    expect(quotaCheck).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  });

  it('답을 고치지 않았으면 쿼터 판정은 한 번이고 그대로 제출된다', async () => {
    const first = deferred<QuotaResult>();
    quotaCheck.mockImplementationOnce(() => first.promise);
    renderFlow();
    await answerBoth();

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(quotaCheck).toHaveBeenCalledTimes(1));
    await act(async () => {
      first.resolve({ blocked: false, closedMessage: null });
    });

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    expect(quotaCheck).toHaveBeenCalledTimes(1);
  });
});
