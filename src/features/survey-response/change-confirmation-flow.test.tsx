import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

const questions: Question[] = [
  {
    id: 'q-prior',
    type: 'text',
    title: '지난 회차에 답한 질문',
    description: '',
    required: false,
    order: 0,
  },
  {
    id: 'q-new',
    type: 'text',
    title: '올해 새로 생긴 질문',
    description: '',
    required: false,
    order: 1,
  },
  {
    id: 'q-second-page',
    type: 'text',
    title: '두 번째 페이지 질문',
    description: '',
    required: false,
    order: 2,
    pageBreakBefore: true,
  },
] as Question[];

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

function renderFlow({ invite = true }: { invite?: boolean } = {}) {
  render(
    <SurveyResponseFlow
      mode="public"
      surveyIdentifier="survey-tracking"
      {...(invite ? { inviteToken: 'invite-1' } : {})}
    />,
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

/** complete 로 서버에 실제로 나간 응답 묶음. */
function submittedResponses(): Record<string, unknown> {
  const call = complete.mock.calls.at(-1)?.[0] as
    { data?: { questionResponses?: Record<string, unknown> } } | undefined;
  return call?.data?.questionResponses ?? {};
}

afterEach(() => {
  vi.useRealTimers();
});

describe('변동 확인 컨트롤 노출', () => {
  it('이월 값이 있는 문항에만 컨트롤이 나타난다', async () => {
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => {
      expect(screen.getAllByRole('radio', { name: '2025년 조사와 같음' })).toHaveLength(1);
    });
    // 신규 문항 자리에는 컨트롤이 없다 — 무엇과 비교할지 알 수 없다.
    expect(screen.getAllByRole('radio', { name: '달라졌습니다' })).toHaveLength(1);
  });

  it('표시 조건으로 숨겨진 문항에는 확인을 요구하지 않는다', async () => {
    const user = userEvent.setup();
    forResponse.mockResolvedValue({
      survey: createSurvey({
        questions: [
          {
            ...questions[0],
            // q-new 가 'yes' 일 때만 보이는 문항 — 초기값이 비어 있어 숨겨진다.
            displayCondition: {
              logicType: 'AND',
              conditions: [
                {
                  id: 'cond-1',
                  sourceQuestionId: 'q-new',
                  conditionType: 'value-match',
                  requiredValues: ['yes'],
                },
              ],
            },
          },
          questions[1],
          questions[2],
        ] as Question[],
      }),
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

    renderFlow();
    await screen.findByText('올해 새로 생긴 질문');
    expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).toBeNull();

    await user.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText('두 번째 페이지 질문')).toBeTruthy();
  });

  it('익명 응답자 화면에는 나타나지 않는다', async () => {
    renderFlow({ invite: false });
    await screen.findByText('지난 회차에 답한 질문');
    expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).toBeNull();
  });
});

describe('변동 확인 진행 차단', () => {
  it('밝히지 않으면 다음으로 넘어가지 못하고 해당 문항을 짚어준다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('button', { name: /다음/ }));

    // 페이지가 넘어가지 않았다
    expect(screen.queryByText('두 번째 페이지 질문')).toBeNull();
    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
  });

  it('밝히면 다음 페이지로 넘어간다 — 응답 필수 여부와 무관하다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText('두 번째 페이지 질문')).toBeTruthy();
  });
});

describe('변동 확인 상태 보존', () => {
  it('밝힌 확인이 응답 저장 형태의 사이드카로 서버에 실려 간다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    // 실제 문항 답변이 있어야 응답 행이 생긴다 — 사이드카는 그 행에 얹혀 저장된다.
    const inputs = screen.getAllByRole('textbox');
    // 두 번째 입력이 신규 문항 — 첫 번째는 이월 값이 채워진 문항이다.
    await user.type(inputs[1] as HTMLElement, '올해 답');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalled());

    await user.click(screen.getByRole('radio', { name: '달라졌습니다' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));

    await waitFor(() => {
      const payloads = saveDraft.mock.calls.map(
        (call) => (call[0] as { answers: Record<string, unknown> }).answers,
      );
      expect(
        payloads.some(
          (answers) =>
            (answers['__changeConfirm__'] as Record<string, string> | undefined)?.['q-prior'] ===
            'changed',
        ),
      ).toBe(true);
    });
  });

  it('재진입 복원이 이미 밝힌 확인을 되살린다', async () => {
    window.localStorage.setItem('survey-session:survey-tracking:invite:invite-1', 'session-1');
    resume.mockResolvedValue({
      id: 'response-1',
      status: 'in_progress',
      questionResponses: { 'q-prior': '작년 답', __changeConfirm__: { 'q-prior': 'same' } },
      currentStepId: null,
      draftSeq: 3,
      resumed: false,
      affectedQuestionIds: [],
    });

    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(
        (screen.getByRole('radio', { name: '2025년 조사와 같음' }) as HTMLInputElement).checked,
      ).toBe(true),
    );
  });
});

