import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';

import { toast } from 'sonner';

import { isRelaxableIssueKind } from '@/features/survey-response/lib/admin-edit-required-relax';
import type { SaveAdminEditPayload } from '@/features/survey-response/lib/admin-edit';
import { collectNumericIssues } from '@/features/survey-response/lib/numeric-validation';
import { resolveRebasedVersionId } from '@/features/survey-response/lib/version-rebase';
import { consumeSeedWrite } from '@/features/survey-response/stores/live-response-sources';
import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import { OPT_TEXTS_KEY } from '@/lib/option-text-read';
import type { ClientSignals } from '@/lib/duplicate-detection/types';
import { type CompletionOutcome, outcomeFromStatus } from '@/features/survey-response/lib/completion-screen';
import { midSurveyClosedBody } from '@/lib/quota/closed-message';
import { applyRepeatBlockCondition } from '@/lib/question/row-repeat';
import { applyStructuralSurvival } from '@/lib/survey-response/structural-survival';
import { type FormulaEvalCtx, withCalcValues } from '@/lib/survey/cell-formula';
import type { PriorAnswers } from '@/lib/survey/prior-answers';
import { type RenderStep, findStepIndexOfQuestion, stepIdOf } from '@/utils/group-ordering';
import { useLatestRef } from '@/hooks/use-latest-ref';
import { client } from '@/shared/lib/rpc';
import type { RescueContextPayload } from '@/shared/types/rescue-context';
import type { TestAttemptIdentity } from '@/shared/types/test-attempt';
import type { Question, QuestionGroup, Survey } from '@/types/survey';
import { type SurveyLocale, toInlineLocale } from '@/types/survey-locale';
import { systemText } from '@/utils/system-strings';
import type { BranchEvalCtx } from '@/utils/branch-logic';
import {
  collectTraversedQuestionIds,
  shouldDisplayDynamicGroup,
  shouldDisplayRow,
} from '@/utils/branch-logic';

import {
  appendSentSeq,
  clearLocalDraft,
  localDraftKey,
  nextDraftSeq,
  readLocalDraft,
  sweepLocalDrafts,
  usesLocalDraft,
  writeLocalDraft,
} from '../lib/local-draft';
import { reportSaveFailure } from '../lib/report-save-failure';
import { withRequestTimeout } from '../lib/request-timeout';
import {
  BAND_FAILURE_THRESHOLD,
  classifySaveFailure,
  isConnectionFailure,
  isRejectedBeforeHandling,
} from '../lib/save-retry-schedule';
import type { SaveBandState } from '../save-guard-notices';
import {
  readSessionKey,
  removeSessionKey,
  sendDraftBeacon,
  sessionStorageKey,
  writeSessionKey,
} from './session-helpers';
import { type SaveRetryChannel, useOnlineStatus, useSaveRetry } from './use-save-retry';
import {
  type DuplicateStatus,
  handleInvalidTestLinkMutationError,
  handlePausedMutationError,
  handleResponseResetError,
  handleTestVersionRepublishedError,
} from './use-duplicate-guard';

type ResponsesMap = Record<string, unknown>;

/**
 * 미저장 답변의 안정적 지문. 키 순서에 흔들리지 않도록 정렬 후 직렬화한다.
 * 동일 내용으로 반복 발사되는 beacon 을 걸러내는 데 쓴다.
 */
function snapshotOfAnswers(answers: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(answers)
      .sort()
      .map((key) => [key, answers[key]]),
  );
}

/**
 * 답변 입력 후 이 시간 동안 추가 입력이 없으면 백그라운드로 draft 를 저장한다 (trailing).
 * 타이핑 중에는 타이머가 계속 리셋되므로 발사 시점엔 항상 그 순간의 최신 값이 나간다.
 * 목표는 "다음" 클릭 시점에 pending 을 비워둬 전환이 서버 왕복 없이 즉시 일어나게 하는 것.
 *
 * 800ms 였을 때 표 문항(라디오 그리드)의 자연스러운 클릭 간격(1~2초)이 매 클릭을
 * saveDraft 1건으로 변환해 응답자 한 명이 분당 수십 건을 발사했다(8/10 리미터 사고).
 * 5초로 늘려 한 문항 안의 연속 입력을 한 요청으로 뭉친다. 입력이 계속 이어져 트레일링이
 * 영영 밀리는 경우를 대비해 MAX_WAIT 을 상한으로 둔다 — 어떤 입력 패턴에서도 세션당
 * 요청은 최대 12회/분(디바운스), 지속 입력 중에도 15초마다 1회 체크포인트가 보장된다.
 */
const DRAFT_AUTOSAVE_DEBOUNCE_MS = 5000;

/** 첫 미저장 입력 이후 이 시간이 지나면 입력이 계속돼도 draft 를 발사한다 (maxWait). */
const DRAFT_AUTOSAVE_MAX_WAIT_MS = 15000;

// DuplicateStatus 타입은 use-duplicate-guard 가 소유한다(진입 시 중복검사의 주 소유자).
// handleResponse/handleSubmit 가 blocked 로 set 하므로 여기서 re-export 해 기존 import 경로를 유지한다.
export type { DuplicateStatus };

/**
 * survey-response-flow.tsx 의 admin-edit 전용 컨텍스트. handleSubmit 의 admin-edit 분기에서 소비.
 * 컴포넌트 props 의 adminContext 와 동일 구조 (값만 전달).
 */
interface AdminContext {
  responseId: string;
  surveyId: string;
  initialResponses: ResponsesMap;
  versionSnapshot: unknown;
  initialContactAttrs: Record<string, string>;
  onSubmit: (payload: SaveAdminEditPayload) => Promise<void>;
}

interface UseResponseLifecycleArgs {
  // 모드/식별
  isAdminEdit: boolean;
  isPreview?: boolean;
  /** 완료 화면 여부. 이탈 시점 draft beacon 게이트 전용 (다른 경로는 사용하지 않는다). */
  isCompleted?: boolean;
  /** 중복·쿼터·중단 등 terminal blocked 화면 여부. 이탈 시점 draft beacon 게이트 전용. */
  terminalBlocked?: boolean;
  adminContext: AdminContext | undefined;
  inviteToken: string | null;
  /** ?test=<token>. isTestSession 일 때만 create/complete 게이트로 전달해 isTest 로 기록시킨다. */
  testToken: string | null;
  /**
   * 이어 넘길 값 — 들어온 링크의 쿼리 중 설정된 이름의 값(패널 회원 ID). 응답 행을 만드는
   * create 두 경로에 실어 서버가 metadata.entryParams 로 남기게 한다. 없으면 빈 객체.
   */
  entryParams?: Readonly<Record<string, string>>;
  /** control.testSession==='valid'. 유효 테스트 세션이면 중단 게이트를 우회한다. */
  isTestSession: boolean;
  /** 대상자 테스트에서만 존재하는 현재 화면의 안정적인 attempt/session 식별자. */
  testIdentity: TestAttemptIdentity | null;
  /** 이 화면의 attempt가 첫 실제 입력으로 서버 쓰기 소유권을 얻었는지 여부. */
  hasTestAttemptOwnership: boolean;
  setHasTestAttemptOwnership: Dispatch<SetStateAction<boolean>>;

  // 설문/스텝 파생값
  loadedSurvey: Survey | null;
  /** calc 셀 수식 평가(LUT 참조)·저장 페이로드 주입용. survey-response-flow 의 formulaCtx 와 동일 소스(병합 전 원본). */
  contactAttrs: Record<string, string | undefined>;
  /** 이월 응답 한 벌(원본) — 입력 형식 검사의 면제 판정에만 쓴다. */
  priorAnswers: PriorAnswers | null;
  currentStep: RenderStep | undefined;
  currentStepIndex: number;
  steps: RenderStep[];
  questions: Question[];
  groups: QuestionGroup[];
  visibleQuestions: Question[];
  evalCtx: BranchEvalCtx;

  // 응답 상태 (컴포넌트 소유)
  responses: ResponsesMap;
  setResponses: Dispatch<SetStateAction<ResponsesMap>>;

  // 세션/버전/신호
  sessionId: string;
  versionId: string | null;
  /**
   * 무중단 갈아타기(티켓 04) — create 결과의 versionId 가 알던 값과 다르면(서버 재핀) 호출된다.
   * 컴포넌트가 최신 스냅샷 재취득 + 구조 생존 필터 + 안내 문구 표시를 수행한다.
   */
  onVersionRebase?: (newVersionId: string) => void;
  signals: ClientSignals | null;
  // 봇 방어 허니팟 입력 ref — create 시점에 .value 를 읽어 서버로 전달(봇이 채우면 차단).
  honeypotRef: RefObject<HTMLInputElement | null>;

  // 응답 스토어 액션 (컴포넌트 소유)
  currentResponseId: string | null;
  setCurrentResponseId: (id: string) => void;
  setPendingResponse: (questionId: string, value: unknown) => void;
  resetResponseState: () => void;

  // 회복 가드 (use-session-recovery 소유)
  isRecovering: boolean;
  /**
   * 이어하기 세션에서 서버가 응답 행에 마지막으로 적용한 draft seq(resume 응답의 draftSeq).
   * 매 페이지 로드마다 0 부터 다시 시작하는 draftSeqRef 를 이 값으로 올려, 2차 세션의 첫 flush
   * 가 1차 세션이 이미 적용한 seq 보다 낮아 stale 로 막히는 것을 방지한다. 값이 오르는 방향
   * (Math.max)으로만 반영되므로 회복 응답이 늦게 도착해도 이미 발급한 seq 를 되돌리지 않는다.
   */
  recoveredDraftSeq: number | undefined;

  // 검증 파생값 (컴포넌트 소유)
  isQuestionAnswered: (question: Question) => boolean;
  /**
   * 필수 여부 — 「다음」 게이트와 같은 술어(질문 필수 + 쿼터 게이트 + 그룹별 필수).
   * 제출의 최종 검사가 따로 정하면 앞 페이지 검사를 건너뛴 응답(재개 등)이 그 문항을 비운 채 완료된다.
   */
  isQuestionRequired: (question: Question) => boolean;
  /** 질문별 유효 옵션 상세기입. 현재 편집값이 복구/관리자 저장값보다 우선한다. */
  optionTextsByQuestion?: Record<string, Record<string, string>>;

  // 진척 미러 ref + UI 세터 (컴포넌트 소유)
  visibleProgressRef: RefObject<{ index: number; total: number }>;
  setHighlightQuestionIds: Dispatch<SetStateAction<Set<string>>>;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  /** 세션 도중 중단 감지 시 재조회한 최신 중단 문구 승격용 (handlePausedMutationError 로 전달). */
  setPausedMessage?: Dispatch<SetStateAction<string | null>>;
  /** 제출이 쿼터 진행 중 마감에 막혔을 때 마감 화면에 띄울 문구 (quota_closed 차단 화면이 읽는다). */
  setQuotaClosedMessage?: Dispatch<SetStateAction<string | null>>;
  /** 현재 언어(CONTEXT.md 「다국어 설문」) — 마감 기본 문구의 언어. 없으면 한국어. */
  localeRef?: RefObject<SurveyLocale | null>;
  setInviteIsInvalid: Dispatch<SetStateAction<boolean>>;
  setIsSubmitting: Dispatch<SetStateAction<boolean>>;
  setCurrentStepIndex: Dispatch<SetStateAction<number>>;
  setIsCompleted: Dispatch<SetStateAction<boolean>>;
  /** 종료 결과(완료·자격미달) — 완료 화면의 제목·문구가 갈린다. 서버가 돌려준 상태로 세운다. */
  setCompletionOutcome?: Dispatch<SetStateAction<CompletionOutcome>>;
  /** 숫자 차단형 검증 위반 시 에러를 표시할 step index (컴포넌트 소유). */
  setNumericErrorStepIndex: (idx: number | null) => void;

