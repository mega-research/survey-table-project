// 워크스페이스 계약 — 팀·멤버십 어휘 SSOT (역할 모델 v2 티켓 06).
// DB 스키마($type<>)·서버·UI 가 공유하는 어휘 — 런타임 의존 없음(리터럴 상수·순수 술어 제외).
// 같은 폴더의 workspace-io.ts — 서버와 UI 사이 RPC 입출력.

// ─────────────────────────────────────────────────────────────────────────────
// teams.status — 팀 수명 (SSOT)
// ─────────────────────────────────────────────────────────────────────────────
//
// 해산은 행 삭제가 아니라 archived 전환이다(ADR-0011). archived 팀의 멤버십 행은 감사용으로
// 남지만 **유효 소속으로 계산하지 않는다** — 해산 즉시 팀원은 미배치가 된다.

export const teamStatusValues = ['active', 'archived'] as const;
export type TeamStatus = (typeof teamStatusValues)[number];

// ─────────────────────────────────────────────────────────────────────────────
// teams.kind — 팀 종류 (SSOT, 0139)
// ─────────────────────────────────────────────────────────────────────────────
//
// **화면 표시 하나를 위한 값이다** — 실사팀 범위의 사이드바만 「참여 중」을 주인공으로 그린다.
// 권한 판정(capability 코어·작업 범위·관문)은 이 값을 읽지 않는다. 실사원이 다른 팀 설문을
// 여는 길은 여전히 참여자 초대 하나다(「실사팀은 그냥 팀」 — 표시만 갈린다).

export const teamKindValues = ['standard', 'fieldwork'] as const;
export type TeamKind = (typeof teamKindValues)[number];

export const TEAM_KIND_LABEL: Record<TeamKind, string> = {
  standard: '일반 팀',
  fieldwork: '실사팀',
};

// ─────────────────────────────────────────────────────────────────────────────
// team_members.role — 팀 역할 (SSOT)
// ─────────────────────────────────────────────────────────────────────────────
//
// 팀장은 자기 팀의 멤버 관리(추가·역할 변경·제외·직책)를 할 수 있고, 팀원은 못 한다.
// 팀에 게스트 역할은 없다 — 게스트는 설문 단위 개념이다(스펙 §5).

export const teamRoleValues = ['leader', 'member'] as const;
export type TeamRole = (typeof teamRoleValues)[number];

/** 화면 표기. 서버 어휘와 UI 문구를 한 자리에서 잇는다. */
export const TEAM_ROLE_LABEL: Record<TeamRole, string> = {
  leader: '팀장',
  member: '팀원',
};

// ─────────────────────────────────────────────────────────────────────────────
// team_lifecycle_events — 팀 감사 어휘 (팀 자체 + 멤버 구성)
// ─────────────────────────────────────────────────────────────────────────────
//
// 멤버 사건까지 한 테이블에 남기는 이유는 제외가 team_members 행을 지우기 때문이다 —
// 감사 행이 없으면 "누가 언제 누구를 뺐는가" 가 어디에도 남지 않는다.
// dissolve 는 티켓 13 이 쓴다. 어휘를 지금 함께 두는 이유는 CHECK 제약이 이미 값을 알고
// 있어서다 — 나중에 값을 늘리려면 마이그레이션이 또 필요하다.

export const teamLifecycleActionValues = [
  'create',
  'rename',
  'dissolve',
  'member_add',
  'member_role',
  'member_remove',
  'kind_change',
] as const;
export type TeamLifecycleAction = (typeof teamLifecycleActionValues)[number];

/**
 * 감사 행의 metadata JSONB.
 *
 * 팀 이름·역할은 바뀌므로 사건 시점의 값을 함께 남긴다 — 나중에 teams·team_members 를
 * 조인하면 지금 값만 보이고 "그때 무엇이 어떻게 바뀌었는가" 를 알 수 없다.
 */
