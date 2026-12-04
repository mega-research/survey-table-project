import { StrictMode, createRef } from 'react';
import type { RefObject } from 'react';

import {
  act,
  configure,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  sendVisibilitySegment,
  sessionStorageKey,
} from '@/features/survey-response/hooks/session-helpers';
import { handleInvalidTestLinkMutationError } from '@/features/survey-response/hooks/use-duplicate-guard';
import { useResponseTelemetry } from '@/features/survey-response/hooks/use-response-telemetry';
import { useSessionRecovery } from '@/features/survey-response/hooks/use-session-recovery';
import { SurveyResponseFlow } from '@/features/survey-response/survey-response-flow';
import type { RenderStep } from '@/utils/group-ordering';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import type { Survey } from '@/types/survey';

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
    quota: { check: vi.fn() },
  },
}));

const targetSurvey = {
  id: 'survey-1',
  title: '대상자 테스트 설문',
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
      placeholder: '두 번째 답변',
    },
  ],
  settings: {
    isPublic: true,
    allowMultipleResponses: false,
    showProgressBar: true,
    shuffleQuestions: false,
    requireLogin: false,
    thankYouMessage: '감사합니다.',
    requireInviteToken: false,
  },
  lookups: [],
  createdAt: new Date('2026-07-22T00:00:00.000Z'),
  updatedAt: new Date('2026-07-22T00:00:00.000Z'),
} as Survey;

// 임시저장 복원 stepHistory 재구성 검증용 3페이지 설문
const multiPageSurvey = {
  ...targetSurvey,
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
    {
      id: 'q3',
      type: 'text',
      title: '세 번째 질문',
      description: '',
      required: false,
      order: 2,
      placeholder: '셋째 답변',
      pageBreakBefore: true,
    },
  ],
} as Survey;

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsText(blob);
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

// 전체 스위트 부하에서 첫 입력 → telemetry 왕복이 기본 1초를 넘겨 간헐 실패했다.
// 대기 한도만 늘린다 — 판정은 그대로다.
//
// **대기 한도는 테스트 한도보다 반드시 작아야 한다.** asyncUtilTimeout 만 5000 으로 올리면
// vitest 기본 testTimeout(5000)과 같아져, 부하가 걸린 waitFor 하나가 테스트 예산을 전부 먹고
// `Test timed out in 5000ms` 로 죽는다(실패 지점이 매 실행 바뀌는 그 flake의 정체 — 5007ms).
// 그래서 테스트 한도를 대기 한도의 세 배로 벌려 둔다.
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 15_000 });

