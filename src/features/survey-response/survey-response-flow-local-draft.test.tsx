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
      baseSeq: 0,
      sentSeqs: [saveDraft.mock.calls[0]![0].seq],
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

function seedDraft(overrides: Record<string, unknown> = {}, key = DRAFT_KEY) {
  window.localStorage.setItem(
    key,
    JSON.stringify({
      v: 1,
      sessionId: 'sess-1',
      versionId: 'version-1',
      baseSeq: 3,
      sentSeqs: [],
      stepId: 'page:q1',
      piiPending: [],
      savedAt: Date.now(),
      answers: { q1: '기기' },
      ...overrides,
    }),
  );
}

function openRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'response-1',
    status: 'in_progress',
    resumed: false,
    questionResponses: { q1: '서버' },
    currentStepId: 'page:q1',
    draftSeq: 3,
    ...overrides,
  };
}

describe('로컬 초안 복원 — 다시 들어왔을 때 (issue 23)', () => {
  beforeEach(() => {
    window.localStorage.setItem(SESSION_KEY, 'sess-1');
    saveDraft.mockResolvedValue({ ok: true, applied: true });
  });

  it('사본이 없는 기존 응답자는 지금과 똑같이 서버 답으로 이어 가고, 아무것도 다시 보내지 않는다', async () => {
    resume.mockResolvedValue(openRow());

    renderPublic();
    expect(await screen.findByDisplayValue('서버')).toBeInTheDocument();
    await advance(6_000);
    expect(saveDraft).not.toHaveBeenCalled();
    expect(storedDraft()).toBeNull();
    expect(window.localStorage.getItem(SESSION_KEY)).toBe('sess-1');
  });

  it('서버의 마지막 순번이 이 기기와 맞춘 순번이면 사본 답이 보이고, 다음 중간 저장이 더 큰 순번으로 올린다', async () => {
    seedDraft({ baseSeq: 3 });
    resume.mockResolvedValue(openRow({ draftSeq: 3 }));

    renderPublic();
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(saveDraft.mock.calls[0]![0]).toMatchObject({
      responseId: 'response-1',
      answers: expect.objectContaining({ q1: '기기' }),
    });
    expect(saveDraft.mock.calls[0]![0].seq).toBeGreaterThan(3);
    await waitFor(() => expect(storedDraft()).toBeNull());
  });

  it('서버의 마지막 순번이 이 기기의 것이 아니면(다른 기기가 더 저장) 서버 답만 보이고 사본은 지워진다', async () => {
    seedDraft({ baseSeq: 3, sentSeqs: [450] });
    resume.mockResolvedValue(openRow({ draftSeq: 4 }));

    renderPublic();
    expect(await screen.findByDisplayValue('서버')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('기기')).toBeNull();
    expect(storedDraft()).toBeNull();
    await advance(6_000);
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it('재개가 종결을 돌려주면 사본을 지우고 되살리지 않는다', async () => {
    seedDraft();
    resume.mockResolvedValue(openRow({ status: 'completed' }));

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(storedDraft()).toBeNull());
    expect(screen.queryByDisplayValue('기기')).toBeNull();
  });

  it('서버에 응답이 없으면 사본 답이 보이고, 다음 입력의 응답 시작이 사본의 세션 값을 쓴다', async () => {
    seedDraft({ baseSeq: 0 });
    resume.mockResolvedValue(null);
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-9' });

    renderPublic();
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
    expect(window.localStorage.getItem(SESSION_KEY)).toBe('sess-1');

    await type('첫 답변', '기기2');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(createWithFirstAnswer.mock.calls[0]![0]).toMatchObject({ sessionId: 'sess-1' });
  });

  it('사본이 없고 서버에도 응답이 없으면 지금처럼 세션 값을 정리한다', async () => {
    resume.mockResolvedValue(null);

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem(SESSION_KEY)).toBeNull());
  });

  it('재배포로 없어진 문항의 사본 답은 다시 보내지 않는다', async () => {
    seedDraft({ answers: { 'q-gone': '옛 답', q1: '기기' } });
    resume.mockResolvedValue(openRow());

    renderPublic();
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(saveDraft.mock.calls[0]![0].answers).not.toHaveProperty('q-gone');
  });

  it('사본의 마지막 페이지에서 열고, 못 보낸 개인정보 칸이 있으면 그 칸의 페이지부터 연다', async () => {
    seedDraft({ stepId: 'page:q2', answers: { q2: '둘째 기기' } });
    resume.mockResolvedValue(openRow());
    const first = renderPublic();
    expect(await screen.findByDisplayValue('둘째 기기')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('첫 답변')).toBeNull();
    first.unmount();

    useSurveyResponseStore.getState().resetResponseState();
    window.localStorage.setItem(SESSION_KEY, 'sess-1');
    seedDraft({ stepId: 'page:q2', answers: { q2: '둘째 기기' }, piiPending: ['q-phone'] });
    renderPublic();
    expect(await screen.findByPlaceholderText('전화번호 입력')).toHaveValue('');
    expect(screen.queryByPlaceholderText('둘째 답변')).toBeNull();
  });

  it('공개 링크에서 다른 세션의 사본은 쓰지 않는다', async () => {
    seedDraft({ sessionId: 'sess-old' });
    resume.mockResolvedValue(openRow());

    renderPublic();
    expect(await screen.findByDisplayValue('서버')).toBeInTheDocument();
    expect(storedDraft()).toBeNull();
  });
});

