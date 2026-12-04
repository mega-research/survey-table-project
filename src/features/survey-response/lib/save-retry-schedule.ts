/**
 * 응답 저장이 실패했을 때의 다시 보내기 규칙 (응답 유실 방지 1단계 — `.scratch/response-loss-guard/grilling.md` Q4·Q8).
 *
 * - 간격: 2·5·10·30·60초, 그 뒤로는 60초마다. 응답자마다 ±30% 흔들어 장애가 풀리는 순간 모두가 한꺼번에
 *   몰려 서버를 다시 넘어뜨리지 않게 한다.
 * - 처음 실패부터 10분이 지나면 자동 재시도를 멈춘다(레이트리밋을 다시 켜는 날의 몰림도 막는 상한).
 *   멈춘 뒤의 한 번씩 보내기(연결 복구·화면 복귀·버튼)는 부르는 쪽이 정한다.
 *
 * 순수 함수라 흔들기의 난수를 인자로 받는다 — 테스트가 결정적으로 고정한다.
 */

const DELAYS_MS = [2_000, 5_000, 10_000, 30_000, 60_000] as const;
const JITTER_RATIO = 0.3;

/** 자동 재시도를 이어 가는 시간 — 처음 실패 시각부터 잰다. */
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

/** 화면 위쪽 띠를 띄우는 연속 실패 횟수(오프라인 신호가 오면 그 전에도 띄운다). */
export const BAND_FAILURE_THRESHOLD = 3;

/**
 * `attempt` 번째 재시도를 보내기 전에 기다릴 시간(ms). 1 부터 센다.
 * `random` 은 [0, 1) — 0.5 면 흔들기 없음, 0 이면 -30%, 1 에 가까우면 +30%.
 */
export function nextRetryDelayMs(attempt: number, random: () => number = Math.random): number {
  const index = Math.min(Math.max(attempt, 1), DELAYS_MS.length) - 1;
  const base = DELAYS_MS[index] ?? DELAYS_MS[DELAYS_MS.length - 1]!;
  const jitter = (random() * 2 - 1) * JITTER_RATIO;
  return Math.round(base * (1 + jitter));
}

/** 처음 실패부터 10분이 지났는가 — 지났으면 자동 재시도를 멈춘다. */
export function isRetryWindowOver(firstFailedAt: number, now: number): boolean {
  return now - firstFailedAt >= RETRY_WINDOW_MS;
}

/**
 * 저장 실패의 갈래.
 * - `retry`: 다시 보내면 될 수 있는 실패 — 네트워크 끊김(ORPCError 가 아닌 오류), 5xx, 408, 429.
 * - `unsavable`: 다시 보내도 안 되는 실패 — 응답 행이 없거나(NOT_FOUND) 삭제됐다(CONFLICT).
 *   서버가 응답 초기화와 「원래 없음」을 가르지 못하므로 자동으로 되살리지 않는다(Q9).
 * - `other`: 이 장치 밖 — 지금 화면 그대로 둔다.
 *
 * 서버가 일부러 막은 경우(설문 중단·테스트 링크 무효·테스트 버전 재발행 등)는 부르는 쪽이 기존 헬퍼로 먼저
 * 거른 뒤에만 이 함수를 부른다 — 그 경우의 코드(예: CONFLICT 의 테스트 링크 무효)가 여기서 저장 불가로 잡히지 않게.
 * 헬퍼가 대상자 테스트만 가르므로, **테스트 세션**(익명 테스트 링크·대상자 테스트)의 CONFLICT 는 여기서도 `other` 다 —
 * 테스트 모드를 끄면 익명 테스트 응답의 저장이 「테스트 링크가 더 이상 유효하지 않습니다」 CONFLICT 로 거부된다.
 */
export type SaveFailureKind = 'retry' | 'unsavable' | 'other';

/**
 * 연결 실패인가 — 서버가 답한 오류(RPC 오류 모양: code·status)가 아니면 요청이 서버에 닿지 못했거나 답을 못 받은 것이다
 * (네트워크 오류·시간 제한). 이때는 첫 실패부터 「연결이 끊겼습니다」 띠를 띄우고, 설문 중단 여부를 서버에 다시 묻지 않는다
 * (물어도 닿지 않는다 — 그 대기가 실패 집계를 늦췄다).
 */
export function isConnectionFailure(err: unknown): boolean {
  return asRpcError(err) === null;
}

export function classifySaveFailure(
  err: unknown,
  { testSession = false }: { testSession?: boolean } = {},
): SaveFailureKind {
  const rpc = asRpcError(err);
  if (!rpc) return 'retry';
  if (rpc.code === 'CONFLICT' && testSession) return 'other';
  if (rpc.code === 'NOT_FOUND' || rpc.code === 'CONFLICT') return 'unsavable';
  if (rpc.status >= 500 || rpc.status === 408 || rpc.status === 429) return 'retry';
  return 'other';
}

/**
 * ORPCError 모양인가 — `instanceof` 가 아니라 모양으로 본다. Next 는 번들이 갈려 ORPCError 생성자가 둘일 수 있다
 * (oRPC 타입 주석의 경고).
 */
function asRpcError(err: unknown): { code: string; status: number } | null {
  if (typeof err !== 'object' || err === null) return null;
  const { code, status } = err as { code?: unknown; status?: unknown };
  return typeof code === 'string' && typeof status === 'number' ? { code, status } : null;
}

/**
 * 서버가 처리하기 전에 거절한 실패인가 — 레이트리밋(429)은 미들웨어가 핸들러 앞에서 막는다. 이런 실패 뒤의 「이미 완료」는
 * 내 제출이 들어간 것이 아니다(다른 화면이 먼저 냈다).
 */
export function isRejectedBeforeHandling(err: unknown): boolean {
  return asRpcError(err)?.status === 429;
}
