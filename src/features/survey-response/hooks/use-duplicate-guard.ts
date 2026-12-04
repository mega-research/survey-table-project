import { ORPCError } from '@orpc/client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import type { NoticeReason } from '@/features/survey-response/already-responded-view';
import type { ClientSignals } from '@/lib/duplicate-detection/types';
import { RESPONSE_RESET_ERROR_CODE } from '@/shared/contracts/survey-response';
import { client } from '@/shared/lib/rpc';
import type { Survey } from '@/types/survey';

import { withRequestTimeout } from '../lib/request-timeout';
import { isConnectionFailure } from '../lib/save-retry-schedule';
import { readSessionKey, sessionStorageKey } from './session-helpers';

/** 저장 실패 뒤 설문 중단 여부 재조회의 시간 제한 — 이 조회가 실패 집계를 붙잡지 않게 짧게 둔다. */
const PAUSE_RECHECK_TIMEOUT_MS = 5_000;

/**
 * 응답 흐름의 중복 차단 상태. 컴포넌트가 소유(렌더 분기)하지만
 * useResponseLifecycle 의 handleResponse/handleSubmit 도 blocked 로 set 하므로
 * 타입을 이 훅에서 export 해 공유한다 (이 훅이 진입 시 중복검사의 주 소유자).
 */
export type DuplicateStatus =
  { kind: 'checking' } | { kind: 'blocked'; reason: NoticeReason } | { kind: 'ok' };

interface UseDuplicateGuardArgs {
  isAdminEdit: boolean;
  isPreview?: boolean;
  loadedSurvey: Survey | null;
  inviteToken: string | null;
  signals: ClientSignals | null;
  /**
   * 진입 시 중복검사를 건너뛴다. 유효 테스트 세션(control.testSession==='valid')에서 true.
   * true 면 네트워크 호출 없이 즉시 ok 로 통과시킨다 — 테스트 링크는 같은 브라우저로 반복 응답이 정상.
   */
  skip?: boolean;
  /**
   * 종료된 설문의 첫 화면 판정 재료 (ADR-0030). 생략하면 종료되지 않은 설문으로 본다.
   *
   * `resumableByInvite` 는 서버가 초대 토큰의 조사 대상에게 진행 중 응답이 있는지 본 결과다 —
   * 유효한 초대가 아니면 null(서버가 모른다)이고, 그때는 이 브라우저에 남은 세션으로 가른다.
   */
  closedEntry?: { isClosed: boolean; resumableByInvite: boolean | null };
}

interface UseDuplicateGuardResult {
  duplicateStatus: DuplicateStatus;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
}

/**
 * 진입 시 중복 응답 감지 가드 추출 훅.
 *
 * survey-response-flow.tsx 의 duplicateStatus state 초기화 + checkOnEntry useEffect 를
 * 라인 단위 그대로 이관했다. 잘못 차단하면 정상 응답자를 막고, 잘못 통과시키면 중복이 새므로
 * 동작 보존이 절대적이다 — 가드/RPC 페이로드/blocked·ok set/cancelled cleanup/deps 를 1:1 유지한다.
 *
 * 동작 보존 핵심:
 * - 초기값은 admin-edit 분기(8/8)로 isAdminEdit 이면 ok, 아니면 checking.
 * - effect 는 isAdminEdit 이면 즉시 return(검사 skip, 초기값이 이미 ok),
 *   loadedSurvey?.id 또는 signals 가 없으면 return → signals 채워지면 자동 재실행.
 * - checkOnEntry 페이로드(surveyId, inviteToken 조건부 spread, clientSignals: signals)와
 *   blocked/ok set, cancelled cleanup 플래그를 그대로 둔다. deps 배열도 원본과 1:1 동일.
 * - setDuplicateStatus 는 useResponseLifecycle 도 받으므로(INSERT blocked 결과 set)
 *   컴포넌트가 이 훅의 반환 setter 를 lifecycle 에도 그대로 넘긴다.
 */
