import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import { readOptTextsSidecar } from '@/lib/option-text-read';
import { client } from '@/shared/lib/rpc';
import type { Survey } from '@/types/survey';

import {
  clearLocalDraft,
  decideLocalDraftRestore,
  localDraftKey,
  localDraftMaxSeq,
  overlayLocalDraftAnswers,
  readLocalDraft,
  usesLocalDraft,
} from '../lib/local-draft';
import { withRequestTimeout } from '../lib/request-timeout';
import { isConnectionFailure } from '../lib/save-retry-schedule';
import {
  readSessionKey,
  removeSessionKey,
  sendVisibilitySegment,
  sessionStorageKey,
  writeSessionKey,
} from './session-helpers';
import { type DuplicateStatus, handlePausedMutationError } from './use-duplicate-guard';

interface UseSessionRecoveryArgs {
  /** false면 완료 등 종료 화면에서 recovery를 시작하거나 결과를 적용하지 않는다. */
  enabled?: boolean;
  /** 무효 테스트 링크나 중복·쿼터 등 terminal blocked 화면 여부. */
  terminalBlocked?: boolean;
  isAdminEdit: boolean;
  isPreview?: boolean;
  loadedSurvey: Survey | null;
  currentResponseId: string | null;
  inviteToken: string | null;
  /** ?test=<token>. isTestSession 일 때만 resume 게이트로 전달해 중단 우회 + isTest 유지. */
  testToken: string | null;
  /** control.testSession==='valid'. 유효 테스트 세션이면 중단 게이트를 우회한다. */
  isTestSession: boolean;
  /** invite가 테스트 대상자를 가리키는 세션. GET resume는 읽기만 하고 쓰기 소유권을 얻지 않는다. */
  isTargetTestSession?: boolean;
  /** 이 페이지 마운트에서 만든 세션 식별자. target은 저장 key가 없어도 resume 조회에 사용한다. */
  sessionId?: string;
  /** 회복된 DB row 의 sessionId 로 컴포넌트 sessionId state 를 갱신 (소유권은 컴포넌트). */
  setSessionId: (sessionId: string) => void;
  /** 같은 버전 target in_progress 응답값 복원용. */
  setResponses?: Dispatch<SetStateAction<Record<string, unknown>>>;
  /**
   * 회복된 응답의 마지막 스텝으로 초기 이동 — 안정 참조(useCallback) 필수 (deps 미포함).
   * 복원 응답값을 함께 넘겨 호출측이 stepHistory(이전 버튼 경로)를 재구성할 수 있게 한다.
   */
  onRestoreStep?: (
    stepId: string,
    questionResponses: Record<string, unknown>,
    affectedQuestionIds?: string[],
  ) => void;
  /**
   * 회복된 응답의 draftSeq(서버가 마지막으로 적용한 draft 쓰기 순번)를 호출측에 전달 —
   * 안정 참조 필수(onRestoreStep 과 동일 패턴). use-response-lifecycle 의 draftSeqRef seed 용.
   */
  onDraftSeqRecovered?: (seq: number) => void;
  /**
   * 저장된 답을 화면에 깐 직후 — 회복 전에 쌓인 미저장 답을 버리라는 신호(use-response-lifecycle 의
   * discardPendingAnswers). 안정 참조 필수(onRestoreStep 과 동일 패턴).
   */
  onAnswersRestored?: () => void;
  /**
   * 로컬 초안(응답 유실 방지 3단계)을 쓰기로 했을 때 — 되살린 답을 미저장 답 대기열에 넣으라는 신호
   * (use-response-lifecycle 의 restoreLocalDraftAnswers). 화면 답은 이 훅이 맞춘다. 안정 참조 필수.
   */
  onLocalDraftRestored?: (answers: Record<string, unknown>, sentSeqs: readonly number[]) => void;
  /** 사본을 쓸지 정했다(use-response-lifecycle 의 settleLocalDraft) — 그 전에는 화면이 사본을 건드리지 않는다. 안정 참조 필수. */
  onLocalDraftSettled?: (outcome: LocalDraftSettleOutcome) => void;
  /** 설문이 종료됐다 — 서버에 응답이 없는 방문자는 새 응답이라 사본으로 이어 가지 않는다(ADR-0030). */
  surveyClosed?: boolean;
  /** 회복된 응답 row id 를 응답 스토어에 반영 (Zustand 액션). */
  setCurrentResponseId: (id: string) => void;
  /** resume 이 survey_paused 로 실패하면 중단 화면으로 전환 (공통 채널, use-duplicate-guard 소유). */
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  /** 세션 도중 중단 감지 시 재조회한 최신 중단 문구 승격용 (handlePausedMutationError 로 전달). */
  setPausedMessage?: Dispatch<SetStateAction<string | null>>;
}