  // 제출 직전 옵션 텍스트 사이드카 병합 (module-level helper 를 컴포넌트에서 주입)
  buildOptTextsPayload: (
    visibleQuestions: Question[],
    responses: ResponsesMap,
  ) => Record<string, unknown>;
}

interface UseResponseLifecycleResult {
  handleResponse: (questionId: string, value: unknown) => void;
  /** 이어하기 회복이 저장된 답을 깐 직후 — 그 전에 쌓인 미저장 답을 버린다(저장본을 덮지 않게). */
  discardPendingAnswers: () => void;
  /** 버전 갈아타기 — 미저장 답을 새 버전 구조로 거른다(화면과 같은 생존 판정). */
  rebasePendingAnswers: (newQuestions: Question[]) => void;
  /**
   * 로컬 초안(응답 유실 방지 3단계) — 다시 들어와 기기 사본을 쓰기로 했을 때 그 답을 미저장 답 대기열에 넣고
   * 백그라운드 중간 저장으로 보낸다. 화면 답은 호출측이 맞춘다. 행이 아직 없으면 저장은 다음 실제 입력이 행을 만든 뒤 나간다.
   */
  restoreLocalDraftAnswers: (answers: Record<string, unknown>, sentSeqs: readonly number[]) => void;
  /**
   * 회복이 기기 사본을 쓸지 정했다 — 그때까지는 사본을 건드리지 않는다(새로 열린 화면의 미리 채운 값이 지난 방문의 사본을
   * 지우지 않게). `restored` 면 사본이 이미 맞으므로 다시 쓰지 않는다. 여러 번 불려도 처음 한 번만 뜻이 있다.
   */
  settleLocalDraft: (outcome: 'restored' | 'synced' | 'frozen') => void;
  /** 현재 페이지에서 바뀐 답을 저장한다. 첫 응답 생성 중이면 완료까지 기다린다. */
  flushPendingAnswers: () => Promise<boolean>;
  /**
   * 낙관 전환용 백그라운드 체크포인트 — 디바운스 자동 저장과 동일 의미론(실패 토스트 없음,
   * 실패 시 pending 유지). "다음" 클릭이 저장 왕복을 기다리지 않도록 발사만 한다.
   */
  flushPendingAnswersInBackground: () => Promise<boolean>;
  /**
   * 응답 행 id 확보 — 생성이 in-flight 면 완료를 기다린다. 낙관 전환으로 생성보다 먼저
   * 쿼터 판정 클릭에 도달했을 때 판정이 id 부재로 건너뛰어지는 것(하드 쿼터 우회)을 막는
   * 용도. 생성이 시작조차 안 됐으면 null.
   */
  waitForResponseId: () => Promise<string | null>;
  handleSubmit: () => Promise<void>;
  /**
   * 화면 위쪽 띠 — 중간 저장·응답 시작이 끊겼으면 'offline'(연결 끊김 신호 또는 연달아 3번 실패),
   * 다시 보내도 안 되는 실패면 'unsavable'. 응답 유실 방지 1단계.
   */
  saveBand: SaveBandState;
  /** 완료 제출의 다시 보내기 상태 — 제출 자리 상자가 읽는다(`useSubmitRetryBoxState`). */
  submitRetry: SaveRetryChannel;
  /** 「지금 다시 보내기」 — 진행 중이면 무시된다. */
  retrySubmitNow: () => void;
}

/**
 * 응답 쓰기 경로(handleResponse / handleSubmit) 추출 훅.
 *
 * survey-response-flow.tsx 의 두 useCallback + 첫 답변 INSERT 가드를 라인 단위 그대로 이관했다.
 * 응답 손실은 실제 사용자 피해이므로 동작 보존이 절대적이다 — 가드/fallback/complete/에러/deps 를 1:1 유지한다.
 *
 * 동작 보존 핵심:
 * - 첫 답변 INSERT 가드는 이 두 콜백 전용이라 훅이 소유한다. 렌더 소비자가 없어 state 가 아니라
 *   동기 ref(isCreatingResponseRef)다 — 같은 커밋에서 발사된 두 호출도 즉시 막는다.
 * - handleResponse INSERT 발사 가드(currentResponseId === null && !isCreatingResponseRef.current && !isRecovering(I-1)
 *   && loadedSurvey && currentStep && !isAdminEdit) 와 .then/.catch/.finally 순서, 멱등 키(surveyId, sessionId)
 *   를 유지한다. 페이지 이동 전 flushPendingAnswers가 생성 완료를 기다린 뒤 변경 답을 저장한다.
 * - handleSubmit 의 미응답 필수 하이라이트 분기, admin-edit 위임 분기(6/8), currentResponseId === null
 *   blank fallback INSERT 분기, exposedRowIds 동적 행 계산, complete() 페이로드, try/catch/finally,
 *   localStorage set/remove 타이밍을 라인 단위 그대로 둔다. deps 배열도 원본과 1:1 동일.
 */
const NO_ENTRY_PARAMS: Readonly<Record<string, string>> = {};

