import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ORPCError } from '@orpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Survey } from '@/types/survey';

/**
 * 응답 유실 방지 3단계 — 로컬 초안(`.scratch/response-loss-guard/PRD-stage3.md`, issues 22·23).
 * 미저장 답 대기열이 그 기기의 localStorage 에 함께 적히고, 다시 들어오면 사본이 확실히 더 새것일 때만 되살아난다.
 * localStorage 는 jsdom 실물을 쓴다 — 「다시 들어온다」는 화면을 내렸다 다시 그리는 것으로 흉내 낸다.
 */

const {
  stepVisit,
  resume,
  bySlug,
  byPrivateToken,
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
  byPrivateToken: vi.fn(),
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
        byPrivateToken: (...args: unknown[]) => byPrivateToken(...args),
        forResponse: (...args: unknown[]) => forResponse(...args),
      },
    },
    contacts: {
      attrs: {
        lookup: (...args: unknown[]) => attrsLookup(...args),
      },
      priorAnswers: {
        lookup: async () => null,
      },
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
      duplicate: {
        checkOnEntry: (...args: unknown[]) => checkOnEntry(...args),
      },
    },
    quota: { check: (...args: unknown[]) => quotaCheck(...args) },
  },
}));

const twoPageSurvey = {
  id: 'survey-1',
  title: '로컬 초안 검증 설문',
  status: 'published',
  currentVersionId: 'version-1',
  groups: [],
  questions: [
    {
      id: 'q1',
      type: 'text',
      title: '첫 번째 질문',
      description: '',
      required: false,
      order: 0,
      placeholder: '첫 답변',
    },
    {
      id: 'q-phone',
      type: 'text',
      title: '전화번호',
      description: '',
      required: false,
      order: 1,
      placeholder: '전화번호 입력',
      piiEncrypted: true,
    },
    {
      id: 'q2',
      type: 'text',
      title: '두 번째 질문',
      description: '',
      required: false,
      order: 2,
      placeholder: '둘째 답변',
      pageBreakBefore: true,
    },
  ],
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
  createdAt: new Date('2026-08-20T00:00:00.000Z'),
  updatedAt: new Date('2026-08-20T00:00:00.000Z'),
} as Survey;

const DRAFT_KEY = 'survey-draft:survey-1';
const SESSION_KEY = 'survey-session:survey-1';
const NORMAL_CONTROL = { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null };

function storedDraft(key = DRAFT_KEY): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(key);
  return raw == null ? null : (JSON.parse(raw) as Record<string, unknown>);
}

beforeEach(() => {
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
  bySlug.mockResolvedValue({ id: 'survey-1' });
  attrsLookup.mockResolvedValue({});
  stepVisit.mockResolvedValue(undefined);
  checkOnEntry.mockResolvedValue({ blocked: false });
  resume.mockResolvedValue(null);
  forResponse.mockResolvedValue({ survey: twoPageSurvey, versionId: 'version-1', control: NORMAL_CONTROL });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const mock of [
    stepVisit, resume, bySlug, byPrivateToken, forResponse, attrsLookup,
    createWithFirstAnswer, createBlank, saveDraft, complete, checkOnEntry, quotaCheck,
  ]) {
    mock.mockReset();
  }
});

async function type(placeholder: string, value: string) {
  fireEvent.change(await screen.findByPlaceholderText(placeholder), { target: { value } });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderPublic() {
  return render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
}

describe('로컬 초안 쓰기 — 답을 적으면 그 기기에도 적힌다 (issue 22)', () => {
  it('중간 저장이 실패하는 동안 적은 답이 사본에 있고, 보낸 순번·세션 값·페이지도 적힌다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }));

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));

    const draft = storedDraft();
    expect(draft).toMatchObject({
      v: 1,
      sessionId: createWithFirstAnswer.mock.calls[0]![0].sessionId,
      answers: { q1: '가' },
      knownSeq: saveDraft.mock.calls[0]![0].seq,
    });
    expect(typeof draft?.['stepId']).toBe('string');
  });

  it('중간 저장이 적용되면 그 답이 사본에서 빠지고, 다 빠지면 키가 없다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: true });

    renderPublic();
    await type('첫 답변', '가');
    expect(storedDraft()?.['answers']).toEqual({ q1: '가' });
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(storedDraft()).toBeNull());
  });

  it('응답 시작이 실패해도 세션 값을 먼저 기억하고 사본에 답이 있다', async () => {
    createWithFirstAnswer.mockRejectedValue(new TypeError('Failed to fetch'));

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));

    const sessionId = createWithFirstAnswer.mock.calls[0]![0].sessionId as string;
    expect(window.localStorage.getItem(SESSION_KEY)).toBe(sessionId);
    expect(storedDraft()).toMatchObject({ sessionId, answers: { q1: '가' } });
  });

  it('응답 시작이 일부러 막히면(이미 응답함 등) 세션 값과 사본을 지운다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'blocked', reason: 'device_already_responded' });

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem(SESSION_KEY)).toBeNull());
    expect(storedDraft()).toBeNull();
  });

  it('개인정보 문항 값은 사본에 없고 그 문항 id 만 남는다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new TypeError('Failed to fetch'));

    renderPublic();
    await type('첫 답변', '가');
    await type('전화번호 입력', '010-1234-5678');

    expect(window.localStorage.getItem(DRAFT_KEY)).not.toContain('010-1234-5678');
    expect(storedDraft()).toMatchObject({ answers: { q1: '가' }, piiPending: ['q-phone'] });
  });

  it('제출이 끝나면 사본이 없다', async () => {
    const onePage = { ...twoPageSurvey, questions: [twoPageSurvey.questions[0]!] } as Survey;
    forResponse.mockResolvedValue({ survey: onePage, versionId: 'version-1', control: NORMAL_CONTROL });
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new TypeError('Failed to fetch'));
    complete.mockResolvedValue({ id: 'response-1', status: 'completed' });

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(storedDraft()).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(storedDraft()).toBeNull();
    expect(window.localStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('테스트 링크는 사본을 만들지 않는다', async () => {
    forResponse.mockResolvedValue({
      survey: twoPageSurvey,
      versionId: 'version-1',
      control: { ...NORMAL_CONTROL, testSession: 'valid', testSessionKind: 'anonymous' },
    });
    createWithFirstAnswer.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken="test-tok" />);
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(storedDraft()).toBeNull();
    // 테스트 세션의 세션 값 기억은 지금처럼 성공 뒤다.
    expect(window.localStorage.getItem(SESSION_KEY)).toBeNull();
  });

  it('미리보기는 사본을 만들지 않는다', async () => {
    render(
      <SurveyResponseFlow
        mode="preview"
        surveyIdentifier="preview-local-draft"
        previewContext={{ survey: twoPageSurvey, versionId: 'version-1' }}
      />,
    );
    await type('첫 답변', '가');
    const keys = Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i));
    expect(keys.filter((k) => k?.startsWith('survey-draft:') || k?.startsWith('survey-session:'))).toEqual([]);
  });
});