/**
 * 회복이 기기 사본을 어떻게 했는가 — restored: 되살림(사본이 이미 맞다) · synced: 지금 화면으로 이어 쓴다 ·
 * frozen: 서버 상태를 끝내 못 알아냈다 — 이 화면은 사본을 건드리지 않고 다음 방문에 맡긴다.
 */
export type LocalDraftSettleOutcome = 'restored' | 'synced' | 'frozen';

/**
 * 재개 조회가 실패하면 이 간격으로 다시 묻는다 — 서버 답과 사본을 맞추기 전에는 문항을 열지 않는다(새 응답을 만들거나
 * 서버 답 없이 제출하면 서버에 있던 답이 지워진다 — Codex 리뷰 12/03).
 * 연결 실패는 끝까지(마지막 간격을 되풀이), 서버가 오류로 답한 실패는 앞의 세 번까지만 다시 묻는다.
 */
const RECOVERY_RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000, 60_000] as const;
const RECOVERY_SERVER_ERROR_RETRIES = 3;

interface UseSessionRecoveryResult {
  /** recovery effect 가 resumeOrCreateResponse 를 await 하는 동안 true. handleResponse INSERT 가드(I-1)에서 참조. */
  isRecovering: boolean;
  /** 회복 토스트 메시지 (drop → in_progress 회복 시에만 set). */
  /** 이어가기 안내를 띄우는가 — 문장은 화면이 현재 언어로 그린다 */
  showResumeNotice: boolean;
  /** 토스트 dismiss. <ResumeToast> 가 자체 마운트 4초 타이머에서 호출한다. */
  dismissResume: () => void;
  /** 재응답 허용 세션 — 상단에 "끝까지 제출해야 완료 반영" 배너를 상시 표시. */
  reeditNotice: boolean;
  /**
   * 이어 할 응답을 불러오는 중(첫 조회부터, 실패 뒤 다시 묻는 동안 포함) — 화면은 문항 대신 불러오는 중을 보인다.
   * 문항을 보이면 그 사이 적은 답은 불러온 답에 덮여 사라지고, 제출하면 서버 답을 맞추기 전의 답으로 완료된다(Codex 리뷰).
   */
  recoveryPending: boolean;
}

/**
 * 운영 현황 콘솔(T6): localStorage 기반 응답 회복 훅.
 *
 * survey-response-flow.tsx 의 응답 회복 useEffect + isRecovering/showResumeNotice state 를 이관했다.
 *
 * 동작 핵심:
 * - 일반 응답은 localStorage session으로 기존 응답값과 진행 행을 회복하고 show segment를 유지한다.
 * - 대상자 테스트는 key가 없어도 현재 session으로 읽기 전용 resume를 수행하고 답만 복원한다.
 * - target resume만으로는 쓰기 소유권이나 telemetry를 열지 않는다.
 * - 토스트 자동 dismiss 는 이 훅이 아니라 <ResumeToast> 가 자체 마운트 4초 타이머로 처리한다.
 *   (과거: 여기서 showResumeNotice set 시점에 4초 타이머를 걸어, 로딩/중복확인 early-return 화면이
 *    떠 있는 동안 4초가 소진돼 메인 콘텐츠가 보일 땐 토스트가 이미 사라져 있었다.)
 */
