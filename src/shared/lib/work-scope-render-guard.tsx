'use client';

import { useEffect, useRef } from 'react';

import { useRouter } from 'next/navigation';

import { readWorkScopeCookie } from './work-scope-cookie';

/**
 * 범위 쿠키로 서버에서 그린 화면의 신선도 확인 — 그릴 때의 쿠키 값과 지금 값이 다르면 서버 화면을 다시 받는다.
 *
 * 팀 전환은 서버 화면을 새로 그리지 않는다 — 범위가 든 쿼리 키가 목록을 스스로 다시 읽는다(staging 11/30). 그래서
 * 범위 쿠키를 서버가 읽어 내용을 그린 화면이 **뒤로 가기 캐시에서 되살아나면** 전환 전 범위의 내용이 그대로 보인다
 * (Codex 리뷰 — `/analytics` 의 설문·응답 수). 종전에는 전환의 router.refresh 가 그 캐시를 비웠다. 그런 화면은 이
 * 조각을 함께 그려, 마운트될 때 그린 값과 지금 값을 맞춘다.
 *
 * 범위의 옳고 그름은 따지지 않는다 — 서버가 쿠키를 멤버십으로 다시 해석하므로 「값이 바뀌었는가」만 본다. 같은
 * 쿠키 값으로는 한 번만 새로 받는다: 서버와 브라우저가 값을 다르게 읽는 일이 생겨도 새로고침을 되풀이하지 않는다.
 */
export function WorkScopeRenderGuard({ renderedWith }: { renderedWith: string | null }) {
  const router = useRouter();
  const refreshedForRef = useRef<string | null | undefined>(undefined);
  // 서버의 쿠키 읽기는 빈 값을 '' 로, 브라우저 판독(readWorkScopeCookie)은 null 로 준다 — 같은 「없음」으로 맞춘다.
  const rendered = renderedWith === '' ? null : renderedWith;
  useEffect(() => {
    const current = readWorkScopeCookie();
    if (current === rendered || refreshedForRef.current === current) return;
    refreshedForRef.current = current;
    router.refresh();
  }, [rendered, router]);
  return null;
}
