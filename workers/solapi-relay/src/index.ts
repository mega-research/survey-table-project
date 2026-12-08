/**
 * 솔라피 고정 IP 중계 — Cloud Run(서울) + Cloud NAT(예약 고정 IP) 위에서 돈다.
 *
 * 솔라피는 발송 권한이 있는 API 키에 고정 공인 IP 를 강제하고, Vercel 함수는 나가는 IP 가 고정이 아니다.
 * 그래서 앱(`src/server/sms/services/gateway-solapi.ts`)이 **서명까지 끝낸** 솔라피 요청을 여기로 보내고,
 * 여기는 그것을 `api.solapi.com` 으로 넘기기만 한다. 나가는 길은 Cloud NAT 의 고정 IP 하나다.
 *
 * 지키는 것
 * - 키를 모른다. 앱이 만든 Authorization 을 그대로 넘긴다(서명은 요청마다 새 salt 라 재사용되지 않는다).
 * - 목적지는 `api.solapi.com` 하나다 — 경로만 받아 그 위에 붙이고, 다른 호스트로 새지 않는지 다시 본다.
 * - 중계 토큰(`x-solapi-relay-token`)이 맞지 않으면 401 — 열린 프록시가 아니다.
 * - 본문(번호 · 문자 글자)을 로그에 남기지 않는다. 방법 · 경로 · 상태 · 걸린 시간만.
 * - 솔라피 응답을 14초까지 기다린다 — 앱의 15초보다 먼저 504 로 답해 「모름」 대신 「닿지 못함」을 준다.
 *
 * 실행: Node 24 가 타입을 지우고 바로 돌린다(`node src/index.ts`). 설정은 README.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export const SOLAPI_ORIGIN = 'https://api.solapi.com';
export const RELAY_TOKEN_HEADER = 'x-solapi-relay-token';
/**
 * 솔라피가 준 응답에 다는 출처 표식. 앱은 표식 없는 오류(중계 자신 · 잘못된 주소의 404 등)를 솔라피의 판정으로
 * 읽지 않는다 — 중계 주소가 틀려 404 가 났는데 「그룹이 사라졌다」로 읽으면 묶음을 접수 실패로 닫아 버린다.
 */
export const RELAY_UPSTREAM_HEADER = 'x-solapi-relay-upstream';
/** 메시지 넣기 한 번(최대 1,000건)이 넉넉히 드는 크기. Cloud Run 요청 상한은 32MiB. */
export const MAX_BODY_BYTES = 10 * 1024 * 1024;
export const UPSTREAM_TIMEOUT_MS = 14_000;
/** 고정 IP 확인용 — 나가는 IP 를 알려 주는 곳(토큰 필요). 세팅 뒤 솔라피에 등록할 IP 를 여기서 읽는다. */
export const EGRESS_IP_PATH = '/__relay/egress-ip';
const EGRESS_IP_SERVICE = 'https://api.ipify.org?format=json';
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT']);
/** 솔라피로 넘기는 요청 헤더 — 이것 말고는 버린다(중계 토큰 · 쿠키 · 전달 헤더가 새지 않게). */
const FORWARDED_HEADERS = ['authorization', 'content-type'] as const;

export interface RelayEnv {
  RELAY_TOKEN: string;
}

export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