export interface TeamLifecycleMetadata {
  teamName?: string;
  previousName?: string;
  /** kind_change 의 전후 종류. */
  kind?: TeamKind;
  previousKind?: TeamKind;
  /** 멤버 사건의 역할 — member_add 는 to 만, member_role 은 from·to 둘 다. */
  fromRole?: TeamRole;
  toRole?: TeamRole;
  /**
   * 해산 시점의 규모 — 팀원 수와 배치 대기로 넘어간 설문 수 (티켓 13).
   *
   * 트랜잭션 **안에서** 잰 값이다. 화면이 확인 모달에 보여준 숫자는 그 사이 바뀔 수 있으므로
   * 기록에 남는 것은 이쪽이다. team_members 행은 감사용으로 남지만 설문은 teamId 를 잃어
   * 사후에 "그때 몇 건이었나" 를 되짚을 방법이 없다.
   */
  memberCount?: number;
  surveyCount?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// 팀 관리 권한 — 화면과 서버가 함께 보는 술어
// ─────────────────────────────────────────────────────────────────────────────

/** 이 사람이 그 팀의 멤버 관리를 할 수 있는가 — 해당 팀 팀장 또는 슈퍼어드민. */
export function canManageTeamMembers(
  actor: { isSuperadmin: boolean },
  membershipRole: TeamRole | null,
): boolean {
  return actor.isSuperadmin || membershipRole === 'leader';
}

/**
 * 팀 자체(이름·설명·생성·해산)를 다룰 수 있는가 — 슈퍼어드민만.
 *
 * 팀 이름은 전체 조직 경로다(ADR-0008). 조직 구조를 바꾸는 일이라 팀장에게 열지 않는다 —
 * 팀장이 다루는 것은 자기 팀의 사람이지 조직도가 아니다.
 */
export function canManageTeamSettings(actor: { isSuperadmin: boolean }): boolean {
  return actor.isSuperadmin;
}

/**
 * 타 팀 active 멤버를 이 팀에 **겸직으로** 들일 수 있는가 — 슈퍼어드민만.
 *
 * 팀장의 pull 은 미배치 사용자 전용이다(`CrossTeamAssignmentError`) — 열어 주면 팀장이 남의
 * 팀 사람을 마음대로 데려간다. 강제의 정본은 `assertMemberAssignable` 이고 이 술어는 **검색
 * 후보와 화면 문구**가 그 경계를 같은 값으로 보게 하는 자리다. 셋이 갈리면 「검색은 되는데
 * 추가하면 거부」 또는 그 반대가 된다.
 *
 * 겸직은 **이동이 아니다** — 기존 멤버십을 지우지 않는다. 이동이 필요하면 「제외」 → 「추가」
 * 두 걸음이고, 그 경로에만 마지막 팀장·소유 설문 가드가 붙어 있다.
 */
export function canPullCrossTeamMember(actor: { isSuperadmin: boolean }): boolean {
  return actor.isSuperadmin;
}

// ─────────────────────────────────────────────────────────────────────────────
// fieldwork_orgs.status — 실사 업체 수명 (SSOT, 티켓 24)
// ─────────────────────────────────────────────────────────────────────────────
//
// 업체는 **워크스페이스가 아니다**(ADR-0019) — 설문을 소유하지 않고 팀 멤버십을 만들지
// 않으며 재배치 목적지가 될 수 없다. 이름·상태만 갖는 가벼운 경계 엔티티이고, 하는 일은
// 「이 실사 계정이 어느 업체 사람인가」 하나뿐이다. 그 경계가 없으면 실사 팀장의 파생
// 시야(티켓 25)가 타 업체 설문까지 넘친다.
//
// 종료도 팀과 같은 판단이다 — 행을 지우지 않고 archived 로 내린다. 소속 계정이 계보로
// 남아 있어야 「누가 어느 업체 사람이었는가」를 되짚을 수 있다.

export const fieldworkOrgStatusValues = ['active', 'archived'] as const;
export type FieldworkOrgStatus = (typeof fieldworkOrgStatusValues)[number];

// 관리 권한은 술어가 아니라 **베이스**가 진다 — 표면 전수가 `superadmin` 이라 판정이 한 줄도
// 필요 없다(팀장에게도, 실사 팀장에게도 열지 않는다: 업체 목록은 협력사 명부라 한 업체
// 사람에게 열면 경쟁 업체의 존재와 인원이 드러난다). 팀처럼 `canManage*` 술어를 두지 않는
// 이유가 그것이다 — 저쪽은 팀장도 지나는 표면이 있어 술어가 필요했다.

// ─────────────────────────────────────────────────────────────────────────────
// surveys.visibility — 설문 공개 범위 (SSOT, 티켓 07)
// ─────────────────────────────────────────────────────────────────────────────
//
// v2 에서 invite_only 의 뜻이 바뀌었다(스펙 §3) — "소유 팀 **팀원에게만** 숨김"이다.
// 소유자·참여자·소유 팀 팀장·슈퍼어드민은 팀 공개와 완전히 같게 동작한다. v1 처럼
// 팀장까지 막으면 팀장이 자기 팀 설문을 관리할 수 없어 승계·해산이 잠긴다.

export const surveyVisibilityValues = ['team', 'invite_only'] as const;
export type SurveyVisibility = (typeof surveyVisibilityValues)[number];

/**
 * 화면 표기 (.pen FLOW 4-2 세그먼트, 티켓 16) — `TEAM_ROLE_LABEL` 과 같은 자리에 둔다.
 *
 * 여기가 SSOT 인 이유는 이 어휘를 그리는 화면이 서로 다른 feature 묶음에 흩어져 있어서다
 * (공유 설정은 survey-builder, 재배치 센터는 workspace — 둘은 서로 import 할 수 없다).
 * 실제로 재배치 센터가 `team` 을 「팀 전체」로 적어, 같은 컬럼이 화면마다 다른 말로 보였다.
 * 「팀 전체」는 시스템 전체 보기(메가리서치)와 헷갈리므로 쓰지 않는다.
 */
export const SURVEY_VISIBILITY_LABEL: Record<SurveyVisibility, string> = {
  team: '팀 공개',
  invite_only: '초대된 멤버만',
};

// ─────────────────────────────────────────────────────────────────────────────
// survey_participants.kind — 설문 단위 부여의 종류 (SSOT, 티켓 18)
// ─────────────────────────────────────────────────────────────────────────────
//
// 한 테이블에 셋을 담는 이유는 **설문 단위 부여**라는 한 가지 사실을 말하기 때문이다
// (스펙 §9). 저장소를 셋으로 나누면 「이 설문에 누가 초대돼 있는가」를 묻는 데 세 번
// 조인해야 하고, 공유 모달 한 화면이 그 셋을 한꺼번에 그린다.
//
// - member    참여자(internal) — 티켓 18. 열람·편집·운영·삭제까지, 발행·공유 관리·이전 제외.
// - guest     클라이언트 계정 — 티켓 21 이 실제 판정을 붙인다(탭 화이트리스트는 guestTabs).
// - fieldwork 실사 계정 — 티켓 24~27.
//
// **kind 와 users.userType 의 정합은 서비스가 지킨다**(스펙 §9). DB CHECK 로 못 거는 이유는
// 두 테이블에 걸친 조건이라서다 — guest 계정을 member 로 초대하면 capability 코어의 계정
// 유형 게이트가 어차피 전부 거부하지만, 그 전에 입구에서 막아야 「추가됐는데 아무것도 안
// 되는」 유령 행이 안 생긴다.

export const surveyParticipantKindValues = ['member', 'guest', 'fieldwork'] as const;
export type SurveyParticipantKind = (typeof surveyParticipantKindValues)[number];

/** 화면 표기 — .pen FLOW 4-2 의 필 라벨. */
export const SURVEY_PARTICIPANT_KIND_LABEL: Record<SurveyParticipantKind, string> = {
  member: '참여자',
  guest: '게스트',
  fieldwork: '실사원',
};

/**
 * 참여자(kind='member') 권한 등급 — 0123.
 *
 * - full    참여자 열 전부(열람·편집·운영·응답 상세·컨택·메일·export·삭제).
 * - limited 참여자 열과 팀원 열의 교집합(열람·편집·초대·현황·분석).
 *
 * 등급은 **초대한 사람**이 정한다 — 초대자가 참여자 열 전부를 갖고 있지 않으면 limited 다.
 * 팀 공개 설문의 팀원이 자기 자신이나 동료를 초대해 응답 원문·export 를 얻던 우회를 막는다.
 */
export const surveyParticipantAccessLevelValues = ['full', 'limited'] as const;
export type SurveyParticipantAccessLevel = (typeof surveyParticipantAccessLevelValues)[number];

/**
 * 게스트에게 열리는 현황 탭 화이트리스트 (kind='guest' 전용, 티켓 21).
 *
 * 어휘가 컬럼과 같은 자리에 사는 이유는 `survey_participants.guest_tabs` 가 이 모양을
 * `$type<>` 로 참조하기 때문이다 — JSONB 라 마이그레이션은 없어도 읽는 쪽 정규화가 두 벌이
 * 되면 「체크는 했는데 안 열리는」 탭이 생긴다(스펙 §5, .pen 4-2 칩 4종).
 *
 * 메일 탭은 **선택지에 없다** — 게스트에게 항상 차단이라 어휘에 넣으면 화면이 체크박스를
 * 그릴 수 있게 된다. 열 수 없는 것은 어휘에도 없다.
 */
export interface SurveyGuestTabs {
  overview: boolean;
  progressReport: boolean;
  contactsMasked: boolean;
  quota: boolean;
}

/** 체크박스 순서의 정본 — .pen 4-2 의 칩 4종. */
export const surveyGuestTabValues = [
  'overview',
  'progressReport',
  'contactsMasked',
  'quota',
] as const;
export type SurveyGuestTab = (typeof surveyGuestTabValues)[number];

/** 화면 표기 — 어휘와 문구를 한 자리에서 잇는다(TEAM_ROLE_LABEL 과 같은 규약). */
export const SURVEY_GUEST_TAB_LABEL: Record<SurveyGuestTab, string> = {
  overview: '응답 현황',
  progressReport: '진척 보고',
  // 화면 이름에 「마스킹」을 적지 않는다 — 고객사가 보는 탭 이름이다(2026-10-12). 개인정보가
  // 가려진다는 사실은 그 화면의 안내 문구가 말한다. 어휘 키(`contactsMasked`)는 그대로다.
  contactsMasked: '조사 대상',
  quota: '쿼터 현황',
};

/**
 * 부여 직후의 기본값 — **응답 현황 하나뿐**이다(스펙 §5 표).
 *
 * 전부 켠 채로 시작하지 않는 것이 요점이다. 클라이언트에게 열어 줄 것은 담당 연구원이
 * 매번 고르는 값이지, 빼는 것을 잊으면 새는 값이 아니다.
 */
export const DEFAULT_SURVEY_GUEST_TABS: SurveyGuestTabs = {
  overview: true,
  progressReport: false,
  contactsMasked: false,
  quota: false,
};

/** 아무 탭도 열리지 않은 상태 — 부여가 없는 주체의 판정 결과. */
export const NO_SURVEY_GUEST_TABS: SurveyGuestTabs = {
  overview: false,
  progressReport: false,
  contactsMasked: false,
  quota: false,
};

/**
 * JSONB 컬럼 값 → 탭 화이트리스트 (로더 정규화, 드리프트 흡수).
 *
 * 두 방향을 각각 다르게 접는다.
 *  - **컬럼이 비어 있으면**(NULL·비객체) 기본값이다. kind='guest' 행은 언제나 네 키를 다
 *    쓰고 들어오므로, 비어 있는 것은 옛 행이거나 손으로 넣은 행이다 — 그 경우의 계약은
 *    「기본은 응답 현황만」이다.
 *  - **객체인데 키가 없으면 false** 다. 나중에 탭을 늘렸을 때 옛 행이 새 탭을 자동으로
 *    얻으면 안 된다 — 부여는 늘 명시여야 한다.
 *
 * 호출부가 `?.` 로 덧대지 않도록 여기서 한 번에 정규화한다(JSONB 드리프트 관례).
 */
export function normalizeSurveyGuestTabs(raw: unknown): SurveyGuestTabs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SURVEY_GUEST_TABS };
  }
  const source = raw as Record<string, unknown>;
  const tabs = { ...NO_SURVEY_GUEST_TABS };
  for (const tab of surveyGuestTabValues) tabs[tab] = source[tab] === true;
  return tabs;
}