export function useDuplicateGuard({
  isAdminEdit,
  isPreview = false,
  loadedSurvey,
  inviteToken,
  signals,
  skip = false,
  closedEntry,
}: UseDuplicateGuardArgs): UseDuplicateGuardResult {
  // DuplicateStatus 타입은 useResponseLifecycle 과 공유한다(handleResponse/handleSubmit 가 blocked 로 set).
  // admin-edit 분기 (8/8) — 어드민 수정은 중복검사 대상이 아니므로 초기값부터 ok.
  const [duplicateStatus, setDuplicateStatus] = useState<DuplicateStatus>(() =>
    isAdminEdit || isPreview ? { kind: 'ok' } : { kind: 'checking' },
  );

  // 응답 초기화 안내는 끝 상태다 — 한 번 서면 늦게 온 결과(쿼터 마감 · 중단 재조회 · 이미 완료 등)가 덮지 않는다. 덮이면 응답자는
  // 「확인」을 못 보고 쿼터 종료 주소로 나가거나 지운 응답에 다른 안내를 본다(Codex 리뷰). 페이지를 다시 열 때까지 그대로다.
  // 훅 안의 진입 검사 결과도 이것으로 쓴다 — 늦은 진입 검사가 초기화 안내를 다시 열지 않게.
  const [setStatusKeepingReset] = useState(
    () =>
      (next: SetStateAction<DuplicateStatus>): void =>
        setDuplicateStatus((prev) =>
          prev.kind === 'blocked' && prev.reason === 'response_reset'
            ? prev
            : typeof next === 'function'
              ? next(prev)
              : next,
        ),
  );


  // 종료된 설문의 첫 화면 (ADR-0030) — 종료는 「새 응답만」 닫으므로, 여기서 막아도 되는 것은
  // **이어갈 응답이 없다고 확인된 방문자**뿐이다. 응답하던 사람을 첫 화면에서 막으면 쓰던 답을
  // 잃는다(진행 중 응답은 끝까지 제출시킨다는 약속이 깨진다).
  //  - 초대 링크: 서버가 그 대상의 진행 중 응답 유무를 알려 준다(다른 기기 이어가기 포함).
  //  - 그 밖: 이 브라우저에 남은 세션이 유일한 단서다. 남아 있으면 통과시키고 회복에 맡긴다 —
  //    회복이 고아·종결 세션의 키를 지우면 다음 렌더에서 막힌다.
  // 여기서 통과한 새 방문자는 첫 답변의 수용 게이트가 막는다 — 이 판정은 안내를 앞당길 뿐이고
  // 강제 지점이 아니다.
  //
  // localStorage 는 렌더에서 직접 읽을 수 없어(SSR) 외부 저장소로 구독한다. 서버 스냅샷 null 은
  // 「아직 모른다」이고 그동안은 checking 이 유지된다.
  const surveyId = loadedSurvey?.id ?? null;
  const hasSavedSession = useSyncExternalStore(
    subscribeToNothing,
    () =>
      surveyId === null
        ? null
        : readSessionKey(sessionStorageKey(surveyId, inviteToken)) !== null,
    () => null,
  );
  const closedWithNothingToResume =
    closedEntry?.isClosed === true &&
    !isAdminEdit &&
    !isPreview &&
    !skip &&
    (closedEntry.resumableByInvite === false ||
      (closedEntry.resumableByInvite === null && hasSavedSession === false));

  // 진입 시 중복 검사 — 설문 로드 + 신호 수집 완료 후 1회 실행
  // signals 가 null 인 동안 effect skip → state 채워지면 자동 재실행
  // admin-edit 분기 (2/8) — 어드민 수정 모드에서는 검사 자체를 건너뜀 (초기값이 이미 ok)
  useEffect(() => {
    if (isAdminEdit || isPreview) return;
    // 유효 테스트 세션 — 진입 시 중복검사 자체를 건너뜀 (반환값은 아래에서 ok 로 덮는다).
    if (skip) return;
    // 종료 안내로 막힌 방문자는 중복을 물을 이유가 없다 — 어차피 응답을 시작할 수 없다.
    if (closedWithNothingToResume) return;
    if (!loadedSurvey?.id || !signals) return;
    let cancelled = false;
    // 페이로드는 try 밖에서 확정한다 — try 본문의 conditional spread 는 React Compiler 가
    // 낮추지 못해 훅 전체가 skip 된다. 만들어지는 객체는 문자 그대로 동일하다.
    const inviteTokenPatch = inviteToken != null ? { inviteToken } : {};

    (async () => {
      try {
        const r = await client.surveyResponse.duplicate.checkOnEntry({
          surveyId: loadedSurvey.id,
          ...inviteTokenPatch,
          clientSignals: signals,
        });
        if (cancelled) return;
        if (r.blocked) {
          setStatusKeepingReset({ kind: 'blocked', reason: r.reason });
        } else {
          setStatusKeepingReset({ kind: 'ok' });
        }
      } catch (err) {
        // 검사 실패 시 통과 가정 (best-effort) — 첫 답변에서 다시 검사됨
        console.error('checkDuplicateOnEntry 실패', err);
        if (!cancelled) setStatusKeepingReset({ kind: 'ok' });
      }
    })();

    return () => {
      cancelled = true;
    };
    // setStatusKeepingReset 은 마운트 때 한 번 만든 값이라 다시 돌리지 않는다.
  }, [isAdminEdit, isPreview, skip, closedWithNothingToResume, loadedSurvey?.id, inviteToken, signals, setStatusKeepingReset]);

  // 유효 테스트 세션은 진입 시 중복검사 없이 통과. 내부 state 를 effect 에서 동기 set 하면
  // cascading render 가 되므로(react-hooks/set-state-in-effect), 반환값만 파생해 덮는다.
  // 단, skip 의 목적은 checkOnEntry 네트워크 호출 억제 + entry-check 진행 상태(checking) 우회이지
  // blocked 은폐가 아니다. 사후에 외부(쿼터 마감 quota_closed / 봇가드 / 무효 테스트 토큰
  // invalid_test_token)가 set 한 blocked 는 마스킹하지 않고 그대로 노출해야 실플로우 검증이 된다
  // (I-2). 그래서 checking 만 ok 로 파생하고 blocked/ok 는 그대로 통과시킨다.
  //
  // 종료 안내도 같은 방식으로 파생한다. 외부가 먼저 세운 blocked(쿼터 마감 등)는 덮지 않는다.
  const effectiveStatus: DuplicateStatus =
    closedWithNothingToResume && duplicateStatus.kind !== 'blocked'
      ? { kind: 'blocked', reason: 'not_accepting' }
      : skip && duplicateStatus.kind === 'checking'
        ? { kind: 'ok' }
        : duplicateStatus;

  return { duplicateStatus: effectiveStatus, setDuplicateStatus: setStatusKeepingReset };
}