export interface RelayLog {
  method: string;
  path: string;
  status: number;
  ms: number;
  error?: string;
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** 길이가 달라도 시간 차가 나지 않게 해시끼리 비교한다. */
export function relayTokenMatches(received: string | null, expected: string): boolean {
  if (!received || expected === '') return false;
  return timingSafeEqual(digest(received), digest(expected));
}

/** 받은 경로를 솔라피 주소로 — 호스트가 바뀌는 입력(`//evil.test` · 절대 주소)은 거부한다. */
export function upstreamUrl(pathAndQuery: string): URL | null {
  if (!pathAndQuery.startsWith('/') || pathAndQuery.startsWith('//')) return null;
  let url: URL;
  try {
    url = new URL(pathAndQuery, SOLAPI_ORIGIN);
  } catch {
    return null;
  }
  return url.origin === SOLAPI_ORIGIN ? url : null;
}

function errorName(cause: unknown): string {
  return cause instanceof Error ? cause.name : 'Error';
}

/**
 * 요청 하나를 처리한다 — Web 표준 Request/Response 라 소켓 없이 시험한다.
 * `log` 에는 본문 없이 한 줄만 넘긴다.
 */
export async function handleRelayRequest(
  request: Request,
  env: RelayEnv,
  fetcher: Fetcher = fetch,
  log: (entry: RelayLog) => void = () => {},
): Promise<Response> {
  const startedAt = Date.now();
  const incoming = new URL(request.url);
  const path = incoming.pathname;
  const done = (response: Response, error?: string): Response => {
    log({ method: request.method, path, status: response.status, ms: Date.now() - startedAt, ...(error ? { error } : {}) });
    return response;
  };

  if (path === '/healthz' && request.method === 'GET') return json(200, { ok: true });

  if (!relayTokenMatches(request.headers.get(RELAY_TOKEN_HEADER), env.RELAY_TOKEN)) {
    return done(json(401, { errorCode: 'RelayUnauthorized', errorMessage: 'relay token mismatch' }));
  }

  if (path === EGRESS_IP_PATH && request.method === 'GET') {
    try {
      const response = await fetcher(EGRESS_IP_SERVICE, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      const body = (await response.json()) as { ip?: unknown };
      return done(json(200, { ip: typeof body.ip === 'string' ? body.ip : null }));
    } catch (cause) {
      return done(json(502, { errorCode: 'RelayEgressCheckFailed' }), errorName(cause));
    }
  }

  if (!ALLOWED_METHODS.has(request.method)) {
    return done(json(405, { errorCode: 'RelayMethodNotAllowed' }));
  }
  const target = upstreamUrl(`${incoming.pathname}${incoming.search}`);
  if (!target) return done(json(400, { errorCode: 'RelayBadPath' }));

  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const body = request.method === 'GET' ? null : await request.arrayBuffer();

  let upstream: Response;
  try {
    upstream = await fetcher(target.toString(), {
      method: request.method,
      headers,
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      redirect: 'manual',
    });
  } catch (cause) {
    const name = errorName(cause);
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    return done(
      json(timedOut ? 504 : 502, { errorCode: timedOut ? 'RelayUpstreamTimeout' : 'RelayUpstreamError' }),
      name,
    );
  }

  // 헤더를 받은 뒤 본문이 늦거나 끊겨도 같은 분류(504 · 502)로 답한다 — 중계 내부 오류(500)로 보이지 않게.
  let upstreamBody: ArrayBuffer;
  try {
    upstreamBody = await upstream.arrayBuffer();
  } catch (cause) {
    const name = errorName(cause);
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    return done(
      json(timedOut ? 504 : 502, { errorCode: timedOut ? 'RelayUpstreamTimeout' : 'RelayUpstreamError' }),
      name,
    );
  }
  const responseHeaders = new Headers({ [RELAY_UPSTREAM_HEADER]: '1' });
  const contentType = upstream.headers.get('content-type');
  if (contentType) responseHeaders.set('content-type', contentType);
  return done(new Response(upstreamBody, { status: upstream.status, headers: responseHeaders }));
}

/**
 * 본문을 읽기 **전에** 거를 요청 — 토큰이 맞지 않으면 401. 토큰 없는 요청이 본문(최대 10MiB)을 메모리에 쌓아
 * 같은 인스턴스의 정상 발송을 끊지 못하게 한다. 토큰 없이 통과하는 것은 `GET /healthz` 하나다.
 */
export function rejectBeforeBody(
  method: string,
  path: string,
  token: string | null,
  env: RelayEnv,
): Response | null {
  if (method === 'GET' && path === '/healthz') return null;
  if (relayTokenMatches(token, env.RELAY_TOKEN)) return null;
  return json(401, { errorCode: 'RelayUnauthorized', errorMessage: 'relay token mismatch' });
}

// ─────────────────────────────────────────────────────────────────────────────
// node:http 어댑터 — Cloud Run 에서만 띄운다
// ─────────────────────────────────────────────────────────────────────────────

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BODY_BYTES) throw new BodyTooLargeError();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

export function startRelayServer(env: RelayEnv, port: number): void {
  const server = createServer(async (req, res) => {
    try {
      const method = req.method ?? 'GET';
      const rawToken = req.headers[RELAY_TOKEN_HEADER];
      const early = rejectBeforeBody(
        method,
        new URL(req.url ?? '/', 'http://relay.internal').pathname,
        typeof rawToken === 'string' ? rawToken : null,
        env,
      );
      if (early) {
        res.setHeader('connection', 'close');
        await writeResponse(res, early);
        req.destroy();
        return;
      }
      const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(key, value);
      }
      const request = new Request(`http://relay.internal${req.url ?? '/'}`, {
        method,
        headers,
        body: body && body.length > 0 ? new Uint8Array(body) : null,
      });
      const response = await handleRelayRequest(request, env, fetch, (entry) => {
        // Cloud Run 로그 — 한 줄 JSON, 본문 없음
        console.log(JSON.stringify({ severity: entry.status >= 500 ? 'ERROR' : 'INFO', ...entry }));
      });
      await writeResponse(res, response);
    } catch (cause) {
      const tooLarge = cause instanceof BodyTooLargeError;
      if (!tooLarge) console.log(JSON.stringify({ severity: 'ERROR', error: errorName(cause) }));
      if (!res.headersSent) {
        await writeResponse(
          res,
          json(tooLarge ? 413 : 500, { errorCode: tooLarge ? 'RelayBodyTooLarge' : 'RelayInternalError' }),
        );
      } else {
        res.end();
      }
    }
  });
  server.listen(port, () => {
    console.log(JSON.stringify({ severity: 'INFO', message: `solapi relay listening on ${port}` }));
  });
}

// Cloud Run 은 K_SERVICE 를 심는다. 로컬에서 띄울 때는 RELAY_LISTEN=1.
if (process.env['K_SERVICE'] || process.env['RELAY_LISTEN'] === '1') {
  const token = process.env['RELAY_TOKEN'] ?? '';
  if (token.length < 32) {
    console.log(JSON.stringify({ severity: 'ERROR', message: 'RELAY_TOKEN 이 없거나 32자 미만이다' }));
    process.exit(1);
  }
  startRelayServer({ RELAY_TOKEN: token }, Number(process.env['PORT'] ?? 8080));
}