export function useResponseLifecycle({
  isAdminEdit,
  isPreview = false,
  isCompleted = false,
  terminalBlocked = false,
  adminContext,
  inviteToken,
  testToken,
  entryParams = NO_ENTRY_PARAMS,
  isTestSession,
  testIdentity,
  hasTestAttemptOwnership,
  setHasTestAttemptOwnership,
  loadedSurvey,
  contactAttrs,
  priorAnswers,
  currentStep,
  currentStepIndex,
  steps,
  questions,
  groups,
  visibleQuestions,
  evalCtx,
  responses,
  setResponses,
  sessionId,
  versionId,
  onVersionRebase,
  signals,
  honeypotRef,
  currentResponseId,
  setCurrentResponseId,
  setPendingResponse,
  resetResponseState,
  isRecovering,
  recoveredDraftSeq,
  isQuestionAnswered,
  isQuestionRequired,
  optionTextsByQuestion = {},
  visibleProgressRef,
  setHighlightQuestionIds,
  setDuplicateStatus,
  setPausedMessage,
  setQuotaClosedMessage,
  localeRef,
  setInviteIsInvalid,
  setIsSubmitting,
  setCurrentStepIndex,
  setIsCompleted,
  setCompletionOutcome,
  setNumericErrorStepIndex,
  buildOptTextsPayload,
}: UseResponseLifecycleArgs): UseResponseLifecycleResult {
  // INSERT 진행 중인지 추적 (첫 답변 동시 발사 시 중복 INSERT 방어).
  // state 로는 가드가 되지 않는다 — 같은 커밋에서 발사된 두 호출은 같은 클로저를 쓰므로
  // 둘 다 stale false 를 읽는다(한 페이지에 prefill 단답형이 2개면 두 mount effect 가
  // 그 형태로 handleResponse 를 두 번 부른다. StrictMode 이중 이펙트도 동형).
  // ref 는 동기 기록되어 같은 틱에서도 즉시 반영된다 — use-survey-sync 의 savingRef 와 같은 패턴.
  const isCreatingResponseRef = useRef(false);
  // 첫 답변 INSERT가 끝나기 전에 들어온 후속 답을 유실하지 않도록 응답 ID와 대기 답을 ref로 보관한다.
  const activeResponseIdRef = useRef<string | null>(currentResponseId);
  const pendingAnswerSavesRef = useRef(new Map<string, unknown>());
  // 직전 beacon 으로 보낸 미저장 답변의 지문. 동일 내용 반복 발사를 막는다.
  // beacon 후에도 pending 을 비우지 않기 때문에(전송 성공 확인 불가) 이 가드가 필요하다.
  const lastBeaconSnapshotRef = useRef<string | null>(null);
  // draft 쓰기 순서 보장용 단조 증가 카운터.
  // "다음" flush 와 이탈 beacon 이 같은 카운터를 쓰므로, 지연 도착한 오래된 쓰기를
  // 서버가 식별해 무시할 수 있다.
  const draftSeqRef = useRef(0);
  const responseCreationPromiseRef = useRef<Promise<string | null> | null>(null);
  // 클라이언트 신호는 마운트 직후 비동기로 수집된다(useClientSignals). handleResponse 는
  // deps 가 하나도 안 바뀐 첫 페이지에서 발사될 수 있어 prop 클로저 캡처로는 마운트 시점
  // null 이 그대로 나간다 — 익명(비초대) 첫 답변이 서버 봇 가드(isLikelyBot)에
  // device_already_responded 로 오차단되는 원인(2026-08-11). ref 로 항상 최신 신호를 읽는다.
  const signalsRef = useRef(signals);
  useEffect(() => {
    signalsRef.current = signals;
  }, [signals]);
  // 이어하기 회복이 서버 draftSeq 를 늦게 내려줘도 seed 는 올리는 방향으로만 반영한다 —
  // 이미 발급한(더 큰) seq 를 되돌리면 오히려 그 자체가 stale 로 막힌다.
  useEffect(() => {
    if (recoveredDraftSeq === undefined) return;
    draftSeqRef.current = Math.max(draftSeqRef.current, recoveredDraftSeq);
    baseSeqRef.current = Math.max(baseSeqRef.current, recoveredDraftSeq);
    sentSeqsRef.current = sentSeqsRef.current.filter((s) => s > recoveredDraftSeq);
  }, [recoveredDraftSeq]);
  useEffect(() => {
    if (currentResponseId) activeResponseIdRef.current = currentResponseId;
  }, [currentResponseId]);

  // 응답 유실 방지 1단계 — 중간 저장·응답 시작의 다시 보내기 채널. 실패 결과는 runFlushPendingAnswers 와
  // 응답 생성이 알려 주고, 채널은 일정표대로 retryDraftRef 를 부른다(`.scratch/response-loss-guard/PRD.md`).
  const saveGuardEnabled = !isAdminEdit && !isPreview && !isCompleted && !terminalBlocked;
  const retryDraftRef = useRef<(attempt: number) => void>(() => {});
  const draftRetry = useSaveRetry({
    enabled: saveGuardEnabled,
    onRetry: (attempt) => retryDraftRef.current(attempt),
    onGiveUp: (reason, failures) =>
      reportSaveFailure({
        kind: reason === 'stopped' ? 'draft_stopped' : 'draft_unsavable',
        surveyId: loadedSurvey?.id ?? null,
        responseId: activeResponseIdRef.current,
        attempts: failures,
      }),
  });
  // 재시도 대상 실패로 끝난 응답 생성의 첫 답 — 재시도가 같은 답으로 다시 만든다((surveyId, sessionId) 멱등).
  const failedCreationRef = useRef<{ questionId: string; value: unknown } | null>(null);
  // 완료 제출의 다시 보내기 채널 — 중간 저장과 따로 센다(제출 자리 상자가 읽는다).
  const retrySubmitRef = useRef<() => void>(() => {});
  const submitRetry = useSaveRetry({
    enabled: saveGuardEnabled,
    onRetry: () => retrySubmitRef.current(),
    onGiveUp: (reason, failures) =>
      reportSaveFailure({
        kind: reason === 'stopped' ? 'submit_stopped' : 'submit_unsavable',
        surveyId: loadedSurvey?.id ?? null,
        responseId: activeResponseIdRef.current,
        attempts: failures,
      }),
  });
  // 쪽을 옮기면(이전·분기로 새 쪽) 예약한 제출을 버린다 — 응답자가 다시 「제출」을 눌러 확인한 내용으로 보낸다.
  const cancelSubmitRetry = submitRetry.cancel;
  useEffect(() => {
    cancelSubmitRetry();
  }, [currentStepIndex, cancelSubmitRetry]);
  // 기타 · 상세 기재는 보기 텍스트 저장소에 먼저 쓰이고, 응답 쓰기 창구(`__optTexts__`)로는 렌더 뒤 effect 가 옮긴다.
  // 편집 표시(제출 변경 번호)는 저장소가 바뀌는 그 순간에 한다 — 늦은 옮겨 쓰기로 하면 「제출」이 blur 로 정돈한 값이
  // 제출이 번호를 받은 뒤에 편집으로 잡혀, 아무것도 안 고친 응답자의 429 다시 보내기가 사라진다(대기열 14번 Codex 1차).
  useEffect(
    () =>
      useSurveyResponseStore.subscribe((state, prev) => {
        if (state.optionTexts !== prev.optionTexts) cancelSubmitRetry();
      }),
    [cancelSubmitRetry],
  );
  // 이 화면에서 보낸 완료 제출이 재시도 대상 실패로 끝난 적이 있는가. 있으면 그 뒤 받은 「이미 완료」는 서버에서는
  // 성공했는데 응답만 못 받은 **내** 제출이라 감사 화면이 맞다(PRD 「내 재시도가 받은 이미 완료」).
  const submitFailedRetryableRef = useRef(false);
  // 제출 진행 중 — 「지금 다시 보내기」·「제출」·예약 재시도가 겹쳐도 한 번만 나간다.
  const submitInFlightRef = useRef(false);
  const online = useOnlineStatus();
  const saveBand: SaveBandState = !saveGuardEnabled
    ? 'hidden'
    : draftRetry.unsavable
      ? 'unsavable'
      : !online || draftRetry.networkDown || draftRetry.failures >= BAND_FAILURE_THRESHOLD
        ? 'offline'
        : 'hidden';

  // 저장 경계(draft flush / complete / beacon / admin-edit)에서 calc 셀 값을 페이로드에 주입.
  // 4지점이 각자 ctx 를 조립하면 한 곳만 어긋나는 버그가 생기므로 클로저 하나로 공유한다.
  //
  // 계산값은 표시 조건상 보이는 문항에만 새로 채운다 — 숨은 문항의 표에 계산값이 들어가 Raw 에서
  // 답한 것처럼 보이던 것을 막는다. 분기 이동으로 건너뛴 문항은 여기서 가르지 않는다(초안은 부분
  // 패치라 경로를 확정할 수 없다) — 완료 제출의 응답 확정이 경로 밖 답과 함께 지운다. 수식 평가는
  // 숨은 문항 값까지 그대로 본다.
  const injectCalc = useCallback(
    (answers: Record<string, unknown>) => {
      const ctx: FormulaEvalCtx = {
        questions,
        responses,
        lookups: loadedSurvey?.lookups ?? [],
        contactAttrs,
      };
      return withCalcValues(answers, ctx, {
        inScopeQuestionIds: new Set(visibleQuestions.map((q) => q.id)),
      });
    },
    [questions, responses, loadedSurvey?.lookups, contactAttrs, visibleQuestions],
  );
  // beacon 은 visibilitychange/pagehide 리스너 안에서 이탈 시점에 호출된다. 리스너 재등록을
  // (isAdminEdit 등) 몇 개 값에만 묶어두려는 기존 설계를 유지하려면 questions/responses/
  // contactAttrs 변화마다 effect 를 재실행할 수 없다 — ref 로 최신 injectCalc 를 따라가게 한다.
  const injectCalcRef = useRef(injectCalc);

  // 복구 재료(응답 유실 방지 2단계) — 중간 저장·이탈 beacon·완료 제출에 함께 싣는다. 서버는 저장에 쓰지 않고,
  // 저장이 실패했을 때 실패 보관함에만 남긴다(행이 없으면 서버는 어느 설문의 누구인지 모른다).
  // 응답 시작과 같은 값을 같은 규칙으로 싣는다. 콜백·이탈 이벤트가 최신 값을 읽도록 ref 로 둔다.
  const rescueContextRef = useLatestRef<RescueContextPayload | null>(
    loadedSurvey
      ? {
          surveyId: loadedSurvey.id,
          sessionId: testIdentity?.sessionId ?? sessionId,
          versionId: versionId ?? null,
          ...(inviteToken != null ? { inviteToken } : {}),
          ...(isTestSession && testToken != null ? { testToken } : {}),
          ...(Object.keys(entryParams).length > 0 ? { entryParams: { ...entryParams } } : {}),
        }
      : null,
  );
  useEffect(() => {
    injectCalcRef.current = injectCalc;
  }, [injectCalc]);

  // 로컬 초안(응답 유실 방지 3단계, `.scratch/response-loss-guard/PRD-stage3.md`) — 미저장 답 대기열의 기기 사본.
  // 대기열을 바꾸는 자리마다 persistLocalDraft 를 부른다(넣기·적용된 값 빼기·비우기·거르기, 순번을 올릴 때, 쪽을 옮길 때).
  // 쓰는 세션인지는 회복(useSessionRecovery)과 같은 판정 하나로 묻는다 — 테스트 링크·테스트 대상자·미리보기·관리자 수정은 쓰지 않는다.
  const localDraftEnabled = usesLocalDraft({
    isAdminEdit,
    isPreview,
    isTestSession,
    isTargetTestSession: testIdentity !== null,
    testToken,
  });
  // 응답자가 직접 적은 키 — 미리 채운 값만 든 대기열은 사본으로 두지 않는다(그것만으로는 응답이 시작되지 않는다).
  const respondentKeysRef = useRef(new Set<string>());
  // 서버와 마지막으로 맞춘 순번과 그 뒤 보낸 순번 — 다시 들어왔을 때 서버의 마지막 순번이 이 기기의 것인지 가른다.
  const baseSeqRef = useRef(0);
  const sentSeqsRef = useRef<number[]>([]);
  // 회복이 사본을 쓸지 정하기 전에는 쓰지 않는다 — 새 화면의 미리 채운 값이 지난 방문의 사본을 지운다(Codex 리뷰).
  const localDraftSettledRef = useRef(false);
  // 제출이 끝난 화면 — 늦게 온 중간 저장 응답이 지운 사본을 다시 만들지 않게 닫는다.
  const localDraftClosedRef = useRef(false);
  // 회복이 서버 상태를 끝내 못 알아냈다 — 이 화면은 지난 방문의 사본을 건드리지 않는다(다음 방문이 서버와 맞춰 쓴다).
  const localDraftFrozenRef = useRef(false);
  // 이 화면이 아직 떠 있는가 — 떠난 화면의 늦은 저장 결과가 새 화면의 전역 응답 상태를 비우지 않게 한다(응답 초기화).
  const mountedRef = useRef(false);
  // 쓰던 응답이 지워졌다(응답 초기화 안내) — 그 뒤 들어오는 답 쓰기(이월 프리필 · 회수 · 렌더러의 미리 채움)를 받지 않는다.
  // 받으면 화면 답과 대기열이 다시 차 「확인」의 다시 열기에 이탈 경고가 뜬다(Codex 리뷰).
  const responseResetRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const persistLocalDraft = () => {
    if (!localDraftEnabled || !loadedSurvey) return;
    if (!localDraftSettledRef.current || localDraftClosedRef.current || localDraftFrozenRef.current) {
      return;
    }
    const pending = pendingAnswerSavesRef.current;
    for (const key of [...respondentKeysRef.current]) {
      if (!pending.has(key)) respondentKeysRef.current.delete(key);
    }
    const hasRespondentInput = respondentKeysRef.current.size > 0;
    writeLocalDraft(localDraftKey(loadedSurvey.id, inviteToken), {
      sessionId,
      versionId: versionId ?? null,
      baseSeq: baseSeqRef.current,
      sentSeqs: sentSeqsRef.current,
      stepId: currentStep ? stepIdOf(currentStep) : null,
      pending: Object.fromEntries(pending),
      questions,
      hasRespondentInput,
      now: Date.now(),
    });
    // 사본이 있으면 그것을 찾을 세션 값도 있어야 한다 — 상세 기재만 적은 첫 입력은 응답 시작을 부르지 않는다.
    if (hasRespondentInput && pending.size > 0) rememberSessionBeforeCreate();
  };
  // 저장 순번 발급 — 보내기 전에 사본에 적어야 다시 들어왔을 때 「이 기기가 보낸 순번」과 맞춰 본다.
  const issueDraftSeq = (): number => {
    const seq = nextDraftSeq(draftSeqRef.current);
    draftSeqRef.current = seq;
    sentSeqsRef.current = appendSentSeq(sentSeqsRef.current, seq);
    return seq;
  };
  // 서버가 알려 준 순번(재개·응답 시작·적용된 저장)으로 맞춘다.
  const syncBaseSeq = (seq: number) => {
    if (seq < baseSeqRef.current) return;
    baseSeqRef.current = seq;
    sentSeqsRef.current = sentSeqsRef.current.filter((s) => s > seq);
  };
  const settleLocalDraft = (outcome: 'restored' | 'synced' | 'frozen') => {
    if (localDraftSettledRef.current) return;
    localDraftSettledRef.current = true;
    if (outcome === 'frozen') {
      localDraftFrozenRef.current = true;
      return;
    }
    // 되살렸으면 사본이 이미 맞다 — 화면의 세션 값·순번·페이지가 아직 갱신 전이라 지금 쓰면 그 값으로 덮는다.
    if (outcome === 'synced') persistLocalDraft();
  };
  // 이탈 리스너·타이머처럼 옛 렌더의 클로저에서 불려도 최신 값으로 적게 한다.
  const persistLocalDraftRef = useLatestRef(persistLocalDraft);
  const issueDraftSeqRef = useLatestRef(issueDraftSeq);
  // 쪽을 옮기면 마지막으로 보던 페이지를 갱신한다 — 연결이 끊긴 동안 넘긴 페이지는 서버가 모른다.
  useEffect(() => {
    if (pendingAnswerSavesRef.current.size > 0) persistLocalDraftRef.current();
  }, [currentStepIndex, persistLocalDraftRef]);
  // 응답 화면을 열 때 모든 설문의 7일 지난 사본을 지운다.
  useEffect(() => {
    sweepLocalDrafts(Date.now());
  }, []);
  function rememberSessionBeforeCreate() {
    if (!localDraftEnabled || !loadedSurvey) return;
    // 따로 된 새 세션(frozen)이면 지난 세션의 키를 덮지 않는다 — 다음 방문이 그 키로 지난 응답과 사본을 찾는다.
    if (localDraftFrozenRef.current) return;
    writeSessionKey(sessionStorageKey(loadedSurvey.id, inviteToken), sessionId);
  }
  // 성공 뒤 세션 값 기억(종전 동작) — 따로 된 새 세션이면 지난 세션의 키를 덮지 않는다.
  const rememberSessionAfterCreate = () => {
    if (!loadedSurvey || localDraftFrozenRef.current) return;
    writeSessionKey(sessionStorageKey(loadedSurvey.id, inviteToken), sessionId);
  };
  // 응답 시작이 서버의 일부러 막음으로 끝났다 — 이어 갈 응답이 없으므로 세션 값과 사본을 지운다.
  const forgetSessionAfterBlocked = () => {
    if (!localDraftEnabled || !loadedSurvey || localDraftFrozenRef.current) return;
    removeSessionKey(sessionStorageKey(loadedSurvey.id, inviteToken));
    clearLocalDraft(localDraftKey(loadedSurvey.id, inviteToken));
  };

  // 쓰던 응답이 지워졌다(서버 RESPONSE_RESET — 휴지통 · 초기화, 12/04 사용자 결정). 이어 갈 응답이 없으므로 세션 키 · 기기 사본 ·
  // 미저장 대기열 · 화면 답을 지운다 — 안내 뒤 「확인」이 페이지를 다시 열면 새 세션으로 처음 화면이다. 확인 전에 탭을 닫거나
  // 새로고침해도 지운 응답의 사본으로 되살아나지 않게 여기서 지운다. 사본은 닫아 늦게 온 결과가 다시 쓰지 않게 한다.
  // 키 · 사본은 **이 세션의 것일 때만** 지운다 — 설문(초대)마다 하나인 자리라, 다른 탭이 이미 새로 시작했거나(초기화 안내를 먼저 받은
  // 탭) 따로 된 새 세션(frozen)이 지난 세션의 것을 남겨 둔 자리면 그 탭의 유일한 사본을 지우게 된다(Codex 리뷰). 테스트 세션은 사본을
  // 쓰지 않는다 — 공개 링크와 키를 같이 쓰므로 실응답의 사본은 건드리지 않는다.
  // 떠난 화면에 늦게 온 결과면 전역 응답 상태(스토어)는 새 화면의 것이라 비우지 않는다.
  const forgetResetResponse = () => {
    responseResetRef.current = true;
    if (typeof window !== 'undefined' && loadedSurvey) {
      const key = sessionStorageKey(loadedSurvey.id, inviteToken);
      if (readSessionKey(key) === sessionId) removeSessionKey(key);
      const draftKey = localDraftKey(loadedSurvey.id, inviteToken);
      if (localDraftEnabled && readLocalDraft(draftKey, Date.now())?.sessionId === sessionId) {
        clearLocalDraft(draftKey);
      }
    }
    localDraftClosedRef.current = true;
    activeResponseIdRef.current = null;
    pendingAnswerSavesRef.current.clear();
    respondentKeysRef.current.clear();
    failedCreationRef.current = null;
    lastBeaconSnapshotRef.current = null;
    if (!mountedRef.current) return;
    resetResponseState();
    setResponses({});
  };

  const clearInvalidTargetTestSession = () => {
    if (!testIdentity) return;
    // 응답 초기화가 먼저 섰다 — 늦은 링크 무효 판정이 다른 탭의 키나 새 화면의 상태를 지우지 않게 한다(Codex 리뷰).
    if (responseResetRef.current) return;
    if (typeof window !== 'undefined' && loadedSurvey) {
      removeSessionKey(sessionStorageKey(loadedSurvey.id, inviteToken));
    }
    activeResponseIdRef.current = null;
    pendingAnswerSavesRef.current.clear();
    // 세션이 바뀌면 직전 지문은 다른 responseId 의 것이라 무효다.
    lastBeaconSnapshotRef.current = null;
    resetResponseState();
    setResponses({});
  };

  /**
   * 실제 flush 본체. 반드시 enqueueFlush 를 거쳐 호출된다 — 디바운스 발사와 "다음" 클릭
   * flush 가 동시에 나가면 seq 왕복만 낭비되므로 체인으로 직렬화한다.
   * background=true(디바운스 자동 저장)면 실패 시 토스트를 띄우지 않는다 — pending 이
   * 유지되므로 다음 클릭 flush·이탈 beacon·최종 complete 가 안전망으로 남는다.
   */
  const runFlushPendingAnswers = async (background: boolean): Promise<boolean> => {
    // 쓰던 응답이 지워졌다(응답 초기화 안내) — 더 보내지 않는다.
    if (responseResetRef.current) return false;
    if (isAdminEdit || isPreview || pendingAnswerSavesRef.current.size === 0) return true;
    // 완료·차단 전환 직후 늦게 발사된 백그라운드 저장은 스킵한다 (서버는 in_progress 행만 갱신).
    if (background && (isCompleted || terminalBlocked)) return true;

    const responseId = activeResponseIdRef.current ?? (await responseCreationPromiseRef.current);
    if (!responseId) {
      const hasOnlyRootSidecars = [...pendingAnswerSavesRef.current.keys()].every((key) =>
        key.startsWith('__'),
      );
      // 루트 사이드카만 바뀐 선택적 문항은 아직 실제 질문 답변이 없으므로 응답 행을
      // 만들지 않는다. 로컬 pending은 유지해 이후 실제 첫 답변 또는 최종 complete에 합친다.
      return hasOnlyRootSidecars;
    }

    // rawSnapshot: pending 맵의 원본 스냅샷(참조 동일성 비교용, 아래 삭제 루프 전용).
    // pendingSnapshot: 서버로 실제 전송하는 값 — calc 셀을 가진 질문은 raw 스냅샷에 없어도
    // withCalcValues 가 ctx.responses 와 병합해 포함시킨다(항상 최신 계산값 재주입).
    // 삭제 루프는 반드시 rawSnapshot 기준으로 비교해야 한다 — injectCalc 는 calc 를 가진
    // 모든 질문에 대해 매번 새 객체를 만들어내므로, pendingSnapshot 기준으로 비교하면
    // Object.is 가 항상 실패해 calc 테이블 질문의 pending 항목이 영영 삭제되지 않는다.
    const rawSnapshot = Object.fromEntries(pendingAnswerSavesRef.current);
    const pendingSnapshot = injectCalc(rawSnapshot);
    // 서버는 이 순번을 쓰기 전에 선점한다 — 보내기 전에 사본에 적어야 다시 들어왔을 때 「이 기기가 보낸 순번」과 맞춰 본다.
    const seq = issueDraftSeq();
    persistLocalDraft();
    try {
      // 연결이 끊긴 휴대폰은 요청을 오래 붙잡는다 — 시간 제한으로 끊어 다시 보내기·끊김 띠로 넘긴다(순번 가드라 다시 보내도 안전).
      const result = await withRequestTimeout((signal) =>
        client.surveyResponse.response.saveDraft(
          {
            responseId,
            answers: pendingSnapshot,
            seq,
            ...(testIdentity ?? {}),
            ...(rescueContextRef.current ? { rescueContext: rescueContextRef.current } : {}),
          },
          { signal },
        ),
      );
      if (result.concluded) {
        // 이 응답은 이미 (다른 화면에서) 완료됐다 — 조용한 실패로 끝까지 진행시키는 대신
        // "이미 완료된 설문입니다" 안내로 접는다 (동시 세션 정책 G1). pending 은 어떤
        // 재시도로도 적용될 수 없으므로 비워 이탈 beacon 재발사도 멈춘다.
        pendingAnswerSavesRef.current.clear();
        persistLocalDraft();
        // 이 화면의 완료 제출이 응답을 못 받은 채 다시 보내기를 기다리는 중이면, 종결은 그 제출이 들어간 것일 수 있다 —
        // 안내로 접지 않고 제출 재시도가 받을 「이미 완료」에 맡긴다(감사 화면).
        if (submitFailedRetryableRef.current) return false;
        setDuplicateStatus({ kind: 'blocked', reason: 'response_concluded' });
        return false;
      }
      if (!result.applied) {
        // 서버가 거절한 순번은 이 기기의 저장이 아니다 — 다른 기기·탭이 같은 숫자를 먼저 썼을 수 있으니 「이 기기가 보낸 순번」에서
        // 뺀다(다시 들어왔을 때 남의 저장을 내 것으로 오인하지 않게 — Codex 리뷰 12/03).
        sentSeqsRef.current = sentSeqsRef.current.filter((s) => s !== seq);
        persistLocalDraft();
        // 서버가 stale seq 로 판정해 답변을 쓰지 않았다. pending 을 비우면 서버에 반영되지
        // 않은 값을 "저장됨" 으로 착각해 유실하므로, 삭제 루프와 지문 초기화를 모두 건너뛴다.
        // 다른 기기·탭이 더 큰 순번으로 먼저 썼다 — 서버가 이기므로 다시 보내기 대상이 아니다. 채널에는 알리지 않는다:
        // 이 저장이 채널의 재시도였으면 그 재시도만 닫히고(retryDraftRef 의 settleAttempt), 채널 밖의 저장이었으면 채널의
        // 예약·응답 시작 재시도를 건드리지 않는다(아키텍처 리뷰 D4). 미저장 답은 다음 중간 저장·이탈 저장·완료 제출에 실린다.
        // 서버 순번을 따라잡지 않는다 — 익명 테스트를 다시 시작한 행에서 옛 탭이 새 시도의 답을 덮는다.
        console.error('응답 임시 저장 오류: 서버가 stale seq 로 판정해 적용하지 않음');
        if (!background) {
          toast.error(systemText('toast.draftSaveFailed', toInlineLocale(localeRef?.current)));
        }
        return false;
      }
      for (const [questionId, savedValue] of Object.entries(rawSnapshot)) {
        if (Object.is(pendingAnswerSavesRef.current.get(questionId), savedValue)) {
          pendingAnswerSavesRef.current.delete(questionId);
        }
      }
      syncBaseSeq(seq);
      persistLocalDraft();
      // flush 성공 후 dedupe 캐시 무효화.
      // 잔여 pending 은 서버에 없는 값이므로 다음 이탈 시점에 반드시 발사돼야 한다.
      lastBeaconSnapshotRef.current = null;
      draftRetry.reportSuccess();
      return true;
    } catch (err) {
      // 쓰던 응답이 지워졌다 — 다른 갈래보다 먼저 처음 화면 안내로(대기열을 비워 이탈 저장도 멈춘다).
      if (handleResponseResetError({ err, setDuplicateStatus, onReset: forgetResetResponse })) {
        return false;
      }
      // 재발행으로 버전 스냅샷이 비워진 테스트 응답 — 어떤 재시도로도 저장될 수 없으므로
      // pending 을 비워 이탈 beacon 재발사도 멈춘다(response_concluded 와 같은 처리).
      if (
        handleTestVersionRepublishedError({
          err,
          setDuplicateStatus,
          onRepublished: () => pendingAnswerSavesRef.current.clear(),
        })
      ) {
        return false;
      }
      if (
        await handleInvalidTestLinkMutationError({
          err,
          surveyId: loadedSurvey?.id,
          inviteToken,
          isTargetTestSession: testIdentity !== null,
          setDuplicateStatus,
          onInvalid: clearInvalidTargetTestSession,
        })
      ) {
        return false;
      }
      if (
        await handlePausedMutationError({
          err,
          surveyId: loadedSurvey?.id,
          testToken,
          isTestSession,
          setDuplicateStatus,
          setPausedMessage,
        })
      ) {
        return false;
      }
      console.error('응답 임시 저장 오류:', err);
      // 서버가 일부러 막은 경우는 위 헬퍼들이 먼저 갈랐다 — 남은 실패만 다시 보내기 채널로 간다.
      // pending 은 그대로 남아 재시도·이탈 beacon·최종 complete 에 실린다(지금 동작).
      const failure = classifySaveFailure(err, { testSession: isTestSession || testIdentity !== null });
      if (failure === 'retry') draftRetry.reportRetryable({ network: isConnectionFailure(err) });
      else if (failure === 'unsavable') draftRetry.reportUnsavable();
      else draftRetry.cancel();
      if (!background) {
        toast.error(systemText('toast.draftSaveFailed', toInlineLocale(localeRef?.current)));
      }
      return false;
    }
  };

  // 타이머 콜백이 예약 시점 렌더의 stale 클로저(isCompleted 등)를 잡지 않도록
  // 최신 본체를 ref 로 따라간다 (injectCalcRef 와 같은 패턴).
  const runFlushRef = useRef(runFlushPendingAnswers);
  useEffect(() => {
    runFlushRef.current = runFlushPendingAnswers;
  });

  // flush 직렬화 체인. 이전 flush 가 in-flight 면 완료를 기다렸다가 잔여 pending 만 이어 보낸다.
  const flushChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueFlush = (background: boolean): Promise<boolean> => {
    const run = flushChainRef.current.then(() => runFlushRef.current(background));
    // runFlush 는 모든 에러를 내부에서 잡아 boolean 을 반환하지만, 체인 자체는 방어적으로
    // 실패를 삼켜 후속 flush 가 영구히 막히지 않게 한다.
    flushChainRef.current = run.catch(() => false);
    return run;
  };

  /**
   * 이어하기 회복이 저장된 답을 화면에 깔았을 때 그 전에 쌓인 미저장 답을 버린다.
   *
   * 회복 RPC 가 도는 동안에도 페이지는 그려지고, 「고칠 수 있게」 명단 값·숫자 빈값 기본치 칸은 응답이
   * 비어 있다고 보고 스스로 쓴다. 그 쓰기는 문항 값 **통째**(그 칸들만 든 객체)라, 회복 뒤 초안 저장으로
   * 나가면 서버의 문항 값을 갈아끼워 지난 세션에 적은 같은 문항의 다른 칸이 지워진다(2026-11-06 유가공업
   * SQ1 — 재접속하면 HACCP 인증일·인허가일·전화번호가 사라지고 명단 값 세 칸만 남았다). 회복은 화면을
   * 저장본으로 통째 바꾸므로, 그 전에 쌓인 값은 화면에도 없는 값이다 — 남길 이유가 없다.
   */
  const discardPendingAnswers = () => {
    // 기기 사본은 여기서 건드리지 않는다 — 회복이 바로 뒤에 사본을 쓸지 정한다(restoreLocalDraftAnswers 또는 지움).
    pendingAnswerSavesRef.current.clear();
    lastBeaconSnapshotRef.current = null;
    clearDraftAutosave();
  };

  /**
   * 무중단 갈아타기로 응답이 새 버전에 묶이면 미저장 답도 화면과 같은 생존 판정으로 거른다.
   *
   * 화면만 거르고 대기열을 두면, 새 버전에 없는 문항의 답이 다음 초안 저장에 실려 서버의 소속 검증이
   * 묶음 전체를 거부한다(부분 저장 없음) — 대기열에서 빠지지 않으니 그 뒤 임시 저장이 계속 실패한다.
   * 모양이 바뀐 답(삭제된 보기·셀 참조)은 걸러진 값으로 갈아끼워 화면과 같은 값을 보낸다.
   */
  const rebasePendingAnswers = (newQuestions: Question[]) => {
    if (pendingAnswerSavesRef.current.size === 0) return;
    const { survivingResponses } = applyStructuralSurvival(
      Object.fromEntries(pendingAnswerSavesRef.current),
      newQuestions,
    );
    for (const key of [...pendingAnswerSavesRef.current.keys()]) {
      if (!(key in survivingResponses)) {
        pendingAnswerSavesRef.current.delete(key);
      } else if (!Object.is(survivingResponses[key], pendingAnswerSavesRef.current.get(key))) {
        pendingAnswerSavesRef.current.set(key, survivingResponses[key]);
      }
    }
    lastBeaconSnapshotRef.current = null;
    persistLocalDraft();
  };

  const restoreLocalDraftAnswers = (answers: Record<string, unknown>, sentSeqs: readonly number[]) => {
    if (!localDraftEnabled) return;
    for (const [key, value] of Object.entries(answers)) {
      pendingAnswerSavesRef.current.set(key, value);
      // 사본은 응답자가 적은 답만 남기므로(미리 채운 값만이면 사본이 없다) 되살린 답은 응답자 입력이다.
      respondentKeysRef.current.add(key);
    }
    // 지난 방문이 보낸 순번은 이 기기의 것으로 이어 기억하고(다음 재진입 판정), 그보다 크게 시작한다 — 그 방문의 늦은
    // 이탈 저장이 새 답을 덮지 못하게.
    for (const seq of sentSeqs) {
      if (seq > baseSeqRef.current && !sentSeqsRef.current.includes(seq)) {
        sentSeqsRef.current = appendSentSeq(sentSeqsRef.current, seq);
      }
    }
    draftSeqRef.current = Math.max(draftSeqRef.current, ...sentSeqs);
    lastBeaconSnapshotRef.current = null;
    // 사본은 다시 쓰지 않는다 — 이미 맞는 값이고, 지금 쓰면 갱신 전의 세션 값·페이지로 덮는다.
    // 바로 보내지 않고 자동 저장 예약에 맡긴다 — 회복이 응답 id·저장 순번을 아직 화면에 넘기는 중이다.
    // 행이 없으면 예약 저장은 아무것도 못 보내고, 다음 실제 입력이 행을 만든 뒤 이어 보낸다.
    if (pendingAnswerSavesRef.current.size > 0) scheduleDraftAutosave();
  };

  const flushPendingAnswers = (): Promise<boolean> => enqueueFlush(false);
  const flushPendingAnswersInBackground = (): Promise<boolean> => enqueueFlush(true);
  const waitForResponseId = async (): Promise<string | null> =>
    activeResponseIdRef.current ?? (await responseCreationPromiseRef.current) ?? null;

  // 답변 입력 디바운스 자동 저장 타이머. 리셋은 clearTimeout + 재예약이라 동시 타이머는 항상 1개.
  const draftAutosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // maxWait 마감 시각. 저장이 한 번도 안 나간 미저장 입력 구간의 시작 + MAX_WAIT.
  // 발사(또는 의도적 취소) 시 null 로 돌아가 다음 입력 구간에서 새로 시작한다.
  const draftAutosaveDeadlineRef = useRef<number | null>(null);
  const clearDraftAutosave = () => {
    if (draftAutosaveTimerRef.current !== null) {
      clearTimeout(draftAutosaveTimerRef.current);
      draftAutosaveTimerRef.current = null;
    }
    draftAutosaveDeadlineRef.current = null;
  };
  const scheduleDraftAutosave = () => {
    if (isAdminEdit || isPreview) return;
    // 재예약 시 타이머만 리셋한다 — 마감(deadline)까지 리셋하면 입력이 이어지는 동안
    // maxWait 이 함께 밀려 상한이 무의미해진다.
    if (draftAutosaveTimerRef.current !== null) {
      clearTimeout(draftAutosaveTimerRef.current);
      draftAutosaveTimerRef.current = null;
    }
    const now = Date.now();
    if (draftAutosaveDeadlineRef.current === null) {
      draftAutosaveDeadlineRef.current = now + DRAFT_AUTOSAVE_MAX_WAIT_MS;
    }
    const delay = Math.max(
      0,
      Math.min(DRAFT_AUTOSAVE_DEBOUNCE_MS, draftAutosaveDeadlineRef.current - now),
    );
    draftAutosaveTimerRef.current = setTimeout(() => {
      draftAutosaveTimerRef.current = null;
      draftAutosaveDeadlineRef.current = null;
      void enqueueFlush(true);
    }, delay);
  };

  // 언마운트 시 예약된 백그라운드 저장 취소 — 화면을 떠난 뒤의 유령 saveDraft 를 막는다.
  useEffect(
    () => () => {
      if (draftAutosaveTimerRef.current !== null) {
        clearTimeout(draftAutosaveTimerRef.current);
      }
    },
    [],
  );

  /**
   * 첫 답으로 응답 행을 만든다 — handleResponse 의 발사 가드를 지난 뒤, 또는 다시 보내기 채널의 재시도(`isRetry`).
   * 본문은 handleResponse 에 있던 것 그대로다(응답 유실 방지 1단계에서 재시도가 다시 부르도록 함수로만 뗐다).
   */
  const startResponseCreation = (questionId: string, value: unknown, isRetry: boolean) => {
    if (!loadedSurvey || !currentStep || responseResetRef.current) return;
    isCreatingResponseRef.current = true;
    // 로컬 초안(3단계) — 보내기 전에 세션 값을 기억한다. 응답 시작이 실패한 채 창을 닫아도 같은 기기에서 같은 세션으로 이어 간다.
    rememberSessionBeforeCreate();
    // signalsRef.current 가 null 이면 그대로 전달 — server action 이 신호 기반 검사 skip
    // (placeholder 신호로 hash 충돌 발생을 방지하기 위함)
    // 시간 제한 — 응답 시작은 (설문, 세션) 멱등이라 끊고 다시 만들어도 행이 하나다.
    const creationRequest = withRequestTimeout((signal) => client.surveyResponse.response.createWithFirstAnswer({
      surveyId: loadedSurvey.id,
      sessionId: testIdentity?.sessionId ?? sessionId,
      versionId: versionId ?? null,
      questionId,
      value,
      currentStepId: stepIdOf(currentStep),
      visibleStepIndex: visibleProgressRef.current.index,
      visibleStepTotal: visibleProgressRef.current.total,
      ...(inviteToken != null ? { inviteToken } : {}),
      ...(isTestSession && testToken != null ? { testToken } : {}),
      ...(testIdentity?.attemptId ? { attemptId: testIdentity.attemptId } : {}),
      ...(Object.keys(entryParams).length > 0 ? { entryParams } : {}),
      clientSignals: signalsRef.current,
      ...(honeypotRef.current?.value ? { honeypot: honeypotRef.current.value } : {}),
    }, { signal }));
    const trackedCreation: Promise<string | null> = creationRequest
      .then((result) => {
        // 그 사이 응답 초기화 안내로 갔다 — 세션 키 · 화면 상태를 다시 쓰지 않는다.
        if (responseResetRef.current) return null;
        if (result.kind === 'blocked') {
          // 서버가 일부러 막았다 — 다시 만들 일이 아니다(차단 화면이 이어받는다).
          failedCreationRef.current = null;
          draftRetry.reportSuccess();
          if (result.reason === 'invalid_test_token') clearInvalidTargetTestSession();
          forgetSessionAfterBlocked();
          setDuplicateStatus({ kind: 'blocked', reason: result.reason });
          return null;
        }
        const { id, contactTargetId } = result;
        // 무중단 갈아타기(티켓 04): 서버가 구버전 versionId 를 현재 버전으로 재핀했으면
        // 결과 versionId 가 알던 값과 다르다 — 최신 스냅샷 재취득을 트리거한다.
        const rebasedVersionId = resolveRebasedVersionId(result.versionId, versionId);
        if (rebasedVersionId && onVersionRebase) onVersionRebase(rebasedVersionId);
        activeResponseIdRef.current = id;
        // 컨택 재사용으로 기존 행을 물려받았을 수 있다(resume 이 호출되지 않는 경로 —
        // localStorage 없는 다른 기기·시크릿창 재진입). resume seed 와 동일 의미론으로
        // 올리는 방향으로만 반영한다.
        draftSeqRef.current = Math.max(draftSeqRef.current, result.draftSeq ?? 0);
        syncBaseSeq(result.draftSeq ?? 0);
        persistLocalDraft();
        setCurrentResponseId(id);
        if (testIdentity) setHasTestAttemptOwnership(true);
        // invite 토큰이 있었는데 contactTargetId 매칭 실패 → 무효 토큰. 익명 응답으로 폴백 알림.
        if (inviteToken && !contactTargetId) {
          setInviteIsInvalid(true);
        }
        // 회복용 sessionId localStorage 저장 — 같은 브라우저에서 재진입 시 resumeOrCreate가 이 키로 row 조회
        if (typeof window !== 'undefined') rememberSessionAfterCreate();
        // 응답 유실 방지 1단계 — 생성이 성공했으니 채널을 비운다. 재시도로 만든 것이면 그 사이 쌓인 답을 이어 보낸다
        // (첫 실패 뒤의 디바운스 저장은 응답 id 가 없어 아무것도 못 보냈다).
        failedCreationRef.current = null;
        draftRetry.reportSuccess();
        if (isRetry) void enqueueFlush(true);
        return id;
      })
      .catch(async (err) => {
        // 이 세션의 응답이 휴지통에 있다 — 세션을 버리고 처음 화면 안내로.
        if (handleResponseResetError({ err, setDuplicateStatus, onReset: forgetResetResponse })) {
          failedCreationRef.current = null;
          return null;
        }
        // 옛 테스트 행을 물려받았는데 그 테스트 버전 스냅샷이 비워졌다 — 초안·제출과 같은 안내.
        if (handleTestVersionRepublishedError({ err, setDuplicateStatus })) {
          return null;
        }
        if (
          await handleInvalidTestLinkMutationError({
            err,
            surveyId: loadedSurvey?.id,
            inviteToken,
            isTargetTestSession: testIdentity !== null,
            setDuplicateStatus,
            onInvalid: clearInvalidTargetTestSession,
          })
        ) {
          return null;
        }
        // 첫 답변 직전에 설문이 중단된 경우 → 중단 화면으로 전환 (공통 헬퍼).
        if (
          await handlePausedMutationError({
            err,
            surveyId: loadedSurvey?.id,
            testToken,
            isTestSession,
            setDuplicateStatus,
            setPausedMessage,
          })
        ) {
          return null;
        }
        console.error('응답 시작 오류:', err);
        // 서버가 일부러 막은 경우는 위에서 갈랐다 — 남은 실패는 다시 보내기 채널로. 재시도는 같은 첫 답으로
        // 다시 만든다((surveyId, sessionId) 멱등이라 행이 둘 생기지 않는다).
        const failure = classifySaveFailure(err, { testSession: isTestSession || testIdentity !== null });
        if (failure === 'retry') {
          failedCreationRef.current = { questionId, value };
          draftRetry.reportRetryable({ network: isConnectionFailure(err) });
        } else {
          failedCreationRef.current = null;
          if (failure === 'unsavable') draftRetry.reportUnsavable();
          else draftRetry.cancel();
        }
        return null;
      })
      .finally(() => {
        if (responseCreationPromiseRef.current === trackedCreation) {
          responseCreationPromiseRef.current = null;
        }
        // 가드 해제는 이 finally 단 하나다 — 성공/blocked/reject/핸들러 내부 throw 를 모두
        // 지난다. 여기서 빠지면 이후 모든 입력이 응답 행을 만들지 못하고 영구 정지한다.
        isCreatingResponseRef.current = false;
      });
    responseCreationPromiseRef.current = trackedCreation;

  };

  // 다시 보내기 채널이 부르는 재시도 — 생성(응답 시작·대상자 테스트의 쓰기 권한 얻기)이 재시도 대상 실패로 끝났으면
  // 같은 첫 답으로 다시 만들고(진행 중인 생성이 있으면 그 결과가 채널에 알린다), 아니면 미저장 답을 다시 보낸다.
  // 완료 제출이 진행 중이거나 다시 보내기를 기다리면 보내지 않는다 — 제출이 답 전부를 싣고, 초안이 먼저 「종결」을 받아
  // 제출의 복구를 가로채면 안 된다.
  // 다시 보낸 저장이 채널에 아무것도 알리지 않고 끝나면(순번 밀림 — 서버가 이긴다) 그 재시도를 닫는다. 닫지 않으면 「보내는 중」이
  // 남아 연결 복구·화면 복귀의 당겨 보내기가 막히고 끊김 띠가 다음 입력까지 선다(아키텍처 리뷰 D4). 그 사이 다른 보고가 왔으면
  // 채널이 무시한다 — 응답 시작 재시도·새 예약을 지우지 않는다.
  useEffect(() => {
    retryDraftRef.current = (attempt) => {
      if (submitInFlightRef.current || submitRetry.failures > 0) return;
      const failedCreation = failedCreationRef.current;
      if (failedCreation) {
        if (isCreatingResponseRef.current || responseCreationPromiseRef.current !== null) return;
        startResponseCreation(failedCreation.questionId, failedCreation.value, true);
        return;
      }
      void enqueueFlush(true).then(() => draftRetry.settleAttempt(attempt));
    };
  });

  const handleResponse = useCallback(
    (questionId: string, value: unknown) => {
      // 미리 채운 값(prefill·숫자 빈값 기본치)인지 먼저 소비한다. 렌더러가 쓰기 직전에
      // 남긴 표시이고 한 번만 유효하므로, 아래 어떤 분기보다 앞에서 읽어야 한다.
      const isSeedWrite = consumeSeedWrite(questionId);
      if (responseResetRef.current) return;

      // UI는 즉시 반영 (로컬 응답 맵 + 펜딩 스토어 + 하이라이트 제거)
      setResponses((prev) => ({ ...prev, [questionId]: value }));
      setPendingResponse(questionId, value);
      setHighlightQuestionIds((prev) => {
        if (!prev.has(questionId)) return prev;
        const next = new Set(prev);
        next.delete(questionId);
        return next;
      });

      pendingAnswerSavesRef.current.set(questionId, value);
      if (!isSeedWrite) respondentKeysRef.current.add(questionId);
      // 로컬 초안(3단계) — 서버가 받기 전까지 그 기기에도 적어 둔다(새로고침·창 닫기·크래시 대비).
      persistLocalDraft();
      // 입력이 잦아들면 백그라운드로 체크포인트 저장 — "다음" 클릭 시 대기 왕복을 없앤다.
      scheduleDraftAutosave();
      // 제출 다시 보내기를 기다리는 중에 답을 고치면 예약한 제출은 더는 응답자가 확인한 내용이 아니다 — 예약을 버리고
      // 다시 「제출」을 누르게 한다(제출 확인·변동 확인을 다시 거친다). 화면이 스스로 쓰는 미리 채운 값은 편집이 아니다.
      // 보기 텍스트 사이드카는 저장소를 옮겨 쓰는 것이라 여기서 세지 않는다 — 저장소 구독이 이미 셌다(위).
      if (!isSeedWrite && questionId !== OPT_TEXTS_KEY) submitRetry.cancel();

      // 운영 현황 콘솔(T5): 첫 답변 시점에 응답 행을 INSERT.
      // - currentResponseId가 null & 진행 중 INSERT가 없을 때만 트리거
      // - createResponseWithFirstAnswer는 (surveyId, sessionId) 멱등 — 더블 클릭 방어
      // - 후속 답변은 별도 DB 쓰기 없음 (제출 시 completeResponse가 일괄 저장)
      // admin-edit 분기 (5/8) — 어드민 수정은 자동 저장 없음. 마지막 submit 시점에 일괄 갱신.
      // 미리 채운 값은 응답자가 아무것도 하지 않아도 마운트 직후 스스로 쓰인다.
      // 그것으로 응답 행을 만들면 링크를 열기만 해도 진행 중 응답이 생겨 진척·이탈
      // 통계가 왜곡된다. 값은 pending 에 남아 실제 첫 답변이나 최종 complete 에 합쳐지므로
      // 유실되지 않는다 — 루트 사이드카(__ 접두사)를 다루는 원칙과 같다.
      //
      // 가드는 React state 가 아니라 **같은 틱 안에서 동기적으로 갱신되는 ref** 다. 한 번의
      // 클릭이 여러 문항을 잇달아 답하는 경로(수요조사의 블록 일괄 선택)에서는 그 사이
      // 모든 호출이 state 가드를 통과해 문항 수만큼 INSERT 를 발사했다. 행은 (surveyId, sessionId)
      // 멱등이라 늘어나지 않지만, 요청은 그대로 나가 세션 한도(response-mutation 30/분)를
      // 태운다. isCreatingResponseRef 와 진행 중 생성 promise(responseCreationPromiseRef)를
      // 같은 가드에 함께 둔다.
      if (
        !questionId.startsWith('__') &&
        !isSeedWrite &&
        !isAdminEdit &&
        !isPreview &&
        (currentResponseId === null || (testIdentity !== null && !hasTestAttemptOwnership)) &&
        !isCreatingResponseRef.current &&
        responseCreationPromiseRef.current === null &&
        // 응답 시작이 실패해 다시 만들기를 기다리는 동안은 새 입력이 간격을 건너뛰어 생성을 쏘지 않는다 — 입력은 pending 에
        // 쌓이고, 같은 첫 답으로 다시 만든 뒤 이어 보낸다. 멈춘 뒤(예약 없음)에는 입력이 다시 생성을 시도한다.
        !(failedCreationRef.current !== null && draftRetry.isScheduled()) &&
        !isRecovering && // I-1 fix: 회복 진행 중에는 INSERT 발사 안 함
        loadedSurvey &&
        currentStep
      ) {
        startResponseCreation(questionId, value, false);
      }
    },
    // deps 는 원본 컴포넌트의 handleResponse useCallback 과 1:1 동일하되, isCreatingResponse 만
    // 빠졌다 — 동기 ref 로 바뀌어 발사 시점에 .current 를 읽으므로 deps 대상이 아니다.
    // signals 는 deps 대상이 아니다 — 클로저 캡처가 아니라 signalsRef 로 발사 시점 최신값을 읽는다
    // (prop 캡처는 deps 미변경 첫 페이지에서 마운트 시점 null 이 그대로 나가는 스테일 클로저였다).
    // 추출로 안정 세터/ref(setResponses/setHighlightQuestionIds/setDuplicateStatus/setInviteIsInvalid/
    // visibleProgressRef)가 props 가 되며 exhaustive-deps 가 추가로 경고하지만, 모두 안정 참조라 런타임 동작 불변.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      setPendingResponse,
      currentResponseId,
      isRecovering,
      isAdminEdit,
      isPreview,
      loadedSurvey,
      currentStep,
      sessionId,
      versionId,
      onVersionRebase,
      setCurrentResponseId,
      inviteToken,
      testToken,
      entryParams,
      isTestSession,
      testIdentity,
      hasTestAttemptOwnership,
    ],
  );

  /**
   * 이탈 시점 미저장 답변 flush.
   *
   * "다음" 클릭 시에만 saveDraft 가 나가므로, 현재 페이지에서 입력하다 탭을 닫거나
   * 백그라운드로 보내면 그 페이지분이 메모리에서 사라진다. hidden/pagehide 에서 beacon 으로
   * 넘겨 복원 기준을 마지막 입력까지 끌어올린다.
   *
   * pending 은 비우지 않는다 — sendBeacon 은 전송 성공을 반환하지 않아, 낙관적으로 비웠다가
   * 실패하면 사용자가 돌아와 "다음"을 눌러도 올릴 것이 없다. 대신 지문 비교로 중복을 막는다.
   *
   * 게이트는 use-response-telemetry 의 visibility effect 와 같은 기준이다. 종결·차단 화면은
   * 렌더 early-return 이라 훅은 계속 마운트돼 있으므로 값으로 막아야 한다.
   */
  useEffect(() => {
    if (isAdminEdit || isPreview || isCompleted || terminalBlocked) return;
    // 대상자 테스트는 쓰기 소유권을 얻기 전까지 서버에 흔적을 남기지 않는다.
    if (testIdentity !== null && !hasTestAttemptOwnership) return;

    const flushViaBeacon = () => {
      const responseId = activeResponseIdRef.current;
      if (!responseId) return;
      if (pendingAnswerSavesRef.current.size === 0) return;
      const answers = Object.fromEntries(pendingAnswerSavesRef.current);
      // 중복 발사 방지 지문은 raw 답변 기준(사용자가 실제로 바꾼 값)으로 유지한다 —
      // calc 주입은 매번 새 객체를 만들어내므로 지문에 넣으면 항상 새 지문이 되어 dedupe 가 무력화된다.
      const snapshot = snapshotOfAnswers(answers);
      if (snapshot === lastBeaconSnapshotRef.current) return;
      const seq = issueDraftSeqRef.current();
      persistLocalDraftRef.current();
      const attempt = sendDraftBeacon(
        responseId,
        injectCalcRef.current(answers),
        seq,
        testIdentity,
        rescueContextRef.current,
      );
      // 낙관적으로 확정한다. 브라우저가 인수했으면 그대로 두고,
      // fetch 폴백이 실패로 확인되면 되돌려 다음 이탈 시점에 재시도되게 한다.
      lastBeaconSnapshotRef.current = snapshot;
      attempt.delivered?.then((ok) => {
        // 그 사이 더 새로운 beacon 이 지문을 갱신했으면 건드리지 않는다.
        if (!ok && lastBeaconSnapshotRef.current === snapshot) {
          lastBeaconSnapshotRef.current = null;
        }
      });
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushViaBeacon();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushViaBeacon);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushViaBeacon);
    };
    // activeResponseIdRef / pendingAnswerSavesRef / lastBeaconSnapshotRef 는 이벤트 발생
    // 시점에 .current 를 읽으므로 deps 에 넣지 않는다 (리스너 재등록 불필요).
  }, [
    isAdminEdit,
    isPreview,
    isCompleted,
    terminalBlocked,
    testIdentity,
    hasTestAttemptOwnership,
    rescueContextRef,
    persistLocalDraftRef,
    issueDraftSeqRef,
  ]);

  const handleSubmit = useCallback(async () => {
    if (submitInFlightRef.current) return;
    // 쓰던 응답이 지워졌다(응답 초기화 안내) — 쿼터 판정을 기다리던 「제출」 클릭이 늦게 와도 새 행을 만들거나 옛 답을 보내지 않는다(Codex 리뷰).
    if (responseResetRef.current) return;
    submitInFlightRef.current = true;
    setIsSubmitting(true);
    // 제출이 답 전부를 싣는다 — 기다리던 중간 저장 재시도는 버린다(제출과 엇갈려 「종결」을 받지 않게).
    draftRetry.cancel();
    // complete 를 실제로 보냈는가 — 보내기 전(빈 응답 생성 등)의 실패 뒤 「이미 완료」는 내 제출이 아니다.
    let completeSent = false;
    // 이 제출이 싣는 답 · 쪽의 변경 번호 — 결과를 기다리는 사이 답을 고치거나 쪽을 옮기면(채널 cancel) 번호가 올라,
    // 늦게 온 재시도 대상 실패(429 등)가 고친 답을 확인 없이 다시 보내도록 예약하지 않는다(대기열 14번 · 9번 Q4).
    const submitChangeMark = submitRetry.changeMark();
    // 답 · 쪽이 바뀌어 이 제출을 버릴 때 — 고친 답은 제출 대신 중간 저장으로 서버에 보낸다. 제출이 나가 있는 동안의 자동 저장은
    // 응답 행이 없어 그냥 지나갔거나(빈 응답 생성 중), 그 재시도가 제출 진행 중이라 보내지 않고 돌아가 다시 잡히지 않는다(Codex 2차).
    const resumeDraftAfterDroppedSubmit = () => {
      if (pendingAnswerSavesRef.current.size > 0) scheduleDraftAutosave();
    };

    try {
      // 분기 규칙(end/전진 goto)으로 건너뛴 스텝의 질문은 displayCondition 상 표시
      // 가능해도 응답자가 도달할 수 없다 — 실제 경로를 시뮬레이션해 그 안의 질문만
      // 검증한다 (traversed ⊆ displayable 이므로 별도 표시 조건 재확인 불필요).
      const traversedIds = collectTraversedQuestionIds(
        steps,
        responses,
        questions,
        groups,
        evalCtx,
      );
      // admin-edit(요구 5/6) — "빈 필수"는 이미 handleNext 가 페이지 단위로 경고 1회 후
      // 통과시켰으므로 여기서 다시 막지 않는다(응답자 흐름은 traversedIds 전체를 그대로
      // 검사 — 무변경). 이관으로 비워진 신규 필수 셀은 관리자가 값을 알 수 없어 채울
      // 수 없다(설계 결정 6) — 다른 스텝에 남아있어도 최종 저장을 막지 않는다.
      if (!isAdminEdit) {
        const unansweredRequired = questions.filter((q) => {
          if (!traversedIds.has(q.id)) return false;
          return isQuestionRequired(q) && !isQuestionAnswered(q);
        });

        if (unansweredRequired.length > 0) {
          // 첫 번째 미응답 필수 질문이 속한 step으로 이동
          const firstRequired = unansweredRequired[0];
          if (!firstRequired) return;
          const firstId = firstRequired.id;
          setHighlightQuestionIds(new Set([firstId]));
          const targetIdx = findStepIndexOfQuestion(steps, firstId);
          const hasBlockingDetailIssue = collectNumericIssues(firstRequired, responses[firstId], {
            priorAnswers,
            allResponses: responses,
            allQuestions: questions,
            optionTexts: optionTextsByQuestion[firstId],
            lookups: loadedSurvey?.lookups ?? [],
            contactAttrs,
            traversedQuestionIds: traversedIds,
          }).some((issue) => issue.kind === 'required-detail' || issue.kind === 'required-cells');
          if (hasBlockingDetailIssue && targetIdx !== -1) {
            setNumericErrorStepIndex(targetIdx);
          }
          if (targetIdx !== -1 && targetIdx !== currentStepIndex) {
            // 상단 스크롤은 flow 의 스텝 변경 effect 가 커밋 이후에 일괄 처리한다.
            setCurrentStepIndex(targetIdx);
          } else {
            // 이미 해당 step이면 카드로 스크롤
            const el = document.querySelector<HTMLElement>(`[data-question-id="${firstId}"]`);
            el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
          setIsSubmitting(false);
          return;
        }
      }

      // 숫자 차단형 검증 — 실제 경로상 질문 전체 대상.
      // admin-edit 은 값이 들어간 칸의 차단형 위반(range/sum/formula)만 다시 확인한다 —
      // "빈 필수"(required-cells/required-detail)와 형식 불일치(format)는 위에서 이미
      // 의도적으로 건너뛰었다(경고 후 통과).
      // 응답자 흐름은 collectNumericIssues 의 모든 kind 를 그대로 차단(무변경).
      const numericViolated = questions.filter((q) => {
        if (!traversedIds.has(q.id)) return false;
        const issues = collectNumericIssues(q, responses[q.id], {
          priorAnswers,
          allResponses: responses,
          allQuestions: questions,
          optionTexts: optionTextsByQuestion[q.id],
          lookups: loadedSurvey?.lookups ?? [],
          contactAttrs,
          traversedQuestionIds: traversedIds,
        });
        return isAdminEdit
          ? issues.some((issue) => !isRelaxableIssueKind(issue.kind))
          : issues.length > 0;
      });
      if (numericViolated.length > 0) {
        const firstId = numericViolated[0]!.id;
        setHighlightQuestionIds(new Set([firstId]));
        const targetIdx = findStepIndexOfQuestion(steps, firstId);
        if (targetIdx !== -1) setNumericErrorStepIndex(targetIdx);
        // 다른 step 이면 그 step 으로 전환(상단 스크롤). 같은 step 이면 배너만 —
        // 위반 셀 이동은 배너의 "위치로 이동" 버튼이 담당.
        if (targetIdx !== -1 && targetIdx !== currentStepIndex) {
          // 상단 스크롤은 flow 의 스텝 변경 effect 가 커밋 이후에 일괄 처리한다.
          setCurrentStepIndex(targetIdx);
        }
        setIsSubmitting(false);
        return;
      }

      setHighlightQuestionIds(new Set());

      // 제출 확정 경로 진입 — 예약된 백그라운드 draft 저장은 취소한다.
      // complete 가 전체 답을 저장하므로 늦게 발사되면 완료된 행에 saveDraft 만 실패한다.
      clearDraftAutosave();

      // admin-edit 분기 (6/8) — 새 응답 INSERT 없이 onSubmit 으로 위임.
      if (isAdminEdit && adminContext) {
        // 옵션 텍스트(__optTexts__) 사이드카 — 응답자 흐름과 동일하게 합쳐서 보낸다.
        // calc 셀 값도 저장 경계에서 함께 주입한다(표시는 파생 계산이라 별도로 저장되지 않음).
        const questionResponses = injectCalc(buildOptTextsPayload(visibleQuestions, responses));

        // onSubmit 안에서 router.push 처리 — 본 컴포넌트는 thank-you 화면을 띄우지 않는다.
        await adminContext.onSubmit({ questionResponses });
        resetResponseState();
        return;
      }

      if (isPreview) {
        resetResponseState();
        setCompletionOutcome?.('completed');
        setIsCompleted(true);
        return;
      }

      // currentResponseId === null fallback —
      // notice-only / optional-only / 분기로 visible 질문 0 인 설문은
      // handleResponse 가 한 번도 트리거되지 않아 응답 row 가 만들어지지 않는다.
      // 그 상태로 제출이 통과하면 silent data loss 가 되므로 여기서 빈 응답을 INSERT 한다.
      let completionOutcome: CompletionOutcome = 'completed';
      let effectiveResponseId = currentResponseId;
      if (
        (!effectiveResponseId || (testIdentity !== null && !hasTestAttemptOwnership)) &&
        loadedSurvey &&
        currentStep
      ) {
        try {
          rememberSessionBeforeCreate();
          // signalsRef.current 가 null 이면 그대로 전달 — server action 이 신호 기반 검사 skip
          const created = await withRequestTimeout((signal) => client.surveyResponse.response.createBlank({
            surveyId: loadedSurvey.id,
            sessionId: testIdentity?.sessionId ?? sessionId,
            versionId: versionId ?? null,
            currentStepId: stepIdOf(currentStep),
            visibleStepIndex: visibleProgressRef.current.index,
            visibleStepTotal: visibleProgressRef.current.total,
            ...(inviteToken != null ? { inviteToken } : {}),
            ...(isTestSession && testToken != null ? { testToken } : {}),
            ...(testIdentity?.attemptId ? { attemptId: testIdentity.attemptId } : {}),
            ...(Object.keys(entryParams).length > 0 ? { entryParams } : {}),
            clientSignals: signalsRef.current,
            ...(honeypotRef.current?.value ? { honeypot: honeypotRef.current.value } : {}),
          }, { signal }));
          // 빈 응답 생성을 기다리는 사이 다른 저장(첫 답)이 응답 초기화를 받았다 — 세션 키 · 응답 id 를 다시 쓰거나 옛 답을 제출하지
          // 않는다(Codex 리뷰). 성공 · 차단 어느 결과든 초기화 안내에 둔다.
          if (responseResetRef.current) return;
          if (created.kind === 'blocked') {
            if (created.reason === 'invalid_test_token') clearInvalidTargetTestSession();
            forgetSessionAfterBlocked();
            setDuplicateStatus({ kind: 'blocked', reason: created.reason });
            setIsSubmitting(false);
            return;
          } else {
            // 무중단 갈아타기(티켓 04): blank INSERT 경로도 재핀 감지를 동일하게 처리한다.
            const rebasedVersionId = resolveRebasedVersionId(created.versionId, versionId);
            if (rebasedVersionId && onVersionRebase) onVersionRebase(rebasedVersionId);
            effectiveResponseId = created.id;
            setCurrentResponseId(created.id);
            if (testIdentity) setHasTestAttemptOwnership(true);
            if (inviteToken && !created.contactTargetId) {
              setInviteIsInvalid(true);
            }
            if (typeof window !== 'undefined') rememberSessionAfterCreate();
          }
        } catch (err) {
          console.error('빈 응답 생성 오류:', err);
          // 빈 응답 INSERT 실패를 삼키면 effectiveResponseId 가 없는 채로 흐름이 진행돼
          // complete() 를 건너뛰고도 resetResponseState()+setIsCompleted(true) 가 실행되어
          // 응답이 저장되지 않았는데 완료 화면이 뜨는 silent data loss 가 된다.
          // 바깥 try/catch 로 전파해 에러 토스트만 띄우고 완료 처리를 막는다.
          throw err;
        }
      }

      if (effectiveResponseId) {
        const exposedQuestionIds = visibleQuestions.map((q) => q.id);

        const exposedRowIds = visibleQuestions
          .filter((q) => q.type === 'table' && q.tableRowsData)
          .flatMap((q) => {
            // 테이블 응답은 셀 id 키의 동적 객체 — 객체 여부를 좁힌 뒤 선택 행 id 를 꺼낸다
            const qResponseRaw = responses[q.id];
            const qResponse =
              typeof qResponseRaw === 'object' && qResponseRaw !== null
                ? (qResponseRaw as Record<string, unknown>)
                : undefined;
            const selectedDynamicIds = new Set<string>(
              (qResponse?.['__selectedRowIds'] as string[] | undefined) ?? [],
            );
            const enabledGroupIds = new Set(
              (q.dynamicRowConfigs ?? [])
                .filter(
                  (g) =>
                    g.enabled &&
                    shouldDisplayDynamicGroup(
                      g,
                      responses as Record<string, unknown>,
                      questions,
                      evalCtx,
                    ),
                )
                .map((g) => g.groupId),
            );
            const hasDynamic =
              enabledGroupIds.size > 0 && q.tableRowsData!.some((r) => r.dynamicGroupId);

            const groupsWithSelections = new Set<string>();
            if (hasDynamic) {
              for (const row of q.tableRowsData!) {
                if (row.dynamicGroupId && selectedDynamicIds.has(row.id)) {
                  groupsWithSelections.add(row.dynamicGroupId);
                }
              }
            }

            // 행 반복 블록 표시 조건은 블록 행의 행 조건으로 얹어 같은 판정을 탄다
            return applyRepeatBlockCondition(q.tableRowsData!, q.rowRepeatConfig)
              .filter((row) => {
                if (
                  !shouldDisplayRow(row, responses as Record<string, unknown>, questions, evalCtx)
                )
                  return false;
                if (hasDynamic) {
                  if (row.dynamicGroupId && enabledGroupIds.has(row.dynamicGroupId)) {
                    return selectedDynamicIds.has(row.id);
                  }
                  if (
                    row.showWhenDynamicGroupId &&
                    enabledGroupIds.has(row.showWhenDynamicGroupId)
                  ) {
                    return groupsWithSelections.has(row.showWhenDynamicGroupId);
                  }
                }
                return true;
              })
              .map((row) => row.id);
          });

        // 제출 직전 — 미선택 옵션의 텍스트 drop 후 questionResponses에 병합. calc 셀 값도 함께 주입.
        const questionResponsesWithTexts = injectCalc(
          buildOptTextsPayload(visibleQuestions, responses),
        );

        // 빈 응답 생성을 기다리는 사이 답 · 쪽이 바뀌었다 — 보기 텍스트는 여기서 저장소를 새로 읽으므로 그대로 보내면
        // 고친 값이 응답자 확인 없이 제출된다. 이 시도는 여기서 끝내고(만든 응답 행은 남는다) 다시 「제출」을 기다린다.
        if (submitRetry.changeMark() !== submitChangeMark) {
          resumeDraftAfterDroppedSubmit();
          return;
        }
        completeSent = true;
        const completed = await client.surveyResponse.response.complete({
          responseId: effectiveResponseId,
          data: {
            questionResponses: questionResponsesWithTexts,
            exposedQuestionIds,
            exposedRowIds,
          },
          ...(testIdentity ?? {}),
          ...(rescueContextRef.current ? { rescueContext: rescueContextRef.current } : {}),
        });

        // 제출이 나가 있는 사이 다른 저장이 응답 초기화를 받았다(제출이 먼저 커밋된 뒤 운영자가 지웠다) — 지운 응답이다. 세션 키 · 사본
        // 정리(다른 탭이 이미 새로 시작했을 수 있다) · 완료 화면 · 종료 이동 없이 초기화 안내에 둔다(Codex 리뷰).
        if (responseResetRef.current) return;
        // 완료 게이트 차단 — 제출이 성립하지 않았다. 아래 어떤 처리보다 먼저 갈라야 한다:
        // localStorage 세션 키를 지우면 재진입 시 같은 행을 못 찾아 이어가기가 끊기고,
        // 그대로 흘리면 차단당한 응답자가 감사 화면을 본다.
        // 종전에는 서버가 던졌고 운영에서 마스킹돼 재시도 토스트로만 끝났다.
        if (completed && 'kind' in completed) {
          resetResponseState();
          if (completed.kind === 'quota_closed') {
            // 쿼터 「진행 중 마감」 하드 차단 — 답변은 저장됐고 상태만 쿼터마감. 완료 화면 대신
            // 기존 쿼터 마감 화면에 진행 중 마감 문구(서버가 폴백 적용, null 이면 사과 톤 기본)를 띄운다.
            setQuotaClosedMessage?.(
              midSurveyClosedBody(completed.closedMessage, toInlineLocale(localeRef?.current)),
            );
            setDuplicateStatus({ kind: 'blocked', reason: 'quota_closed' });
            return;
          }
          setDuplicateStatus({ kind: 'blocked', reason: completed.reason });
          return;
        }

        // 제출 성공 — 회복용 localStorage 키 정리 (재진입 시 새 응답 흐름)
        if (typeof window !== 'undefined' && loadedSurvey) {
          // 따로 된 새 세션(frozen)이면 지난 세션의 키는 그 응답의 것이라 남긴다.
          if (!localDraftFrozenRef.current) removeSessionKey(sessionStorageKey(loadedSurvey.id, inviteToken));
          // 로컬 초안 — 이 응답은 끝났다. 늦게 온 중간 저장 응답이 사본을 다시 만들지 않게 닫는다. 테스트 링크는 공개 링크와
          // 사본 키를 같이 쓰므로 테스트 제출이 실응답의 사본을 지우지 않게 한다.
          if (localDraftEnabled && !localDraftFrozenRef.current) {
            localDraftClosedRef.current = true;
            pendingAnswerSavesRef.current.clear();
            clearLocalDraft(localDraftKey(loadedSurvey.id, inviteToken));
          }
        }

        if (completed?.alreadyCompleted && !submitFailedRetryableRef.current) {
          // 이미 완료된 행에 대한 늦은 complete(다른 화면이 먼저 제출했거나 본인 재시도) —
          // 이번 페이로드는 서버가 버렸으므로 가짜 감사 화면 대신 안내로 접는다 (정책 G1).
          // 이 화면의 앞선 제출이 재시도 대상 실패로 끝났다면 그 제출이 서버에서는 성공한 것이다 — 아래로 흘려
          // 감사 화면을 띄운다(완료 결과는 서버 행의 상태).
          resetResponseState();
          setDuplicateStatus({ kind: 'blocked', reason: 'response_concluded' });
          return;
        }
        // 서버가 분기 규칙을 재평가해 정한 종료 결과 — 자격미달이면 완료 화면 문구가 갈린다.
        completionOutcome = outcomeFromStatus(completed?.status);
      }

      resetResponseState();
      setCompletionOutcome?.(completionOutcome);
      setIsCompleted(true);
    } catch (error) {
      // 쓰던 응답이 지워졌다 — 보관하지 않고(서버) 처음 화면 안내로. 기다리던 다시 보내기도 끝낸다.
      if (
        !isAdminEdit &&
        handleResponseResetError({ err: error, setDuplicateStatus, onReset: forgetResetResponse })
      ) {
        submitRetry.cancel();
        submitFailedRetryableRef.current = false;
        return;
      }
      if (handleTestVersionRepublishedError({ err: error, setDuplicateStatus })) {
        return;
      }
      if (
        await handleInvalidTestLinkMutationError({
          err: error,
          surveyId: loadedSurvey?.id,
          inviteToken,
          isTargetTestSession: testIdentity !== null,
          setDuplicateStatus,
          onInvalid: clearInvalidTargetTestSession,
        })
      ) {
        return;
      }
      // 세션 도중 설문이 중단된 경우(blank INSERT 또는 complete 가 survey_paused throw)
      // → 일반 에러 토스트 대신 중단 화면으로 전환 (공통 헬퍼). finally 가 isSubmitting 을 해제한다.
      if (
        await handlePausedMutationError({
          err: error,
          surveyId: loadedSurvey?.id,
          testToken,
          isTestSession,
          setDuplicateStatus,
          setPausedMessage,
        })
      ) {
        return;
      }
      console.error('응답 제출 오류:', error);
      // 응답 유실 방지 1단계 — 서버가 일부러 막은 경우는 위에서 갈랐다. 다시 보내면 될 실패는 토스트 대신 제출 자리
      // 상자 + 자동 재시도, 다시 보내도 안 되는 실패는 저장 불가 상자. 그 밖은 지금처럼 토스트.
      // 관리자 응답 수정은 이 장치 밖이다(채널이 꺼져 있다) — 지금처럼 토스트.
      if (!isAdminEdit) {
        const failure = classifySaveFailure(error, {
          testSession: isTestSession || testIdentity !== null,
        });
        if (failure === 'retry') {
          // 서버가 처리했을 수도 있는 실패만 「내 제출이 들어갔을 수 있다」로 기억한다(429·complete 전 실패는 아니다).
          if (completeSent && !isRejectedBeforeHandling(error)) submitFailedRetryableRef.current = true;
          if (submitRetry.changeMark() !== submitChangeMark) {
            resumeDraftAfterDroppedSubmit();
            return;
          }
          submitRetry.reportRetryable({ since: submitChangeMark });
          return;
        }
        if (failure === 'unsavable') {
          submitRetry.reportUnsavable();
          return;
        }
        // 재시도 대상 밖의 결과 — 기다리던 다시 보내기를 끝낸다(상자가 「보내는 중」에 남지 않게).
        submitRetry.cancel();
        submitFailedRetryableRef.current = false;
      }
      toast.error(systemText('toast.submitFailed', toInlineLocale(localeRef?.current)));
    } finally {
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
    // deps 는 원본 컴포넌트의 handleSubmit useCallback 과 1:1 동일 + contactAttrs(Task 7 추가).
    // 추출로 안정 세터(setHighlightQuestionIds/setCurrentStepIndex/setIsSubmitting/setIsCompleted/
    // setDuplicateStatus/setInviteIsInvalid)와 buildOptTextsPayload(module-level helper)가 props 가 되며
    // exhaustive-deps 가 추가로 경고하지만, 모두 안정 참조라 런타임 동작 불변.
    // contactAttrs 는 injectCalc/collectNumericIssues 의 LUT 검증 컨텍스트로 새로 쓰이므로 추가했다
    // (questions/responses/loadedSurvey 는 이미 아래 목록에 있어 injectCalc 의 나머지 의존성은 충족됨).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    contactAttrs,
    priorAnswers,
    adminContext,
    currentResponseId,
    currentStep,
    currentStepIndex,
    evalCtx,
    groups,
    inviteToken,
    isAdminEdit,
    isPreview,
    isQuestionAnswered,
    isQuestionRequired,
    optionTextsByQuestion,
    loadedSurvey,
    questions,
    resetResponseState,
    responses,
    sessionId,
    setCurrentResponseId,
    setNumericErrorStepIndex,
    steps,
    versionId,
    onVersionRebase,
    visibleQuestions,
    testToken,
    entryParams,
    isTestSession,
    testIdentity,
    hasTestAttemptOwnership,
  ]);

  // 예약 재시도·연결 복구·화면 복귀·「지금 다시 보내기」가 부르는 제출 — 최신 handleSubmit 을 부른다.
  useEffect(() => {
    retrySubmitRef.current = () => {
      void handleSubmit();
    };
  });

  return {
    handleResponse,
    discardPendingAnswers,
    restoreLocalDraftAnswers,
    settleLocalDraft,
    rebasePendingAnswers,
    flushPendingAnswers,
    flushPendingAnswersInBackground,
    waitForResponseId,
    handleSubmit,
    saveBand,
    submitRetry,
    retrySubmitNow: () => {
      void handleSubmit();
    },
  };
}