const tableSurvey = {
  ...twoPageSurvey,
  questions: [
    {
      id: 'q-table',
      type: 'table',
      title: '연락처 표',
      description: '',
      required: false,
      order: 0,
      tableColumns: [
        { id: 'col-phone', label: '전화' },
        { id: 'col-age', label: '나이' },
      ],
      tableRowsData: [
        {
          id: 'r1',
          label: '본인',
          cells: [
            { id: 'c-phone', content: '', type: 'input', piiEncrypted: true },
            { id: 'c-age', content: '', type: 'input' },
          ],
        },
      ],
    },
  ],
} as unknown as Survey;

describe('로컬 초안 — Codex 리뷰로 고친 것', () => {
  beforeEach(() => {
    window.localStorage.setItem(SESSION_KEY, 'sess-1');
    saveDraft.mockResolvedValue({ ok: true, applied: true });
  });

  it('회복이 끝나기 전에는 문항 대신 불러오는 중이고, 지난 방문의 사본은 그대로다', async () => {
    seedDraft();
    let release: (value: unknown) => void = () => {};
    resume.mockReturnValue(new Promise((resolve) => (release = resolve)));

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    // 회복 호출과 중복 검사(「확인 중...」)는 따로 도는 비동기다 — 회복이 걸려 있는 동안의 화면을 기다려 본다.
    expect(await screen.findByText('설문을 불러오는 중...')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('첫 답변')).toBeNull();
    expect(storedDraft()?.['answers']).toEqual({ q1: '기기' });

    await act(async () => release(openRow()));
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
  });

  it('되살린 직후 다시 새로고침해도 사본은 그 세션·페이지 그대로다', async () => {
    seedDraft({ stepId: 'page:q2', answers: { q2: '둘째 기기' }, sentSeqs: [777] });
    resume.mockResolvedValue(openRow());

    const first = renderPublic();
    expect(await screen.findByDisplayValue('둘째 기기')).toBeInTheDocument();
    expect(storedDraft()).toMatchObject({ sessionId: 'sess-1', stepId: 'page:q2', sentSeqs: [777] });
    first.unmount();

    useSurveyResponseStore.getState().resetResponseState();
    renderPublic();
    expect(await screen.findByDisplayValue('둘째 기기')).toBeInTheDocument();
  });

  it('되살린 뒤의 저장 순번은 지난 방문이 보낸 순번보다 크다(늦게 온 이탈 저장이 새 답을 덮지 않게)', async () => {
    seedDraft({ baseSeq: 3, sentSeqs: [5000] });
    resume.mockResolvedValue(openRow({ draftSeq: 3 }));

    renderPublic();
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(saveDraft.mock.calls[0]![0].seq).toBeGreaterThan(5000);
  });

  it('제출 뒤 늦게 온 중간 저장 응답이 사본을 다시 만들지 않는다', async () => {
    window.localStorage.clear();
    resume.mockResolvedValue(null);
    const onePage = { ...twoPageSurvey, questions: [twoPageSurvey.questions[0]!] } as Survey;
    forResponse.mockResolvedValue({ survey: onePage, versionId: 'version-1', control: NORMAL_CONTROL });
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    let finishSave: (value: unknown) => void = () => {};
    saveDraft.mockReturnValue(new Promise((resolve) => (finishSave = resolve)));
    complete.mockResolvedValue({ id: 'response-1', status: 'completed' });

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    await type('첫 답변', '가나');
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(storedDraft()).toBeNull();

    await act(async () => finishSave({ ok: true, applied: true }));
    expect(storedDraft()).toBeNull();
  });

  it('같은 브라우저에서 테스트 링크로 제출해도 실응답의 사본은 남는다', async () => {
    window.localStorage.clear();
    seedDraft();
    resume.mockResolvedValue(null);
    const onePage = { ...twoPageSurvey, questions: [twoPageSurvey.questions[0]!] } as Survey;
    forResponse.mockResolvedValue({
      survey: onePage,
      versionId: 'version-1',
      control: { ...NORMAL_CONTROL, testSession: 'valid', testSessionKind: 'anonymous' },
    });
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'test-response' });
    complete.mockResolvedValue({ id: 'test-response', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken="test-tok" />);
    await type('첫 답변', '테스트');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(storedDraft()).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });
  });

  it('개인정보 칸이 빠진 표를 되살려 보내도 서버의 개인정보 칸은 지워지지 않는다', async () => {
    forResponse.mockResolvedValue({ survey: tableSurvey, versionId: 'version-1', control: NORMAL_CONTROL });
    seedDraft({ stepId: null, answers: { 'q-table': { 'c-age': '41' } }, piiPending: ['q-table'] });
    resume.mockResolvedValue(
      openRow({ currentStepId: null, questionResponses: { 'q-table': { 'c-phone': '010-1111-2222', 'c-age': '40' } } }),
    );

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(saveDraft.mock.calls[0]![0].answers['q-table']).toEqual({ 'c-age': '41', 'c-phone': '010-1111-2222' });
    // 기기 사본에는 여전히 개인정보가 없다.
    expect(window.localStorage.getItem(DRAFT_KEY) ?? '').not.toContain('010-1111-2222');
  });
});