describe('이월 값 잠금과 복사', () => {
  /** 첫 문항(이월 값 보유)의 입력란. */
  function priorInput(): HTMLInputElement {
    return screen.getAllByRole('textbox')[0] as HTMLInputElement;
  }

  /**
   * 실제 잠김 여부. `input.disabled` 는 자기 속성만 반영하므로(브라우저도 동일)
   * fieldset 조상으로 잠긴 상태는 `:disabled` 매칭으로 본다.
   */
  function priorInputLocked(): boolean {
    return priorInput().matches(':disabled');
  }

  it('밝히기 전에는 입력이 잠긴 채 이월 값이 보인다', async () => {
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => expect(priorInput().value).toBe('작년 답'));
    expect(priorInputLocked()).toBe(true);
  });

  it('"달라짐"을 고르면 입력이 열리고 이월 값이 채워진 채로 시작한다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => expect(priorInputLocked()).toBe(true));

    await user.click(screen.getByRole('radio', { name: '달라졌습니다' }));

    await waitFor(() => expect(priorInputLocked()).toBe(false));
    expect(priorInput().value).toBe('작년 답');
  });

  it('"같음"을 고르면 잠긴 채로 남고 이월 값이 이번 회차 응답으로 나간다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => expect(priorInputLocked()).toBe(true));

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    expect(priorInputLocked()).toBe(true);

    await user.click(screen.getByRole('button', { name: /다음/ }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: /다음/ }));

    await waitFor(() => expect(submittedResponses()['q-prior']).toBe('작년 답'));
  });

  it('"달라짐"에서 고친 뒤 "같음"으로 되돌리면 이월 값으로 돌아간다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => expect(priorInputLocked()).toBe(true));

    await user.click(screen.getByRole('radio', { name: '달라졌습니다' }));
    await waitFor(() => expect(priorInputLocked()).toBe(false));
    await user.clear(priorInput());
    await user.type(priorInput(), '올해 답');
    await waitFor(() => expect(priorInput().value).toBe('올해 답'));

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    await waitFor(() => expect(priorInput().value).toBe('작년 답'));
  });

  it('보지 못한 문항은 이월 값으로 채워지지 않고 빈칸으로 남는다', async () => {
    const user = userEvent.setup();
    forResponse.mockResolvedValue({
      survey: createSurvey({
        questions: [
          questions[0],
          questions[1],
          questions[2],
          {
            id: 'q-unreached',
            type: 'text',
            title: '도달하지 못하는 질문',
            description: '',
            required: false,
            order: 3,
            // q-new 가 'yes' 여야 보이는데 응답자는 손대지 않는다.
            displayCondition: {
              logicType: 'AND',
              conditions: [
                {
                  id: 'cond-unreached',
                  sourceQuestionId: 'q-new',
                  conditionType: 'value-match',
                  requiredValues: ['yes'],
                },
              ],
            },
          },
        ] as Question[],
      }),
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
    priorAnswersLookup.mockResolvedValue({
      'q-prior': '작년 답',
      'q-unreached': '작년에 답한 값',
    });

    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: /다음/ }));

    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()['q-prior']).toBe('작년 답');
    expect(submittedResponses()['q-unreached']).toBeUndefined();
  });
});