/**
 * 클라이언트 링크의 화면 칩 (ADR-0029, `.scratch/client-link-response-list`).
 *
 * 옛 게스트 계정 어휘(`SurveyGuestTabs`)에 셋을 더한 **별개 어휘**다. 게스트 쪽에 더하지 않은
 * 이유는 그 어휘를 쓰는 `/guest` 콘솔이 입구가 닫힌 철거 대상이라서다 — 같은 어휘면 새 칸이
 * 거기에도 생겨 화면을 함께 고쳐야 한다. 넷을 그대로 품으므로 게스트 탭을 받는 화면 조각
 * (탭 줄·착지 규칙)에는 이 값을 그대로 넘길 수 있다.
 *
 *  - `preview` — 설문 보기. 끄면 화면 머리의 버튼과 미리보기 주소가 함께 닫힌다.
 *  - `overviewDetail` — 응답 현황의 상세 카드(일자별 표·응답시간·이탈 위치·체류시간).
 *    탭이 아니라 응답 현황에 딸린 표시 설정이다 — 페이지 관문이 묻지 않는다.
 *  - `responses` — 응답 내역(보기 전용, 서버 투영).
 *  - `responsesExport` — 응답 내역의 「엑셀 다운로드」(화면의 열 그대로). `responses` 에 딸린 칩.
 *  - `responseView` — 응답 내역 행마다 「조회」(응답 한 건, 답 원문). `responses` 에 딸린 칩.
 *    (`.scratch/client-link-response-extras` — 운영 보기 전용 고객 계정의 `allowExport`·`allowResponseView` 대응)
 *
 * 딸린 칩은 **부모와 AND** 로만 열린다 — 판정은 `isClientLinkTabOpen` 하나다.
 */
