import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ORPCError } from '@orpc/client';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Survey } from '@/types/survey';

/**
 * 응답 유실 방지 1단계 — 중간 저장·응답 시작이 실패하면 다시 보내고, 끊김이 이어지면 화면 위쪽 띠로 알린다
 * (`.scratch/response-loss-guard/issues/04`). 간격은 2·5·10초…(흔들기는 Math.random 0.5 로 고정해 0).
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
      // 추적조사 이월 응답 조회 — 이 스위트는 이월 응답이 없는 대상자를 다룬다.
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
  title: '다시 보내기 검증 설문',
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
      id: 'q2',
      type: 'text',
      title: '두 번째 질문',
      description: '',
      required: false,
      order: 1,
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
  // 진입 중복검사 기본값 — 미지정이면 undefined.blocked TypeError 가 catch 되어
  // 로그 소음만 남기고 ok 처리되므로, 실제 통과 응답 형태를 명시한다.
  checkOnEntry.mockResolvedValue({ blocked: false });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const mock of [
    stepVisit, resume, bySlug, byPrivateToken, forResponse, attrsLookup,
    createWithFirstAnswer, createBlank, saveDraft, complete, checkOnEntry, quotaCheck,
  ]) {
    mock.mockReset();
  }
});

const OFFLINE_TEXT = '연결이 끊겼습니다. 답은 이 화면에 그대로 있고, 연결되면 저장됩니다.';
const UNSAVABLE_TEXT = '서버 오류로 지금은 응답을 저장할 수 없습니다.';

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

async function answerFirst(text = '첫 답') {
  fireEvent.change(await screen.findByPlaceholderText('첫 답변'), { target: { value: text } });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('중간 저장·응답 시작 다시 보내기', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    setOnline(true);
    forResponse.mockResolvedValue({
      survey: twoPageSurvey,
      versionId: 'version-1',
      control: { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    setOnline(true);
  });

  it('응답 시작이 네트워크 오류로 실패하면 2초 뒤 같은 첫 답으로 다시 만든다', async () => {
    createWithFirstAnswer
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));

    await advance(2_100);
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(2));
    expect(createWithFirstAnswer.mock.calls[1]![0]).toMatchObject({
      surveyId: 'survey-1',
      questionId: 'q1',
      sessionId: createWithFirstAnswer.mock.calls[0]![0].sessionId,
    });
  });

  it('중간 저장이 연달아 3번 실패하면 노란 띠, 다시 보내 성공하면 띠가 사라진다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    const down = new ORPCError('SERVICE_UNAVAILABLE', { status: 503 });
    saveDraft.mockRejectedValue(down);

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));

    await advance(5_100); // 디바운스 자동 저장 → 1번째 실패
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();
    await advance(2_100); // 2번째 실패
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();
    await advance(5_100); // 3번째 실패 → 띠
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();

    saveDraft.mockResolvedValue({ ok: true, applied: true });
    await advance(10_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(screen.queryByText(OFFLINE_TEXT)).toBeNull());
    // 다시 보낸 저장에도 그 답이 실려 있다
    expect(saveDraft.mock.calls[3]![0]).toMatchObject({ answers: expect.objectContaining({ q1: '가' }) });
  });

  it('연결 실패(서버에 닿지 못함)는 첫 실패부터 띠를 띄운다 — 서버 오류처럼 3번을 기다리지 않는다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
  });

  it('끊긴 휴대폰이 저장 요청을 붙잡아도 10초에 끊고 띠를 띄운 뒤 다시 보낸다(안드로이드 크롬 실측)', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockReturnValueOnce(new Promise(() => {})).mockResolvedValue({ ok: true, applied: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();
    await advance(10_100);
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
    // 끊은 요청에는 signal 이 실려 브라우저 요청도 멈춘다.
    const signal = (saveDraft.mock.calls[0]![1] as { signal: AbortSignal }).signal;
    expect(signal.aborted).toBe(true);
    await advance(2_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(OFFLINE_TEXT)).toBeNull());
  });

  it('응답 시작 요청이 붙잡혀도 10초에 끊고 같은 첫 답으로 다시 만든다', async () => {
    createWithFirstAnswer
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue({ kind: 'created', id: 'response-1' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(10_100);
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
    await advance(2_100);
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(2));
    expect(createWithFirstAnswer.mock.calls[1]![0]).toMatchObject({
      questionId: 'q1',
      sessionId: createWithFirstAnswer.mock.calls[0]![0].sessionId,
    });
  });

  it('브라우저가 끊김을 알리면 실패를 기다리지 않고 띠를 띄우고, 돌아오면 내린다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await screen.findByPlaceholderText('첫 답변');

    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();

    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(screen.queryByText(OFFLINE_TEXT)).toBeNull());
  });

  it('연결이 돌아오면(online) 예약을 기다리지 않고 바로 다시 보낸다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    saveDraft.mockResolvedValue({ ok: true, applied: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2));
  });

  it('중간 저장이 행 없음(NOT_FOUND)이면 빨간 띠, 다시 보내지 않는다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new ORPCError('NOT_FOUND', { status: 404 }));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    expect(await screen.findByText(UNSAVABLE_TEXT)).toBeInTheDocument();

    await advance(60_000);
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it('응답 시작 재시도를 기다리는 동안 새 입력은 생성을 쏘지 않고, 다시 만든 뒤 최신 답을 이어 보낸다', async () => {
    createWithFirstAnswer
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '가나' } });
    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '가나다' } });
    expect(createWithFirstAnswer).toHaveBeenCalledTimes(1);

    await advance(2_100);
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(2));
    expect(createWithFirstAnswer.mock.calls[1]![0]).toMatchObject({ questionId: 'q1', value: '가' });
    await waitFor(() =>
      expect(saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ answers: expect.objectContaining({ q1: '가나다' }) }), expect.anything(),
      ),
    );
  });

  it('입력 검증 실패(400)는 이 장치 밖이다 — 띠도 재시도도 없다', async () => {
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockRejectedValue(new ORPCError('BAD_REQUEST', { status: 400 }));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    await advance(30_000);
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(OFFLINE_TEXT)).toBeNull();
    expect(screen.queryByText(UNSAVABLE_TEXT)).toBeNull();
  });
});

const onePageSurvey = {
  ...twoPageSurvey,
  contactEmail: 'help@example.com',
  questions: [twoPageSurvey.questions[0]!],
} as Survey;

const RETRY_TITLE = '제출이 아직 안 됐습니다';

// 상세 기재(휴대전화 형식) 보기 하나 — 제출의 blur 가 입력칸을 정돈해 보기 텍스트 저장소에 쓴다.
const otherTextSurvey = {
  ...onePageSurvey,
  questions: [
    {
      id: 'q1',
      type: 'radio',
      title: '연락처를 남겨 주세요',
      description: '',
      required: false,
      order: 0,
      options: [
        { id: 'o1', label: '연락처', value: '1', allowTextInput: true, textInputType: 'mobile' },
        { id: 'o2', label: '없음', value: '2' },
      ],
    },
  ],
} as Survey;

// 표시할 문항이 안내문뿐이라 응답 행이 없다 — 제출이 빈 응답 생성(createBlank)을 거친다.
const noticeOnlySurvey = {
  ...onePageSurvey,
  questions: [
    {
      id: 'n1',
      type: 'notice',
      title: '안내',
      description: '',
      required: false,
      order: 0,
      noticeContent: '<p>안내문</p>',
    },
    {
      id: 'q1',
      type: 'radio',
      title: '연락처를 남겨 주세요',
      description: '',
      required: false,
      order: 1,
      options: [
        { id: 'o1', label: '연락처', value: '1', allowTextInput: true },
        { id: 'o2', label: '없음', value: '2' },
      ],
    },
  ],
} as Survey;

async function answerAndSubmit() {
  await answerFirst('가');
  await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: /다음/ }));
}

describe('완료 제출 다시 보내기 — 제출 자리 상자', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    setOnline(true);
    forResponse.mockResolvedValue({
      survey: onePageSurvey,
      versionId: 'version-1',
      control: { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null },
    });
    createWithFirstAnswer.mockResolvedValue({ kind: 'created', id: 'response-1' });
    saveDraft.mockResolvedValue({ ok: true, applied: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    setOnline(true);
  });

  it('5xx 면 토스트 대신 상자, 2초 뒤 다시 보내 성공하면 감사 화면', async () => {
    complete
      .mockRejectedValueOnce(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }))
      .mockResolvedValue({ id: 'response-1', status: 'completed' });
    const toastError = vi.spyOn(toast, 'error');

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();

    expect(await screen.findByText(RETRY_TITLE)).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByText(/^[23]초 뒤 다시 보냅니다\.$/)).toBeInTheDocument();
    expect(complete).toHaveBeenCalledTimes(1);

    await advance(2_100);
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('「지금 다시 보내기」는 예약을 기다리지 않는다', async () => {
    complete
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ id: 'response-1', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);

    fireEvent.click(screen.getByRole('button', { name: '지금 다시 보내기' }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('처음 실패부터 10분이면 멈춤 상자, 그 뒤 연결이 돌아오면 한 번 보낸다', async () => {
    complete.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);

    await advance(11 * 60 * 1000);
    expect(await screen.findByText('자동으로 다시 보내지 못했습니다')).toBeInTheDocument();
    const sent = complete.mock.calls.length;
    await advance(10 * 60 * 1000);
    expect(complete.mock.calls.length).toBe(sent);

    complete.mockResolvedValue({ id: 'response-1', status: 'completed' });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(complete.mock.calls.length).toBe(sent + 1);
  });

  it('행 없음(404)이면 다시 보내지 않고 저장 불가 상자 + 문의 이메일', async () => {
    complete.mockRejectedValue(new ORPCError('NOT_FOUND', { status: 404 }));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();

    expect(await screen.findByText('응답을 저장할 수 없는 상태입니다')).toBeInTheDocument();
    expect(screen.getByText('help@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지금 다시 보내기' })).toBeNull();
    await advance(60_000);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('네트워크 실패 뒤 다시 보낸 제출이 「이미 완료」를 받으면 내 제출이 들어간 것이라 감사 화면', async () => {
    complete
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ id: 'response-1', status: 'completed', alreadyCompleted: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);
    await advance(2_100);

    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
  });

  it('처음 보낸 제출이 「이미 완료」를 받으면 지금처럼 이미 완료 안내(정책 G1)', async () => {
    complete.mockResolvedValue({ id: 'response-1', status: 'completed', alreadyCompleted: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByPlaceholderText('첫 답변')).toBeNull());
    expect(screen.queryByText('감사합니다.')).toBeNull();
    expect(screen.queryByText(RETRY_TITLE)).toBeNull();
  });

  it('다시 보내기를 기다리는 중에 답을 고치면 예약한 제출을 버린다 — 다시 「제출」을 눌러야 나간다', async () => {
    complete.mockRejectedValue(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);

    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '고친 답' } });
    await waitFor(() => expect(screen.queryByText(RETRY_TITLE)).toBeNull());
    await advance(60_000);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('제출이 나가 있는 사이 답을 고쳤으면 그 제출이 늦게 429 로 돌아와도 다시 예약하지 않는다 — 고친 답이 확인 없이 제출되지 않게', async () => {
    let failFirst!: (err: unknown) => void;
    complete
      .mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)))
      .mockResolvedValue({ id: 'response-1', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '고친 답' } });
    await act(async () => {
      failFirst(new ORPCError('TOO_MANY_REQUESTS', { status: 429 }));
    });

    expect(screen.queryByText(RETRY_TITLE)).toBeNull();
    await advance(60_000);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('감사합니다.')).toBeNull();
    // 다시 「제출」을 누르면 고친 답으로 나간다
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(complete.mock.calls[1])).toContain('고친 답');
  });

  it('제출의 blur 가 상세 기재를 정돈해도 그것은 답을 고친 것이 아니다 — 429 뒤 지금처럼 다시 보낸다(Codex Q4 1차)', async () => {
    forResponse.mockResolvedValue({
      survey: otherTextSurvey,
      versionId: 'version-1',
      control: { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null },
    });
    complete
      .mockRejectedValueOnce(new ORPCError('TOO_MANY_REQUESTS', { status: 429 }))
      .mockResolvedValue({ id: 'response-1', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    fireEvent.click(await screen.findByRole('radio', { name: /연락처/ }));
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    const box = screen.getByRole('textbox');
    act(() => box.focus());
    fireEvent.change(box, { target: { value: '01012345678' } });
    // 입력칸에 포커스가 남은 채 제출 — 제출이 먼저 blur 해 정돈된 값이 저장소에 들어간다
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText(RETRY_TITLE)).toBeInTheDocument();
    await advance(2_100);
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(complete).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(complete.mock.calls[1])).toContain('010-1234-5678');
  });

  it('빈 응답 생성을 기다리는 사이 상세 기재를 고쳤으면 complete 를 보내지 않는다 — 고친 값이 확인 없이 제출되지 않게(Codex Q4 1차)', async () => {
    forResponse.mockResolvedValue({
      survey: noticeOnlySurvey,
      versionId: 'version-1',
      control: { isPaused: false, pausedMessage: null, testSession: null, testSessionKind: null },
    });
    let finishCreate!: (value: unknown) => void;
    createBlank.mockImplementationOnce(() => new Promise((resolve) => (finishCreate = resolve)));
    complete.mockResolvedValue({ id: 'response-1', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    // 응답 행 없이 상세 기재만 적는다(보기 텍스트 사이드카는 첫 답 생성을 일으키지 않는다)
    act(() => {
      useSurveyResponseStore.getState().setOptionText('q1', 'o1', '처음 값');
    });
    fireEvent.click(await screen.findByRole('button', { name: /다음/ }));
    await waitFor(() => expect(createBlank).toHaveBeenCalledTimes(1));

    act(() => {
      useSurveyResponseStore.getState().setOptionText('q1', 'o1', '고친 값');
    });
    // 생성이 길어져 고친 값의 자동 저장이 응답 행 없이 먼저 지나간다
    await advance(6_000);
    expect(saveDraft).not.toHaveBeenCalled();
    await act(async () => {
      finishCreate({ kind: 'created', id: 'response-1', versionId: 'version-1', contactTargetId: null });
    });

    await advance(60_000);
    expect(complete).not.toHaveBeenCalled();
    expect(screen.queryByText('감사합니다.')).toBeNull();
    // 버린 제출 대신 고친 값은 중간 저장으로 서버에 간다(다른 기기에서 이어 가도 보이게 — Codex Q4 2차)
    expect(JSON.stringify(saveDraft.mock.calls)).toContain('고친 값');
    // 다시 누르면 고친 값으로 나간다
    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
    expect(JSON.stringify(complete.mock.calls[0])).toContain('고친 값');
  });

  it('제출을 기다리는 사이 고친 답의 중간 저장이 실패했으면, 늦은 429 로 제출을 버린 뒤 그 답을 다시 저장한다(Codex Q4 2차)', async () => {
    let failFirst!: (err: unknown) => void;
    complete.mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)));
    saveDraft.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '고친 답' } });
    await advance(5_100); // 고친 답의 자동 저장 — 실패해 중간 저장 재시도가 예약된다
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));
    await advance(2_100); // 재시도가 제출 진행 중이라 보내지 않고 돌아간다
    expect(saveDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      failFirst(new ORPCError('TOO_MANY_REQUESTS', { status: 429 }));
    });
    await advance(6_000);
    expect(complete).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(saveDraft.mock.calls[1])).toContain('고친 답');
  });

  it('다시 보낸 제출이 나가 있는 사이 답을 고쳤으면 그 재시도가 실패해도 다시 예약하지 않는다', async () => {
    let failRetry!: (err: unknown) => void;
    complete
      .mockRejectedValueOnce(new ORPCError('INTERNAL_SERVER_ERROR', { status: 500 }))
      .mockImplementationOnce(() => new Promise((_, reject) => (failRetry = reject)))
      .mockResolvedValue({ id: 'response-1', status: 'completed' });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);
    await advance(2_100);
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByPlaceholderText('첫 답변'), { target: { value: '고친 답' } });
    await act(async () => {
      failRetry(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }));
    });

    await waitFor(() => expect(screen.queryByText(RETRY_TITLE)).toBeNull());
    await advance(60_000);
    expect(complete).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('감사합니다.')).toBeNull();
  });

  it('제출이 다시 보내기를 기다리는 동안 중간 저장 재시도는 보내지 않는다', async () => {
    saveDraft.mockRejectedValue(new TypeError('Failed to fetch'));
    complete.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100); // 중간 저장 실패 → 재시도 예약
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    await screen.findByText(RETRY_TITLE);
    const drafts = saveDraft.mock.calls.length;
    await advance(60_000);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(saveDraft.mock.calls.length).toBe(drafts);
    expect(complete.mock.calls.length).toBeGreaterThan(1);
  });

  it('제출을 누를 때 나가 있던 중간 저장이 나중에 실패해도, 제출을 기다리는 동안은 다시 보내지 않는다', async () => {
    let failDraft!: (err: unknown) => void;
    saveDraft.mockImplementationOnce(() => new Promise((_, reject) => (failDraft = reject)));
    saveDraft.mockResolvedValue({ ok: true, applied: true });
    complete.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerFirst('가');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    await advance(5_100); // 중간 저장이 나가 응답을 기다린다
    await waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /다음/ }));
    await act(async () => {
      failDraft(new TypeError('Failed to fetch'));
    });
    await screen.findByText(RETRY_TITLE);
    await advance(30_000);
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });

  it('레이트리밋(429) 뒤 다시 보낸 제출이 「이미 완료」를 받으면 내 제출이 아니다 — 이미 완료 안내', async () => {
    complete
      .mockRejectedValueOnce(new ORPCError('TOO_MANY_REQUESTS', { status: 429 }))
      .mockResolvedValue({ id: 'response-1', status: 'completed', alreadyCompleted: true });

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);
    await advance(2_100);

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('이미 완료된 설문입니다')).toBeInTheDocument();
    expect(screen.queryByText('감사합니다.')).toBeNull();
  });

  it('다시 보낸 제출이 재시도 대상 밖(400)이면 상자를 닫고 지금처럼 토스트', async () => {
    complete
      .mockRejectedValueOnce(new ORPCError('SERVICE_UNAVAILABLE', { status: 503 }))
      .mockRejectedValue(new ORPCError('BAD_REQUEST', { status: 400 }));
    const toastError = vi.spyOn(toast, 'error');

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);
    await advance(2_100);

    await waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(RETRY_TITLE)).toBeNull());
    expect(toastError).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('보내는 중에 다시 누르거나 연결 복구가 와도 제출은 한 번만 나간다', async () => {
    let release!: (value: unknown) => void;
    complete
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(() => new Promise((resolve) => (release = resolve)));

    render(<SurveyResponseFlow surveyIdentifier="survey-slug" inviteToken={null} testToken={null} />);
    await answerAndSubmit();
    await screen.findByText(RETRY_TITLE);

    fireEvent.click(screen.getByRole('button', { name: '지금 다시 보내기' }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: '지금 다시 보내기' })).toBeDisabled();
    act(() => {
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(complete).toHaveBeenCalledTimes(2);

    await act(async () => {
      release({ id: 'response-1', status: 'completed' });
    });
    expect(await screen.findByText('감사합니다.')).toBeInTheDocument();
  });
});
