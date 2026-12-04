import 'server-only';

import { cache } from 'react';

import { notFound } from 'next/navigation';

import { getCurrentUser } from '@/lib/auth';
import { requirePageUser } from '@/lib/auth/require-page-user';
import { isActiveUser, isInternalUser, type AuthUser } from '@/shared/contracts/auth';
import type { SurveyCapability } from '@/shared/contracts/workspace';
import { internalOperationsBase } from '@/utils/operations-paths';

import {
  type Actor,
  denialReasonFor,
  loadSurveyCapabilities,
  SurveyAccessError,
} from './survey-access';

/**
 * 화면 하나를 그리는 동안의 권한 집합 — 요청 안에서 한 번만 판정한다.
 *
 * 설문 콘솔에 처음 들어오면 `[id]` 레이아웃(survey.view) · 운영 레이아웃(헤더·탭이 그릴 것) · 페이지 관문이 나란히
 * 같은 판정을 묻는다(주체 로드 + 설문·참여 조회 = DB 2회씩, staging 11/30). 같은 약속을 나눠 갖게 한다.
 * React `cache` 는 인자 동일성으로 찾는다 — 주체는 요청 단위로 캐시된 세션 사용자(`readRequestSessionUser`)
 * 그 객체라 레이아웃과 페이지가 같은 키를 쓴다.
 *
 * 요청 사이에는 들고 있지 않는다 — 초대를 뺀 뒤의 다음 요청은 새로 판정한다(`loadSurveyAccess` 머리의 「캐시를
 * 두면 초대를 뺀 직후에도 잠깐 통과하는 창」은 요청을 넘는 캐시 이야기다). 렌더 밖에서는 걸리지 않는다.
 */
export const loadPageSurveyCapabilities = cache(
  (actor: Actor, surveyId: string): Promise<ReadonlySet<SurveyCapability>> =>
    loadSurveyCapabilities(actor, surveyId),
);

/**
 * 설문 capability 관문의 RSC 페이지 어댑터 — rpc-survey-access 의 페이지 짝 (티켓 09).
 *
 * 페이지 표면에서는 거부 사유를 가르지 않는다: 없는 설문도, 볼 수 없는 설문도, 그 작업만
 * 못 하는 설문도 전부 notFound() 로 접는다 — 콘솔 화면이 403 을 그릴 이유가 없고, 타 팀
 * 설문의 존재를 알려주지 않는 쪽이 기본값이다. 이 접기가 페이지마다 인라인으로 늘면
 * 한 표면만 사유를 흘리게 되므로 여기로 모은다.
 *
 * 판정은 요청 단위 캐시(`loadPageSurveyCapabilities`)를 지나고 거부 사유는 코어의 `denialReasonFor` 가 정한다 —
 * 레이아웃이 이미 같은 설문을 판정했으면 그 결과를 쓴다.
 */
export async function assertSurveyCapabilityPage(
  actor: Actor,
  surveyId: string,
  capability: SurveyCapability,
): Promise<void> {
  let capabilities: ReadonlySet<SurveyCapability>;
  try {
    capabilities = await loadPageSurveyCapabilities(actor, surveyId);
  } catch (error) {
    if (error instanceof SurveyAccessError) notFound();
    throw error;
  }
  if (denialReasonFor(capabilities, capability)) notFound();
}

/**
 * 설문 콘솔 페이지용 관문 — 세션 확인 + capability 판정을 한 번에 (티켓 10·21).
 *
 * 여기에도 env grant 게스트 분기가 있었고 티켓 21 이 걷었다 — 게스트가 계정 모델로 바뀌면서
 * 그 자격이 코어의 판정 대상이 됐기 때문이다(rpc 짝의 주석 참조). 남은 것은 세션 확인과
 * 코어 판정 둘뿐이고, 게스트·실사는 애초에 내부 구역에 들어오지 못한다(레이아웃의 유형
 * 게이트가 자기 홈으로 돌려보낸다). 클라이언트가 보는 화면은 `/guest` 다(티켓 22).
 *
 * 게스트 차단 화면(컬럼 스킴·결과코드·업로드·쿼터)은 이걸 쓰지 말고
 * requireAdminPage + assertSurveyCapabilityPage 짝을 쓴다 — 지금은 정책이 같지만
 * **이유가 다르다**: 저쪽은 「관리 화면」임을 말하고 이쪽은 「설문 콘솔」임을 말한다.
 *
 * **판정 결과를 함께 돌려준다.** 콘솔 화면은 관문을 지난 뒤 「무엇을 그릴까」를 정하려고
 * 같은 집합을 다시 본다 — 헤더·탭·액션 버튼이 전부 그 값으로 갈린다(티켓 02·06). 화면이
 * `loadSurveyCapabilities` 를 따로 부르면 한 페이지의 판정 조회가 하나 더 늘고, 그 비용은
 * 관문이 이미 치른 것과 **똑같은 조회**다.
 *
 * tests/repo/rsc-page-guards.test.ts 의 가드 목록에 등재돼 있다 — 이름을 바꾸면
 * 그 정규식도 함께 바꿀 것.
 */