export interface ClientLinkTabs extends SurveyGuestTabs {
  preview: boolean;
  overviewDetail: boolean;
  responses: boolean;
  responsesExport: boolean;
  responseView: boolean;
}

/** 칩 순서의 정본 — 공유 설정의 클라이언트 블록이 이 순서로 그린다. */
export const clientLinkTabValues = [
  'overview',
  'overviewDetail',
  'progressReport',
  'contactsMasked',
  'quota',
  'responses',
  'responsesExport',
  'responseView',
  'preview',
] as const satisfies ReadonlyArray<keyof ClientLinkTabs>;
export type ClientLinkTab = (typeof clientLinkTabValues)[number];

/**
 * 딸린 칩 → 부모 칩. 딸린 칩은 부모가 꺼지면 값과 무관하게 닫힌다(값은 지우지 않는다 — 부모를 다시
 * 켜면 연구원이 두었던 대로 돌아온다). 공유 설정의 칩 잠금도 이 표를 읽는다.
 */
export const CLIENT_LINK_TAB_PARENT: Partial<Record<ClientLinkTab, ClientLinkTab>> = {
  overviewDetail: 'overview',
  responsesExport: 'responses',
  responseView: 'responses',
};

/** 이 칩이 지금 열려 있는가 — 자기 값 ∧ 부모 값. 관문·화면·버튼이 이 함수 하나로 묻는다. */
export function isClientLinkTabOpen(tabs: ClientLinkTabs, tab: ClientLinkTab): boolean {
  const parent = CLIENT_LINK_TAB_PARENT[tab];
  return tabs[tab] && (parent === undefined || tabs[parent]);
}

export const CLIENT_LINK_TAB_LABEL: Record<ClientLinkTab, string> = {
  ...SURVEY_GUEST_TAB_LABEL,
  overviewDetail: '상세 통계',
  responses: '응답 내역',
  responsesExport: '엑셀 다운로드',
  responseView: '응답 조회',
  preview: '설문 보기',
};

/**
 * 새 링크의 기본값 — 응답 현황 · 상세 통계 · 설문 보기.
 *
 * 설문 보기와 상세 통계가 켜진 채 시작하는 것은 이 칩이 생기기 전의 동작을 그대로 잇기
 * 위해서다(2026-10-27 결정). 응답 내역은 새로 여는 데이터라 명시로만 열린다.
 */
export const DEFAULT_CLIENT_LINK_TABS: ClientLinkTabs = {
  ...DEFAULT_SURVEY_GUEST_TABS,
  overviewDetail: true,
  responses: false,
  responsesExport: false,
  responseView: false,
  preview: true,
};

/** 아무 칩도 켜지지 않은 상태. */
export const NO_CLIENT_LINK_TABS: ClientLinkTabs = {
  ...NO_SURVEY_GUEST_TABS,
  overviewDetail: false,
  responses: false,
  responsesExport: false,
  responseView: false,
  preview: false,
};

/**
 * JSONB 컬럼 값 → 클라이언트 링크 칩 (로더 정규화). 규칙은 게스트 쪽과 같다 — 컬럼이 비어
 * 있으면 기본값, **객체인데 키가 없으면 false**. 그래서 칩이 생기기 전의 행은 0144 가 설문
 * 보기·상세 통계를 채워 둔다(채우지 않으면 두 칸이 조용히 꺼진다).
 */
export function normalizeClientLinkTabs(raw: unknown): ClientLinkTabs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_CLIENT_LINK_TABS };
  }
  const source = raw as Record<string, unknown>;
  const tabs = { ...NO_CLIENT_LINK_TABS };
  for (const tab of clientLinkTabValues) tabs[tab] = source[tab] === true;
  return tabs;
}

/**
 * 클라이언트 링크 응답 내역의 열 설정 — `survey_access_links.client_response_columns` 문서
 * (`.scratch/client-link-response-list` 티켓 04, 0148).
 *
 * 키는 내부 응답 내역의 열 키(`sys.*`·`entry.*`·`attrs.*`·`answer.*`)와 같은 어휘이고 순서가 곧 열
 * 순서다. 라벨은 저장하지 않는다 — 렌더 시점에 내부 응답 내역의 라벨을 쓴다.
 *
 * `version` 은 낙관 잠금이다. 열은 순서가 있는 목록이라 칩처럼 「한 칸과 그 값」으로 받을 수 없어,
 * 낡은 화면의 저장이 남이 뺀 열을 되살리지 않게 저장마다 올리고 서버가 대조한다. `updated_at` 을
 * 쓰지 않는 이유는 탭 저장에도 바뀌어 거짓 충돌을 내기 때문이다(timestamptz 정밀도 함정도 있다).
 */