describe('필수 여부와 변동 확인은 별개 축이다', () => {
  /** q-prior 를 필수로 세운 설문 — 이월 값이 있고 아직 밝히지 않은 상태다. */
  function arrangeRequiredPriorQuestion() {
    forResponse.mockResolvedValue({
      survey: createSurvey({
        questions: [{ ...questions[0], required: true }, questions[1], questions[2]] as Question[],
      }),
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
  }

  it('잠긴 필수 문항에 "필수 질문에 답변해주세요"를 띄우지 않는다', async () => {
    const user = userEvent.setup();
    arrangeRequiredPriorQuestion();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );
    // 입력이 잠겨 있어 응답자가 따를 수 없는 요구다 — 변동 확인 게이트가 대신 막는다.
    expect(screen.queryByText(/필수 질문에 답변해주세요/)).toBeNull();

    // 티켓 14 이후 하단 안내는 "다음"을 시도한 뒤에만 뜬다 — 그래서 진입 직후 부재는 자명하다.
    // 시도한 뒤에도 변동 확인 게이트가 필수 게이트보다 앞이라 필수 안내가 서지 않아야 한다.
    await user.click(screen.getByRole('button', { name: /다음/ }));
    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
    expect(screen.queryByText(/필수 질문에 답변해주세요/)).toBeNull();
  });

  it('잠긴 필수 문항에서 "다음"을 누르면 필수가 아니라 변동 확인을 요구한다', async () => {
    const user = userEvent.setup();
    arrangeRequiredPriorQuestion();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText(/변동 여부를 선택해주세요/)).toBeTruthy();
    expect(screen.queryByText('필수 질문입니다')).toBeNull();
  });

  it('밝히고 나면 복사된 이월 값이 필수를 충족해 다음으로 넘어간다', async () => {
    const user = userEvent.setup();
    arrangeRequiredPriorQuestion();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));

    expect(await screen.findByText('두 번째 페이지 질문')).toBeTruthy();
  });
});

describe('완전 동일 확인', () => {
  it('"달라짐"인데 한 칸도 안 고쳤으면 제출 전에 한 번 묻고, 확인하면 제출된다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '달라졌습니다' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('radio', { name: '달라졌습니다' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: /다음/ }));

    // 막지 않고 묻기만 한다 — 아직 제출은 나가지 않았다.
    const dialogText = await screen.findByText(/달라졌다고 하셨지만/);
    expect(dialogText).toBeTruthy();
    expect(complete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '이대로 제출' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
  });

  it('"같음"만 고른 응답은 되묻지 않고 바로 제출된다', async () => {
    const user = userEvent.setup();
    renderFlow();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() =>
      expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).not.toBeNull(),
    );

    await user.click(screen.getByRole('radio', { name: '2025년 조사와 같음' }));
    await user.click(screen.getByRole('button', { name: /다음/ }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: /다음/ }));

    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(screen.queryByText(/달라졌다고 하셨지만/)).toBeNull();
  });
});

/**
 * 문항별 변동 확인이 **꺼진** 설문 (기본값). 이월 값이 답으로 미리 깔리고 응답자가 고치면
 * 덮어쓴다. 위 묶음이 기술하는 잠금·확인·되묻기는 이 경로에서 전부 사라져야 한다.
 */