// 입력칸은 회복(resume)이 끝나기 전에 그려진다. 그 사이의 입력은 handleResponse 의
// `!isRecovering` 가드에 걸려 응답 행 생성을 발사하지 않고, 회복이 끝나도 다시 쏘지 않는다.
// 입력칸이 보이자마자 입력하던 테스트는 회복과 경합해 단독 실행에서도 간헐 실패했다
// (resume 을 300ms 늦추면 매번 재현). 첫 입력 전에 회복이 정착할 때까지 기다린다.
async function settleRecovery(expectedResumeCalls: number) {
  await waitFor(() => expect(resume).toHaveBeenCalledTimes(expectedResumeCalls));
  await act(async () => {
    await Promise.allSettled(resume.mock.results.map((result) => result.value));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('대상자 테스트 응답 세션', () => {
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
    stepVisit.mockReset();
    resume.mockReset();
    bySlug.mockReset();
    byPrivateToken.mockReset();
    forResponse.mockReset();
    attrsLookup.mockReset();
    createWithFirstAnswer.mockReset();
    createBlank.mockReset();
    saveDraft.mockReset();
    complete.mockReset();
    checkOnEntry.mockReset();
  });

  it('같은 설문의 localStorage 세션을 invite token별로 격리한다', () => {
    expect(sessionStorageKey('survey-1', 'invite-a')).toBe(
      'survey-session:survey-1:invite:invite-a',
    );
    expect(sessionStorageKey('survey-1', 'invite-b')).toBe(
      'survey-session:survey-1:invite:invite-b',
    );
    expect(sessionStorageKey('survey-1')).toBe('survey-session:survey-1');
  });

  it('초기 무효 테스트 링크는 stale 응답 상태를 비우고 recovery와 telemetry를 mount하지 않는다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'invalid',
        testSessionKind: null,
      },
    });
    attrsLookup.mockResolvedValue({});
    window.localStorage.setItem('survey-session:survey-1:invite:invite-invalid', 'stale-session');
    useSurveyResponseStore.getState().setCurrentResponseId('stale-response');
    useSurveyResponseStore.getState().setPendingResponse('q1', 'stale-answer');

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-invalid"
        testToken={null}
      />,
    );

    expect(
      await screen.findByRole('heading', { name: '유효하지 않은 테스트 링크입니다' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(useSurveyResponseStore.getState().currentResponseId).toBeNull();
      expect(useSurveyResponseStore.getState().pendingResponses).toEqual({});
      expect(
        window.localStorage.getItem('survey-session:survey-1:invite:invite-invalid'),
      ).toBeNull();
    });
    expect(resume).not.toHaveBeenCalled();
    expect(stepVisit).not.toHaveBeenCalled();
  });

  it('페이지 종료 segment의 sendBeacon 본문에 attempt identity를 보낸다', async () => {
    const sendBeacon = vi.fn<(url: string, data?: BodyInit | null) => boolean>(() => true);
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: sendBeacon,
    });
    const identity = {
      attemptId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb',
      sessionId: 'target-session',
    };

    sendVisibilitySegment('response-1', 'hide', identity, true);

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const body = sendBeacon.mock.calls[0]?.[1] as Blob;
    await expect(readBlob(body)).resolves.toBe(
      JSON.stringify({ responseId: 'response-1', action: 'hide', ...identity }),
    );
  });

  it('소유권 획득 전 telemetry를 막고 이후 같은 attempt identity를 보낸다', async () => {
    stepVisit.mockResolvedValue(undefined);
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const identity = {
      attemptId: '77777777-8888-4999-8aaa-bbbbbbbbbbbb',
      sessionId: 'target-session',
    };
    const currentStep = {
      kind: 'group',
      id: 'step-1',
      items: [],
    } as unknown as RenderStep;
    const visibleProgressRef = createRef<{
      index: number;
      total: number;
    }>() as RefObject<{ index: number; total: number }>;
    visibleProgressRef.current = { index: 1, total: 2 };
    const initialProps = {
      enabled: false,
      isAdminEdit: false,
      currentResponseId: 'response-1',
      currentStep,
      isCompleted: false,
      visibleProgressRef,
      testIdentity: identity,
    };
    const { rerender } = renderHook((props: typeof initialProps) => useResponseTelemetry(props), {
      initialProps,
    });

    expect(stepVisit).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ ...initialProps, enabled: true });

    await waitFor(() => expect(stepVisit).toHaveBeenCalledWith(expect.objectContaining(identity)));
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => {
      const body = fetchMock.mock.calls.at(-1)?.[1]?.body;
      expect(JSON.parse(String(body))).toMatchObject(identity);
    });
  });

  it('저장 key가 없는 대상자 테스트도 현재 session으로 답을 읽되 telemetry는 쓰지 않는다', async () => {
    window.localStorage.clear();
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '기존 답' },
    });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const setResponses = vi.fn();
    const setCurrentResponseId = vi.fn();
    const survey = { id: 'survey-1' } as Survey;

    const { result } = renderHook(() =>
      useSessionRecovery({
        isAdminEdit: false,
        loadedSurvey: survey,
        currentResponseId: null,
        inviteToken: 'invite-a',
        testToken: null,
        isTestSession: true,
        isTargetTestSession: true,
        sessionId: 'new-page-session',
        setSessionId: vi.fn(),
        setResponses,
        setCurrentResponseId,
        setDuplicateStatus: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.isRecovering).toBe(false));
    expect(resume).toHaveBeenCalledWith({
      surveyId: 'survey-1',
      sessionId: 'new-page-session',
      inviteToken: 'invite-a',
    }, expect.anything());
    expect(setResponses).toHaveBeenCalledWith({ q1: '기존 답' });
    expect(setCurrentResponseId).toHaveBeenCalledWith('response-1');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('일반 응답 세션도 재접속 시 저장된 답변을 복원한다', async () => {
    window.localStorage.setItem('survey-session:survey-1', 'saved-session');
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '저장된 답' },
    });
    const setResponses = vi.fn();
    const setCurrentResponseId = vi.fn();

    const { result } = renderHook(() =>
      useSessionRecovery({
        isAdminEdit: false,
        loadedSurvey: { id: 'survey-1' } as Survey,
        currentResponseId: null,
        inviteToken: null,
        testToken: null,
        isTestSession: false,
        setSessionId: vi.fn(),
        setResponses,
        setCurrentResponseId,
        setDuplicateStatus: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.isRecovering).toBe(false));
    expect(setResponses).toHaveBeenCalledWith({ q1: '저장된 답' });
    expect(setCurrentResponseId).toHaveBeenCalledWith('response-1');
  });

  it('회복 완료 후 제출 store reset이 되어도 정착된 결과를 다시 적용하지 않는다', async () => {
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '기존 답' },
    });
    const setResponses = vi.fn();
    const setCurrentResponseId = vi.fn();
    const base = {
      isAdminEdit: false,
      loadedSurvey: { id: 'survey-1' } as Survey,
      inviteToken: 'invite-a',
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      sessionId: 'session-a',
      setSessionId: vi.fn(),
      setResponses,
      setCurrentResponseId,
      setDuplicateStatus: vi.fn(),
    };

    const initialProps: { currentResponseId: string | null; enabled: boolean } = {
      currentResponseId: null,
      enabled: true,
    };
    const { rerender } = renderHook(
      (props: { currentResponseId: string | null; enabled: boolean }) =>
        useSessionRecovery({ ...base, ...props }),
      { initialProps },
    );

    await waitFor(() => expect(setCurrentResponseId).toHaveBeenCalledWith('response-1'));
    rerender({ currentResponseId: 'response-1', enabled: false });
    rerender({ currentResponseId: null, enabled: false });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(resume).toHaveBeenCalledTimes(1);
    expect(setResponses).toHaveBeenCalledTimes(1);
    expect(setCurrentResponseId).toHaveBeenCalledTimes(1);
  });

  it('완료나 terminal blocked 화면에서 recovery를 시작하지 않는다', () => {
    resume.mockResolvedValue(null);
    const base = {
      isAdminEdit: false,
      loadedSurvey: { id: 'survey-1' } as Survey,
      currentResponseId: null,
      inviteToken: 'invite-a',
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      sessionId: 'session-a',
      setSessionId: vi.fn(),
      setResponses: vi.fn(),
      setCurrentResponseId: vi.fn(),
      setDuplicateStatus: vi.fn(),
    };

    const { rerender } = renderHook(
      (props: { enabled: boolean; terminalBlocked: boolean }) =>
        useSessionRecovery({ ...base, ...props }),
      { initialProps: { enabled: false, terminalBlocked: false } },
    );
    expect(resume).not.toHaveBeenCalled();

    rerender({ enabled: true, terminalBlocked: true });
    expect(resume).not.toHaveBeenCalled();
  });

  it('stale complete recovery 결과가 effect를 다시 렌더해도 cleanup을 반복하지 않는다', async () => {
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'completed',
      resumed: false,
      questionResponses: { q1: '이전 답' },
    });
    const setResponses = vi.fn();
    const props = {
      enabled: true,
      terminalBlocked: false,
      isAdminEdit: false,
      loadedSurvey: { id: 'survey-1' } as Survey,
      currentResponseId: null,
      inviteToken: 'invite-a',
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      sessionId: 'session-a',
      setSessionId: vi.fn(),
      setResponses,
      setCurrentResponseId: vi.fn(),
      setDuplicateStatus: vi.fn(),
    };

    const { rerender } = renderHook(() => useSessionRecovery(props));
    await waitFor(() => expect(setResponses).toHaveBeenCalledWith({}));
    rerender();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(resume).toHaveBeenCalledTimes(1);
    expect(setResponses).toHaveBeenCalledTimes(1);
    expect(stepVisit).not.toHaveBeenCalled();
  });

  it('이전 identity의 지연된 resume 결과가 새 identity의 응답 상태를 덮지 않는다', async () => {
    const first = deferred<{
      id: string;
      status: 'in_progress';
      resumed: false;
      questionResponses: Record<string, unknown>;
    } | null>();
    const second = deferred<{
      id: string;
      status: 'in_progress';
      resumed: false;
      questionResponses: Record<string, unknown>;
    } | null>();
    resume.mockImplementation(({ sessionId }: { sessionId: string }) =>
      sessionId === 'session-a' ? first.promise : second.promise,
    );
    const setResponses = vi.fn();
    const setCurrentResponseId = vi.fn();
    const setSessionId = vi.fn();
    const setDuplicateStatus = vi.fn();
    const survey = { id: 'survey-1' } as Survey;
    const base = {
      isAdminEdit: false,
      loadedSurvey: survey,
      currentResponseId: null,
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      setSessionId,
      setResponses,
      setCurrentResponseId,
      setDuplicateStatus,
    };

    const { result, rerender } = renderHook(
      (props: { inviteToken: string; sessionId: string }) =>
        useSessionRecovery({ ...base, ...props }),
      { initialProps: { inviteToken: 'invite-a', sessionId: 'session-a' } },
    );
    expect(result.current.isRecovering).toBe(true);

    rerender({ inviteToken: 'invite-b', sessionId: 'session-b' });
    await act(async () => {
      second.resolve({
        id: 'response-b',
        status: 'in_progress',
        resumed: false,
        questionResponses: { q1: 'B 답' },
      });
      await second.promise;
    });
    await waitFor(() => expect(setCurrentResponseId).toHaveBeenCalledWith('response-b'));

    await act(async () => {
      first.resolve({
        id: 'response-a',
        status: 'in_progress',
        resumed: false,
        questionResponses: { q1: 'A 답' },
      });
      await first.promise;
    });

    expect(setCurrentResponseId).not.toHaveBeenCalledWith('response-a');
    expect(setResponses).not.toHaveBeenCalledWith({ q1: 'A 답' });
    expect(result.current.isRecovering).toBe(false);
  });

  it('StrictMode에서 같은 identity resume를 한 번만 요청한다', async () => {
    const pending = deferred<null>();
    resume.mockReturnValue(pending.promise);
    const args = {
      isAdminEdit: false,
      loadedSurvey: { id: 'survey-1' } as Survey,
      currentResponseId: null,
      inviteToken: 'invite-a',
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      sessionId: 'session-a',
      setSessionId: vi.fn(),
      setResponses: vi.fn(),
      setCurrentResponseId: vi.fn(),
      setDuplicateStatus: vi.fn(),
    };

    const view = renderHook(() => useSessionRecovery(args), { wrapper: StrictMode });

    expect(resume).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(null);
      await pending.promise;
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(view.result.current.isRecovering).toBe(false);
  });

  it('이전 identity의 지연된 resume 실패가 새 identity를 차단하지 않는다', async () => {
    const first = deferred<null>();
    const second = deferred<null>();
    resume.mockImplementation(({ sessionId }: { sessionId: string }) =>
      sessionId === 'session-a' ? first.promise : second.promise,
    );
    const setDuplicateStatus = vi.fn();
    const base = {
      isAdminEdit: false,
      loadedSurvey: { id: 'survey-1' } as Survey,
      currentResponseId: null,
      testToken: null,
      isTestSession: true,
      isTargetTestSession: true,
      setSessionId: vi.fn(),
      setResponses: vi.fn(),
      setCurrentResponseId: vi.fn(),
      setDuplicateStatus,
    };
    const { rerender } = renderHook(
      (props: { inviteToken: string; sessionId: string }) =>
        useSessionRecovery({ ...base, ...props }),
      { initialProps: { inviteToken: 'invite-a', sessionId: 'session-a' } },
    );

    rerender({ inviteToken: 'invite-b', sessionId: 'session-b' });
    await act(async () => {
      second.resolve(null);
      await second.promise;
      first.reject(new Error('survey_paused'));
      await first.promise.catch(() => undefined);
    });

    expect(setDuplicateStatus).not.toHaveBeenCalled();
  });

  it('unmount 후 도착한 resume 결과는 외부 상태를 갱신하지 않는다', async () => {
    const pending = deferred<{
      id: string;
      status: 'in_progress';
      resumed: false;
      questionResponses: Record<string, unknown>;
    } | null>();
    resume.mockReturnValue(pending.promise);
    const setResponses = vi.fn();
    const setCurrentResponseId = vi.fn();
    const { unmount } = renderHook(() =>
      useSessionRecovery({
        isAdminEdit: false,
        loadedSurvey: { id: 'survey-1' } as Survey,
        currentResponseId: null,
        inviteToken: 'invite-a',
        testToken: null,
        isTestSession: true,
        isTargetTestSession: true,
        sessionId: 'session-a',
        setSessionId: vi.fn(),
        setResponses,
        setCurrentResponseId,
        setDuplicateStatus: vi.fn(),
      }),
    );

    unmount();
    await act(async () => {
      pending.resolve({
        id: 'response-a',
        status: 'in_progress',
        resumed: false,
        questionResponses: { q1: 'A 답' },
      });
      await pending.promise;
    });

    expect(setCurrentResponseId).not.toHaveBeenCalled();
    expect(setResponses).not.toHaveBeenCalled();
  });

  it('target test 첫 입력과 후속 telemetry에 같은 attemptId와 sessionId를 보낸다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue(null);
    createWithFirstAnswer.mockResolvedValue({
      kind: 'created',
      id: 'response-1',
      contactTargetId: 'target-1',
    });
    stepVisit.mockResolvedValue(undefined);

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );

    await settleRecovery(1);
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: '응답' },
    });

    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    const createInput = createWithFirstAnswer.mock.calls[0]?.[0] as {
      attemptId?: string;
      sessionId?: string;
    };
    expect(createInput.attemptId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(createInput.sessionId).toBeTruthy();
    await waitFor(() =>
      expect(stepVisit).toHaveBeenCalledWith(
        expect.objectContaining({
          attemptId: createInput.attemptId,
          sessionId: createInput.sessionId,
        }),
      ),
    );
  });

  it('마스킹된 저장 오류도 재조회 결과가 invalid target이면 종료 상태로 전환한다', async () => {
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'invalid',
        testSessionKind: null,
      },
    });
    const setDuplicateStatus = vi.fn();
    const onInvalid = vi.fn();

    await expect(
      handleInvalidTestLinkMutationError({
        err: new Error('Internal server error'),
        surveyId: 'survey-1',
        inviteToken: 'invite-a',
        isTargetTestSession: true,
        setDuplicateStatus,
        onInvalid,
      }),
    ).resolves.toBe(true);
    expect(forResponse).toHaveBeenCalledWith({
      surveyId: 'survey-1',
      inviteToken: 'invite-a',
    });
    expect(onInvalid).toHaveBeenCalledTimes(1);
    expect(setDuplicateStatus).toHaveBeenCalledWith({
      kind: 'blocked',
      reason: 'invalid_test_token',
    });
  });

  it('terminal 또는 이전 버전 target은 저장 key만 지우고 빈 입력 화면을 유지한다', async () => {
    // 저장 키를 이 테스트 전용 invite token 으로 격리한다.
    // invite-a 는 이 파일의 22개 테스트가 공유하고 그중 여럿의 회복 effect 가
    // orphan/terminal 판정에서 같은 키를 지운다. 그 지연된 삭제가 아래 setItem 과
    // 회복 effect 의 getItem 사이에 도착하면 훅이 저장 세션 대신 새로 만든 sessionId 로
    // 폴백해(invite 소지 = 이어가기 권한, 2026-08-12 결정) resume 인자가 어긋난다.
    // 전체 스위트에서만 간헐 실패하던 원인이 이것이다 — 무효 링크 테스트가 이미
    // invite-invalid 를 쓰는 것과 같은 관례로 전용 토큰을 준다.
    window.localStorage.setItem(
      'survey-session:survey-1:invite:invite-terminal',
      'old-page-session',
    );
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue(null);

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-terminal"
        testToken={null}
      />,
    );
    expect(await screen.findByPlaceholderText('첫 답변')).toHaveValue('');
    expect(resume).toHaveBeenCalledWith({
      surveyId: 'survey-1',
      sessionId: 'old-page-session',
      inviteToken: 'invite-terminal',
    }, expect.anything());
    expect(
      window.localStorage.getItem('survey-session:survey-1:invite:invite-terminal'),
    ).toBeNull();
    expect(createWithFirstAnswer).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '다시 테스트하기' })).not.toBeInTheDocument();
  });

  it('같은 버전 target 답을 복원해도 첫 새 입력 전에는 telemetry를 쓰지 않는다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '기존 답' },
    });
    createWithFirstAnswer.mockResolvedValue({
      kind: 'created',
      id: 'response-1',
      contactTargetId: 'target-1',
    });
    stepVisit.mockResolvedValue(undefined);

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );

    expect(await screen.findByDisplayValue('기존 답')).toBeInTheDocument();
    expect(stepVisit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('두 번째 답변'), {
      target: { value: '새 입력' },
    });

    await waitFor(() =>
      expect(createWithFirstAnswer).toHaveBeenCalledWith(
        expect.objectContaining({
          questionId: 'q2',
          attemptId: expect.any(String),
          sessionId: expect.any(String),
        }), expect.anything(),
      ),
    );
    await waitFor(() => expect(stepVisit).toHaveBeenCalledTimes(1));
  });

  it('복구된 target을 제출한 뒤 store reset이 recovery와 telemetry를 다시 열지 않는다', async () => {
    const completing = deferred<undefined>();
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '기존 답' },
    });
    createBlank.mockResolvedValue({
      kind: 'created',
      id: 'response-1',
      contactTargetId: 'target-1',
    });
    complete.mockReturnValue(completing.promise);
    stepVisit.mockResolvedValue(undefined);

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );

    expect(await screen.findByDisplayValue('기존 답')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '제출' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(createBlank).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(stepVisit).toHaveBeenCalledTimes(1));

    await act(async () => {
      completing.resolve(undefined);
      await completing.promise;
    });
    await waitFor(() => expect(useSurveyResponseStore.getState().currentResponseId).toBeNull());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(resume).toHaveBeenCalledTimes(1);
    expect(stepVisit).toHaveBeenCalledTimes(1);
  });

  it('복구된 target의 저장 중 무효 cleanup이 responseId와 telemetry를 다시 살리지 않는다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: false,
      questionResponses: { q1: '기존 답' },
    });
    createWithFirstAnswer.mockResolvedValue({
      kind: 'blocked',
      reason: 'invalid_test_token',
    });

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );

    expect(await screen.findByDisplayValue('기존 답')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('두 번째 답변'), {
      target: { value: '새 입력' },
    });
    expect(
      await screen.findByRole('heading', { name: '유효하지 않은 테스트 링크입니다' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(useSurveyResponseStore.getState().currentResponseId).toBeNull());

    expect(resume).toHaveBeenCalledTimes(1);
    expect(stepVisit).not.toHaveBeenCalled();
  });

  it('anonymous test 첫 입력 payload에는 attempt identity를 추가하지 않는다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'anonymous',
      },
    });
    createWithFirstAnswer.mockResolvedValue({
      kind: 'created',
      id: 'anonymous-response-1',
      contactTargetId: null,
    });
    stepVisit.mockResolvedValue(undefined);

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken={null}
        testToken="anonymous-test-token"
      />,
    );
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: '익명 테스트 응답' },
    });

    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    const input = createWithFirstAnswer.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input['testToken']).toBe('anonymous-test-token');
    expect(input).not.toHaveProperty('attemptId');
  });

  it('flow를 새로 열면 이전 화면과 다른 attempt로 첫 입력을 시작한다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue(null);
    createWithFirstAnswer
      .mockResolvedValueOnce({
        kind: 'created',
        id: 'response-1',
        contactTargetId: 'target-1',
      })
      .mockResolvedValueOnce({
        kind: 'created',
        id: 'response-1',
        contactTargetId: 'target-1',
      });
    stepVisit.mockResolvedValue(undefined);

    const first = render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );
    await settleRecovery(1);
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: '첫 화면' },
    });
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    const firstAttempt = createWithFirstAnswer.mock.calls[0]?.[0]?.attemptId;
    first.unmount();
    useSurveyResponseStore.getState().resetResponseState();

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );
    await settleRecovery(2);
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: '새 화면' },
    });
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(2));
    const secondAttempt = createWithFirstAnswer.mock.calls[1]?.[0]?.attemptId;

    expect(firstAttempt).toMatch(/^[0-9a-f-]{36}$/i);
    expect(secondAttempt).toMatch(/^[0-9a-f-]{36}$/i);
    expect(secondAttempt).not.toBe(firstAttempt);
  });

  it('같은 flow에서 invite identity가 바뀌면 이전 응답을 새 invite로 완료하지 않는다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue(null);
    createWithFirstAnswer
      .mockResolvedValueOnce({ kind: 'created', id: 'response-a', contactTargetId: 'target-a' })
      .mockResolvedValueOnce({ kind: 'created', id: 'response-b', contactTargetId: 'target-b' });
    complete.mockResolvedValue(undefined);
    stepVisit.mockResolvedValue(undefined);

    const { rerender } = render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );
    await settleRecovery(1);
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: 'A 응답' },
    });
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(1));
    const firstCreate = createWithFirstAnswer.mock.calls[0]?.[0] as {
      attemptId: string;
      sessionId: string;
    };

    rerender(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-b"
        testToken={null}
      />,
    );

    expect(await screen.findByPlaceholderText('첫 답변')).toHaveValue('');
    await settleRecovery(2);
    fireEvent.change(screen.getByPlaceholderText('첫 답변'), {
      target: { value: 'B 응답' },
    });
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalledTimes(2));
    const secondCreate = createWithFirstAnswer.mock.calls[1]?.[0] as {
      attemptId: string;
      sessionId: string;
    };
    expect(secondCreate.attemptId).not.toBe(firstCreate.attemptId);
    expect(secondCreate.sessionId).not.toBe(firstCreate.sessionId);

    expect(screen.queryByRole('button', { name: '제출' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() =>
      expect(complete).toHaveBeenCalledWith(
        expect.objectContaining({
          responseId: 'response-b',
          attemptId: secondCreate.attemptId,
          sessionId: secondCreate.sessionId,
        }),
      ),
    );
    expect(complete).not.toHaveBeenCalledWith(
      expect.objectContaining({ responseId: 'response-a' }),
    );
  });

  it('저장 중 무효화된 target 링크는 재시작 CTA 없는 종료 화면으로 전환한다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: targetSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    resume.mockResolvedValue(null);
    createWithFirstAnswer.mockResolvedValue({
      kind: 'blocked',
      reason: 'invalid_test_token',
    });

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );
    await settleRecovery(1);
    fireEvent.change(await screen.findByPlaceholderText('첫 답변'), {
      target: { value: '응답' },
    });

    expect(
      await screen.findByRole('heading', { name: '유효하지 않은 테스트 링크입니다' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 테스트하기' })).not.toBeInTheDocument();
  });

  it('임시저장 복원 시 이전 버튼 경로(stepHistory)를 재구성한다', async () => {
    bySlug.mockResolvedValue({ id: 'survey-1' });
    forResponse.mockResolvedValue({
      survey: multiPageSurvey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: 'valid',
        testSessionKind: 'target',
      },
    });
    attrsLookup.mockResolvedValue({});
    stepVisit.mockResolvedValue(undefined);
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      resumed: true,
      questionResponses: { q1: '답1', q2: '답2' },
      currentStepId: 'page:q3',
    });

    render(
      <SurveyResponseFlow
        surveyIdentifier="target-survey"
        inviteToken="invite-a"
        testToken={null}
      />,
    );

    // 저장된 3페이지로 복원된다
    expect(await screen.findByPlaceholderText('셋째 답변')).toBeInTheDocument();

    // 회귀 지점: 복원이 currentStepIndex 만 되돌리고 stepHistory 를 비워 두면
    // 이전 버튼이 영구 비활성이 된다.
    const prevButtons = screen.getAllByRole('button', { name: '이전' });
    for (const button of prevButtons) expect(button).toBeEnabled();

    // 실제로 직전 페이지(2페이지)로 되돌아간다
    fireEvent.click(prevButtons[0]!);
    expect(await screen.findByPlaceholderText('둘째 답변')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('둘째 답변')).toHaveValue('답2');
  });
});