export interface ClientResponseColumns {
  version: number;
  keys: string[];
}

/** 응답 내역의 첫 열 — 언제나 있고 설정에서 뺄 수 없다(빈 표가 생기지 않는다). */
export const CLIENT_RESPONSE_FIRST_COLUMN_KEY = 'sys.idx';

/** 컬럼이 NULL 일 때의 열 — 순번 · 상태(진행 위치 포함) · 시작 · 종료 · 소요시간. */
export const DEFAULT_CLIENT_RESPONSE_COLUMN_KEYS: readonly string[] = [
  CLIENT_RESPONSE_FIRST_COLUMN_KEY,
  'sys.status',
  'sys.startedAt',
  'sys.completedAt',
  'sys.totalSeconds',
];

/**
 * JSONB 컬럼 값 → 열 설정 (로더 정규화). NULL·모양이 깨진 값은 기본 열 + version 0 이다.
 *
 * 여기서는 **모양만** 본다 — 키가 지금 허용되는가는 설문 구조에 달려 있어 읽는 쪽이 허용 판정으로
 * 한 번 더 거른다. 중복 키는 앞의 것만 남기고, 첫 열은 언제나 맨 앞에 둔다.
 */
export function normalizeClientResponseColumns(raw: unknown): ClientResponseColumns {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { version: 0, keys: [...DEFAULT_CLIENT_RESPONSE_COLUMN_KEYS] };
  }
  const source = raw as Record<string, unknown>;
  const version =
    typeof source['version'] === 'number' &&
    Number.isInteger(source['version']) &&
    source['version'] >= 0
      ? source['version']
      : 0;
  if (!Array.isArray(source['keys'])) {
    return { version, keys: [...DEFAULT_CLIENT_RESPONSE_COLUMN_KEYS] };
  }
  const rest = source['keys'].filter(
    (key): key is string => typeof key === 'string' && key !== CLIENT_RESPONSE_FIRST_COLUMN_KEY,
  );
  return { version, keys: [CLIENT_RESPONSE_FIRST_COLUMN_KEY, ...new Set(rest)] };
}

/**
 * 참여자를 **제외**할 수 있는가 — 화면과 서버가 함께 보는 술어 (스펙 §7·§11-5).
 *
 * 추가는 접근 가능한 내부인 누구나 할 수 있지만 제외는 소유자·소유 팀 팀장·슈퍼어드민뿐이다.
 * capability 로 물으면 `survey.manageAccess` 가 정확히 그 셋이라 여기서 역할을 다시 세지
 * 않는다 — 화면이 자기 표를 따로 들면 「목록엔 제외 버튼이 있는데 누르면 FORBIDDEN」이 된다.
 */
export function canRemoveSurveyParticipant(capabilities: ReadonlySet<SurveyCapability>): boolean {
  return capabilities.has('survey.manageAccess');
}

// ─────────────────────────────────────────────────────────────────────────────
// surveys.assignment_status — 팀 배치 상태 (SSOT, 티켓 07)
// ─────────────────────────────────────────────────────────────────────────────
//
// 가짜 기본 팀을 만들지 않기 위한 어휘다(ADR-0006). 팀 도입 이전 설문과 해산으로 팀을
// 잃은 설문은 team_id 가 NULL 인 채 assignment_pending 으로 서고, 재배치 센터(티켓 14)가
// 팀을 정해줄 때까지 슈퍼어드민 외에는 아무도 접근할 수 없다.
//
// DB CHECK 가 team_id 와의 정합을 강제한다 — assigned ↔ team_id NOT NULL,
// assignment_pending ↔ team_id NULL. 둘 중 하나만 바꾸는 쓰기는 DB 가 거부한다.

export const surveyAssignmentStatusValues = ['assigned', 'assignment_pending'] as const;
export type SurveyAssignmentStatus = (typeof surveyAssignmentStatusValues)[number];

// ─────────────────────────────────────────────────────────────────────────────
// surveys.ownership_status — 소유권 상태 (SSOT, 티켓 07)
// ─────────────────────────────────────────────────────────────────────────────
//
// succession_pending 은 소유자가 떠났는데 후임 후보가 없어 승계가 멈춘 상태다(스펙 §4).
// 어휘를 지금 두는 이유는 CHECK 제약이 값을 알고 있어야 해서다 — 나중에 값을 늘리려면
// 마이그레이션이 또 필요하다. 실제 전이는 티켓 19 가 붙인다.

export const surveyOwnershipStatusValues = ['normal', 'succession_pending'] as const;
export type SurveyOwnershipStatus = (typeof surveyOwnershipStatusValues)[number];

// ─────────────────────────────────────────────────────────────────────────────
// survey_ownership_events — 설문 소유 이동 감사 어휘 (SSOT, 티켓 14)
// ─────────────────────────────────────────────────────────────────────────────
//
// unassign  팀을 잃었다 (해산). 이 행이 없으면 배치 대기 설문의 **출신 팀**을 되짚을 수
//           없다 — 해산이 surveys.team_id 를 NULL 로 내리기 때문이다.
// assign    배치 대기 → 팀 배치 (재배치 센터).
// transfer  이미 배치된 설문의 팀·소유자 이동 (티켓 19 승계·수동 이전).