describe('재개 조회가 실패할 때', () => {
  beforeEach(() => {
    window.localStorage.setItem(SESSION_KEY, 'sess-1');
    saveDraft.mockResolvedValue({ ok: true, applied: true });
  });

  it('잠깐 실패하면 문항 대신 불러오는 중을 보이고 2초 뒤 다시 물어, 성공하면 사본을 되살린다', async () => {
    seedDraft();
    resume.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(openRow());

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    // 실패를 받은 뒤 — 문항 대신 불러오는 중(로더의 첫 화면과 같은 글자)이 보인다.
    await waitFor(() => expect(screen.getByText('설문을 불러오는 중...')).toBeInTheDocument());
    expect(screen.queryByPlaceholderText('첫 답변')).toBeNull();
    expect(createWithFirstAnswer).not.toHaveBeenCalled();

    await advance(2_100);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
    expect(createWithFirstAnswer).not.toHaveBeenCalled();
  });

  it('연결 실패는 서버 상태를 알 때까지 계속 다시 묻고(문항을 열지 않는다), 연결이 돌아오면 기다리지 않고 묻는다', async () => {
    seedDraft();
    resume.mockRejectedValue(new TypeError('Failed to fetch'));

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    for (const [wait, calls] of [[2_100, 2], [5_100, 3], [10_100, 4], [30_100, 5], [60_100, 6]] as const) {
      await advance(wait);
      await waitFor(() => expect(resume).toHaveBeenCalledTimes(calls));
    }
    expect(screen.getByText('설문을 불러오는 중...')).toBeInTheDocument();
    expect(createWithFirstAnswer).not.toHaveBeenCalled();
    expect(storedDraft()).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });

    resume.mockResolvedValue(openRow());
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(7));
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
  });

  it('서버가 거듭 오류로 답하면 이 방문은 따로 된 새 세션으로 열고, 지난 세션의 키와 사본은 그대로 둔다', async () => {
    seedDraft();
    resume.mockRejectedValue(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }));
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-new' });

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await advance(2_100);
    await advance(5_100);
    await advance(10_100);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(4));

    await type('첫 답변', '새 세션 입력');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(createWithFirstAnswer.mock.calls[0]![0].sessionId).not.toBe('sess-1');
    expect(window.localStorage.getItem(SESSION_KEY)).toBe('sess-1');
    expect(storedDraft()).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });
  });

  it('지난 사본이 없는데 서버가 거듭 오류로 답하면 이번 입력을 평소처럼 사본에 적는다', async () => {
    resume.mockRejectedValue(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }));
    createWithFirstAnswer.mockRejectedValue(new TypeError('Failed to fetch'));

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    await advance(2_100);
    await advance(5_100);
    await advance(10_100);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(4));

    await type('첫 답변', '새 입력');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(storedDraft()).toMatchObject({ answers: { q1: '새 입력' } });
  });
});

