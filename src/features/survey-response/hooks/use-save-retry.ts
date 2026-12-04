'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { RETRY_WINDOW_MS, nextRetryDelayMs } from '../lib/save-retry-schedule';
import type { SubmitRetryState } from '../save-guard-notices';

/**
 * 다시 보내기 채널 하나 — 응답 유실 방지 1단계(`.scratch/response-loss-guard/PRD.md`).
 *
 * 중간 저장·응답 시작이 한 채널, 완료 제출이 또 한 채널을 쓴다. 채널은 「무엇을 보낼지」 모르고 `onRetry` 를
 * 부를 때만 정한다 — 보내는 쪽(lifecycle 훅)이 결과를 `reportSuccess`·`reportRetryable`·`reportUnsavable` 로 알려 준다.
 *
 * - 재시도 대상 실패면 일정표(2·5·10·30·60초, ±30%)대로 한 번 예약한다. 예약은 처음 실패부터 10분 마감을 넘지 않고,
 *   마감 뒤의 실패는 예약하지 않는다(멈춤).
 * - 실패가 남아 있는 동안 브라우저가 「연결됨」(online)을 알리거나 화면으로 돌아오면(visibilitychange → visible)
 *   예약을 당겨 한 번 보낸다 — 멈춘 뒤에도. 이미 보낸 시도의 결과를 기다리는 중이면 당기지 않는다(online·visible 이
 *   잇달아 와도 한 번).
 * - 저장 불가(행 없음·삭제)는 다시 보내지 않는다.
 * - `cancel` 은 실패 기록과 예약을 버린다(저장 불가는 남긴다) — 재시도 대상 밖의 결과가 왔거나, 응답자가 답·쪽을 바꿔 예약한 제출이 더는
 *   응답자가 확인한 내용이 아닐 때.
 * - `changeMark()` 는 지금의 변경 번호다 — `cancel`(응답자가 답·쪽을 바꿈)·채널이 꺼질 때마다 오른다. 보내는 쪽이 보낼 때 받아 두었다가
 *   `reportRetryable({ since })` 에 실으면, 그 사이 번호가 올랐을 때 그 실패는 예약하지 않는다 — 고치기 전에 보낸 요청이 늦게(429 등)
 *   돌아와 응답자가 확인하지 않은 답으로 다시 나가지 않게(대기열 14번 · 9번 Q4). 번호를 싣지 않은 보고는 지금처럼 예약한다.
 * - `settleAttempt(n)` 은 채널이 보낸 n 번째 재시도가 아무 결과도 알리지 않고 끝났을 때(순번 밀림 — 서버가 이긴다) 그 재시도를 닫는다.
 *   그 사이 다른 결과가 알려졌으면(다른 저장의 실패·성공, 응답 시작 재시도 예약) 아무것도 하지 않는다 — 채널의 다른 일을 지우지 않는다.
 * - `enabled` 가 꺼지면(완료·차단·미리보기·관리자 수정) 예약과 상태를 비우고, 그 뒤(또는 언마운트 뒤)에 늦게 온
 *   결과 보고는 무시한다 — 떠난 화면의 요청을 되살리지 않는다.
 */
export interface SaveRetryChannel {
  /** 이어진 재시도 대상 실패 횟수 — 성공하면 0. */
  failures: number;
  /** 마지막 실패가 연결 실패였다(서버에 닿지 못함) — 첫 실패부터 끊김 띠를 띄운다. */
  networkDown: boolean;
  /** 10분이 지나 자동 재시도를 멈췄다. */
  stopped: boolean;
  /** 다시 보내도 안 되는 실패를 받았다. */
  unsavable: boolean;
  /** 예약된 다음 시도 시각(ms). 예약이 없으면 null. */
  nextAttemptAt: number | null;
  reportSuccess: () => void;
  /** `since` 는 보낼 때 받은 `changeMark()` — 그 뒤 번호가 올랐으면(답·쪽을 바꿈) 이 실패는 예약하지 않는다. */
  reportRetryable: (opts?: { network?: boolean; since?: number }) => void;
  reportUnsavable: () => void;
  /** 실패 기록과 예약을 버린다. 저장 불가는 남긴다(다시 보내도 안 되는 것은 답을 바꿔도 그대로다). */
  cancel: () => void;
  /** 지금의 변경 번호 — `cancel` 과 채널 꺼짐마다 오른다. 렌더 밖(보내기 직전)에서 읽는다. */
  changeMark: () => number;
  /** 자동 재시도가 예약돼 있는가 — 렌더 밖(콜백)에서 읽는다. */
  isScheduled: () => boolean;
  /**
   * `onRetry(attempt)` 로 보낸 재시도가 결과를 알리지 않고 끝났다 — 그 뒤 아무 보고도 없었으면 `cancel` 처럼 비운다.
   * 다른 보고가 먼저 왔으면(그 재시도가 더는 채널의 마지막 일이 아니면) 아무것도 하지 않는다.
   */
  settleAttempt: (attempt: number) => void;
}