export const surveyOwnershipActionValues = ['unassign', 'assign', 'transfer'] as const;
export type SurveyOwnershipAction = (typeof surveyOwnershipActionValues)[number];

/**
 * 감사 행의 부수 정보 — 사건 시점 값의 사본.
 *
 * 팀 이름을 함께 적는 이유는 team_lifecycle_events 와 같다: 나중에 조인하면 **지금** 이름만
 * 보인다. 해산된 팀은 이름을 재사용할 수 있으므로(활성 팀 부분 UNIQUE) 더욱 그렇다.
 */
export interface SurveyOwnershipEventMetadata {
  surveyTitle?: string;
  fromTeamName?: string;
  toTeamName?: string;
  fromVisibility?: SurveyVisibility;
  toVisibility?: SurveyVisibility;
}

// ─────────────────────────────────────────────────────────────────────────────
// 설문 capability — 권한 판정의 최소 단위 (SSOT, 스펙 §8)
// ─────────────────────────────────────────────────────────────────────────────
//
// 역할 이름으로 분기하지 않고 언제나 capability 로 묻는다. 역할은 프리셋일 뿐이라
// 화면과 서버가 각자 "팀장이면" 같은 조건을 쓰기 시작하면 매트릭스가 두 벌이 된다.
//
// 여기 없는 것: team.manageMembers·dissolve·reassign·system.admin. 그것들은 설문이
// 아니라 팀·시스템 축이라 이 집합에 섞지 않는다 — 판정은 canManageTeamMembers·
// canManageTeamSettings(위)와 superadmin 베이스가 한다.

export const surveyCapabilityValues = [
  'survey.view',
  'survey.edit',
  'survey.publish',
  /** soft delete — 참여자까지 갖는 권한이라 복구 경로(티켓 17)가 전제다. */
  'survey.delete',
  /** 참여자·게스트·실사를 **추가**. 접근 가능한 내부인이면 누구나 할 수 있다(스펙 §4). */
  'survey.invite',
  /** 제외·공개 범위 변경·게스트/실사 부여 해제 — 스펙 §8 의 한 행이라 하나로 둔다. */
  'survey.manageAccess',
  'survey.transferOwnership',
  'operations.view',
  /** 응답 내역 목록·응답 상세·응답 **수정** — 외주 실사 링크도 갖는다(ADR-0027). */
  'responses.view',
  /**
   * 응답 삭제·복원·초기화·재응답 허용 — 되돌리기 어렵거나 응답자 흐름을 다시 여는 관리 4종.
   * 수정과 가른 이유는 외주 링크가 답을 고치되 응답을 지우지는 못해야 해서다(ADR-0027).
   */
  'responses.manage',
  'contacts.view',
  /** 명단 업로드·교체·대상 추가·삭제·컬럼 설정·결과코드 설정·컨택원 배정 — 명단 **관리**. */
  'contacts.manage',
  /**
   * 조사 대상 **한 명**의 정보 수정 — 상세 화면의 명단 값·개인정보 열·메모·연락 방법 저장
   * (`contacts.targets.update`). `contacts.manage` 와 가른 이유는 외주 링크가 전화로 확인한
   * 담당자·연락처를 고치되 명단을 올리거나 지우지는 못해야 해서다(2026-12-02, ADR-0027 덧붙임).
   */
  'contacts.editInfo',
  /**
   * 조사 대상 **추가** — 한 명 추가(`contacts.targets.add`)와 추가 업로드(`uploads.ingest` 의 append).
   * 기존 대상을 바꾸지 않는 쓰기라 외주 링크도 갖는다(2026-12-02) — 교체·병합 업로드는 `contacts.manage` 다.
   * 외주가 넣은 대상은 `added_by_link_id` 로 남아 골라 지울 수 있다(0178).
   */
  'contacts.append',
  /**
   * 조사 대상 **명단 다운로드**(조사 대상 목록의 「다운로드」 — 엑셀). `export.download`(응답 Raw·분할·
   * SPSS)와 가른 이유는 외주 링크가 화면에서 이미 보는 명단은 받되 응답 데이터는 못 받아야 해서다
   * (2026-12-03 사용자 지시). 외주가 받는 것은 자기 담당 범위·목록에 보이는 열뿐이다.
   */
  'contacts.export',
  /** 결과코드·메모 쓰기 — 실사원도 갖는 유일한 쓰기라 contacts.manage 와 가른다. */
  'contacts.writeAttempts',
  'mail.view',
  /** 단체 메일·템플릿 작성·테스트 발송 — 메일 탭 전체의 쓰기. */
  'mail.send',
  /**
   * 조사 대상 **한 명**에게 연구원이 만든 템플릿으로 보내는 단건 발송 + 그 사람의 발송 이력.
   * `mail.send` 와 가른 이유는 외주 링크가 단건만 보내고 메일 탭은 못 열어야 해서다(ADR-0027).
   */
  'mail.sendSingle',
  'analytics.view',
  'export.download',
  'surveyGroup.manage',
] as const;
export type SurveyCapability = (typeof surveyCapabilityValues)[number];

// ─────────────────────────────────────────────────────────────────────────────
// 작업 범위 — 지금 보고 있는 워크스페이스 (SSOT, 티켓 07)
// ─────────────────────────────────────────────────────────────────────────────
//
// 화면은 이 값을 쿠키·URL 로 기억하지만(티켓 08 팀 스위처) 그건 편의일 뿐이다 — 실제 범위는
// 서버가 멤버십을 다시 읽어 정한다(server/work-scope.ts). 여기 두는 것은 모양뿐이다.