describe('로컬 초안 — Codex 최종 리뷰로 고친 것', () => {
  it('세션 키가 지워졌어도(테스트 링크가 공유 키를 지움) 공개 링크의 사본이 있으면 그 세션으로 서버를 묻고 되살린다', async () => {
    seedDraft({ sessionId: 'sess-draft' });
    resume.mockResolvedValue(openRow());
    saveDraft.mockResolvedValue({ ok: true, applied: true });

    renderPublic();
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume.mock.calls[0]![0]).toMatchObject({ sessionId: 'sess-draft' });
    expect(await screen.findByDisplayValue('기기')).toBeInTheDocument();
  });

  it('서버가 거절한 순번(stale)은 「이 기기가 보낸 순번」에서 빠진다 — 다시 열었을 때 남의 저장을 내 것으로 오인하지 않게', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: false });

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    const rejected = saveDraft.mock.calls[0]![0].seq as number;
    await waitFor(() => expect(storedDraft()?.['sentSeqs']).not.toContain(rejected));
    expect(storedDraft()).toMatchObject({ answers: { q1: '가' } });
  });

  it('저장소가 막혀 세션 값을 못 적어도 성공한 응답 시작을 다시 보내지 않고 끊김 띠도 띄우지 않는다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: true });
    const realSetItem = Storage.prototype.setItem;
    const spy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(function (this: Storage, k, v) {
      if (k.startsWith('survey-session:')) throw new DOMException('full', 'QuotaExceededError');
      return realSetItem.call(this, k, v);
    });

    renderPublic();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(12_000);
    expect(createWithFirstAnswer).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('연결이 끊겼습니다. 답은 이 화면에 그대로 있고, 연결되면 저장됩니다.')).toBeNull();
    // 저장소 실패가 실제로 일어났다(세션 키가 없다).
    expect(window.localStorage.getItem(SESSION_KEY)).toBeNull();
    spy.mockRestore();
  });
});


/**
 * C5(아키텍처 리뷰 12/03) — 쓰기 쪽은 `testIdentity`, 읽기 쪽은 `isTargetTestSession` 으로 테스트 대상자를 가르던 자리.
 * 두 값은 같은 control 에서 같은 렌더에 나오므로 갈리지 않는다 — 이 묶음은 그것을 화면 단위로 못박는다:
 * 테스트 대상자(초대 링크 + 테스트 세션)는 사본을 쓰지도, 읽어 되살리지도, 지우지도 않는다.
 */