/** localStorage 는 이 훅이 바꾸지 않는다 — 변화는 다른 상태 갱신이 부르는 재렌더에서 다시 읽힌다. */
function subscribeToNothing(): () => void {
  return () => {};
}

/**
 * 대상자 테스트 mutation 실패가 stale 링크 때문인지 재확인한다.
 * oRPC가 서버 Error를 마스킹할 수 있어 fast-path 문구 판정 뒤 현재 control을 다시 읽는다.
 */
export async function handleInvalidTestLinkMutationError(args: {
  err: unknown;
  surveyId: string | undefined;
  inviteToken: string | null;
  isTargetTestSession: boolean;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  onInvalid: () => void;
}): Promise<boolean> {
  const { err, surveyId, inviteToken, isTargetTestSession, setDuplicateStatus, onInvalid } = args;
  if (!isTargetTestSession || !surveyId || !inviteToken) return false;

  const message = err instanceof Error ? err.message : '';
  let invalid =
    message.includes('invalid_test_token') ||
    message.includes('INVALID_TEST_LINK') ||
    message.includes('테스트 링크가 더 이상 유효하지 않습니다');

  if (!invalid) {
    try {
      const result = await client.surveyBuilder.publicRead.forResponse({
        surveyId,
        inviteToken,
      });
      invalid =
        result?.control.testSession !== 'valid' || result.control.testSessionKind !== 'target';
    } catch {
      // 재조회 자체 실패만으로 링크 무효를 단정하지 않는다.
      return false;
    }
  }

  if (!invalid) return false;
  onInvalid();
  setDuplicateStatus({ kind: 'blocked', reason: 'invalid_test_token' });
  return true;
}

/**
 * mutation 실패가 "테스트 도중 재발행으로 응답 버전 스냅샷이 비워짐" 때문인지 판정하고,
 * 맞으면 blocked 로 전환한다.
 *
 * 서버가 코드 있는 거부(TEST_VERSION_REPUBLISHED)로 접어 보내므로 코드만 보면 된다.
 * 이 응답은 어떤 재시도로도 저장될 수 없어 안내 화면으로 멈추는 것이 맞다 — 계속 두면
 * 입력마다 초안 저장이 실패한다. 실응답은 버전 정리가 보존해 이 코드를 받지 않는다.
 */
export function handleTestVersionRepublishedError(args: {
  err: unknown;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  onRepublished?: () => void;
}): boolean {
  const { err, setDuplicateStatus, onRepublished } = args;
  if (!(err instanceof ORPCError) || err.code !== 'TEST_VERSION_REPUBLISHED') return false;
  onRepublished?.();
  setDuplicateStatus({ kind: 'blocked', reason: 'test_version_republished' });
  return true;
}