export type WorkScope =
  | { kind: 'team'; teamId: string }
  /** 메가리서치 — 전 팀 + 배치 대기까지 보는 슈퍼어드민의 가상 범위(ADR-0006). */
  | { kind: 'system' }
  /** 볼 수 있는 범위가 없다 — 팀 미배치 내부 사용자, 그리고 게스트·실사. */
  | { kind: 'none' };

/** 시스템 전체 보기를 지목하는 예약어. teams 에 행이 없으므로 teamId 와 섞이지 않는다. */
export const SYSTEM_SCOPE = 'system';

/** 시스템 전체 보기의 표시 이름 — 팀이 아니라 슈퍼어드민의 가상 범위다(ADR-0006). */
export const SYSTEM_SCOPE_LABEL = '메가리서치';

/**
 * 마지막으로 고른 범위를 담는 쿠키 이름.
 *
 * 브라우저가 쓰고(shared/lib/work-scope-cookie) 서버가 읽는다(server/work-scope). 이름이
 * 두 벌이 되면 화면은 바꿨다고 믿고 서버는 못 읽는 조용한 어긋남이 된다.
 */
export const WORK_SCOPE_COOKIE = 'work_scope';

// ─────────────────────────────────────────────────────────────────────────────
// 외주 실사 링크 (ADR-0026)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 주소에 실리는 링크 토큰의 길이 — 발번·모양 검증·경계 스키마가 같은 값을 본다.
 *
 * 하한이 초대 코드(10자)보다 긴 것은 노출 반경이 다르기 때문이다 — 초대 코드는 대상 한 명의
 * 응답 링크지만 이 토큰은 **설문 전체의 조사 대상 명단**으로 가는 문이다.
 *
 * 상한이 필요한 자리는 **경계**다. 모양 검증은 코덱(lib/auth/access-link-session)이 하지만
 * 그것은 코어 안이고, 경계는 그보다 먼저 서서 길이 없는 문자열이 rate limit 키·로그로 흘러가는
 * 것을 막아야 한다. 값이 두 곳에 필요하므로 어휘를 여기 둔다 — 숫자를 복제하면 한쪽만 늘어난다.
 */
export const ACCESS_LINK_TOKEN_MIN_LENGTH = 16;
export const ACCESS_LINK_TOKEN_MAX_LENGTH = 64;

/**
 * 링크의 종류 (`survey_access_links.kind`, 0134 CHECK) — 누가 그 링크로 들어오는가.
 *
 *  - `fieldwork` — 외주 실사 링크(ADR-0026). 그 설문의 운영 콘솔(`/fw/<token>`)을 연다.
 *  - `client` — 클라이언트 링크(ADR-0029). 그 설문의 현황 열람 화면(`/client/<token>`)을 연다.
 *
 * 종류가 정하는 것은 셋이다: **주소**, **capability 열**, **닫히는 조건**(외주는 설문 중단에
 * 닫히고 클라이언트는 닫히지 않는다). 한 설문에 두 종류가 함께 서고, 활성 클라이언트 링크는
 * 설문당 하나, 외주 링크는 업체 수만큼 선다(0159, ADR-0035).
 *
 * 값을 늘릴 때는 이 배열·0134 의 CHECK·판정 코어(`server/survey-access` 의 링크 분기)를 함께
 * 볼 것 — Drizzle 의 `$type<>` 은 CHECK 를 만들지 않는다.
 */
export const accessLinkKindValues = ['fieldwork', 'client'] as const;
export type AccessLinkKind = (typeof accessLinkKindValues)[number];

/**
 * 열린 링크가 **설문 상태 때문에** 지금 닫혀 있는 사유 — 중단 | 종료 (ADR-0029·0030 「닫힘 표」).
 *
 * 링크 행은 그대로다. 재개하거나 종료를 취소하면 같은 주소·같은 비밀번호로 다시 열리므로,
 * 링크의 종료(`closed_at`)와 다른 사실이고 공유 설정이 「지금은 못 들어온다」를 따로 말해야 한다 —
 * 말하지 않으면 담당자는 멀쩡해 보이는 카드를 보고 외주에게 「다시 해 보라」고 한다.
 */
export const accessLinkSurveyBlockValues = ['paused', 'closed'] as const;
export type AccessLinkSurveyBlock = (typeof accessLinkSurveyBlockValues)[number];

/**
 * 닫힘 표의 설문 상태 두 줄 — **중단은 외주 링크만, 종료는 둘 다** 닫는다.
 *
 * 세션 판정(`server/access-link` 의 `isClosed`)과 공유 설정의 표시가 이 함수 하나를 본다. 표시가
 * 판정을 따로 적으면 「카드는 닫혔다는데 외주는 들어온다」가 생긴다. 둘 다 서 있으면 종료를
 * 말한다 — 재개만으로는 다시 열리지 않기 때문이다.
 */
export function resolveAccessLinkSurveyBlock(
  kind: AccessLinkKind,
  survey: { isPaused: boolean; surveyClosed: boolean },
): AccessLinkSurveyBlock | null {
  if (survey.surveyClosed) return 'closed';
  if (kind === 'fieldwork' && survey.isPaused) return 'paused';
  return null;
}

/** 외주 링크 이름표의 최대 글자 수 — 경계 스키마와 0159 의 CHECK 가 같은 값을 본다. */
export const ACCESS_LINK_LABEL_MAX_LENGTH = 40;

