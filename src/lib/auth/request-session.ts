import 'server-only';

import { cache } from 'react';

import { headers } from 'next/headers';

import type { AuthUser } from '@/shared/contracts/auth';

import { readSessionUser } from './session';

/**
 * 지금 요청의 세션 사용자 — RSC 한 번 그리기 안에서는 한 번만 읽는다.
 *
 * 화면 하나를 그리는 동안 레이아웃·페이지 관문(`requireAuth`·`requireActiveAccount`)·파티션 판정
 * (`isExternalViewer`)·운영 레이아웃이 따로 세션을 물으면 그때마다 Better Auth 가 DB 를 두 번 읽는다(세션 → 사용자).
 * 설문 콘솔 첫 진입이 그렇게 한 요청에서 세션을 서너 번 읽었다(staging 11/30). 레이아웃과 페이지는 나란히 그려지므로
 * 같은 약속을 나눠 갖게 한다.
 *
 * React `cache` 는 요청 하나 안에서만 산다 — 요청 사이에 세션을 들고 있지 않으므로 폐기·퇴사가 다음 요청에
 * 그대로 반영된다. 렌더 밖(Route Handler·RPC 컨텍스트)에서는 캐시가 걸리지 않아 부를 때마다 읽는다.
 * 매핑(안전 기본값)은 `readSessionUser` 한 곳 그대로다 — 이 파일은 그것을 요청 단위로 묶기만 한다.
 */
export const readRequestSessionUser = cache(
  async (): Promise<AuthUser | null> => readSessionUser(await headers()),
);