export function useSessionRecovery({
  enabled = true,
  terminalBlocked = false,
  isAdminEdit,
  isPreview = false,
  loadedSurvey,
  currentResponseId,
  inviteToken,
  testToken,
  isTestSession,
  isTargetTestSession = false,
  sessionId,
  setSessionId,
  setResponses,
  onRestoreStep,
  onDraftSeqRecovered,
  onAnswersRestored,
  onLocalDraftRestored,
  onLocalDraftSettled,
  surveyClosed = false,
  setCurrentResponseId,
  setDuplicateStatus,
  setPausedMessage,
}: UseSessionRecoveryArgs): UseSessionRecoveryResult {
  // recovery effect 가 resumeOrCreateResponse 를 await 하는 동안 true.
  // handleResponse 의 INSERT 가드에서 참조해 recovery 완료 전 신규 INSERT 발사를 차단한다 (I-1).
  const [isRecovering, setIsRecovering] = useState(false);
  const [showResumeNotice, setShowResumeNotice] = useState(false);
  const [reeditNotice, setReeditNotice] = useState(false);
  type ResumeResult = Awaited<ReturnType<typeof client.surveyResponse.lifecycle.resume>>;
  const pendingResumeRequestsRef = useRef(new Map<string, Promise<ResumeResult>>());
  const attemptedRecoveryKeysRef = useRef(new Set<string>());
  // 재개 조회 실패 뒤 다시 묻기 — 묶음(requestKey)별 실패 횟수와 예약.
  const [recoveryRetry, setRecoveryRetry] = useState(0);
  const [recoveryRetrying, setRecoveryRetrying] = useState(false);
  const recoveryFailuresRef = useRef(new Map<string, number>());
  const recoveryRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 예약된 다시 묻기를 당겨 실행하는 함수 — 연결이 돌아오거나(online) 화면으로 돌아오면(visible) 기다리지 않는다.
  // 휴대폰은 백그라운드에서 타이머를 멈추므로 화면 복귀 때 당기지 않으면 예약이 늦게 돈다.
  const pullRecoveryRetryRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const pull = () => pullRecoveryRetryRef.current?.();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') pull();
    };
    window.addEventListener('online', pull);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', pull);
      document.removeEventListener('visibilitychange', onVisibility);
      if (recoveryRetryTimerRef.current !== null) clearTimeout(recoveryRetryTimerRef.current);
    };
  }, []);
  const requestGenerationRef = useRef(0);
  // 행을 쥐었으면 회복 중이 아니다 — 회복을 기다리는 사이 행을 쥐면(회복 전에 적은 첫 답의 응답 시작이 먼저 돌아옴) 진행 중이던
  // 회복은 아래 effect 의 cleanup 이 버리고, 그 finally 는 관문을 닫지 않는다. 여기서 닫지 않으면 「불러오는 중」에 영구히 머물고,
  // 뒤에 행이 비워지면(응답 초기화) 남은 표시가 첫 답의 응답 시작(I-1 가드)까지 막는다. 렌더 중 조정 — 회복 성공 경로는
  // 행을 세우기 전에 이미 내리므로 이 분기는 버려진 회복에서만 돈다.
  if (currentResponseId !== null && (isRecovering || recoveryRetrying)) {
    setIsRecovering(false);
    setRecoveryRetrying(false);
  }

  // 운영 현황 콘솔(T6): localStorage 기반 응답 회복.
  // - 진입 시 1회 실행 (loadedSurvey 로드 완료 + currentResponseId 가 아직 null 일 때)
  // - localStorage에 saved sessionId 가 있으면 resumeOrCreateResponse 호출
  // - invite 토큰이 있으면 saved sessionId 가 없어도 호출한다 (2026-08-12 제품 결정:
  //   초대 링크 소지 = 이어가기 권한 — 다른 기기·시크릿탭 재진입도 컨택 기준으로 복원.
  //   서버 lifecycle.service 의 컨택 분기가 sessionId 와 무관하게 행·답을 돌려준다.)
  // - drop → in_progress 회복 시 sessionId/currentResponseId 갱신 + 토스트
  // - 종결 상태이거나 orphan(DB row 없음)이면 키 정리
  // - dep array에 sessionId 자체는 넣지 않는다 (saved 값을 effect 내부에서 직접 set → 무한 루프 방지)
  useEffect(() => {
    const generation = ++requestGenerationRef.current;
    let cancelled = false;
    const isCurrentRequest = () => !cancelled && requestGenerationRef.current === generation;

    // admin-edit 분기 (4/8) — localStorage 회복은 응답자 세션 전용이므로 건너뜀.
    if (!enabled || terminalBlocked || isAdminEdit || isPreview) return;
    if (!loadedSurvey) return;
    // 이미 응답 행을 쥐었다 — 회복할 것이 없다. 사본은 이 화면이 이어 쓴다(처음 한 번만 뜻이 있다).
    if (currentResponseId !== null) {
      onLocalDraftSettled?.('synced');
      return;
    }

    const key = sessionStorageKey(loadedSurvey.id, inviteToken);
    const savedSessionId = readSessionKey(key);
    // 로컬 초안을 쓰는 세션인가 — 쓰기 쪽(useResponseLifecycle)과 같은 판정 하나. 테스트 세션은 사본을 읽지도 지우지도 않는다
    // (테스트 링크는 공개 링크와 사본 키를 같이 쓴다).
    const draftEnabled = usesLocalDraft({ isAdminEdit, isPreview, isTestSession, isTargetTestSession, testToken });
    // 세션 키가 없어도(테스트 링크가 공유 키를 지웠거나 저장이 막혔다) 공개 링크의 기기 사본이 있으면 그 세션으로 서버를 묻는다 —
    // 묻지 않으면 사본을 쓸지 정하지 못한 채 지운다(Codex 리뷰 12/03).
    const draftSessionId =
      savedSessionId == null && inviteToken == null && draftEnabled
        ? (readLocalDraft(localDraftKey(loadedSurvey.id, null), Date.now())?.sessionId ?? null)
        : null;
    const recoverySessionId =
      savedSessionId ??
      draftSessionId ??
      (isTargetTestSession || inviteToken != null ? sessionId : null);
    if (!recoverySessionId) {
      onLocalDraftSettled?.('synced');
      return;
    }

    const requestKey = JSON.stringify([
      loadedSurvey.id,
      recoverySessionId,
      inviteToken,
      isTestSession ? testToken : null,
    ]);
    let request = pendingResumeRequestsRef.current.get(requestKey);
    if (!request) {
      // 같은 flow identity의 recovery는 hook 인스턴스 수명 동안 최초 1회만 허용한다.
      // identity boundary remount는 새 ref를 만들므로 새 recovery를 시작할 수 있다.
      if (attemptedRecoveryKeysRef.current.has(requestKey)) return;
      attemptedRecoveryKeysRef.current.add(requestKey);
      // 시간 제한 — 끊긴 휴대폰이 재개 조회를 붙잡으면 다시 묻기(불러오는 중)로 넘어가지 못한다. 읽기라 끊어도 안전하다.
      const rawRequest = withRequestTimeout((signal) =>
        client.surveyResponse.lifecycle.resume(
          {
            surveyId: loadedSurvey.id,
            sessionId: recoverySessionId,
            ...(inviteToken != null ? { inviteToken } : {}),
            ...(isTestSession && testToken != null ? { testToken } : {}),
          },
          { signal },
        ),
      );
      const trackedRequest = rawRequest.then(
        (result) => {
          if (pendingResumeRequestsRef.current.get(requestKey) === trackedRequest) {
            pendingResumeRequestsRef.current.delete(requestKey);
          }
          return result;
        },
        (error: unknown) => {
          if (pendingResumeRequestsRef.current.get(requestKey) === trackedRequest) {
            pendingResumeRequestsRef.current.delete(requestKey);
          }
          throw error;
        },
      );
      request = trackedRequest;
      pendingResumeRequestsRef.current.set(requestKey, request);
    }

    let retryScheduled = false;
    // 원본(survey-response-flow) 의 회복 effect 와 동일하게 진입 직후 동기 set.
    // resume RPC await 동안 isRecovering=true 로 handleResponse INSERT 가드(I-1)를 막는다.
    setIsRecovering(true);

    request
      .then((result) => {
        if (!isCurrentRequest()) return;
        setRecoveryRetrying(false);
        // 로컬 초안(응답 유실 방지 3단계, PRD-stage3 「다시 들어왔을 때」) — 서버가 받지 못한 답의 기기 사본.
        // 회복이 미저장 답을 버리기 **전에** 읽는다. 테스트 세션은 사본을 쓰지 않는다(쓰기 쪽과 같은 판정 — draftEnabled).
        const draftKey = localDraftKey(loadedSurvey.id, inviteToken);
        const draft = draftEnabled ? readLocalDraft(draftKey, Date.now()) : null;
        // 초대 링크는 대상으로 찾으므로 세션을 비교하지 않는다. 공개 링크는 이 세션의 사본만 쓴다.
        const expectedSessionId = inviteToken != null ? null : recoverySessionId;
        const questions = loadedSurvey.questions;
        if (!result) {
          // 서버에 응답이 없다 — 응답 시작이 실패한 채 떠났을 수 있다. 사본이 있으면 그 세션 값으로 이어 간다
          // (행은 다음 실제 입력이 같은 세션으로 만든다 — 2단계가 같은 세션으로 되살린 행이 있으면 그 행으로 이어진다).
          const decision = decideLocalDraftRestore({
            draft,
            resume: { kind: 'none' },
            expectedSessionId,
            questions,
          });
          // 종료된 설문의 서버에 없는 응답은 새 응답이다 — 사본으로 열지 않고 아래 정리로 종료 안내에 맡긴다(ADR-0030).
          if (decision.action === 'continue_without_row' && !surveyClosed && draft) {
            setSessionId(decision.sessionId);
            writeSessionKey(key, decision.sessionId);
            setResponses?.((prev) => ({ ...prev, ...decision.answers }));
            onLocalDraftRestored?.(decision.answers, [...draft.sentSeqs, localDraftMaxSeq(draft)]);
            // 사본의 기타·상세 기재는 그 기기의 스토어 전체를 적은 것이다 — 로더가 먼저 깐 지난 회차 글자가 이기지 않게 바꿔 넣는다.
            const optTexts = readOptTextsSidecar(decision.answers);
            if (Object.keys(optTexts).length > 0) {
              useSurveyResponseStore.getState().seedOptionTexts(optTexts, { replace: true });
            }
            if (decision.stepId) {
              onRestoreStep?.(decision.stepId, decision.answers, decision.piiPending);
            }
            onLocalDraftSettled?.('restored');
            return;
          }
          if (draftEnabled && decision.action !== 'ignore') clearLocalDraft(draftKey);
          onLocalDraftSettled?.('synced');
          // localStorage 키는 있는데 DB에 row 없음 — orphan, 정리
          removeSessionKey(key);
          if (isTargetTestSession) setResponses?.({});
          return;
        }
        // 종결 상태(completed/screened/quotaful/bad)면 회복 안 시키고 새 응답 흐름 둔다
        if (result.status !== 'in_progress') {
          removeSessionKey(key);
          if (draftEnabled) clearLocalDraft(draftKey);
          onLocalDraftSettled?.('synced');
          if (isTargetTestSession) setResponses?.({});
          return;
        }
        const decision = decideLocalDraftRestore({
          draft,
          resume: { kind: 'open', draftSeq: result.draftSeq ?? 0 },
          expectedSessionId,
          questions,
        });
        if (draftEnabled && decision.action === 'discard') clearLocalDraft(draftKey);
        // 사본 승 — 서버 답 위에 서버가 받지 못한 답을 얹는다(서버 중간 저장도 키 단위 합치기라 같은 결과).
        // 사본에서 뺀 개인정보(표의 개인정보 칸·사이드카 항목)는 서버 값을 지킨다 — 빠진 채 보내면 서버의 전화번호가 지워진다.
        const overlay = decision.action === 'overlay' ? decision : null;
        const overlayAnswers = overlay
          ? overlayLocalDraftAnswers(result.questionResponses ?? {}, overlay.answers, questions)
          : null;
        // 응답 row 사용 — 일반 세션은 saved sessionId를 복구하고, 모든 세션은 저장 답을 복원한다.
        if (!isTargetTestSession) {
          setSessionId(recoverySessionId);
          // invite 크로스 기기 회복(saved 키 없이 진입)도 이후 이 브라우저 재진입이
          // saved-session 경로를 타도록 키를 저장한다. saved 키가 있던 경우는 같은 값
          // 재기록이라 무해하다.
          writeSessionKey(key, recoverySessionId);
        }
        // 이월 값은 responses 에 깔지 않는다(로더 주석 참조) — 저장된 답이 곧 전부다.
        const restored = { ...(result.questionResponses ?? {}), ...(overlayAnswers ?? {}) };
        setResponses?.(restored);
        // 회복 전에 쌓인 미저장 답(명단 값 칸이 빈 응답을 보고 스스로 쓴 값 등)은 저장본을 덮지 않게 버린다.
        onAnswersRestored?.();
        // 되살린 답은 대기열에 다시 넣는다 — 다음 중간 저장이 서버로 올린다.
        if (overlayAnswers && draft) {
          onLocalDraftRestored?.(overlayAnswers, [...draft.sentSeqs, localDraftMaxSeq(draft)]);
        }
        onLocalDraftSettled?.(overlayAnswers !== null ? 'restored' : 'synced');
        // 저장된 기타/상세 기재(__optTexts__)를 입력란 스토어로 되살린다 — 없으면
        // 재진입 화면에서 빈칸으로 보이고, 재제출 시 사이드카가 스토어 내용으로
        // 통째로 교체되며 다른 질문의 텍스트까지 소실된다.
        //
        // 병합된 사이드카를 replace 로 넣어 스토어가 responses 와 같은 값을 갖게 한다.
        // 기본 병합이면 로더가 먼저 시드한 이월 응답의 작년 텍스트가 이겨, 응답자가
        // 지난 세션에 고치거나 지운 값이 되살아나 그대로 재저장된다.
        useSurveyResponseStore
          .getState()
          .seedOptionTexts(readOptTextsSidecar(restored), { replace: true });
        // 멈춘 페이지 복원 — 스텝 id 가 현재 구조에 없으면(재배포 등) 호출측에서 무시한다.
        // 응답 버전 이관(ADR-0014) 시 affectedQuestionIds 를 함께 전달해 답이 폐기·제거된
        // 가장 앞 페이지로 재개 위치를 되돌린다.
        // 사본을 썼으면 사본의 마지막 페이지(끊긴 동안 넘긴 페이지는 서버가 모른다)에서, 못 보낸 개인정보 칸이 있으면
        // 그 칸의 가장 앞 페이지로 되돌린다(비어 있는 칸을 지나치지 않게).
        const restoreStepId = overlay?.stepId ?? result.currentStepId;
        if (restoreStepId) {
          onRestoreStep?.(
            restoreStepId,
            restored,
            overlay
              ? [...(result.affectedQuestionIds ?? []), ...overlay.piiPending]
              : result.affectedQuestionIds,
          );
        }
        // draft seq seed — 2차 세션이 0 부터 다시 발급해 1차 세션의 draftSeq 보다 낮은 값을
        // 보내면 claimDraftSeq 가 stale 로 막아 저장이 조용히 유실된다(회귀 방지).
        if (result.draftSeq !== undefined) {
          onDraftSeqRecovered?.(result.draftSeq);
        }
        // Zustand currentResponseId 갱신은 이 effect cleanup을 동기 유발할 수 있다.
        // 먼저 recovery gate를 닫아 stale finally가 무시돼도 true가 남지 않게 한다.
        setIsRecovering(false);
        setCurrentResponseId(result.id);
        // 회복 직후 새 visit 열기 — recordStepVisit은 동일 step 재진입 시 no-op이라 의존 불가.
        if (!isTargetTestSession) sendVisibilitySegment(result.id, 'show');
        // 회복된 경우(drop → in_progress)만 토스트
        if (result.resumed) {
          setShowResumeNotice(true);
        }
        // 재응답 허용 세션 — 토스트와 달리 사라지지 않는 상단 배너로 안내한다.
        if (result.reeditPending) setReeditNotice(true);
      })
      .catch(async (err) => {
        if (!isCurrentRequest()) return;
        // 진입 시점에 이미 중단됐다면 resume 이 survey_paused throw → 중단 화면으로 전환.
        // (통상은 control.isPaused 렌더 게이트가 먼저 막지만, 채널을 일치시켜 둔다.)
        if (
          await handlePausedMutationError({
            err,
            surveyId: loadedSurvey.id,
            testToken,
            isTestSession,
            setDuplicateStatus: (value) => {
              if (isCurrentRequest()) setDuplicateStatus(value);
            },
            ...(setPausedMessage
              ? {
                  setPausedMessage: (value: SetStateAction<string | null>) => {
                    if (isCurrentRequest()) setPausedMessage(value);
                  },
                }
              : {}),
          })
        ) {
          // 중단 — 다시 묻지 않는다(차단 화면이 이어받는다). 불러오는 중이 차단 안내를 가리지 않게 내린다.
          if (recoveryRetryTimerRef.current !== null) clearTimeout(recoveryRetryTimerRef.current);
          recoveryRetryTimerRef.current = null;
          pullRecoveryRetryRef.current = null;
          setRecoveryRetrying(false);
          onLocalDraftSettled?.('frozen');
          return;
        }
        if (!isCurrentRequest()) return;
        console.error('응답 회복 실패:', err);
        // 연결이 잠깐 끊긴 것일 수 있다 — 몇 번 더 묻는다. 그동안 회복 중으로 두어 새 응답(새 세션의 행)을 만들지 않는다.
        // 끝내 실패하면 서버 상태를 모르므로 사본은 지우지도 되살리지도 않고 다음 방문에 맡긴다(frozen).
        const failures = (recoveryFailuresRef.current.get(requestKey) ?? 0) + 1;
        recoveryFailuresRef.current.set(requestKey, failures);
        // 연결 실패는 서버 상태를 알 때까지 다시 묻는다(문항을 열지 않는다). 서버가 오류로 답한 실패는 세 번까지.
        const connection = isConnectionFailure(err);
        if (connection || failures <= RECOVERY_SERVER_ERROR_RETRIES) {
          const delay =
            RECOVERY_RETRY_DELAYS_MS[Math.min(failures, RECOVERY_RETRY_DELAYS_MS.length) - 1] ?? 60_000;
          retryScheduled = true;
          setRecoveryRetrying(true);
          const retryNow = () => {
            if (recoveryRetryTimerRef.current !== null) clearTimeout(recoveryRetryTimerRef.current);
            recoveryRetryTimerRef.current = null;
            pullRecoveryRetryRef.current = null;
            attemptedRecoveryKeysRef.current.delete(requestKey);
            setRecoveryRetry((n) => n + 1);
          };
          pullRecoveryRetryRef.current = retryNow;
          recoveryRetryTimerRef.current = setTimeout(retryNow, delay);
          return;
        }
        // 서버가 거듭 오류로 답한다 — 이 방문은 **따로 된 새 세션**으로 연다(종전 동작). 지난 세션의 키와 기기 사본은 건드리지
        // 않고 다음 방문에 맡긴다(frozen). 지난 세션으로 이어 가면 서버 답을 모른 채 제출해 그 행의 답을 지운다(Codex 리뷰).
        // 지난 방문의 사본이 없으면 지킬 것이 없다 — 이번 입력을 평소처럼 사본에 적는다.
        setRecoveryRetrying(false);
        const hasDraft =
          draftEnabled &&
          readLocalDraft(localDraftKey(loadedSurvey.id, inviteToken), Date.now()) != null;
        onLocalDraftSettled?.(hasDraft ? 'frozen' : 'synced');
      })
      .finally(() => {
        if (isCurrentRequest() && !retryScheduled) setIsRecovering(false);
      });
    return () => {
      cancelled = true;
    };
    // 세터/콜백 인자는 모두 안정 참조(useState 세터·zustand 액션·useCallback([]))가 계약이다 —
    // 이 effect 의 cleanup 은 진행 중인 resume 을 버리므로 불안정 콜백을 넘기면 회복이 유실된다.
    // testToken/isTestSession 은 세션 동안 안정적이나 클로저 정합을 위해 deps 에 포함한다.
  }, [
    enabled,
    terminalBlocked,
    isAdminEdit,
    isPreview,
    loadedSurvey,
    currentResponseId,
    setCurrentResponseId,
    inviteToken,
    testToken,
    isTestSession,
    isTargetTestSession,
    sessionId,
    setSessionId,
    setResponses,
    setDuplicateStatus,
    setPausedMessage,
    onRestoreStep,
    onDraftSeqRecovered,
    onAnswersRestored,
    onLocalDraftRestored,
    onLocalDraftSettled,
    surveyClosed,
    recoveryRetry,
  ]);

  // 토스트 dismiss 는 <ResumeToast> 가 자체 마운트 시점부터 4초 타이머로 호출한다.
  // 안정 참조라 ResumeToast 의 마운트 전용 effect deps 에서 안전하게 제외된다.
  const dismissResume = useCallback(() => setShowResumeNotice(false), []);

  return {
    isRecovering,
    showResumeNotice,
    dismissResume,
    reeditNotice,
    recoveryPending: isRecovering || recoveryRetrying,
  };
}
