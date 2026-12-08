import type { Breadcrumb, Event } from '@sentry/nextjs';

/**
 * 클라이언트 Sentry 이벤트의 주소에서 **응답 접근 자격값**을 지운다 — 초대 토큰(`?invite=`)·테스트 토큰(`?test=`)·
 * 짧은 초대 링크 코드(`/i/<code>`). 콘솔 목록의 검색값(`q`·`hv`·`rq`)도 같은 이유로 지운다(명단 개인정보). 초대 링크를 가진 사람은 다른 기기에서도 그 응답을 이어 쓸 수 있어(진행 중 응답을
 * 초대 토큰으로 찾는다), 설문 DB 밖(Sentry)에 남기지 않는다.
 *
 * 브라우저 SDK 는 이벤트에 페이지 주소(`request.url`)·Referer·이동 기록(breadcrumbs)을 붙인다. `sendDefaultPii: false` 는
 * IP·쿠키만 막고 주소는 그대로 보낸다. 서버 이벤트도 응답 RPC 의 Referer·주소에 같은 값이 실려, 브라우저
 * (`instrumentation-client`)와 서버(`logger/sentry-before-send`·`sentry.server.config` 의 트랜잭션)가 함께 부른다.
 */

// 검색값(`q`·`hv`·수신자 목록 `rq`)도 지운다 — 운영 콘솔 목록의 전체 검색·헤더 깔때기에는 전화번호·이름 같은
// 명단 값이 그대로 실리고, 클라이언트 링크 응답 내역(ADR-0047)이 그 주소를 외부 브라우저에도 연다.
const SECRET_QUERY = /([?&](?:invite|test|q|hv|rq)=)[^&#]*/gi;
// 경로 맨 앞(주소면 호스트 바로 뒤)의 /i/<code> 만 — 다른 경로 속 /i/ 는 건드리지 않는다.
const SHORT_LINK_PATH = /^((?:[a-z][a-z0-9+.-]*:\/\/[^/?#]*)?)\/i\/[^/?#]+/i;
const FILTERED = '[Filtered]';

export function scrubAccessTokensInUrl(url: string): string {
  return url.replace(SHORT_LINK_PATH, `$1/i/${FILTERED}`).replace(SECRET_QUERY, `$1${FILTERED}`);
}

function scrubValue(value: unknown): unknown {
  return typeof value === 'string' ? scrubAccessTokensInUrl(value) : value;
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  if (!crumb.data) return crumb;
  const data = { ...crumb.data };
  for (const key of ['url', 'from', 'to']) {
    if (key in data) data[key] = scrubValue(data[key]);
  }
  return { ...crumb, data };
}

/** 성능 span 의 글자 값 — 주소가 `http.url`·`url.full`·`http.query` 등에, 요청 줄이 description 에 실린다. */
function scrubSpanData(data: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!data) return data;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) out[key] = scrubValue(value);
  return out;
}

/** `beforeSend`·`beforeSendTransaction` 공용 — 이벤트를 고쳐 돌려준다. */
export function scrubAccessTokensInEvent<T extends Event>(event: T): T {
  if (event.request) {
    const request = { ...event.request };
    if (typeof request.url === 'string') request.url = scrubAccessTokensInUrl(request.url);
    if (typeof request.query_string === 'string') {
      request.query_string = scrubAccessTokensInUrl(`?${request.query_string}`).slice(1);
    } else if (request.query_string !== undefined) {
      // 객체·배열 모양은 고르지 않고 통째로 뺀다 — 주소(url)에 같은 값이 남아 있다.
      delete request.query_string;
    }
    if (request.headers) {
      const headers = { ...request.headers };
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'referer') headers[key] = scrubAccessTokensInUrl(headers[key] ?? '');
      }
      request.headers = headers;
    }
    event.request = request;
  }
  if (event.breadcrumbs) event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
  if (event.tags && typeof event.tags['url'] === 'string') {
    event.tags = { ...event.tags, url: scrubAccessTokensInUrl(event.tags['url']) };
  }
  // 트랜잭션의 span — 검색 뒤 RSC 요청의 전체 주소가 span 데이터에 담긴다(SDK 가 따로 싣는다).
  if (event.spans) {
    event.spans = event.spans.map((span) => ({
      ...span,
      ...(typeof span.description === 'string'
        ? { description: scrubAccessTokensInUrl(span.description) }
        : {}),
      ...(span.data ? { data: scrubSpanData(span.data) as typeof span.data } : {}),
    }));
  }
  const trace = event.contexts?.trace;
  if (trace?.data) {
    event.contexts = { ...event.contexts, trace: { ...trace, data: scrubSpanData(trace.data) as typeof trace.data } };
  }
  return event;
}
