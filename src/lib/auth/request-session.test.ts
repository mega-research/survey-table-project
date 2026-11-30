/**
 * 요청 단위 세션 판독 (staging 성능 11/30).
 *
 * 테스트 환경의 React `cache` 는 기록하지 않는 통과형이라, 요청 하나를 흉내 내는 기록형으로 바꿔 배선만 본다 —
 * 같은 요청에서 여러 번 물어도 세션 조회는 한 번이고, 매핑은 `readSessionUser` 그대로라는 것.
 */
import { describe, expect, it, vi } from 'vitest';

const { readSessionUser } = vi.hoisted(() => ({ readSessionUser: vi.fn() }));

vi.mock('./session', () => ({ readSessionUser }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ cookie: 'session=abc' }) }));
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  // 인자 없는 함수 하나를 요청 하나 동안 기억하는 대역 — RSC 의 요청 단위 캐시와 같은 뜻이다.
  const cache = <T,>(fn: () => T) => {
    let memo: { value: T } | null = null;
    return () => (memo ??= { value: fn() }).value;
  };
  return { ...actual, cache };
});

import { readRequestSessionUser } from './request-session';

const USER = {
  id: 'u-1',
  email: 'a@b.c',
  name: '테스트',
  status: 'active' as const,
  isSuperadmin: false,
  userType: 'internal' as const,
  image: null,
};

// 기록형 cache 대역은 이 파일 전체가 요청 하나다 — 판독 결과는 처음 한 번만 정해진다.
readSessionUser.mockResolvedValue(USER);

describe('readRequestSessionUser', () => {
  it('같은 요청에서 여러 번 물어도 세션은 한 번 읽고 같은 사용자 객체를 나눠 준다', async () => {
    const [a, b, c] = await Promise.all([
      readRequestSessionUser(),
      readRequestSessionUser(),
      readRequestSessionUser(),
    ]);
    expect(readSessionUser).toHaveBeenCalledTimes(1);
    // 권한 판정 캐시(loadPageSurveyCapabilities)가 이 객체를 키로 찾는다 — 같은 객체여야 레이아웃과 페이지가 만난다.
    expect(a).toBe(USER);
    expect(b).toBe(a);
    expect(c).toBe(a);
    // 요청의 헤더(쿠키)로 읽는다 — 매핑(안전 기본값)은 readSessionUser 한 곳이다.
    const headers = readSessionUser.mock.calls[0]?.[0] as Headers;
    expect(headers.get('cookie')).toBe('session=abc');
  });
});
