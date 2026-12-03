/**
 * 응답 저장 요청의 시간 제한 — 응답 유실 방지(연결 끊김 띠·다시 보내기).
 *
 * 휴대폰 브라우저(안드로이드 크롬 실측, 2026-12-03)는 연결이 끊겨도 요청을 바로 실패시키지 않고 오래 붙잡는다. 그동안은
 * 실패가 집계되지 않아 다시 보내기도 「연결이 끊겼습니다」 띠도 돌지 않는다(화면을 껐다 켜야 한꺼번에 실패한다).
 * 정해진 시간 안에 답이 없으면 요청을 끊고(`signal`) 연결 실패로 끝낸다.
 *
 * 끊은 요청이 서버에서는 처리됐을 수 있다 — 그래서 **다시 보내도 결과가 같은 요청**(중간 저장: 순번 가드 · 응답 시작:
 * (설문, 세션) 멱등 · 재개 조회: 읽기)에만 쓴다. 완료 제출에는 쓰지 않는다.
 *
 * 실패는 RPC 오류 모양이 아닌 `TimeoutError` 라 저장 실패 분류(`classifySaveFailure`)에서 연결 실패(retry)로 간다.
 * 모킹한 RPC 가 signal 을 무시해도 끝나도록 경주(race)로 끊는다.
 */
export const SAVE_REQUEST_TIMEOUT_MS = 10_000;

export class RequestTimeoutError extends Error {
  constructor() {
    super('request timed out');
    this.name = 'TimeoutError';
  }
}

export function withRequestTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number = SAVE_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new RequestTimeoutError());
    }, ms);
  });
  return Promise.race([run(controller.signal), timeout]).finally(() => clearTimeout(timer));
}