/**
 * mutation 실패가 「쓰던 응답이 지워졌다」(서버 `RESPONSE_RESET` — 휴지통 삭제 · 초기화 물리 삭제)인지 판정하고, 맞으면
 * `onReset`(세션 키 · 기기 사본 · 미저장 대기열 · 화면 답 지우기) 뒤 응답 초기화 안내로 전환한다(12/04 사용자 결정).
 *
 * 다른 갈래(재발행 · 테스트 링크 · 중단 · 저장 실패)보다 **먼저** 부른다 — 지운 응답은 어떤 재시도로도 저장되지 않고,
 * 중단과 겹쳐도 이어 갈 응답이 없다. 코드는 `instanceof` 가 아니라 모양으로 본다(번들이 갈리면 ORPCError 생성자가 둘일 수 있다).
 */
export function handleResponseResetError(args: {
  err: unknown;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  onReset: () => void;
}): boolean {
  const { err, setDuplicateStatus, onReset } = args;
  if (!isResponseResetError(err)) return false;
  onReset();
  setDuplicateStatus({ kind: 'blocked', reason: 'response_reset' });
  return true;
}

export function isResponseResetError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === RESPONSE_RESET_ERROR_CODE
  );
}

/**
 * mutation 실패가 "설문 중단(survey_paused)" 때문인지 판정하고, 맞으면 blocked 로 전환한다.
 *
 * 여러 mutation catch 지점(첫 답변 create / blank+complete / resume)의 단일 공통 진입점이다
 * (산탄총 수정 대신 헬퍼 1개). 반환 true 면 호출부는 이후 일반 에러 처리(토스트/로그)를 건너뛴다.
 *
 * 판정 2단계 — oRPC 특성 때문에 두 경로가 모두 필요하다:
 *  1) fast-path: 서버가 사유를 보존해 던진 경우(Error.message 에 'survey_paused' 포함) 즉시 판정.
 *     서비스 직접 호출/단위테스트 경로에서 유효하다.
 *  2) 재조회 fallback: RPCHandler 는 비-ORPCError 를 "Internal server error" 로 마스킹해
 *     클라이언트로 오는 message 에서 사유가 소실된다(toJSON 이 cause 를 직렬화하지 않음).
 *     따라서 실제 네트워크 경로에서는 현재 control 을 재조회해 isPaused 를 직접 확인한다.
 *     재조회로 얻은 최신 pausedMessage 는 setPausedMessage 로 승격해, 세션 도중 중단 시
 *     화면 문구가 로드 시점 stale 값 대신 운영자 최신 입력을 반영하게 한다.
 *
 * 유효 테스트 세션(isTestSession)은 중단 예외 대상이므로 재조회 자체를 건너뛴다.
 */
export async function handlePausedMutationError(args: {
  err: unknown;
  surveyId: string | undefined;
  testToken: string | null;
  isTestSession: boolean;
  setDuplicateStatus: Dispatch<SetStateAction<DuplicateStatus>>;
  /** 재조회로 확인한 최신 중단 문구 승격용 (옵셔널 — fast-path 는 문구를 알 수 없어 미호출). */
  setPausedMessage?: Dispatch<SetStateAction<string | null>> | undefined;
}): Promise<boolean> {
  const { err, surveyId, testToken, isTestSession, setDuplicateStatus, setPausedMessage } = args;

  if (err instanceof Error && err.message.includes('survey_paused')) {
    setDuplicateStatus({ kind: 'blocked', reason: 'survey_paused' });
    return true;
  }

  if (isTestSession || !surveyId) return false;
  // 연결 실패(서버가 답하지 않음)면 중단 여부를 다시 묻지 않는다 — 중단은 서버가 답으로 알려 주는 것이고, 끊긴 휴대폰에서는
  // 이 조회도 오래 붙잡혀 그동안 저장 실패가 집계되지 않았다(다시 보내기·끊김 띠가 멈춤 — 2026-12-03 안드로이드 크롬).
  if (isConnectionFailure(err)) return false;

  try {
    const res = await withRequestTimeout(
      (signal) =>
        client.surveyBuilder.publicRead.forResponse(
          { surveyId, ...(testToken != null ? { testToken } : {}) },
          { signal },
        ),
      PAUSE_RECHECK_TIMEOUT_MS,
    );
    if (res?.control.isPaused) {
      // 세션 도중 중단이면 운영자가 방금 입력한 문구가 로드 시점 control 보다 최신 —
      // 화면 폴백 체인(재조회 문구 → 로드 시점 문구 → DEFAULT)의 최우선 값으로 승격한다.
      setPausedMessage?.(res.control.pausedMessage);
      setDuplicateStatus({ kind: 'blocked', reason: 'survey_paused' });
      return true;
    }
  } catch (refetchErr) {
    // 재조회 자체 실패는 best-effort — 일반 에러 처리로 폴백한다.
    console.error('중단 상태 재확인 실패:', refetchErr);
  }
  return false;
}
