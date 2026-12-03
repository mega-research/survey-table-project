import 'server-only';

import { type SQL, and, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { db } from '@/db';
import {
  fieldworkOrgs,
  surveyParticipants,
  surveys,
  teamMembers,
  teams,
  users,
} from '@/db/schema';
import type { FieldworkRole, UserType } from '@/shared/contracts/auth';
import {
  type AccessLinkKind,
  type ClientLinkTabs,
  NO_SURVEY_GUEST_TABS,
  normalizeSurveyGuestTabs,
  surveyCapabilityValues,
  type SurveyAssignmentStatus,
  type SurveyCapability,
  type SurveyGuestTabs,
  type SurveyParticipantAccessLevel,
  type SurveyParticipantKind,
  type SurveyVisibility,
} from '@/shared/contracts/workspace';

import { getActiveTeamMemberships } from './read-models/team-memberships';

/**
 * 설문 접근 판정 — 이 파일이 유일한 정본이다 (역할 모델 v2 티켓 07, 스펙 §8).
 *
 * data-scope.ts 의 형제로 코어 계층에 둔다. "어느 파티션을 보는가" 를 그쪽이 정하듯
 * "무엇을 할 수 있는가" 는 여기가 정한다 — 도메인마다 각자 판정하면 매트릭스가 여러 벌이 된다.
 *
 * 판정은 순수 함수(resolveSurveyCapabilities)가 하고, DB 조회는 로더(loadSurveyAccess)가
 * 한다. 관문(assertSurveyCapability)은 둘을 잇는 얇은 층이다.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 주체·대상 모양
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 계정 주체 — 팀·소유권·참여 행 사슬을 타는 쪽.
 *
 * 링크 주체와 **판별 유니온**으로 둔다(ADR-0026). 기존 필드에 nullable 을 더하면 「계정인데
 * userId 가 없는」 모양이 타입상 표현 가능해지고, 그것을 막는 일이 런타임으로 내려간다.
 */
export interface AccountAccessSubject {
  kind: 'account';
  userId: string;
  isSuperadmin: boolean;
  userType: UserType;
  /** **active 팀**의 멤버십 teamId — archived 팀 멤버십은 소속이 아니다(ADR-0011). */
  activeTeamIds: readonly string[];
  /** 위 중 role='leader' 인 teamId. */
  leaderTeamIds: readonly string[];
  /**
   * 소속 실사 업체 — fieldwork 전용, 그 밖에는 null (티켓 24·25).
   *
   * 팀 축과 **별개**다. 실사 계정은 팀 멤버십이 금지고(스펙 §1) 업체는 워크스페이스가
   * 아니다(ADR-0019) — 두 축을 한 필드로 합치면 「업체가 소유 팀이 될 수 있다」가 타입상
   * 표현 가능해진다.
   */
  fieldworkOrgId: string | null;
  /** 업체 내 역할 — leader 만 파생 시야를 얻는다. */
  fieldworkRole: FieldworkRole | null;
}

/**
 * 외주 실사 링크 주체 — 계정이 아니다 (ADR-0026).
 *
 * 팀도 소유권도 참여 행도 없고 자격은 「이 링크가 이 설문을 연다」 하나뿐이라 필드가 둘이다.
 * `linkId` 는 판정에 쓰이지 않지만 귀속(결과코드·응답)이 그 값을 남기므로 주체가 들고 다닌다.
 */
export type LinkAccessSubject = {
  kind: 'link';
  linkId: string;
  /** 이 링크가 여는 유일한 설문. */
  surveyId: string;
} & LinkKindFacet;

/**
 * 링크의 종류와, 그 종류만 갖는 축 (ADR-0029) — 외주 실사 링크 | 클라이언트 링크.
 *
 * **`linkKind` 는 필수다.** 선택 필드로 두고 「없으면 외주」로 접으면 종류를 빠뜨린 클라이언트
 * 링크가 외주의 여섯 칸(조사 대상 원본·응답 수정·단건 메일)을 얻는다 — 틀려도 좁은 쪽으로
 * 틀려야 하는 자리다.
 *
 * 유니온인 것은 탭 때문이다. 탭 화이트리스트는 **클라이언트 링크에만** 있는 축이라, 한 모양에
 * nullable 로 두면 「외주인데 탭이 있는」·「클라이언트인데 탭이 없는」 조합이 타입상 만들어진다.
 * 탭은 세션 판정이 **링크 행에서 매 요청** 읽어 싣는다(쿠키에 싣지 않는다) — 연구원이 탭을
 * 바꾸면 클라이언트의 다음 요청부터 반영된다.
 */
export type LinkKindFacet =
  | { linkKind: Extract<AccessLinkKind, 'fieldwork'> }
  | { linkKind: Extract<AccessLinkKind, 'client'>; clientTabs: ClientLinkTabs };

/** 판정이 보는 요청의 임자 — 계정 또는 외주 실사 링크. */
export type SurveyAccessSubject = AccountAccessSubject | LinkAccessSubject;

export interface SurveyAccessTarget {
  /**
   * 설문 id — 링크 주체가 자기 설문인지 견주는 값이다.
   *
   * 로더가 id 로 조회하므로 계정 경로에서는 늘 인자와 같지만, 대상이 스스로를 밝히지 않으면
   * 순수 함수가 「이 링크가 이 설문을 여는가」를 물을 수 없다(인자를 하나 더 받는 대신 대상에
   * 싣는다 — 배치 경로에서도 행마다 자연히 따라온다).
   */
  id: string;
  teamId: string | null;
  visibility: SurveyVisibility;
  /** 2단계 배포 중이라 nullable — 백필 전 행이 소유자 없이 존재할 수 있다. */
  ownerUserId: string | null;
  assignmentStatus: SurveyAssignmentStatus;
  /**
   * 응답 일시중지 중인가 — **링크 주체만 보는 축**이다 (ADR-0026).
   *
   * 링크에는 만료일이 없고 설문 중단이 그 일을 한다. 계정 열이 함께 닫히면 실사 중단이 곧
   * 운영 중단이 되므로(연구원은 중단 중에도 콘솔을 쓴다) 계정 분기는 이 값을 읽지 않는다.
   */
  isPaused: boolean;
  /**
   * 설문이 종료됐는가 (`surveys.status === 'closed'`) — 이것도 **링크 주체만 보는 축**이다
   * (ADR-0030).
   *
   * 종료는 「조사가 끝나 외부 접근을 전부 닫는다」다. 계정 분기가 이 값을 읽기 시작하면 조사가
   * 끝난 뒤의 정리(응답 수정·내보내기·분석·메일)가 막힌다 — 그 일은 그때부터가 본업이다.
   * 로더는 `surveyClosedColumn` 으로 채운다.
   */
  isClosed: boolean;
}

/**
 * 판정 입력의 `isClosed` 를 채우는 컬럼 식 — 로더들이 함께 쓴다.
 *
 * status 문자열을 그대로 싣지 않고 불리언으로 접어 두는 이유는 판정 코어가 설문 수명 어휘를
 * 몰라도 되게 하려는 것이다(코어가 묻는 것은 「닫혔는가」 하나다). 한 곳에 두지 않으면 로더
 * 넷이 각자 리터럴을 적고, 그중 하나의 오타가 「그 경로로 들어온 링크만 종료 뒤에도 열려
 * 있는」 구멍이 된다.
 */
export const surveyClosedColumn = sql<boolean>`${surveys.status} = 'closed'`;

/**
 * 설문 단위 초대 (survey_participants, 티켓 18).
 *
 * 이 한 줄이 **팀 경계를 넘는 유일한 통로**다 — 나머지 판정은 전부 `surveys.teamId` 를
 * 지나는데 이것만 그 축 밖에 있다. 그래서 로더가 설문 행과 **같은 쿼리에서** 읽는다:
 * 따로 조회하면 모든 관문의 왕복이 하나씩 늘고, 그 비용이 아까워 캐시를 두는 순간
 * 「초대를 뺐는데 잠깐 남아 있는」 창이 생긴다.
 */
export interface SurveyParticipation {
  kind: SurveyParticipantKind;
  /**
   * kind='guest' 의 현황 탭 화이트리스트 (티켓 21) — 다른 kind 에서는 무시된다.
   *
   * capability 집합과 **별개의 축**이다. 게스트가 갖는 capability 는 언제나 같고
   * (survey.view + operations.view), 설문마다 다른 것은 그 안에서 어느 탭이 열리는가다.
   * 탭을 capability 로 쪼개면 매트릭스 열이 설문마다 갈려 판정이 프리셋이 아니게 된다.
   */
  guestTabs?: SurveyGuestTabs | null;
  /**
   * kind='member' 의 권한 등급 (0123) — 다른 kind 에서는 무시된다. 없으면 full 이다
   * (0123 이전 행과 같은 의미). limited 는 참여자 열과 팀원 열의 교집합만 선다.
   */
  accessLevel?: SurveyParticipantAccessLevel | null;
}

/** 판정 결과 — capability 집합 + 게스트 전용 탭 축. */
export interface SurveyAccess {
  capabilities: ReadonlySet<SurveyCapability>;
  /** 게스트의 현황 탭 화이트리스트. null = 탭 축이 없는 주체(내부·실사). */
  guestTabs: SurveyGuestTabs | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 역할 프리셋 — 스펙 §8 표의 열
// ─────────────────────────────────────────────────────────────────────────────

const ALL_CAPABILITIES: readonly SurveyCapability[] = surveyCapabilityValues;

/**
 * 전권 — 슈퍼어드민·소유자·소유 팀 팀장이 나눠 갖는 같은 집합이다(스펙 §8 의 세 열이 동일).
 *
 * 이름을 셋으로 나누지 않는 이유는 값이 하나라서다 — 사본이 셋이면 한 열만 고쳐지고 나머지가
 * 조용히 어긋난다. 세 주체를 가르는 것은 집합이 아니라 **판정 순서**이고, 그 순서는 아래
 * resolveSurveyCapabilities 가 갖는다. v2 델타는 여기 있다: v1 은 팀장을 invite_only 에서
 * 막았지만, 팀장이 자기 팀 설문을 관리하지 못하면 승계·해산·재배치가 소유자 부재로 잠긴다.
 */
const FULL_CAPS: readonly SurveyCapability[] = ALL_CAPABILITIES;

/**
 * 참여자 — 삭제까지 받는 신뢰 수준이라 운영 깊이(응답 상세·컨택·메일·export)를 함께 준다
 * (스펙 §4 ⚠️가정, §11-1). 빠지는 것은 설문 자체의 처분권이다: 발행·공유 관리·소유권 이전,
 * 그리고 팀 소유 구조인 설문 그룹.
 */
const PARTICIPANT_CAPS: readonly SurveyCapability[] = [
  'survey.view',
  'survey.edit',
  'survey.delete',
  'survey.invite',
  'operations.view',
  'responses.view',
  'responses.manage',
  'contacts.view',
  'contacts.manage',
  'contacts.editInfo',
  'contacts.append',
  'contacts.export',
  'contacts.writeAttempts',
  'mail.view',
  'mail.send',
  'mail.sendSingle',
  'analytics.view',
  'export.download',
];

/**
 * 팀 공개 설문의 팀원 — 만들고 고치고 현황·분석을 보되 응답자 개인 데이터(응답 상세·컨택
 * 원본·메일·export)에는 닿지 않는다. 설문 그룹은 팀 공용 구조라 팀원도 정리할 수 있다.
 */
const TEAM_MEMBER_CAPS: readonly SurveyCapability[] = [
  'survey.view',
  'survey.edit',
  'survey.invite',
  'operations.view',
  'analytics.view',
  'surveyGroup.manage',
];

/**
 * 제한 참여자 (0123) — 참여자 열과 팀원 열의 **교집합**이다.
 *
 * 팀 공개 설문의 팀원도 초대할 수 있는데(survey.invite) 참여자 열이 팀원 열보다 넓어, 팀원이
 * 자기 자신이나 동료를 초대하는 것만으로 응답 상세·컨택·메일·export·삭제를 얻었다(Codex 적대적
 * 리뷰). 초대를 막는 대신 초대의 결과를 좁힌다 — 초대받은 사람이 초대한 사람보다 넓어지지 않게.
 * 교집합으로 두는 이유는 두 열 중 하나를 고치면 이 열이 따라오게 하려는 것이다(사본을 두지 않는다).
 */
const LIMITED_PARTICIPANT_CAPS: readonly SurveyCapability[] = PARTICIPANT_CAPS.filter(
  (capability) => TEAM_MEMBER_CAPS.includes(capability),
);

/**
 * 새 참여자의 권한 등급 — **초대자가 가진 권한**으로 정한다 (0123).
 *
 * 참여자 열 전부를 가진 초대자(슈퍼어드민·소유자·소유 팀 팀장·full 참여자)만 full 을 만든다.
 * 그 밖(팀원·limited 참여자)은 limited 다 — limited 끼리 서로 초대해도 넓어질 수 없다.
 */
export function participantAccessLevelFor(
  inviterCapabilities: ReadonlySet<SurveyCapability>,
): SurveyParticipantAccessLevel {
  return PARTICIPANT_CAPS.every((capability) => inviterCapabilities.has(capability))
    ? 'full'
    : 'limited';
}

/**
 * 게스트(클라이언트 발급 계정) — **부여된 설문 하나**에서 프리뷰와 허용된 현황 탭만 본다
 * (스펙 §5·§8, 티켓 21).
 *
 * 설문마다 달라지는 것은 이 집합이 아니라 `guestTabs` 다. 그래서 여기 없는 것이 곧
 * 「항상 차단」의 정본이다 — 분석·내보내기·응답 상세·컨택 원본·메일·편집. 탭 화이트리스트를
 * 아무리 열어도 이 목록이 늘지 않는 것이 계약이며, 설정 실수로 새지 않는 이유이기도 하다.
 */
const GUEST_CAPS: readonly SurveyCapability[] = ['survey.view', 'operations.view'];

/**
 * 클라이언트 링크 — 고객사가 계정 없이 그 설문의 현황을 본다 (ADR-0029).
 *
 * **옛 게스트 열과 같은 두 칸**이다. 바뀐 것은 들어오는 방법(계정 → 링크)이지 볼 수 있는 것이
 * 아니다. 그래도 상수를 따로 두는 것은 두 모델의 수명이 달라서다 — 게스트 계정 모델이 걷힐 때
 * 이쪽이 함께 흔들리면 안 된다. 여기 없는 것이 「항상 차단」의 정본이고(분석·내보내기·응답
 * 상세·조사 대상 원본·메일·편집), 탭을 전부 켜도 이 목록은 늘지 않는다.
 */
const CLIENT_LINK_CAPS: readonly SurveyCapability[] = ['survey.view', 'operations.view'];

/**
 * 실사원(초대) — 스펙 §8 의 「실사원(초대 설문)」 열 (ADR-0019).
 *
 * 하는 일이 대리 실사라 **조사 대상 원본**에 닿는다(게스트의 마스킹 원칙과 갈리는 지점 —
 * 전화·방문 실사라는 업무 자체가 연락처를 전제한다). 대신 접근은 초대된 설문 하나로 한정되고,
 * 설문 편집·메일·export·응답 상세·컨택 업로드/수정·초대는 전부 차단이다.
 *
 * `contacts.manage` 가 없는 것이 `contacts.view`·`contacts.writeAttempts` 와 갈리는 요점이다 —
 * 읽고 **결과코드·시도 기록**을 남기지만 명단 자체는 못 고친다.
 *
 * 메모·연락 방법은 좁은 표면 `contacts.targets.setMemo`(`contacts.writeAttempts`)로 쓴다.
 * 정보 수정(`contacts.targets.update` — `contacts.editInfo`)은 외주 링크에는 열렸지만 이 옛
 * 모델에는 주지 않는다 — 입구가 닫힌 철거 전 모델이라 넓히지 않는다.
 */
const FIELDWORK_INVITED_CAPS: readonly SurveyCapability[] = [
  'survey.view',
  'operations.view',
  'contacts.view',
  'contacts.writeAttempts',
];

/**
 * 실사 팀장의 **파생 시야** — 자기 업체 소속원이 초대된 설문을 초대 없이 본다.
 *
 * 초대 열에서 `contacts.writeAttempts` 하나만 빠진다. 그 한 칸이 「본인이 초대돼야 기록할 수
 * 있다」는 규칙의 전부다(스펙 §6 표의 「본인 초대 시」). 두 칸 이상 갈리기 시작하면 파생
 * 시야가 별개 역할이 된 것이므로, 그때는 열을 새로 세워야지 이 목록을 깎을 일이 아니다.
 *
 * 대리 응답도 같은 규칙으로 막히지만 그 게이트는 응답 경로에 있다(티켓 27).
 */
const FIELDWORK_ORG_VIEW_CAPS: readonly SurveyCapability[] = FIELDWORK_INVITED_CAPS.filter(
  (capability) => capability !== 'contacts.writeAttempts',
);

/**
 * 외주 실사 링크 — 스펙 §8 의 「외주 링크」 열 (ADR-0026, ADR-0027).
 *
 * 처음에는 실사 초대 열과 같은 넷이었고, ADR-0027 이 두 칸을 더했다 — **응답 내역·상세·수정**
 * (`responses.view`)과 **조사 대상 한 명에게 보내는 단건 메일**(`mail.sendSingle`). 외주가
 * 전화로 받은 답을 고치고, 연락이 닿은 사람에게 링크 메일을 다시 보내는 것이 현장 업무라서다.
 *
 * 2026-12-02 에 두 칸을 더 열었다 — **조사 대상 한 명의 정보 수정**(`contacts.editInfo`)과 **조사
 * 대상 추가**(`contacts.append` — 한 명 추가·추가 업로드). 외주가 전화로 확인한 담당자·연락처를
 * 바로 고치고 새로 찾은 대상을 넣는 것이 현장 업무라서다(옛 게스트 계정 시절에는 됐고, 링크로
 * 옮기며 막혔다). 명단 **관리**(`contacts.manage` — 교체·병합 업로드·삭제·컬럼 설정·컨택원)는
 * 여전히 없다 — 병합은 기존 값을 덮는데 되돌릴 기록이 남지 않는다.
 *
 * 2026-12-03 에 **조사 대상 명단 다운로드**(`contacts.export`)를 더 열었다 — 화면에서 이미 보는 명단을
 * 엑셀로 받는 일이라 담당 범위·보이는 열 그대로 받는다(`/fw/<token>/operations/contacts/export`).
 *
 * 여기 없는 것이 곧 「항상 차단」의 정본이다: 설문 편집·응답 삭제/초기화/재응답 허용
 * (`responses.manage`)·메일 탭(`mail.view`·`mail.send`)·분석·응답 내보내기(`export.download`)·명단 관리.
 * 칸을 새로 가른 것도 그래서다 — 옛 `responses.view`·`mail.send`·`contacts.manage` 를 그대로
 * 주면 초기화·단체 메일·명단 업로드가 함께 열린다.
 *
 * 같은 값을 FIELDWORK_INVITED_CAPS 에서 파생시키지 않는 것은 의도다 — 저쪽은 철거될 모델의
 * 열이라(ADR-0019 supersede) 사라질 때 이 열이 따라 비어서는 안 된다.
 */
const LINK_CAPS: readonly SurveyCapability[] = [
  'survey.view',
  'operations.view',
  'responses.view',
  'contacts.view',
  'contacts.editInfo',
  'contacts.append',
  'contacts.export',
  'contacts.writeAttempts',
  'mail.sendSingle',
];

const NONE: ReadonlySet<SurveyCapability> = new Set();

/**
 * 참여 행 **밖의** 관계 — 지금은 실사 팀장의 파생 시야 하나다 (티켓 25).
 *
 * `SurveyParticipation` 과 갈라 두는 이유는 주어가 다르기 때문이다: 저쪽은 「내 초대 행」이고
 * 이쪽은 「내 업체 사람이 초대돼 있다」다. 같은 객체에 합치면 `kind` 가 없는 참여 행이라는
 * 모순된 모양이 생긴다.
 */
export interface SurveyAccessRelation {
  /** 이 설문에 **내 업체 소속원**이 초대돼 있는가 — 로더가 업체로 좁혀 계산한다. */
  fieldworkOrgInvited?: boolean;
  /**
   * 이 설문에 **내가 팀장인 팀의 팀원**이 참여자로 초대돼 있는가 — 초대의 팀장 전파.
   *
   * 실사 팀장의 파생 시야와 같은 모양이고 주어가 다르다: 저쪽은 「내 업체 사람」, 이쪽은
   * 「내 팀 사람」. 참여 행(`SurveyParticipation`)과 합치지 않는 이유도 같다 — 이것은
   * **내** 초대가 아니라 남의 초대에서 파생된 사실이라, `kind` 가 없는 참여 행이라는
   * 모순된 모양이 된다.
   *
   * 로더가 **팀장에게만** 계산한다(비용). 대상 팀원의 `status='active'` 를 함께 보는 것이
   * 계약이다 — 참여 행은 계정 상태를 따라 지워지지 않으므로, 조건이 없으면 아무도 일하지
   * 않는 설문이 팀장 시야에 계속 선다.
   */
  participantTeamLed?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 판정 (순수)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 이 사람이 이 설문에서 할 수 있는 일 — DB 를 만지지 않는 순수 함수.
 *
 * 순서가 곧 정책이다:
 *  0. **외주 실사 링크** — 계정이 아니라 접속 수단이다(ADR-0026). 아래 사슬을 하나도 타지
 *     않으므로 맨 앞에 선다: 뒤에 두면 팀 미배치·소유자 같은 가드 중 하나가 링크를 먼저
 *     걸러 「왜 거부됐는지 아무도 모르는」 상태가 된다.
 *  1. 계정 유형 — guest(티켓 21)와 fieldwork(티켓 25)는 각자의 부여 모델로 먼저 갈라진다.
 *  2. 슈퍼어드민 — 전권. break-glass 감사는 관문 레이어 책임이다.
 *  3. 팀 미배치 — 초대 설문을 포함해 모든 내부 설문 차단 (CONTEXT.md 「팀 미배치 사용자」).
 *  4. 배치 대기 설문 — 슈퍼어드민 외 차단. 팀이 정해지기 전에는 소유자도 못 연다(ADR-0006).
 *  5. 소유자(**소유 팀 소속일 때만**) → 6. 소유 팀 팀장 → 7. 참여자 → 8. 팀 공개 설문의 팀원
 *     → 9. **참여자의 팀장**(초대의 팀장 전파 — 파생이라 맨 뒤다).
 *
 * invite_only 는 8번만 지운다 — "소유 팀 팀원에게만 숨김"이 v2 의 뜻이다(스펙 §3).
 *
 * **게스트는 이 사슬을 타지 않는다.** 팀 멤버십도 소유권도 없는 계정이라 4~8번이 전부
 * 무의미하고, 자격은 「이 설문에 부여됐는가」 하나뿐이다. 배치 대기만 함께 막는다 — 팀이
 * 정해지기 전에는 아무도 열 수 없다는 것이 ADR-0006 이고, 그 예외를 게스트에게 두면
 * 배치 대기 설문을 여는 유일한 사람이 클라이언트가 된다.
 *
 * 5번이 소유 팀 소속을 함께 묻는 것이 이 함수의 revocation 계약이다. 예전에는 소유자 일치만
 * 보고 FULL_CAPS 를 줬는데, 그러면 A팀 설문을 소유한 사람이 A팀에서 제외돼도 다른 팀 겸직이
 * 남아 있는 한(3번 가드는 "아무 팀에나 속했는가"만 묻는다) 그 설문의 응답·컨택·메일·export·
 * 삭제 전권을 계속 행사했다. 팀을 접근 경계로 삼는 계약이 제외로 끊기지 않으면 경계가 아니다
 * (Codex 적대적 리뷰). 설문이 고아가 되지는 않는다 — 소유 팀 팀장(6)과 슈퍼어드민(2)이
 * 언제나 남고, 소유권 이전·승계는 티켓 19 가 정식 동선을 준다.
 */
export function resolveSurveyCapabilities(
  subject: SurveyAccessSubject,
  survey: SurveyAccessTarget,
  participation?: SurveyParticipation | null,
  relation?: SurveyAccessRelation,
): ReadonlySet<SurveyCapability> {
  if (subject.kind === 'link') return resolveLinkCapabilities(subject, survey);
  // isSuperadmin 은 internal 전용 플래그다 — 유형 게이트가 먼저 선다.
  if (subject.userType === 'guest') {
    if (survey.assignmentStatus === 'assignment_pending') return NONE;
    return participation?.kind === 'guest' ? new Set(GUEST_CAPS) : NONE;
  }
  if (subject.userType === 'fieldwork') {
    return resolveFieldworkCapabilities(subject, survey, participation, relation);
  }
  if (subject.userType !== 'internal') return NONE;
  if (subject.isSuperadmin) return new Set(ALL_CAPABILITIES);
  if (subject.activeTeamIds.length === 0) return NONE;
  if (survey.assignmentStatus === 'assignment_pending') return NONE;

  if (
    survey.ownerUserId !== null &&
    survey.ownerUserId === subject.userId &&
    survey.teamId !== null &&
    subject.activeTeamIds.includes(survey.teamId)
  ) {
    return new Set(FULL_CAPS);
  }
  if (survey.teamId !== null && subject.leaderTeamIds.includes(survey.teamId)) {
    return new Set(FULL_CAPS);
  }
  const isTeamMember =
    survey.visibility === 'team' &&
    survey.teamId !== null &&
    subject.activeTeamIds.includes(survey.teamId);

  // 참여자는 팀 경계를 넘는다 — 소유 팀 소속이 아니어도 선다(스펙 §4).
  if (participation?.kind === 'member') {
    if (participation.accessLevel !== 'limited') return new Set(PARTICIPANT_CAPS);
    // 제한 참여자가 그 설문 팀의 팀원이기도 하면(자기 초대) 팀원 열을 잃지 않는다 —
    // 교집합이 팀원 열의 부분집합이라 합집합은 곧 팀원 열이다.
    return new Set(isTeamMember ? TEAM_MEMBER_CAPS : LIMITED_PARTICIPANT_CAPS);
  }

  if (isTeamMember) return new Set(TEAM_MEMBER_CAPS);

  /**
   * 초대의 **팀장 전파** — 내 팀원이 초대된 설문을 그 팀장도 본다.
   *
   * 열이 `LIMITED_PARTICIPANT_CAPS` 인 것이 상한이다: 참여자 본인이 full 이면 팀장은 더
   * 좁고, limited 면 동등하다 — 어느 경우에도 **팀장이 본인보다 넓어지지 않는다**(0123 의
   * 계약을 이 문에서도 지킨다). 그래서 별개 상수를 두지 않는다. 사본을 만들면 한쪽만
   * 고쳐지고 다른 쪽이 조용히 어긋난다(FULL_CAPS 주석과 같은 이유).
   *
   * 팀원 분기보다 **뒤에** 서는 것이 중요하다. 소유 팀 팀원이면서 자기 팀원의 초대로 전파도
   * 받는 사람은 팀원 열(surveyGroup.manage 를 포함해 더 넓다)을 그대로 가져야 한다 —
   * 파생이 권한을 **깎으면** 안 된다(실사 파생 시야와 같은 순서 계약).
   */
  if (relation?.participantTeamLed === true) return new Set(LIMITED_PARTICIPANT_CAPS);
  return NONE;
}

/**
 * 실사 계정의 판정 — 게스트와 마찬가지로 **팀·소유 사슬을 타지 않는다** (ADR-0019, 티켓 25).
 *
 * 팀 멤버십도 소유권도 없는 계정이라 그 분기들이 무의미하고, 자격은 둘 중 하나다.
 *  ① **초대됐는가**(`survey_participants` kind='fieldwork') — 실사원 열.
 *  ② **내 업체 소속원이 초대됐는가** + 내가 팀장인가 — 파생 시야(열람 한정).
 *
 * ②가 ①보다 뒤에 서는 것이 중요하다. 본인이 초대된 팀장은 실사원 열을 그대로 가져야 하고
 * (파생 시야가 권한을 **깎으면** 안 된다), 그 순서가 뒤집히면 팀장은 자기가 초대된 설문에서도
 * 결과코드를 못 쓴다.
 *
 * 소속 업체가 없으면 아무것도 열지 않는다. 0120 의 CHECK 가 그런 행을 막지만, 판정이 그
 * 제약에 기대면 제약이 느슨해지는 날 조용히 열린다 — 코어도 자기 몫을 접는다.
 *
 * 배치 대기는 게스트와 같은 이유로 함께 막는다: 팀이 정해지기 전에는 아무도 못 연다(ADR-0006).
 */
function resolveFieldworkCapabilities(
  subject: AccountAccessSubject,
  survey: SurveyAccessTarget,
  participation: SurveyParticipation | null | undefined,
  relation: SurveyAccessRelation | undefined,
): ReadonlySet<SurveyCapability> {
  if (survey.assignmentStatus === 'assignment_pending') return NONE;
  if (subject.fieldworkOrgId === null) return NONE;
  if (participation?.kind === 'fieldwork') return new Set(FIELDWORK_INVITED_CAPS);
  if (subject.fieldworkRole === 'leader' && relation?.fieldworkOrgInvited === true) {
    return new Set(FIELDWORK_ORG_VIEW_CAPS);
  }
  return NONE;
}

/**
 * 링크 주체의 판정 — 물을 것이 다섯뿐이다 (ADR-0026 · ADR-0029 · ADR-0030): 설문 일치 ·
 * 배치 대기 · 종료 · 종류 · (외주라면) 중단.
 *
 * 팀·소유권·공개 범위·참여 행을 전부 보지 않는다. 링크는 「이 설문 하나를 여는 접속 수단」이고
 * 그 설문이 열려 있는 동안만 유효하다.
 *
 * 설문 일치를 **가장 먼저** 본다 — 링크 하나로 남의 설문 id 를 넣는 것이 이 모델의 유일한
 * 수평 이동 시도이고, 여기서 막지 않으면 뒤의 어떤 조건도 그것을 대신 막아 주지 않는다.
 *
 * 중단(`isPaused`)이 만료일을 대신한다. 중단은 토글이라 재개하면 같은 링크가 그대로 다시
 * 열리므로 이것은 만료가 아니라 **중단 중 차단**이다. 배치 대기를 함께 막는 것은 게스트·실사와
 * 같은 이유다(팀이 정해지기 전에는 아무도 열 수 없다, ADR-0006).
 *
 * 종료(`isClosed`)는 「조사가 끝났다」다(ADR-0030). 닫는 모양은 중단과 같고 링크 행을 건드리지
 * 않는 것도 같아서, 종료를 취소하거나 다시 발행하면 같은 주소·같은 비밀번호로 다시 열린다.
 *
 * **중단과 종료가 종류별로 갈린다**(ADR-0029). 종료는 두 종류를 함께 닫고, 중단은 외주 링크만
 * 닫는다.
 *
 * **세션 판정(`server/access-link` 의 `isClosed`)도 같은 사실을 본다.** 이쪽만 있으면 닫힘
 * 화면을 그릴 재료가 없고, 저쪽만 있으면 이미 들어와 있던 세션이 계속 움직인다.
 */
function resolveLinkCapabilities(
  subject: LinkAccessSubject,
  survey: SurveyAccessTarget,
): ReadonlySet<SurveyCapability> {
  if (subject.surveyId !== survey.id) return NONE;
  if (survey.assignmentStatus === 'assignment_pending') return NONE;
  // 종료는 두 종류를 함께 닫는다 — 「이제 외부는 전부 끝」이 그 스위치의 뜻이다(ADR-0030).
  if (survey.isClosed) return NONE;
  // **종류가 열과 닫히는 조건을 함께 정한다.** 종류를 묻지 않고 한 상수를 주면 클라이언트
  // 링크가 외주의 여섯 칸 — 조사 대상 원본·응답 수정·단건 메일 — 을 얻는다.
  switch (subject.linkKind) {
    case 'fieldwork':
      // 중단은 「실사를 멈춘다」다 — 외주 링크만 닫는다.
      return survey.isPaused ? NONE : new Set(LINK_CAPS);
    case 'client':
      // 클라이언트는 중단에 닫히지 않는다. 결과를 가장 보고 싶어 하는 시점이 응답이 멈춘
      // 뒤라, 함께 닫으면 조사가 끝나는 순간 최종 숫자를 볼 곳이 없어진다(ADR-0029).
      return new Set(CLIENT_LINK_CAPS);
  }
}

/**
 * capability + 게스트 탭 화이트리스트 — 판정의 완전한 결과 (순수).
 *
 * 두 축을 한 번에 돌려주는 이유는 입력이 같아서다. 탭을 따로 묻는 함수를 두면 화면 하나가
 * 판정을 두 번 하게 되고, 그 사이 부여가 바뀌면 「capability 는 있는데 탭은 없는」 어긋난
 * 조합을 본다.
 *
 * `guestTabs` 가 **null 이면 탭 축이 적용되지 않는 주체**다(내부 계정·실사). 전부 false 인
 * 객체와 갈라 두는 것이 요점이다 — 내부 계정에게 「모든 탭이 닫혔다」를 돌려주면 콘솔이
 * 자기 탭을 스스로 숨긴다.
 */
export function resolveSurveyAccess(
  subject: SurveyAccessSubject,
  survey: SurveyAccessTarget,
  participation?: SurveyParticipation | null,
  relation?: SurveyAccessRelation,
): SurveyAccess {
  const capabilities = resolveSurveyCapabilities(subject, survey, participation, relation);
  if (subject.kind === 'link') {
    // 외주 링크에는 화면 설정이 없다(고정 탭 셋). 클라이언트 링크는 주체가 든 화이트리스트가
    // 그대로 탭 축이다 — 닫힌 설문에서는 capability 가 비므로 탭도 전부 끈다(탭만 열린 상태를
    // 만들지 않는다, 게스트와 같은 규칙).
    if (subject.linkKind !== 'client') return { capabilities, guestTabs: null };
    return {
      capabilities,
      guestTabs: capabilities.has('operations.view')
        ? subject.clientTabs
        : { ...NO_SURVEY_GUEST_TABS },
    };
  }
  // 계정 쪽의 탭 축은 게스트만 갖는다.
  if (subject.userType !== 'guest') {
    return { capabilities, guestTabs: null };
  }
  // 부여가 없으면 capability 도 비어 있다 — 탭만 열린 상태는 만들지 않는다.
  const guestTabs = capabilities.has('operations.view')
    ? normalizeSurveyGuestTabs(participation?.guestTabs)
    : { ...NO_SURVEY_GUEST_TABS };
  return { capabilities, guestTabs };
}

// ─────────────────────────────────────────────────────────────────────────────
// 로더 · 관문
// ─────────────────────────────────────────────────────────────────────────────

/** 세션이 들고 있는 만큼의 계정 정보 — 멤버십은 로더가 채운다. */
export interface SurveyAccessUser {
  id: string;
  isSuperadmin: boolean;
  userType: UserType;
}

/**
 * 요청 주체 — 계정 또는 외주 실사 링크 (ADR-0026).
 *
 * **판별자가 링크 쪽에만 있다.** 계정 변종에 필수 `kind` 를 더하면 이 타입을 받는 관문
 * 호출부 전부(오늘 58곳)가 `context.user` 를 그대로 넘길 수 없게 된다 — 링크가 새로 들어온
 * 것이므로 새로 온 쪽이 표식을 든다. 좁히기는 `isLinkActor` 하나로 모은다.
 */
export type Actor = SurveyAccessUser | LinkActor;

/** 링크 세션이 들고 있는 만큼의 주체 정보 — 로더가 채울 것이 없다. */
export type LinkActor = {
  kind: 'link';
  linkId: string;
  surveyId: string;
  // 종류와 (클라이언트라면) 탭 — 세션 판정이 링크 행에서 읽어 싣는다(`LinkKindFacet` 참조).
} & LinkActorFacet;

/**
 * 주체에만 있는 종류별 축 — capability 판정(`LinkKindFacet`)이 보지 않는 것.
 *
 * `shareDivided` 는 외주 링크가 **담당 범위를 나눈 적 있는가**다(0160, fieldwork-multi-company 티켓 03).
 * 세션 판정이 매 요청 링크 행에서 읽어 싣는다 — 쿠키에 싣지 않으므로 연구원이 범위를 나누거나 없애면
 * 같은 세션의 다음 요청부터 반영된다. **필수다**: 선택 필드로 두고 「없으면 안 나눔」으로 접으면 빠뜨린
 * 자리마다 설문 전체가 열린다. 해석은 `server/fieldwork-share-scope` 하나가 한다.
 */
export type LinkActorFacet =
  | { linkKind: Extract<AccessLinkKind, 'fieldwork'>; shareDivided: boolean }
  | Extract<LinkKindFacet, { linkKind: 'client' }>;

export function isLinkActor(actor: Actor): actor is LinkActor {
  return 'kind' in actor && actor.kind === 'link';
}

/**
 * 계정 주체의 userId — 링크에는 계정이 없으므로 `null` (ADR-0026, 티켓 06).
 *
 * 「누가 썼는가」를 남기는 자리(결과코드 회차 작성자·캠페인 생성자)가 이 값을 받는다. 링크가
 * 쓴 것은 계정 칸이 아니라 링크 칸에 남아야 하므로(0127, 티켓 08) 여기서 빈 값을 주는 것이
 * 맞다 — 관문이 이미 「그 표면이 링크에게 열려 있는가」를 가렸으므로 이 자리에서 다시 거부할
 * 일이 아니다.
 */
export function accountUserIdOf(actor: Actor): string | null {
  return isLinkActor(actor) ? null : actor.id;
}

/**
 * 「누가 넣었는가」의 두 칸 — **정확히 하나만 채워진다** (0127, ADR-0026, 티켓 08·09).
 *
 * 계정 칸과 링크 칸을 따로 받는 시그니처(두 인자)로 두면 호출부가 둘 다 채우거나 둘 다 비우는
 * 조합을 만들 수 있고, 그 조합은 DB 의 배타 CHECK 에서야 터진다. 주체 하나에서 파생시키면 그
 * 조합이 **타입상 만들어지지 않는다**.
 *
 * 값을 두 칸으로 나누는 이유는 FK 가 서로 다른 테이블을 가리키기 때문이다 — 하나로 합치면
 * 참조 무결성이 사라진다.
 *
 * **컬럼 이름을 쓰지 않는다.** 같은 주체 구분이 테이블마다 다른 칸으로 간다 — 결과코드 회차는
 * `created_by`, 대리 응답은 `fieldwork_user_id` 다. 어느 한쪽 이름을 여기 박으면 다른 쪽에서
 * 읽을 때 거짓말이 된다.
 */
export interface ActorAttribution {
  /** `public.users` FK 로 갈 값 — 계정 주체일 때만. */
  accountUserId: string | null;
  /** `survey_access_links` FK 로 갈 값 — 링크 주체일 때만. */
  fieldworkLinkId: string | null;
}

export function attributionOf(actor: Actor): ActorAttribution {
  return isLinkActor(actor)
    ? { accountUserId: null, fieldworkLinkId: actor.linkId }
    : { accountUserId: actor.id, fieldworkLinkId: null };
}

/** 링크 주체의 귀속 — 계정을 거치지 않는 자리(대리 응답)가 쓴다. */
export function linkAttribution(linkId: string): ActorAttribution {
  return { accountUserId: null, fieldworkLinkId: linkId };
}

/** 계정 주체의 귀속 — 옛 실사 계정 모델이 쓴다. */
export function accountAttribution(userId: string): ActorAttribution {
  return { accountUserId: userId, fieldworkLinkId: null };
}

export class SurveyAccessError extends Error {
  constructor(public readonly reason: 'not_found' | 'forbidden') {
    super(reason);
    this.name = 'SurveyAccessError';
  }
}

/**
 * 이 사람의 유효 소속을 읽어 판정 주체로 만든다.
 *
 * 유형마다 소속의 출처가 다르고, **자기 유형의 것만 읽는다** — 내부는 팀 멤버십, 실사는
 * 업체·역할, 게스트는 아무것도. 관문이 도는 모든 요청이 지나는 자리라 유형 하나가 남의
 * 조회를 끌고 오면 그 비용이 전 표면에 퍼진다.
 *
 * 실사의 업체·역할을 **세션이 아니라 DB 에서** 읽는 이유는 신선도다. 업체가 종료되거나
 * 역할이 바뀌어도 세션은 그대로라, 세션에 실으면 낡은 값으로 파생 시야가 계속 선다.
 */
export async function loadAccessSubject(actor: Actor): Promise<SurveyAccessSubject> {
  // 링크 주체는 읽을 소속이 없다 — 자격이 링크 행 하나에 다 들어 있다(ADR-0026).
  // 주체가 곧 판정 입력이다 — 요청 주체와 판정 주체의 모양이 같다(종류·탭까지).
  if (isLinkActor(actor)) return actor;
  return loadAccountAccessSubject(actor);
}

/**
 * 계정임을 아는 호출부용 — 소속 축(팀·업체)을 읽는 쪽은 결과가 계정 주체임을 알아야 한다.
 *
 * `loadAccessSubject` 와 갈라 두는 것은 좁히기를 호출부마다 반복하지 않기 위해서다: 링크
 * 주체에는 팀도 업체도 없으므로 그 필드를 읽는 코드는 애초에 계정만 받아야 한다.
 */
export async function loadAccountAccessSubject(
  user: SurveyAccessUser,
): Promise<AccountAccessSubject> {
  // 내부 계정이 아니면 멤버십 자체가 금지다(스펙 §1) — 조회를 아낀다.
  const memberships =
    user.userType === 'internal' ? await getActiveTeamMemberships(user.id) : [];
  const fieldwork =
    user.userType === 'fieldwork' ? await loadFieldworkAffiliation(user.id) : null;
  return {
    kind: 'account',
    userId: user.id,
    isSuperadmin: user.isSuperadmin,
    userType: user.userType,
    activeTeamIds: memberships.map((m) => m.teamId),
    leaderTeamIds: memberships.filter((m) => m.role === 'leader').map((m) => m.teamId),
    fieldworkOrgId: fieldwork?.orgId ?? null,
    fieldworkRole: fieldwork?.role ?? null,
  };
}

/**
 * 실사 계정의 소속 업체·역할 — **활성 업체일 때만** 돌려준다.
 *
 * 종료된 업체 소속이면 null 이라 판정이 전부 닫힌다. 계정 상태와 별개 축이다: 재직 중인
 * 계정이라도 업체가 닫혔으면 그 업체의 설문을 계속 볼 이유가 없다(티켓 24 가 재활성화를
 * 막지만, 종료 시점에 이미 재직 중이던 계정은 없어도 방어선을 하나로 두지 않는다).
 */
async function loadFieldworkAffiliation(
  userId: string,
): Promise<{ orgId: string; role: FieldworkRole } | null> {
  const [row] = await db
    .select({ orgId: users.fieldworkOrgId, role: users.fieldworkRole })
    .from(users)
    .innerJoin(fieldworkOrgs, eq(fieldworkOrgs.id, users.fieldworkOrgId))
    .where(and(eq(users.id, userId), eq(fieldworkOrgs.status, 'active')))
    .limit(1);
  return row?.orgId && row.role ? { orgId: row.orgId, role: row.role } : null;
}

/**
 * 설문 하나에 대한 접근 판정을 DB 에서 읽어 만든다 — capability + 게스트 탭.
 *
 * 삭제된 설문(deletedAt)은 없는 것으로 본다 — 복구 경로는 티켓 17 이 자기 관문으로 연다.
 *
 * 참여 행은 **같은 쿼리에서** LEFT JOIN 으로 읽는다(티켓 18). 따로 조회하면 관문이 도는
 * 모든 표면에서 왕복이 하나씩 늘고, 그 비용을 아끼려 캐시를 두면 초대를 뺀 직후에도 잠깐
 * 통과하는 창이 생긴다.
 */
export async function loadSurveyAccess(
  actor: Actor,
  surveyId: string,
): Promise<SurveyAccess> {
  // 링크 주체는 참여 행도 파생 시야도 없어 설문 행 하나만 읽는다 — 계정 경로의 조인·EXISTS
  // 를 태우면 쓰지도 않을 값을 매 요청 치른다.
  if (isLinkActor(actor)) return loadLinkSurveyAccess(actor, surveyId);
  const user = actor;
  // 주체를 **먼저** 읽는다 — 실사 팀장의 파생 시야가 소속 업체를 조건으로 삼으므로, 그 값이
  // 있어야 아래 EXISTS 를 세울 수 있다. 왕복 수는 그대로다(내부는 멤버십, 실사는 업체·역할).
  const subject = await loadAccountAccessSubject(user);

  const [row] = await db
    .select({
      id: surveys.id,
      teamId: surveys.teamId,
      visibility: surveys.visibility,
      ownerUserId: surveys.ownerUserId,
      assignmentStatus: surveys.assignmentStatus,
      isPaused: surveys.isPaused,
      isClosed: surveyClosedColumn,
      participantKind: surveyParticipants.kind,
      guestTabs: surveyParticipants.guestTabs,
      participantAccessLevel: surveyParticipants.accessLevel,
      // **실사 팀장에게만 켜지는 칸.** 내부·게스트 요청에는 상수 false 라 서브쿼리가 아예
      // 실행 계획에 들어가지 않는다 — 관문은 전 요청이 지나는 자리라 남의 축의 비용을
      // 짊어지면 안 된다.
      fieldworkOrgInvited: fieldworkOrgInvitedColumn(subject),
      // **팀장에게만 켜지는 칸.** 팀장이 아닌 요청에는 상수 false 라 서브쿼리가 실행 계획에
      // 들어가지 않는다 — 위 실사 칸과 같은 이유다.
      participantTeamLed: participantTeamLedColumn(subject),
    })
    .from(surveys)
    .leftJoin(surveyParticipants, participationJoin(user.id))
    .where(and(eq(surveys.id, surveyId), isNull(surveys.deletedAt)))
    .limit(1);
  if (!row) throw new SurveyAccessError('not_found');

  const participation = toParticipation(
    row.participantKind,
    row.guestTabs,
    row.participantAccessLevel,
  );
  return resolveSurveyAccess(subject, row, participation, {
    fieldworkOrgInvited: row.fieldworkOrgInvited,
    participantTeamLed: row.participantTeamLed,
  });
}

/**
 * 링크 주체의 판정 — 설문 행 하나만 읽는다 (ADR-0026).
 *
 * 삭제된 설문은 계정 경로와 같은 이유로 없는 것으로 본다. 링크 행 자체의 유효성(비밀번호
 * 표식·종료)은 이 코어의 관심이 아니다 — 그것은 세션을 세우는 자리가 이미 확인했고, 여기는
 * 「그 주체가 이 설문에서 무엇을 할 수 있는가」만 답한다.
 */
async function loadLinkSurveyAccess(actor: LinkActor, surveyId: string): Promise<SurveyAccess> {
  const [row] = await db
    .select({
      id: surveys.id,
      teamId: surveys.teamId,
      visibility: surveys.visibility,
      ownerUserId: surveys.ownerUserId,
      assignmentStatus: surveys.assignmentStatus,
      isPaused: surveys.isPaused,
      isClosed: surveyClosedColumn,
    })
    .from(surveys)
    .where(and(eq(surveys.id, surveyId), isNull(surveys.deletedAt)))
    .limit(1);
  if (!row) throw new SurveyAccessError('not_found');
  return resolveSurveyAccess(actor, row);
}

/**
 * 이 설문에 **내 업체 소속원**이 초대돼 있는가 — 실사 팀장의 파생 시야 조건 (티켓 25).
 *
 * 팀장이 아니거나 실사가 아니면 상수 false 를 돌려준다. 조건을 코어가 아니라 여기서 거는
 * 이유는 비용이다 — 이 컬럼은 관문이 도는 **모든** 요청의 SELECT 에 실리므로, 서브쿼리를
 * 무조건 세우면 내부 사용자 전원이 실사 축의 값을 치른다.
 *
 * 조인 조건이 **업체**인 것이 파생 시야의 경계다. 초대는 개인 단위지만 팀장이 보는 범위는
 * 업체 단위이고(ADR-0019), 여기서 업체를 빼면 타 업체 설문이 그대로 넘어온다.
 *
 * 소속원의 `status='active'` 를 함께 보는 것도 계약이다 — 초대 행은 계정 상태를 따라 지워지지
 * 않으므로(퇴사가 멤버십을 지우지 않는 것과 같다), 조건이 없으면 아무도 뛰지 않는 설문이
 * 팀장 시야에 계속 서 있는다. 홈 목록(read-models/fieldwork-surveys)도 같은 조건을 건다.
 *
 */
function fieldworkOrgInvitedColumn(subject: AccountAccessSubject): SQL<boolean> {
  if (subject.fieldworkRole !== 'leader' || subject.fieldworkOrgId === null) {
    return sql<boolean>`false`;
  }
  // 별칭이 필요한 이유는 바깥 쿼리가 이미 두 테이블을 **다른 뜻으로** 쓰고 있어서다
  // (내 초대 행 / 나). 쿼리 빌더로 세우면 컬럼이 tsc 관할로 남는다 — raw 문자열이면
  // 컬럼 이름이 바뀌어도 런타임에야 드러난다.
  const invite = alias(surveyParticipants, 'org_invite');
  const colleague = alias(users, 'org_colleague');
  const invited = db
    .select({ one: sql`1` })
    .from(invite)
    .innerJoin(colleague, eq(colleague.id, invite.userId))
    .where(
      and(
        eq(invite.surveyId, surveys.id),
        eq(invite.kind, 'fieldwork'),
        eq(colleague.fieldworkOrgId, subject.fieldworkOrgId),
        eq(colleague.status, 'active'),
      ),
    );
  return sql<boolean>`${exists(invited)}`;
}

/**
 * 이 설문에 **내가 팀장인 팀의 팀원**이 참여자로 초대돼 있는가 — 초대의 팀장 전파.
 *
 * 위 실사 칸과 같은 구조이고 조인 조건만 업체 대신 **내가 팀장인 팀**이다. 팀장이 아니면
 * 상수 false 를 돌려준다 — 이 컬럼도 관문이 도는 모든 요청의 SELECT 에 실리므로, 무조건
 * 세우면 팀장이 아닌 전원이 이 축의 비용을 치른다.
 *
 * 세 조건이 경계를 만든다.
 *  - `kind='member'` — 게스트·실사 참여 행은 전파하지 않는다(그 계정들에는 팀이 없다).
 *  - 팀원의 `status='active'` — 참여 행은 계정 상태를 따라 지워지지 않으므로, 조건이 없으면
 *    퇴사자의 옛 초대가 팀장 시야에 영구히 남는다.
 *  - 팀원 소속 팀의 `status='active'` — 해산된 팀의 멤버십은 유효 소속이 아니다(ADR-0011).
 *    `leaderTeamIds` 자체가 이미 활성 팀만 담지만, 조인 쪽도 함께 본다: 대상 팀원이 그 팀에
 *    **지금** 속해 있는가를 묻는 자리라 같은 술어를 두 번 세우는 편이 안전하다.
 *
 * 자기 자신은 따로 뺄 필요가 없다 — 본인이 초대됐으면 참여자 분기가 먼저 서서 이 값을 보지
 * 않는다.
 */
function participantTeamLedColumn(subject: AccountAccessSubject): SQL<boolean> {
  if (subject.userType !== 'internal' || subject.leaderTeamIds.length === 0) {
    return sql<boolean>`false`;
  }
  // 바깥 쿼리가 survey_participants·users 를 이미 다른 뜻으로 쓰고 있어 별칭이 필요하다
  // (내 초대 행 / 소유자). 빌더로 세우면 컬럼이 tsc 관할로 남는다.
  const invite = alias(surveyParticipants, 'team_invite');
  const teammate = alias(users, 'team_invitee');
  const membership = alias(teamMembers, 'team_invitee_membership');
  const team = alias(teams, 'team_invitee_team');
  const invited = db
    .select({ one: sql`1` })
    .from(invite)
    .innerJoin(teammate, eq(teammate.id, invite.userId))
    .innerJoin(membership, eq(membership.userId, invite.userId))
    .innerJoin(team, and(eq(team.id, membership.teamId), eq(team.status, 'active')))
    .where(
      and(
        eq(invite.surveyId, surveys.id),
        eq(invite.kind, 'member'),
        eq(teammate.status, 'active'),
        inArray(membership.teamId, [...subject.leaderTeamIds]),
      ),
    );
  return sql<boolean>`${exists(invited)}`;
}

/** 위의 capability 축만 필요한 호출부용 — 표면 대부분이 이쪽이다. */
export async function loadSurveyCapabilities(
  actor: Actor,
  surveyId: string,
): Promise<ReadonlySet<SurveyCapability>> {
  return (await loadSurveyAccess(actor, surveyId)).capabilities;
}

/** 설문 행에 이 사람의 참여 행을 잇는 조인 조건 — 단건·배치 로더가 같은 것을 쓴다. */
function participationJoin(userId: string) {
  return and(
    eq(surveyParticipants.surveyId, surveys.id),
    eq(surveyParticipants.userId, userId),
  );
}

/** 조인 결과(없으면 null)를 판정 입력으로 옮긴다. */
function toParticipation(
  kind: SurveyParticipantKind | null,
  guestTabs: SurveyGuestTabs | null,
  accessLevel: SurveyParticipantAccessLevel | null,
): SurveyParticipation | null {
  return kind ? { kind, guestTabs, accessLevel } : null;
}

/**
 * capability 요구에 대한 거부 사유 — 순수 함수 (티켓 09).
 *
 * 볼 수조차 없는(survey.view 없음) 설문은 존재를 알리지 않는다: 없는 설문과 같은
 * not_found 다. 사유가 갈리면 id 스캔으로 타 팀 설문의 존재가 확인된다. forbidden 은
 * "보이는 설문에서 그 작업만 못 한다"(참여자의 발행 등)에만 쓴다. 이 구분을 호출부마다
 * 다시 쓰면 한 표면만 존재를 흘리게 되므로 여기가 유일한 정본이다.
 */
export function denialReasonFor(
  capabilities: ReadonlySet<SurveyCapability>,
  capability: SurveyCapability,
): 'not_found' | 'forbidden' | null {
  if (!capabilities.has('survey.view')) return 'not_found';
  if (!capabilities.has(capability)) return 'forbidden';
  return null;
}

/**
 * 관문 — 이 capability 가 없으면 통과시키지 않는다.
 *
 * 거부 사유는 denialReasonFor 가 정한다 — not_found 는 "없거나 볼 수 없음"(존재 은닉),
 * forbidden 은 "보이지만 그 작업 권한 없음". 화면·procedure 는 사유를 자기 표면의
 * 코드(notFound()·NOT_FOUND/FORBIDDEN)로 옮기기만 한다.
 */
export async function assertSurveyCapability(
  actor: Actor,
  surveyId: string,
  capability: SurveyCapability,
): Promise<void> {
  const caps = await loadSurveyCapabilities(actor, surveyId);
  const denial = denialReasonFor(caps, capability);
  if (denial) throw new SurveyAccessError(denial);
}

/**
 * 여러 설문의 capability 를 한 왕복으로 판정한다 (티켓 12).
 *
 * 「설문 담기」처럼 한 요청이 N 건을 검사하는 표면이 assertSurveyCapability 를 루프로 부르면
 * 설문마다 설문 행 조회 + 멤버십 조회가 따로 돈다(200건이면 400 왕복). 판정 자체는
 * resolveSurveyCapabilities 라는 **순수 함수**라, 주체를 한 번 싣고 대상 행을 한 번에 읽으면
 * 결과가 완전히 같으면서 왕복은 2회다.
 *
 * 없는 설문·삭제된 설문의 id 는 맵에 담기지 않는다 — 호출부가 `?? EMPTY` 로 받으면
 * denialReasonFor 가 not_found 를 돌려주므로 "없음" 과 "볼 수 없음" 이 같은 결론이 된다.
 *
 * **실사 팀장의 파생 시야는 여기서 서지 않는다**(티켓 25). 단건 로더가 설문마다 세우는
 * `fieldworkOrgInvited` 를 배치는 계산하지 않으므로 팀장은 초대된 설문만 통과한다 — 즉
 * 결과가 **좁은 쪽으로** 틀린다(거부이지 누출이 아니다). 오늘 배치의 유일한 소비자는 설문
 * 담기이고 그것이 요구하는 `surveyGroup.manage` 는 실사 열에 없어 도달 자체가 없다.
 * 실사가 지나는 배치 표면이 생기면 이 자리에 축을 함께 세울 것 — 조용히 「팀장만 안 되는」
 * 화면이 된다.
 */
export async function loadSurveyCapabilitiesBatch(
  actor: Actor,
  surveyIds: readonly string[],
): Promise<Map<string, ReadonlySet<SurveyCapability>>> {
  const result = new Map<string, ReadonlySet<SurveyCapability>>();
  if (surveyIds.length === 0) return result;

  const ids = [...new Set(surveyIds)];
  const target = {
    id: surveys.id,
    teamId: surveys.teamId,
    visibility: surveys.visibility,
    ownerUserId: surveys.ownerUserId,
    assignmentStatus: surveys.assignmentStatus,
    isPaused: surveys.isPaused,
    isClosed: surveyClosedColumn,
  };
  const where = and(inArray(surveys.id, ids), isNull(surveys.deletedAt));

  // 링크 주체는 참여 행이 없어 조인 자체가 없다 — 판정은 설문 일치·중단·배치 대기뿐이다.
  if (isLinkActor(actor)) {
    const linkSubject = await loadAccessSubject(actor);
    for (const row of await db.select(target).from(surveys).where(where)) {
      result.set(row.id, resolveSurveyCapabilities(linkSubject, row));
    }
    return result;
  }

  const subject = await loadAccountAccessSubject(actor);

  const rows = await db
    .select({
      ...target,
      participantKind: surveyParticipants.kind,
      guestTabs: surveyParticipants.guestTabs,
      participantAccessLevel: surveyParticipants.accessLevel,
    })
    .from(surveys)
    .leftJoin(surveyParticipants, participationJoin(actor.id))
    .where(where);

  for (const row of rows) {
    result.set(
      row.id,
      resolveSurveyCapabilities(
        subject,
        row,
        toParticipation(row.participantKind, row.guestTabs, row.participantAccessLevel),
      ),
    );
  }
  return result;
}

/** 빈 capability 집합 — 존재하지 않는 설문의 판정 입력. */
const NO_CAPABILITIES: ReadonlySet<SurveyCapability> = new Set();

/**
 * 배치 관문 — 설문 전부가 요구 capability 를 **모두** 가져야 통과한다.
 *
 * 하나라도 막히면 그 자리에서 던진다. 부분 성공을 허용하면 "N개 중 3개만 담겼다" 는 상태를
 * 화면이 표현할 수 없고, 담기는 트랜잭션 하나라 실제로도 전부 아니면 전무다.
 *
 * 빈 목록은 **통과가 아니라 거부**다. 검사 루프가 0회 돌아 조용히 통과하면 단건 관문
 * (대상이 없으면 not_found)과 기본값 방향이 반대가 되고, 앞으로 입력에 `.min(1)` 을 빠뜨린
 * 표면이 하나 생기는 순간 빈 요청이 관문을 지나 서비스까지 들어간다. fail-open 은 리뷰에서
 * 눈에 띄지 않으므로 코어에서 닫는다.
 */
export async function assertSurveyCapabilityBatch(
  actor: Actor,
  surveyIds: readonly string[],
  capabilities: readonly SurveyCapability[],
): Promise<void> {
  if (surveyIds.length === 0) throw new SurveyAccessError('not_found');

  const caps = await loadSurveyCapabilitiesBatch(actor, surveyIds);
  for (const surveyId of surveyIds) {
    const own = caps.get(surveyId) ?? NO_CAPABILITIES;
    for (const capability of capabilities) {
      const denial = denialReasonFor(own, capability);
      if (denial) throw new SurveyAccessError(denial);
    }
  }
}