export interface SurveyConsolePageViewer {
  user: AuthUser;
  /** 관문이 읽은 판정 결과 그대로 — 화면이 이것으로 무엇을 그릴지 정한다. */
  capabilities: ReadonlySet<SurveyCapability>;
}

export async function assertSurveyConsolePageAccess(
  surveyId: string,
  capability: SurveyCapability,
): Promise<SurveyConsolePageViewer> {
  // 세션을 잃었으면 오류 화면 대신 원래 경로를 실어 로그인으로 보낸다(requirePageUser — hotfix 이식)
  const user = await requirePageUser();
  // 관문과 같은 조회 하나다 — 거부 사유 접기(notFound)는 아래 `has` 검사가 대신한다.
  let capabilities: ReadonlySet<SurveyCapability>;
  try {
    capabilities = await loadPageSurveyCapabilities(user, surveyId);
  } catch (error) {
    if (error instanceof SurveyAccessError) notFound();
    throw error;
  }
  if (!capabilities.has(capability)) notFound();
  return { user, capabilities };
}

/**
 * 링크 입구(`/client/<token>` · `/fw/<token>`)의 직원 바로가기 — 그릴 재료, 또는 그리지 않음(null).
 *
 * 직원이 고객사·외주에게 보낸 링크를 직접 열면 비밀번호 화면에 막혔다. 로그인한 직원이 그 설문의
 * 현황을 원래 볼 수 있으면 운영 콘솔로 가는 버튼을 하나 더 그린다(2026-12-02,
 * `.scratch/link-entry-staff-shortcut/PRD.md`). **링크 세션은 만들지 않는다** — 내 계정으로 보는
 * 것이라 고친 기록이 「외주」로 섞이지 않는다.
 *
 * 조건이 `survey.manageAccess` 가 아니라 `operations.view` 인 이유: 내부 실사원(전체 권한 참여자)은
 * 공유 관리 권한이 없지만 현황을 본다. 버튼은 원래 갈 수 있는 곳으로 가는 지름길이라 새로 여는 것이 없다.
 *
 * 위 관문들과 거부를 접는 방향이 반대다. 입구는 공개 화면이라 notFound·로그인 redirect 로 접으면 고객사가
 * 비밀번호 화면을 못 본다 — 안 맞으면 **아무것도 그리지 않는다**. 판정 조회의 진짜 장애(DB)는 다른 관문과
 * 같이 던진다: 조용히 버튼만 사라지면 장애가 권한 문제로 읽힌다.
 *
 * 계정 유형·상태를 먼저 본다 — 게스트·실사 계정은 코어가 어차피 operations.view 를 줄 수 있지만(자기 부여
 * 설문), 내부 콘솔은 그들을 들이지 않으므로 버튼이 막다른 길이 된다.
 */
export interface StaffConsoleShortcut {
  /** 내부 운영 콘솔 주소 — 그 콘솔이 자기 관문을 다시 진다. */
  href: string;
  /** 「…로 로그인됨」에 쓰는 이 브라우저의 계정 — 이메일, 없으면 이름. */
  account: string;
}

export async function loadStaffConsoleShortcut(
  surveyId: string | null,
): Promise<StaffConsoleShortcut | null> {
  if (!surveyId) return null;
  const user = await getCurrentUser();
  if (!user || !isActiveUser(user.status) || !isInternalUser(user.userType)) return null;

  let capabilities: ReadonlySet<SurveyCapability>;
  try {
    capabilities = await loadPageSurveyCapabilities(user, surveyId);
  } catch (error) {
    if (error instanceof SurveyAccessError) return null;
    throw error;
  }
  if (!capabilities.has('operations.view')) return null;
  return { href: internalOperationsBase(surveyId), account: user.email ?? user.name };
}