describe('로컬 초안 — 테스트 대상자 세션은 사본을 쓰지도 읽지도 지우지도 않는다 (C5)', () => {
  const TARGET_CONTROL = { ...NORMAL_CONTROL, testSession: 'valid', testSessionKind: 'target' };
  const INVITE_DRAFT_KEY = 'survey-draft:survey-1:invite:invite-t';
  const INVITE_SESSION_KEY = 'survey-session:survey-1:invite:invite-t';

  beforeEach(() => {
    forResponse.mockResolvedValue({ survey: twoPageSurvey, versionId: 'version-1', control: TARGET_CONTROL });
  });

  function renderTarget() {
    return render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken="invite-t" testToken={null} />);
  }

  /**
   * 초대 링크는 들어올 때마다 회복을 묻는다 — 문항이 처음 그려진 직후 · 회복이 시작되기 전의 틈에 적으면 회복과 응답 시작이
   * 엇갈려 「불러오는 중」에 머문다(2026-12-04 전체 실행에서 몇 번에 한 번 — 사람 손으로는 닿지 않는 수 ms 틈이라 제품은
   * 그대로 두고 대기열 13번 절에 질문으로 남겼다). 회복이 끝난 뒤 적는다.
   */
  async function renderTargetSettled() {
    let release: (value: unknown) => void = () => {};
    resume.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    renderTarget();
    // 회복을 붙잡아 관문이 닫힌 것을 본 뒤(서버에 응답 없음으로) 푼다 — 그 뒤에 보이는 입력칸은 회복이 끝난 화면이다.
    // 설문을 읽는 동안의 화면도 같은 글자라 회복이 불린 뒤에 본다(회복이 걸려 있는 동안은 관문이 닫혀 있다).
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('설문을 불러오는 중...')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('첫 답변')).toBeNull();
    await act(async () => release(null));
    await screen.findByPlaceholderText('첫 답변');
  }

  function draftKeys() {
    return Array.from({ length: window.localStorage.length }, (_, i) => window.localStorage.key(i)).filter((k) =>
      k?.startsWith('survey-draft:'),
    );
  }

  it('응답 시작이 실패해도 사본도 세션 값도 남기지 않는다', async () => {
    createWithFirstAnswer.mockRejectedValue(new TypeError('Failed to fetch'));

    await renderTargetSettled();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    expect(draftKeys()).toEqual([]);
    expect(window.localStorage.getItem(INVITE_SESSION_KEY)).toBeNull();
  });

  it('중간 저장이 실패하는 동안에도 사본을 만들지 않는다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1', contactTargetId: 'target-1' });
    saveDraft.mockRejectedValue(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }));

    await renderTargetSettled();
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await type('첫 답변', '가나');
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(draftKeys()).toEqual([]);
  });

  it('같은 키에 사본이 있어도 서버에 응답이 없으면 되살리지 않고 사본도 그대로 둔다', async () => {
    seedDraft({ sessionId: 'sess-1' }, INVITE_DRAFT_KEY);
    resume.mockResolvedValue(null);

    renderTarget();
    expect(await screen.findByPlaceholderText('첫 답변')).toHaveValue('');
    await waitFor(() => expect(resume).toHaveBeenCalled());
    await advance(1_000);
    expect(screen.queryByDisplayValue('기기')).toBeNull();
    expect(storedDraft(INVITE_DRAFT_KEY)).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });
  });

  it('열린 응답을 이어 가도 사본을 얹지 않고 지우지도 않는다', async () => {
    seedDraft({ sessionId: 'sess-1' }, INVITE_DRAFT_KEY);
    resume.mockResolvedValue(openRow());

    renderTarget();
    expect(await screen.findByDisplayValue('서버')).toBeInTheDocument();
    await advance(1_000);
    expect(screen.queryByDisplayValue('기기')).toBeNull();
    expect(storedDraft(INVITE_DRAFT_KEY)).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });
  });

  // Codex 리뷰(C5) — 위 사례는 모두 유효 테스트 세션이라 isTestSession 하나로 꺼진다. 일반 초대 링크에서 쓰기·읽기가 함께 켜지는지,
  // 같은 화면이 테스트 대상자로 바뀌었다 돌아와도 실응답 사본이 그대로인지 따로 본다.
  it('일반 초대 링크는 사본을 쓰고, 테스트 대상자 링크로 갔다 돌아와도 그 사본으로 되살린다', async () => {
    const REAL_KEY = 'survey-draft:survey-1:invite:invite-a';
    let releaseTarget: () => void = () => {};
    forResponse.mockImplementation(({ inviteToken }: { inviteToken?: string }) =>
      inviteToken === 'invite-t'
        ? new Promise((resolve) => {
            releaseTarget = () => resolve({ survey: twoPageSurvey, versionId: 'version-1', control: TARGET_CONTROL });
          })
        : Promise.resolve({ survey: twoPageSurvey, versionId: 'version-1', control: NORMAL_CONTROL }),
    );
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }));

    const { rerender } = render(
      <SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken="invite-a" testToken={null} />,
    );
    await type('첫 답변', '가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalled());
    expect(storedDraft(REAL_KEY)).toMatchObject({ answers: { q1: '가' } });
    const realDraft = window.localStorage.getItem(REAL_KEY);

    // 같은 화면이 테스트 대상자 링크로 — 로더가 늦게 끝난다.
    rerender(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken="invite-t" testToken={null} />);
    await advance(500);
    await act(async () => releaseTarget());
    expect(await screen.findByPlaceholderText('첫 답변')).toHaveValue('');
    await type('첫 답변', '테스트');
    await advance(6_000);
    expect(window.localStorage.getItem(REAL_KEY)).toBe(realDraft);
    expect(storedDraft(INVITE_DRAFT_KEY)).toBeNull();

    // 실응답 링크로 돌아오면 서버에 없던 답이 사본에서 되살아난다.
    resume.mockResolvedValue(null);
    rerender(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken="invite-a" testToken={null} />);
    expect(await screen.findByDisplayValue('가')).toBeInTheDocument();
  });

  it('재개가 종결을 돌려줘도 사본을 지우지 않는다', async () => {
    seedDraft({ sessionId: 'sess-1' }, INVITE_DRAFT_KEY);
    resume.mockResolvedValue(openRow({ status: 'completed' }));

    renderTarget();
    await waitFor(() => expect(resume).toHaveBeenCalled());
    await advance(1_000);
    expect(storedDraft(INVITE_DRAFT_KEY)).toMatchObject({ sessionId: 'sess-1', answers: { q1: '기기' } });
  });
});
