import { describe, expect, test, vi } from 'vitest';

import {
  EGRESS_IP_PATH,
  RELAY_TOKEN_HEADER,
  RELAY_UPSTREAM_HEADER,
  rejectBeforeBody,
  SOLAPI_ORIGIN,
  type Fetcher,
  type RelayLog,
  handleRelayRequest,
  relayTokenMatches,
  upstreamUrl,
} from '../src';

const TOKEN = 'relay-token-0123456789abcdef0123456789';
const env = { RELAY_TOKEN: TOKEN };
const AUTH = 'HMAC-SHA256 apiKey=K, date=2026-12-08T00:00:00.000Z, salt=s, signature=x';

function relayRequest(path: string, init: RequestInit & { token?: string | null } = {}): Request {
  const { token = TOKEN, headers, ...rest } = init;
  const merged = new Headers(headers);
  if (token !== null) merged.set(RELAY_TOKEN_HEADER, token);
  return new Request(`http://relay.internal${path}`, { ...rest, headers: merged });
}

function okFetcher(body: unknown = { ok: true }, status = 200) {
  return vi.fn<Fetcher>(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );
}

describe('중계 토큰', () => {
  test('토큰이 없거나 틀리면 401 이고 솔라피를 부르지 않는다', async () => {
    const fetcher = okFetcher();
    for (const token of [null, '', 'wrong-token']) {
      const response = await handleRelayRequest(relayRequest('/cash/v1/balance', { token }), env, fetcher);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({ errorCode: 'RelayUnauthorized' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('중계 쪽 토큰이 비어 있으면 무엇도 통과하지 않는다', () => {
    expect(relayTokenMatches('', '')).toBe(false);
    expect(relayTokenMatches('anything', '')).toBe(false);
    expect(relayTokenMatches(TOKEN, TOKEN)).toBe(true);
  });

  test('상태 확인(/healthz)만 토큰 없이 답한다', async () => {
    const response = await handleRelayRequest(relayRequest('/healthz', { token: null }), env, okFetcher());
    expect(response.status).toBe(200);
  });
});

describe('솔라피로 넘기기', () => {
  test('경로 · 쿼리 · 방법 · 본문을 api.solapi.com 으로 그대로, 헤더는 Authorization · Content-Type 만 넘긴다', async () => {
    const fetcher = okFetcher({ groupId: 'G1' });
    const body = JSON.stringify({ messages: [{ to: '01000000000', text: '안내' }] });
    const response = await handleRelayRequest(
      relayRequest('/messages/v4/groups/G1/messages?x=1', {
        method: 'PUT',
        body,
        headers: { authorization: AUTH, 'content-type': 'application/json', cookie: 'a=b', 'x-forwarded-for': '1.2.3.4' },
      }),
      env,
      fetcher,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ groupId: 'G1' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`${SOLAPI_ORIGIN}/messages/v4/groups/G1/messages?x=1`);
    expect(init.method).toBe('PUT');
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(body);
    const sent = new Headers(init.headers);
    expect([...sent.keys()].sort()).toEqual(['authorization', 'content-type']);
    expect(sent.get('authorization')).toBe(AUTH);
  });

  test('솔라피의 오류 상태 · 본문을 그대로 돌려준다 — 앱이 오류 이름으로 종류를 가른다', async () => {
    const fetcher = okFetcher({ errorCode: 'NotEnoughBalance', errorMessage: '잔액 부족' }, 402);
    const response = await handleRelayRequest(
      relayRequest('/messages/v4/groups/G1/send', { method: 'POST', headers: { authorization: AUTH } }),
      env,
      fetcher,
    );
    expect(response.status).toBe(402);
    await expect(response.json()).resolves.toMatchObject({ errorCode: 'NotEnoughBalance' });
  });

  test.each([
    ['//evil.test/x'],
    ['/%2F%2Fevil.test/x'],
  ])('다른 호스트로 새는 경로(%s)는 솔라피 밖으로 나가지 않는다', async (path) => {
    const fetcher = okFetcher();
    const response = await handleRelayRequest(relayRequest(path), env, fetcher);
    if (fetcher.mock.calls.length > 0) {
      expect(new URL(fetcher.mock.calls[0]![0]).origin).toBe(SOLAPI_ORIGIN);
    } else {
      expect(response.status).toBe(400);
    }
  });

  test('경로 해석은 늘 api.solapi.com 위에서만 — 절대 주소 · // 시작은 거부', () => {
    expect(upstreamUrl('https://evil.test/x')).toBeNull();
    expect(upstreamUrl('//evil.test/x')).toBeNull();
    expect(upstreamUrl('/cash/v1/balance')?.toString()).toBe(`${SOLAPI_ORIGIN}/cash/v1/balance`);
  });

  test('GET · POST · PUT 말고는 405', async () => {
    const fetcher = okFetcher();
    const response = await handleRelayRequest(relayRequest('/x', { method: 'DELETE' }), env, fetcher);
    expect(response.status).toBe(405);
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('솔라피가 답하지 않으면 504, 연결이 안 되면 502', async () => {
    const timeout = vi.fn<Fetcher>(async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    const refused = vi.fn<Fetcher>(async () => {
      throw new TypeError('fetch failed');
    });
    const a = await handleRelayRequest(relayRequest('/cash/v1/balance'), env, timeout);
    const b = await handleRelayRequest(relayRequest('/cash/v1/balance'), env, refused);
    expect(a.status).toBe(504);
    await expect(a.json()).resolves.toMatchObject({ errorCode: 'RelayUpstreamTimeout' });
    expect(b.status).toBe(502);
    await expect(b.json()).resolves.toMatchObject({ errorCode: 'RelayUpstreamError' });
  });
});

describe('로그', () => {
  test('방법 · 경로 · 상태 · 시간만 남기고 본문 · 쿼리 · 헤더는 남기지 않는다', async () => {
    const entries: RelayLog[] = [];
    await handleRelayRequest(
      relayRequest('/messages/v4/groups/G1/messages?to=01012345678', {
        method: 'PUT',
        body: JSON.stringify({ messages: [{ to: '01012345678', text: '비밀 본문' }] }),
        headers: { authorization: AUTH },
      }),
      env,
      okFetcher(),
      (entry) => entries.push(entry),
    );
    expect(entries).toHaveLength(1);
    expect(Object.keys(entries[0]!).sort()).toEqual(['method', 'ms', 'path', 'status']);
    const text = JSON.stringify(entries);
    expect(text).not.toContain('01012345678');
    expect(text).not.toContain('비밀 본문');
    expect(text).not.toContain('signature');
  });
});

describe('나가는 IP 확인', () => {
  test('토큰이 맞으면 나가는 IP 를 알려 준다 — 솔라피에 등록할 고정 IP 를 여기서 읽는다', async () => {
    const fetcher = okFetcher({ ip: '34.64.0.10' });
    const response = await handleRelayRequest(relayRequest(EGRESS_IP_PATH), env, fetcher);
    await expect(response.json()).resolves.toEqual({ ip: '34.64.0.10' });
  });

  test('토큰이 없으면 알려 주지 않는다', async () => {
    const response = await handleRelayRequest(relayRequest(EGRESS_IP_PATH, { token: null }), env, okFetcher());
    expect(response.status).toBe(401);
  });
});

describe('Codex 1회차 반영', () => {
  test('솔라피가 준 응답에는 출처 표식을 단다 — 앱이 중계 자신의 404 를 그룹 소멸로 읽지 않게', async () => {
    const response = await handleRelayRequest(relayRequest('/messages/v4/groups/G1'), env, okFetcher({}, 404));
    expect(response.status).toBe(404);
    expect(response.headers.get(RELAY_UPSTREAM_HEADER)).toBe('1');
    const own = await handleRelayRequest(relayRequest('/x', { token: null }), env, okFetcher());
    expect(own.headers.get(RELAY_UPSTREAM_HEADER)).toBeNull();
  });

  test('본문을 읽기 전에 토큰을 본다 — 토큰 없는 요청은 본문을 모으지 않고 401', () => {
    const noToken = rejectBeforeBody('PUT', '/messages/v4/groups/G1/messages', null, env);
    expect(noToken?.status).toBe(401);
    expect(rejectBeforeBody('PUT', '/messages/v4/groups/G1/messages', 'wrong', env)?.status).toBe(401);
    expect(rejectBeforeBody('PUT', '/messages/v4/groups/G1/messages', TOKEN, env)).toBeNull();
    // 토큰 없이 통과하는 것은 GET /healthz 하나 — 다른 방법의 /healthz 는 본문을 모으기 전에 막는다
    expect(rejectBeforeBody('GET', '/healthz', null, env)).toBeNull();
    expect(rejectBeforeBody('POST', '/healthz', null, env)?.status).toBe(401);
  });

  test('솔라피가 헤더를 준 뒤 본문을 늦게 주다 끊겨도 504 로 답한다', async () => {
    const stalled = vi.fn<Fetcher>(async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.error(new DOMException('timed out', 'TimeoutError'));
        },
      });
      return new Response(body, { status: 200 });
    });
    const response = await handleRelayRequest(relayRequest('/cash/v1/balance'), env, stalled);
    expect(response.status).toBe(504);
    await expect(response.json()).resolves.toMatchObject({ errorCode: 'RelayUpstreamTimeout' });
  });
});