/**
 * 외주 링크를 부르는 이름 — 이름표가 있으면 이름표, 없으면 **발급 순번**(「링크 2」).
 *
 * 순번은 그 설문의 외주 링크를 발급 순서(`created_at`, `id`)로 센 것이고 **종료된 링크도 센다** —
 * 하나를 종료해도 남은 링크의 이름이 바뀌지 않아야 지난 기록의 「외주 · 링크 2」가 같은 링크를
 * 가리킨다. 순번을 세는 자리는 둘이다(공유 설정 목록 `listAccessLinks` · 내부 기록의 이름
 * `loadFieldworkLinkNames`) — 둘 다 같은 정렬을 쓴다.
 *
 * **내부 화면 전용이다.** 외주 콘솔·비밀번호 화면에는 이름표도 순번도 싣지 않는다.
 */
export function fieldworkLinkName(link: { label: string | null; ordinal: number }): string {
  return link.label ?? `링크 ${link.ordinal}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 내 태그 (personal_survey_tags, 0150 — 설문 즐겨찾기·태그 티켓 07)
// ─────────────────────────────────────────────────────────────────────────────
//
// 한 사람이 자기 설문에 붙이는 키워드 이름 + 색. 만든 사람만 본다(설문 그룹은 팀 공용·설문당
// 하나라 다른 개념이다). 이름 규칙·한도는 서버 입력 검증과 태그 창이 **이 함수들을** 함께 본다.

/**
 * 색 어휘 — 배열 순서가 새 태그 색 배정의 동점 순서다.
 *
 * 값을 늘릴 때는 세 곳을 함께 고칠 것: 이 배열 · 스키마 `check()` 의 SQL 리터럴 · 마이그레이션
 * 0150 의 CHECK 리터럴. 셋 다 손으로 쓴 사본이고 Drizzle 의 `$type<>` 은 CHECK 를 만들지 않는다.
 * 대조는 `src/db/schema/workspace-personal-tag-color.test.ts`.
 */
export const personalTagColorValues = [
  'blue',
  'red',
  'green',
  'purple',
  'amber',
  'teal',
  'pink',
  'gray',
] as const;
export type PersonalTagColor = (typeof personalTagColorValues)[number];

/**
 * 새 태그 색 — 내 태그에서 가장 적게 쓴 색, 같으면 어휘 순서가 앞선 색.
 *
 * 만들 때 색을 고르지 않게 하고, 태그가 늘어도 한 색으로 몰리지 않게 한다. `usedColors` 는 내
 * 태그 전부의 색(중복 포함)이다. 서버의 만들기가 이 색을 저장하고, 태그 창의 「만들기」 미리보기가
 * 같은 함수로 그 색을 미리 보인다 — 둘이 갈리면 미리보기와 다른 색의 태그가 생긴다.
 */
export function pickPersonalTagColor(usedColors: readonly PersonalTagColor[]): PersonalTagColor {
  const usage = new Map<PersonalTagColor, number>(personalTagColorValues.map((c) => [c, 0]));
  for (const color of usedColors) usage.set(color, (usage.get(color) ?? 0) + 1);
  let best: PersonalTagColor = personalTagColorValues[0];
  for (const color of personalTagColorValues) {
    if ((usage.get(color) ?? 0) < (usage.get(best) ?? 0)) best = color;
  }
  return best;
}

export const PERSONAL_TAG_COLOR_LABEL: Record<PersonalTagColor, string> = {
  blue: '파랑',
  red: '빨강',
  green: '초록',
  purple: '보라',
  amber: '노랑',
  teal: '청록',
  pink: '분홍',
  gray: '회색',
};

/** 이름 길이 상한 — 카드에서 잘리지 않는 짧은 키워드. DB CHECK(char_length 1~20)와 같다. */
export const PERSONAL_TAG_NAME_MAX_LENGTH = 20;

/** 한 사람의 태그 한도 — 실수로 수천 개가 생기는 것만 막는다. 만들기가 사용자 잠금 아래서 센다. */
export const PERSONAL_TAG_LIMIT = 300;

/**
 * 태그 거부 문구 — 서버(입력 검증·이름 겹침·한도)와 태그 창·편집 패널이 같은 글자를 보인다. 이름은
 * 싣지 않는다(서버 문구는 로그에 남는다).
 */
export const PERSONAL_TAG_MESSAGE = {
  empty: '태그 이름을 입력하세요',
  too_long: `태그 이름은 ${PERSONAL_TAG_NAME_MAX_LENGTH}자까지입니다`,
  taken: '이미 같은 이름의 태그가 있습니다',
  limit: `태그는 ${PERSONAL_TAG_LIMIT}개까지 만들 수 있습니다`,
} as const;

export type PersonalTagNameCheck =
  { ok: true; name: string } | { ok: false; reason: 'empty' | 'too_long' };

/**
 * 태그 이름 정규화 — 앞뒤 공백을 떼고(대소문자는 보존) 길이를 본다.
 *
 * 글자 수는 UTF-16 칸이 아니라 코드 포인트로 센다 — DB 의 `char_length` 와 같은 단위라야 화면이
 * 받은 이름을 CHECK 가 거부하는 일이 없다.
 */
export function normalizePersonalTagName(raw: string): PersonalTagNameCheck {
  const name = raw.trim();
  if (name === '') return { ok: false, reason: 'empty' };
  if ([...name].length > PERSONAL_TAG_NAME_MAX_LENGTH) return { ok: false, reason: 'too_long' };
  return { ok: true, name };
}

/**
 * 같은 이름인지 가르는 열쇠 — 앞뒤 공백 제거 + 소문자. DB 의 유일 인덱스
 * `lower(btrim(name))` 와 같은 뜻이다(서버의 충돌 판정은 DB 가 하고, 화면은 「만들기」를 띄울지
 * 정할 때만 쓴다).
 */
export function personalTagNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** 이미 한도만큼 만들었는가. */
export function isPersonalTagLimitReached(count: number): boolean {
  return count >= PERSONAL_TAG_LIMIT;
}