describe('변동 확인 스위치 꺼짐 — 이월 값 프리필', () => {
  function renderWithSwitchOff(survey: Survey = createSurvey()) {
    forResponse.mockResolvedValue({
      survey,
      versionId: 'version-1',
      control: {
        isPaused: false,
        pausedMessage: null,
        testSession: null,
        testSessionKind: null,
        priorWaveLabel: '2025년 조사',
        changeConfirmEnabled: false,
      },
    });
    renderFlow();
  }

  it('확인 컨트롤이 아예 나타나지 않는다', async () => {
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    await waitFor(() => {
      expect(screen.getByDisplayValue('작년 답')).toBeInTheDocument();
    });
    expect(screen.queryByRole('radio', { name: '2025년 조사와 같음' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '달라졌습니다' })).toBeNull();
  });

  it('이월 값이 답으로 깔리고 입력이 잠겨 있지 않다', async () => {
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    const input = await screen.findByDisplayValue('작년 답');
    expect(input).not.toBeDisabled();
    expect(input).not.toHaveAttribute('readonly');
  });

  it('밝히지 않아도 다음 페이지로 넘어간다', async () => {
    const user = userEvent.setup();
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    await screen.findByDisplayValue('작년 답');
    await user.click(screen.getByRole('button', { name: '다음' }));
    expect(await screen.findByText('두 번째 페이지 질문')).toBeInTheDocument();
  });

  it('손대지 않은 이월 값이 그대로 제출된다', async () => {
    const user = userEvent.setup();
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    await screen.findByDisplayValue('작년 답');
    await user.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()['q-prior']).toBe('작년 답');
  });

  it('고친 값이 이월 값을 덮어쓰고, 되묻지 않고 바로 제출된다', async () => {
    const user = userEvent.setup();
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    const input = await screen.findByDisplayValue('작년 답');
    await user.clear(input);
    await user.type(input, '올해 답');
    await user.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()['q-prior']).toBe('올해 답');
  });

  it('변동 확인 사이드카가 서버로 나가지 않는다', async () => {
    const user = userEvent.setup();
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    await screen.findByDisplayValue('작년 답');
    await user.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()).not.toHaveProperty('__changeConfirm__');
  });

  it('프리필이 응답 쓰기 창구를 타 초안에 남는다 — 단, 링크를 열기만 해서는 응답 행을 만들지 않는다', async () => {
    // 직접 setResponses 로 쓰면 초안 큐에 실리지 않아 서버에 남지 않는다. 그러면 중도
    // 이탈 후 재진입에서 회복이 응답 묶음을 갈아끼워 이미 지나온 페이지의 이월 값이
    // 통째로 사라진다. 그래서 창구(handleResponse)는 타되, 명단 값 칸처럼 응답자의 답이 아니라
    // 첫 답 INSERT 는 건너뛴다 — 행은 응답자가 실제로 답할 때 생기고 이월 값은 그 초안에 실린다
    // (2026-11-06, prior-prefill-resume-race.test.tsx).
    const user = userEvent.setup();
    renderWithSwitchOff();
    await screen.findByText('지난 회차에 답한 질문');
    await screen.findByDisplayValue('작년 답');
    expect(createWithFirstAnswer).not.toHaveBeenCalled();

    await user.type(screen.getAllByRole('textbox')[1]!, '새');
    await waitFor(() => expect(createWithFirstAnswer).toHaveBeenCalled());
    expect(createWithFirstAnswer.mock.calls[0]![0]).toMatchObject({ questionId: 'q-new' });
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() =>
      expect(saveDraft).toHaveBeenCalledWith(
        expect.objectContaining({ answers: expect.objectContaining({ 'q-prior': '작년 답' }) }), expect.anything(),
      ),
    );
  });

  /** 라디오 q-cond 가 '해당있음'(코드 A) 일 때만 q-dep 이 보이는 설문. */
  function conditionalSurvey() {
    return createSurvey({
      questions: [
        {
          id: 'q-cond',
          type: 'radio',
          title: '해당 여부',
          description: '',
          required: false,
          order: 0,
          options: [
            { id: 'o-a', label: '해당있음', value: 'A' },
            { id: 'o-b', label: '해당없음', value: 'B' },
          ],
        },
        {
          id: 'q-dep',
          type: 'text',
          title: '하위 질문',
          description: '',
          required: false,
          order: 1,
          displayCondition: {
            logicType: 'AND',
            conditions: [
              {
                id: 'cond-1',
                sourceQuestionId: 'q-cond',
                conditionType: 'value-match',
                requiredValues: ['A'],
              },
            ],
          },
        },
        questions[2],
      ] as Question[],
    });
  }

  it('뒤늦게 숨겨진 문항의 손대지 않은 이월 값은 제출에서 빠진다', async () => {
    const user = userEvent.setup();
    priorAnswersLookup.mockResolvedValue({ 'q-cond': 'A', 'q-dep': '작년 하위 답' });
    renderWithSwitchOff(conditionalSurvey());

    await screen.findByText('해당 여부');
    await waitFor(() => expect(screen.getByRole('radio', { name: '해당있음' })).toBeChecked());
    await screen.findByText('하위 질문');
    // 라디오가 지난 회차 답으로 채워지고, 그 덕에 하위 문항이 보이며 함께 채워진다.
    await screen.findByDisplayValue('작년 하위 답');

    // 앞 문항을 바꿔 하위 문항을 숨긴다.
    await user.click(screen.getByRole('radio', { name: '해당없음' }));
    await waitFor(() => expect(screen.queryByDisplayValue('작년 하위 답')).toBeNull());

    await user.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()['q-cond']).toBe('B');
    expect(submittedResponses()).not.toHaveProperty('q-dep');
  });

  // 스펙 2026-09-07 숨은 문항 응답 삭제 이후 — 손댄 값도 예외 없이 지워진다. 삭제는
  // 응답 상태(strip Hidden Question Values)에서 일어나므로 프리필 경로에서 온 값인지,
  // 응답자가 직접 고친 값인지 더는 구분하지 않는다.
  it('숨겨지면 응답자가 고친 값도 제출에서 지워진다', async () => {
    const user = userEvent.setup();
    priorAnswersLookup.mockResolvedValue({ 'q-cond': 'A', 'q-dep': '작년 하위 답' });
    renderWithSwitchOff(conditionalSurvey());

    await screen.findByText('해당 여부');
    const sub = await screen.findByDisplayValue('작년 하위 답');
    await user.clear(sub);
    await user.type(sub, '올해 고친 하위 답');
    await user.click(screen.getByRole('radio', { name: '해당없음' }));
    await waitFor(() => expect(screen.queryByDisplayValue('올해 고친 하위 답')).toBeNull());

    await user.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('두 번째 페이지 질문');
    // 마지막 스텝의 제출 버튼도 라벨은 "다음" 이다.
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(complete).toHaveBeenCalled());
    expect(submittedResponses()).not.toHaveProperty('q-dep');
  });

  /**
   * 삭제(strip Hidden Question Values)와 프리필(collectPriorAnswerPrefills)이 같은
   * 응답 상태를 두고 반대 방향으로 움직인다 — 하나는 숨은 문항 값을 지우고, 다른 하나는
   * 표시되는 빈 문항을 이월 값으로 채운다. 응답자가 직접 지운 값은 영영 사라지지만
   * (hidden-question-deletion-flow.test.tsx "되돌려도 지워진 값은 살아나지 않는다"),
   * 이월 값은 그 진짜 출처가 `contact_prior_answers`(prior 인자)에 그대로 남아 있고
   * 프리필 규칙이 "이미 값이 있으면 덮지 않는다"이므로, 지워져 빈 문항이 되면 다시
   * 채워진다. 두 effect 가 서로 되받아치며 무한 루프를 만들지 않는다는 것도 함께 본다 —
   * 실제로 루프가 나면 React 가 update depth 초과를 던져 이 테스트 자체가 실패한다.
   */
  it('숨어서 지워진 이월 값도 다시 보이면 프리필로 되살아난다', async () => {
    const user = userEvent.setup();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    priorAnswersLookup.mockResolvedValue({ 'q-cond': 'A', 'q-dep': '작년 하위 답' });
    renderWithSwitchOff(conditionalSurvey());

    await screen.findByText('해당 여부');
    // 1) 상류가 이월 값 'A' 로 프리필돼 하위 문항이 보이고, 하위 문항도 이월 값으로 채워진다.
    await waitFor(() => expect(screen.getByRole('radio', { name: '해당있음' })).toBeChecked());
    await screen.findByText('하위 질문');
    await screen.findByDisplayValue('작년 하위 답');

    // 2) 상류를 바꿔 하위 문항을 숨기면 삭제 effect 가 값을 곧바로 지운다.
    await user.click(screen.getByRole('radio', { name: '해당없음' }));
    await waitFor(() => expect(screen.queryByText('하위 질문')).toBeNull());
    await waitFor(() => expect(screen.queryByDisplayValue('작년 하위 답')).toBeNull());

    // 3) 상류를 원래대로 되돌리면 하위 문항이 다시 보이고, 빈 자리에 프리필이 다시 깐다.
    // 응답자가 직접 타이핑해 지운 값과 달리, 이월 값은 소스가 살아 있어 되살아난다.
    await user.click(screen.getByRole('radio', { name: '해당있음' }));
    await screen.findByText('하위 질문');
    await screen.findByDisplayValue('작년 하위 답');

    // 프리필(add)·삭제(remove) 두 effect 가 서로 되받아치지 않고 안정적으로 정착했다 —
    // React 의 update depth 경고/에러가 한 번도 나지 않았다.
    expect(
      consoleErrorSpy.mock.calls.some((call) => String(call[0]).includes('Maximum update depth')),
    ).toBe(false);
    consoleErrorSpy.mockRestore();
  });

  it('이월 값이 없는 문항은 빈칸으로 남는다', async () => {
    renderWithSwitchOff();
    await screen.findByText('올해 새로 생긴 질문');
    await screen.findByDisplayValue('작년 답');
    const inputs = screen.getAllByRole('textbox');
    expect(inputs.some((el) => (el as HTMLInputElement).value === '')).toBe(true);
  });
});
