import type { ErrorEvent } from '@sentry/nextjs';
import { describe, expect, it } from 'vitest';

import { scrubAccessTokensInEvent, scrubAccessTokensInUrl } from './sentry-url-scrub';

describe('scrubAccessTokensInUrl', () => {
  it.each([
    [
      'https://survey.example.com/survey/abc?invite=tok123&euid=9',
      'https://survey.example.com/survey/abc?invite=[Filtered]&euid=9',
    ],
    ['/survey/abc?lang=ko&test=t0k#q', '/survey/abc?lang=ko&test=[Filtered]#q'],
    ['https://survey.example.com/i/Ab3dE?utm=x', 'https://survey.example.com/i/[Filtered]?utm=x'],
    ['/i/Ab3dE', '/i/[Filtered]'],
    ['https://survey.example.com/api/i/keep', 'https://survey.example.com/api/i/keep'],
    ['/survey/abc?contest=1&invited=2', '/survey/abc?contest=1&invited=2'],
    // 콘솔 목록의 검색값 — 명단 개인정보가 그대로 실린다(ADR-0047).
    [
      '/client/tok/responses?col=pii.%EC%97%B0%EB%9D%BD%EC%B2%98&q=010-1234-5678&op=&status=completed',
      '/client/tok/responses?col=pii.%EC%97%B0%EB%9D%BD%EC%B2%98&q=[Filtered]&op=&status=completed',
    ],
    [
      '/client/tok/responses/export?hcol=pii.x&hm=exact&hv=010-1234-5678',
      '/client/tok/responses/export?hcol=pii.x&hm=exact&hv=[Filtered]',
    ],
    ['/surveys/s/operations/mail/campaigns/c?rq=a%40b.com', '/surveys/s/operations/mail/campaigns/c?rq=[Filtered]'],
    ['/surveys?sq=1&faq=2', '/surveys?sq=1&faq=2'],
  ])('%s → %s', (input, expected) => {
    expect(scrubAccessTokensInUrl(input)).toBe(expected);
  });
});

describe('scrubAccessTokensInEvent', () => {
  it('주소·쿼리·Referer·이동 기록·url 태그를 모두 지운다', () => {
    const event = {
      request: {
        url: 'https://s.example.com/survey/a?invite=SECRET',
        query_string: 'invite=SECRET',
        headers: { Referer: 'https://s.example.com/i/CODE', 'User-Agent': 'x' },
      },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/i/CODE', to: '/survey/a?invite=SECRET' } },
        { category: 'fetch', data: { url: '/api/rpc/x', method: 'POST' } },
      ],
      tags: { url: '/survey/a?test=SECRET' },
    } as unknown as ErrorEvent;

    const out = JSON.stringify(scrubAccessTokensInEvent(event));
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('CODE');
    expect(out).toContain('User-Agent');
    expect(out).toContain('/api/rpc/x');
  });

  it('주소가 없는 이벤트는 그대로 둔다', () => {
    const event = { message: 'm' } as ErrorEvent;
    expect(scrubAccessTokensInEvent(event)).toEqual({ message: 'm' });
  });
});
