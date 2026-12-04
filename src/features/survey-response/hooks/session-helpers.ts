import type { RescueContextPayload } from '@/shared/types/rescue-context';
import type { TestAttemptIdentity } from '@/shared/types/test-attempt';

/**
 * survey-response-flow 의 세션/세그먼트 헬퍼.
 *
 * 회복 훅(use-session-recovery)·텔레메트리 훅(use-response-telemetry)·
 * 본 컴포넌트(handleResponse/handleSubmit) 가 공유하므로 별도 모듈로 분리했다.
 * 동작은 원본 module-level 함수와 1:1 동일.
 */

/**
 * localStorage 키 — 회복용 sessionId 보관.
 * 첫 답변 INSERT 성공 후 SET, completeResponse 성공 후 DELETE.
 */
export function sessionStorageKey(surveyId: string, inviteToken?: string | null): string {
  return inviteToken
    ? `survey-session:${surveyId}:invite:${inviteToken}`
    : `survey-session:${surveyId}`;
}

/**
 * 세션 키 읽기·쓰기·지우기 — 저장소가 막힌 브라우저(시크릿·용량·인앱 브라우저의 접근 거부)에서도 던지지 않는다.
 * 던지면 응답 시작 성공 처리 같은 RPC 뒤의 코드가 실패로 흘러 연결 실패로 오인되고 같은 요청을 다시 보낸다(Codex 리뷰 12/03).
 */
export function readSessionKey(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSessionKey(key: string, sessionId: string): void {
  try {
    window.localStorage.setItem(key, sessionId);
  } catch {
    // 기억하지 못하면 다시 들어왔을 때 이어 가지 못할 뿐이다.
  }
}

export function removeSessionKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 무시
  }
}

/**
 * Page Visibility 세그먼트 신호를 /api/response/segment로 전송한다(fire-and-forget).
 * 탭 닫힘에도 살아남아야 하는 hide는 sendBeacon, 그 외는 keepalive fetch를 쓴다.
 */
export function sendVisibilitySegment(
  responseId: string,
  action: 'hide' | 'show',
  identity: TestAttemptIdentity | null = null,
  useBeacon = false,
): void {
  const payload = JSON.stringify({ responseId, action, ...(identity ?? {}) });
  if (useBeacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    navigator.sendBeacon(
      '/api/response/segment',
      new Blob([payload], { type: 'application/json' }),
    );
    return;
  }
  fetch('/api/response/segment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: true,
  }).catch(() => {});
}

/** sendBeacon 과 keepalive fetch 가 공유하는 전송 예산. 초과하면 둘 다 거부된다. */
const BEACON_MAX_BYTES = 64 * 1024;

/** 이탈 시점 draft 전송 시도 결과. */
export interface DraftBeaconAttempt {
  /** 브라우저가 전송을 인수했으면 true. sendBeacon 이 수락한 경우에만 true 다. */
  queued: boolean;
  /**
   * sendBeacon 을 쓰지 못해 fetch 로 보낸 경우의 도달 여부.
   * queued 가 true 면 null (sendBeacon 은 결과를 알려주지 않는다).
   */
  delivered: Promise<boolean> | null;
}

/**
 * 미저장 답변을 /api/response/draft 로 전송한다.
 *
 * 이탈 시점(visibilitychange:hidden / pagehide)에 호출되므로 탭 종료에도 살아남는
 * sendBeacon 을 우선 쓴다. sendBeacon 과 keepalive fetch 는 같은 전송 예산(약 64KiB)을
 * 공유하므로, 그 예산을 넘는 payload 는 sendBeacon 을 시도해도 어차피 거부된다 — 이
 * 경우 sendBeacon 을 건너뛰고 keepalive 없이 곧장 fetch 로 보낸다(페이지가 살아있는
 * 동안이라도 도달할 여지를 준다). 예산 이내인데도 sendBeacon 이 실패(큐 포화 등)하면
 * keepalive fetch 로 폴백한다.
 *
 * 호출부는 반환된 delivered promise 로 실제 도달 여부를 확인해 재시도 여부를 결정한다.
 *
 * seq 는 호출부(use-response-lifecycle)가 "다음" flush 와 공유하는 단조 증가 카운터다.
 * 서버는 응답 행마다 마지막으로 적용한 seq 를 기억해, 지연 도착한 이 beacon 이 그 사이 더
 * 새로운 쓰기를 덮어쓰지 않도록 순서를 보장하는 데 쓴다.
 */
export function sendDraftBeacon(
  responseId: string,
  answers: Record<string, unknown>,
  seq: number,
  identity: TestAttemptIdentity | null = null,
  rescueContext: RescueContextPayload | null = null,
): DraftBeaconAttempt {
  const base = { responseId, answers, seq, ...(identity ?? {}) };
  // 복구 재료 — 서버가 이 답을 저장하지 못하면 실패 보관함에 남길 때 쓴다(응답 유실 방지 2단계).
  // 이것 때문에 beacon 예산을 넘으면 빼고 보낸다 — 답이 탭 종료에도 살아남는 것이 먼저다.
  const withContext = rescueContext ? JSON.stringify({ ...base, rescueContext }) : null;
  const bare = JSON.stringify(base);
  const payload =
    withContext != null && new Blob([withContext]).size <= BEACON_MAX_BYTES ? withContext : bare;
  const byteSize = new Blob([payload]).size;

  if (byteSize > BEACON_MAX_BYTES) {
    const delivered = fetch('/api/response/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    })
      .then((res) => res.ok)
      .catch(() => false);
    return { queued: false, delivered };
  }

  if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
    const queued = navigator.sendBeacon(
      '/api/response/draft',
      new Blob([payload], { type: 'application/json' }),
    );
    if (queued) return { queued: true, delivered: null };
  }

  const delivered = fetch('/api/response/draft', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: true,
  })
    .then((res) => res.ok)
    .catch(() => false);
  return { queued: false, delivered };
}