interface Options {
  enabled: boolean;
  /** `attempt` 는 이 채널이 보낸 재시도의 번호 — 결과를 알리지 않고 끝나면 `settleAttempt` 에 돌려준다. */
  onRetry: (attempt: number) => void;
  /** 처음으로 멈추거나(10분) 저장 불가가 됐을 때 한 번 — Sentry 보고 자리. `failures` 는 그때까지 이어진 실패 수. */
  onGiveUp?: (reason: 'stopped' | 'unsavable', failures: number) => void;
  /** 흔들기 난수 — 테스트가 고정한다. */
  random?: () => number;
}

interface ChannelState {
  failures: number;
  networkDown: boolean;
  stopped: boolean;
  unsavable: boolean;
  nextAttemptAt: number | null;
}

const IDLE: ChannelState = {
  failures: 0,
  networkDown: false,
  stopped: false,
  unsavable: false,
  nextAttemptAt: null,
};

export function useSaveRetry({
  enabled,
  onRetry,
  onGiveUp,
  random = Math.random,
}: Options): SaveRetryChannel {
  const [state, setState] = useState<ChannelState>(IDLE);
  const stateRef = useRef(state);
  const firstFailedAtRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onRetryRef = useRef(onRetry);
  const randomRef = useRef(random);
  const onGiveUpRef = useRef(onGiveUp);
  // 지금 이 채널이 살아 있는가 — 꺼진 뒤·언마운트 뒤의 늦은 보고를 거른다.
  const activeRef = useRef(enabled);
  // 보낸 시도의 결과를 기다리는 중 — 연결 복구·화면 복귀가 잇달아 와도 한 번만 보낸다. 어느 보고든 오면 내린다.
  const inFlightRef = useRef(false);
  // 마지막으로 보낸 재시도의 번호 — settleAttempt 가 「그 재시도가 아직 채널의 마지막 일인가」를 가른다.
  const attemptRef = useRef(0);
  // 변경 번호 — 「보낸 뒤 응답자가 답·쪽을 바꿨는가」를 가른다(cancel · 채널 꺼짐마다 오른다).
  const changeRef = useRef(0);
  useEffect(() => {
    onRetryRef.current = onRetry;
    randomRef.current = random;
    onGiveUpRef.current = onGiveUp;
  });

  const commit = useCallback((next: ChannelState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const fire = useCallback(() => {
    timerRef.current = null;
    if (!activeRef.current) return;
    inFlightRef.current = true;
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    if (stateRef.current.nextAttemptAt !== null) commit({ ...stateRef.current, nextAttemptAt: null });
    onRetryRef.current(attempt);
  }, [commit]);

  const reset = useCallback(() => {
    clearTimer();
    inFlightRef.current = false;
    firstFailedAtRef.current = null;
    if (stateRef.current !== IDLE) commit(IDLE);
  }, [clearTimer, commit]);

  const reportSuccess = useCallback(() => {
    if (!activeRef.current) return;
    reset();
  }, [reset]);

  const reportRetryable = useCallback((opts?: { network?: boolean; since?: number }) => {
    if (!activeRef.current || stateRef.current.unsavable) return;
    // 보낸 뒤 답·쪽이 바뀌었다 — 그 요청은 더는 응답자가 확인한 내용이 아니다. cancel 이 이미 채널을 비웠으니 그대로 둔다.
    if (opts?.since !== undefined && opts.since !== changeRef.current) return;
    const networkDown = opts?.network === true;
    clearTimer();
    inFlightRef.current = false;
    const now = Date.now();
    const firstFailedAt = firstFailedAtRef.current ?? now;
    firstFailedAtRef.current = firstFailedAt;
    const failures = stateRef.current.failures + 1;
    const untilDeadline = firstFailedAt + RETRY_WINDOW_MS - now;
    if (untilDeadline <= 0) {
      const wasStopped = stateRef.current.stopped;
      commit({ failures, networkDown, stopped: true, unsavable: false, nextAttemptAt: null });
      if (!wasStopped) onGiveUpRef.current?.('stopped', failures);
      return;
    }
    // 마지막 예약도 마감을 넘지 않는다 — 9분 50초의 실패가 60초 뒤(10분 50초)에 나가지 않게.
    const delay = Math.min(nextRetryDelayMs(failures, randomRef.current), untilDeadline);
    timerRef.current = setTimeout(fire, delay);
    commit({ failures, networkDown, stopped: false, unsavable: false, nextAttemptAt: now + delay });
  }, [clearTimer, commit, fire]);

  const reportUnsavable = useCallback(() => {
    if (!activeRef.current) return;
    clearTimer();
    inFlightRef.current = false;
    const wasUnsavable = stateRef.current.unsavable;
    commit({ ...stateRef.current, unsavable: true, nextAttemptAt: null });
    if (!wasUnsavable) onGiveUpRef.current?.('unsavable', stateRef.current.failures);
  }, [clearTimer, commit]);

  // 실패가 남아 있으면 연결 복구·화면 복귀 때 당겨서 한 번 보낸다(멈춘 뒤에도).
  useEffect(() => {
    if (!enabled) return;
    const pull = () => {
      const current = stateRef.current;
      if (current.failures === 0 || current.unsavable || inFlightRef.current) return;
      clearTimer();
      fire();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') pull();
    };
    window.addEventListener('online', pull);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('online', pull);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, clearTimer, fire]);

  // 꺼지면 비운다 — 완료·차단 화면 뒤의 유령 재시도를 막는다.
  useEffect(() => {
    activeRef.current = enabled;
    if (!enabled) {
      changeRef.current += 1;
      reset();
    }
  }, [enabled, reset]);

  useEffect(
    () => () => {
      activeRef.current = false;
      clearTimer();
    },
    [clearTimer],
  );

  const cancel = useCallback(() => {
    changeRef.current += 1;
    if (stateRef.current.unsavable) return;
    reset();
  }, [reset]);
  const changeMark = useCallback(() => changeRef.current, []);
  const isScheduled = useCallback(() => timerRef.current !== null, []);
  const settleAttempt = useCallback(
    (attempt: number) => {
      // 보고가 오면 inFlight 가 내려가고, 보고 없이 새 재시도는 나가지 않는다(예약은 보고만 만든다) — 둘 다 그대로면
      // 이 재시도가 채널의 마지막 일이다.
      if (!activeRef.current || !inFlightRef.current || attemptRef.current !== attempt) return;
      cancel();
    },
    [cancel],
  );

  return {
    ...state,
    reportSuccess,
    reportRetryable,
    reportUnsavable,
    cancel,
    changeMark,
    isScheduled,
    settleAttempt,
  };
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/**
 * 브라우저가 알려 주는 연결 상태. `navigator.onLine` 이 false 면 확실히 끊긴 것이지만, true 라고 실제 인터넷이
 * 된다는 보장은 없다(공유기에만 붙은 경우) — 그래서 위쪽 띠는 이 값만이 아니라 「저장 연달아 실패」로도 뜬다.
 * 서버 렌더에서는 연결됨으로 본다.
 */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

function subscribeSecondClock(onChange: () => void): () => void {
  const id = setInterval(onChange, 1000);
  return () => clearInterval(id);
}
function subscribeNothing(): () => void {
  return () => {};
}
const currentSecond = () => Math.floor(Date.now() / 1000);

/**
 * 제출 자리 상자의 상태 — 완료 제출 채널 + 보내는 중 여부 + 문의 이메일에서 만든다.
 * 남은 초는 여기서 세지 않는다 — 이 훅은 응답 화면 뿌리가 부르므로 1초 시계를 여기서 구독하면 재시도를 기다리는 동안
 * 응답 화면 전체가 매초 다시 그려진다. 다음 시도 시각만 싣고, 카운트다운 줄이 `useRetryCountdownSeconds` 로 센다.
 */
export function useSubmitRetryBoxState(
  channel: Pick<SaveRetryChannel, 'failures' | 'stopped' | 'unsavable' | 'nextAttemptAt'>,
  sending: boolean,
  contactEmail: string | null,
): SubmitRetryState {
  if (channel.unsavable) return { kind: 'unsavable', contactEmail };
  if (channel.stopped) return { kind: 'stopped', sending };
  if (channel.failures === 0) return { kind: 'hidden' };
  return {
    kind: 'retrying',
    nextAttemptAt: sending ? null : channel.nextAttemptAt,
    sending,
  };
}

/**
 * 다음 시도까지 남은 초 — 예약이 있을 때만 1초 시계를 구독한다(초 단위 값이라 한 초 안에서는 다시 그리지 않는다).
 * 예약이 없거나 시각이 지났으면 null(「다시 보내는 중」을 보인다). 제출 자리 상자의 카운트다운 줄만 부른다.
 */
export function useRetryCountdownSeconds(nextAttemptAt: number | null): number | null {
  const nowSecond = useSyncExternalStore(
    nextAttemptAt !== null ? subscribeSecondClock : subscribeNothing,
    currentSecond,
    () => 0,
  );
  if (nextAttemptAt === null) return null;
  const secondsLeft = Math.ceil(nextAttemptAt / 1000 - nowSecond);
  return secondsLeft > 0 ? secondsLeft : null;
}
