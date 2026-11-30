// 워크스페이스 경계 계약 — 팀 관리 화면(.pen FLOW 7)이 경계를 건너는 모양.
// 같은 폴더의 workspace.ts — 팀 어휘(status·role·감사) SSOT. 이 파일 — 서버와 UI 사이 RPC 입출력.
// client-safe — server-only·Node·DB 의존 없음(zod 는 런타임 의존).
import * as z from 'zod';

import { fieldworkRoleValues, userStatusValues } from './auth';
import { surveyListWhoseValues } from './survey-builder-io';
import {
  type ClientLinkTabs,
  PERSONAL_TAG_MESSAGE,
  type SurveyGuestTabs,
  accessLinkKindValues,
  accessLinkSurveyBlockValues,
  fieldworkOrgStatusValues,
  normalizePersonalTagName,
  personalTagColorValues,
  surveyParticipantAccessLevelValues,
  surveyParticipantKindValues,
  surveyVisibilityValues,
  teamKindValues,
  teamRoleValues,
} from './workspace';

const TeamRoleSchema = z.enum(teamRoleValues);

/** 팀 이름 — 전체 조직 경로를 담는다(`연구1본부 - 1팀`). 표시용이지만 활성 팀 안에서 유일하다. */
const TeamNameField = z.string().trim().min(1, '팀 이름을 입력하세요.').max(100);

// ─────────────────────────────────────────────────────────────────────────────
// 팀 관리 목록 (.pen FLOW 7-1)
// ─────────────────────────────────────────────────────────────────────────────

export const TeamListItem = z.object({
  id: z.uuid(),
  name: z.string(),
  /** 팀 종류(0139) — 카드의 「실사팀」 배지와 케밥 문구. */
  kind: z.enum(teamKindValues),
  memberCount: z.number().int(),
  /**
   * 이 팀이 소유한 설문 수.
   *
   * 티켓 06 시점에는 설문이 팀에 귀속되지 않아(surveys.team_id 는 티켓 07) 항상 0 이다.
   * 거짓 값이 아니라 사실이다 — 아직 어떤 설문도 팀 소유가 아니고, 07 의 백필도 기존
   * 설문을 배치 대기(team_id=null)로 넣는다. 07 이 이 자리를 실제 집계로 바꾼다.
   */
  surveyCount: z.number().int(),
});
export type TeamListItem = z.infer<typeof TeamListItem>;

/**
 * 팀 관리 목록 + 메가리서치 카드 지표.
 *
 * 「메가리서치」는 팀이 아니라 슈퍼어드민의 시스템 전체 보기다(ADR-0006) — teams 행이
 * 없으므로 카드에 쓸 숫자를 목록과 따로 얹는다. 케밥도 없다(해산·상세 대상이 아니다).
 */
export const ListTeamsOutput = z.object({
  teams: z.array(TeamListItem),
  systemSummary: z.object({
    teamCount: z.number().int(),
    /** 삭제되지 않은 전체 설문 수 — 팀 귀속과 무관하게 지금도 셀 수 있다. */
    surveyCount: z.number().int(),
  }),
});
export type ListTeamsOutput = z.infer<typeof ListTeamsOutput>;

// ─────────────────────────────────────────────────────────────────────────────
// 팀 상세 (.pen FLOW 7-2)
// ─────────────────────────────────────────────────────────────────────────────

export const TeamMemberItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  /** 직책 — users 전역 속성. 팀 상세에서 팀장·슈퍼어드민이 인라인 편집한다. */
  jobTitle: z.string().nullable(),
  role: TeamRoleSchema,
  /**
   * 계정 상태. 팀 상세는 비활성 멤버도 그대로 보여주고 표식을 단다 — 안 보이면 정지·퇴사한
   * 사람이 팀장 자리를 차지한 채 남아 있는 것을 아무도 눈치채지 못한다.
   */
  status: z.enum(userStatusValues),
  /**
   * 이 사람이 **다른** 활성 팀에 소속된 수. 0 이면 겸직 없음.
   * .pen 7-2 의 `· 2팀 겸직` 표기가 이 값에서 나온다.
   */
  otherTeamCount: z.number().int(),
});
export type TeamMemberItem = z.infer<typeof TeamMemberItem>;

/**
 * 팀 상세.
 *
 * canManageMembers / canManageSettings 는 화면이 버튼을 감추는 데 쓰는 힌트일 뿐이다 —
 * 판정의 정본은 서버다. 둘을 나눠 두는 이유는 팀장이 사람은 다루되 조직도(팀 이름)는
 * 다루지 않기 때문이다(ADR-0008).
 */
export const TeamDetailOutput = z.object({
  id: z.uuid(),
  name: z.string(),
  memberCount: z.number().int(),
  surveyCount: z.number().int(),
  members: z.array(TeamMemberItem),
  canManageMembers: z.boolean(),
  canManageSettings: z.boolean(),
  /**
   * 타 팀 소속자를 이 팀에 **겸직으로** 추가할 수 있는가 — 슈퍼어드민만.
   *
   * `canManageMembers` 와 나눠 두는 이유는 팀장도 사람은 다루지만 타 팀 멤버는 못 건드리기
   * 때문이다(`CrossTeamAssignmentError`). 모달이 이 값으로 검색 안내 문구를 가른다 — 두 주체가
   * 같은 문구를 보면 한쪽에게는 거짓이 된다.
   */
  canPullCrossTeam: z.boolean(),
});
export type TeamDetailOutput = z.infer<typeof TeamDetailOutput>;

export const TeamIdInput = z.object({ teamId: z.uuid() });
export type TeamIdInput = z.infer<typeof TeamIdInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 팀 생성·이름 변경 (슈퍼어드민)
// ─────────────────────────────────────────────────────────────────────────────

export const CreateTeamInput = z.object({ name: TeamNameField });
export type CreateTeamInput = z.infer<typeof CreateTeamInput>;

/** 생성 직후 응답 — drizzle raw row(status·archivedBy 등 내부 컬럼)를 노출하지 않는다. */
export const CreateTeamOutput = z.object({ id: z.uuid() });
export type CreateTeamOutput = z.infer<typeof CreateTeamOutput>;

export const RenameTeamInput = z.object({ teamId: z.uuid(), name: TeamNameField });
export type RenameTeamInput = z.infer<typeof RenameTeamInput>;

/** 팀 종류 지정 (0139) — 실사팀 표시. 사이드바 표시 전용이라 권한은 바뀌지 않는다. */
export const SetTeamKindInput = z.object({ teamId: z.uuid(), kind: z.enum(teamKindValues) });
export type SetTeamKindInput = z.infer<typeof SetTeamKindInput>;

/**
 * 팀 해산 (.pen FLOW 8-1) — **확인 문구로 팀 이름을 다시 받는다.**
 *
 * 되돌릴 수 없는 일이라 오조작 한 번이 팀 전체를 미배치로 만든다. 그룹 삭제는 이름 입력이
 * 없는데(되돌릴 수 있다) 해산에는 있는 이유가 그것이다. 서버도 이 값을 실제 팀 이름과
 * 대조한다 — 화면만 검사하면 raw RPC 한 번으로 우회된다.
 */
export const DissolveTeamInput = z.object({
  teamId: z.uuid(),
  // 저장된 이름은 이미 trim 돼 있다(TeamNameField). 붙여넣기에 딸려온 공백 때문에 버튼이
  // 사유 없이 잠긴 것처럼 보이지 않도록 여기서 접는다 — 화면과 서버가 같은 규칙을 본다.
  confirmName: z.string().trim(),
});
export type DissolveTeamInput = z.infer<typeof DissolveTeamInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 멤버십 (.pen FLOW 7-2·7-3)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 팀원 추가 검색 (.pen FLOW 7-3) — 팀장에게는 **미배치 internal 사용자만** 잡힌다.
 *
 * 슈퍼어드민에게는 **타 팀 active 멤버도** 잡힌다 — 겸직 생성이 슈퍼어드민 몫이기 때문이다
 * (`assertMemberAssignable`). 양쪽 공통으로 **그 팀 소속자는 제외**한다: 추가하면
 * `AlreadyTeamMemberError` 가 될 후보를 목록에 두면 안 된다. guest·fieldwork 는 팀 멤버십
 * 자체가 금지고(스펙 §1), 슈퍼어드민은 팀 소속과 무관하다.
 */
export const SearchAssignableUsersInput = z.object({
  teamId: z.uuid(),
  query: z.string().trim().max(100).default(''),
});
export type SearchAssignableUsersInput = z.infer<typeof SearchAssignableUsersInput>;

export const AssignableUserItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  jobTitle: z.string().nullable(),
  /**
   * 이 후보가 지금 속한 **활성** 팀 이름들 — 화면이 `안부장 · 연구 3본부 - 5팀` 으로 쓴다.
   *
   * 팀장이 부르면 언제나 빈 배열이다(후보 자체가 미배치뿐이다). 슈퍼어드민에게만 값이
   * 차는데, 그때 이 값이 없으면 **모르고 남의 팀 사람을 당긴다** — 팀장의 pull 을 막아 둔
   * 이유가 슈퍼어드민 화면에서 그대로 재현된다.
   */
  teamNames: z.array(z.string()),
});
export type AssignableUserItem = z.infer<typeof AssignableUserItem>;

export const SearchAssignableUsersOutput = z.array(AssignableUserItem);
export type SearchAssignableUsersOutput = z.infer<typeof SearchAssignableUsersOutput>;

export const AddTeamMemberInput = z.object({
  teamId: z.uuid(),
  userId: z.uuid(),
  role: TeamRoleSchema.default('member'),
});
export type AddTeamMemberInput = z.infer<typeof AddTeamMemberInput>;

export const ChangeTeamMemberRoleInput = z.object({
  teamId: z.uuid(),
  userId: z.uuid(),
  role: TeamRoleSchema,
});
export type ChangeTeamMemberRoleInput = z.infer<typeof ChangeTeamMemberRoleInput>;

export const RemoveTeamMemberInput = z.object({ teamId: z.uuid(), userId: z.uuid() });
export type RemoveTeamMemberInput = z.infer<typeof RemoveTeamMemberInput>;

/**
 * 직책 수정 — 직책은 users 전역 속성이지만 **팀 상세에서만** 고친다.
 *
 * teamId 는 장식이 아니라 권한 축이다: 서버가 "요청자가 그 팀의 관리자인가" 와
 * "대상이 그 팀 소속인가" 를 둘 다 확인한다. 대상 확인이 빠지면 팀 A 팀장이 userId 만
 * 갈아끼워 타 팀·미배치·슈퍼어드민의 직책을 바꿀 수 있다(워크트리 Task 4 의 IDOR).
 */
export const UpdateMemberJobTitleInput = z.object({
  teamId: z.uuid(),
  userId: z.uuid(),
  jobTitle: z.string().trim().max(50).nullable(),
});
export type UpdateMemberJobTitleInput = z.infer<typeof UpdateMemberJobTitleInput>;

/** 성공만 알리면 되는 변경 — 화면은 목록을 다시 읽는다. */
export const WorkspaceActionOutput = z.object({ success: z.literal(true) });
export type WorkspaceActionOutput = z.infer<typeof WorkspaceActionOutput>;

// ─────────────────────────────────────────────────────────────────────────────
// 설문 그룹 (.pen FLOW 2) — 팀 공용 정리용 묶음
// ─────────────────────────────────────────────────────────────────────────────

/** 그룹 이름 — 같은 상위 그룹 안에서 유일하다. 팀 이름보다 짧게 쓰는 폴더 라벨이라 60자. */
const SurveyGroupNameField = z.string().trim().min(1, '그룹 이름을 입력하세요.').max(60);

/**
 * 그룹을 겹칠 수 있는 최대 단계 — 「부서 › 인원 › 연도」까지.
 *
 * 강제하는 것은 DB 다(0166 의 `survey_groups_parent_depth_check`). 이 값은 서버가 알맞은 문구로
 * 먼저 거부하고 화면이 만들 수 없는 「새 하위 그룹」을 감추는 데 쓴다 — 바꾸려면 마이그레이션이 먼저다.
 */
export const SURVEY_GROUP_MAX_DEPTH = 3;

export const SurveyGroupListItem = z.object({
  id: z.uuid(),
  name: z.string(),
  order: z.number().int(),
  /**
   * 상위 그룹 id — 최상위면 null. **협업 그룹(타 팀 폴더) 행에는 언제나 null 이다**: 설문 하나에
   * 초대했을 뿐인 타 팀 사람에게 그 팀의 정리 구조(위쪽 그룹)를 알려 주지 않는다.
   *
   * 목록은 평평하게 오고 트리는 화면이 묶는다(`@/utils/survey-group-tree`). 내 팀 줄의 이 id 는
   * **언제나 같은 목록 안의 줄**을 가리킨다 — 위쪽 그룹이 하나라도 내게 숨으면 그 밑의 줄도 함께
   * 나오지 않는다. 그래서 목록 안에서 센 깊이가 실제 깊이와 같다.
   */
  parentGroupId: z.uuid().nullable(),
  /**
   * 요청자가 **볼 수 있는** 설문 수 — 삭제되지 않은 설문만 센다. 내 팀 그룹은 **하위 그룹까지
   * 합친 수**이고(폴더 옆·사이드바·그룹 화면 제목의 「설문 N」), 협업 그룹은 직접 담긴 수다.
   * 그 그룹에 직접 담긴 설문 수가 아니다 — 그것은 그 그룹으로 좁힌 설문 목록이 센다.
   */
  surveyCount: z.number().int(),
  /**
   * 이 그룹이 **다른 팀의 것**일 때 그 팀 이름. 내 팀 그룹이면 null.
   *
   * 초대의 팀장 전파·참여자 초대로 타 팀 그룹이 내 목록에 섞여 들어온다(협업 그룹). 설문
   * 카드가 소유 팀을 「… 소유」로 적는 것과 같은 방식으로 트리도 출처를 밝힌다 — 밝히지
   * 않으면 내 팀 폴더와 구별되지 않아, 이름을 못 고치는 폴더가 내 것처럼 보인다.
   */
  foreignTeamName: z.string().nullable(),
  /**
   * 협업 그룹의 **위쪽 그룹** — 뿌리부터 바로 위까지(최대 2단계). **실사팀 범위에서만 실린다**
   * (사용자 결정 2026-11-30): 실사팀은 여러 팀 일을 늘 맡는 사내 팀이라, 사이드바가 「2026 › 김은철」
   * 처럼 소유 팀의 정리 구조를 보여 줘야 같은 이름의 폴더가 갈린다. 그 밖의 범위·내 팀 줄에는
   * 없다 — 위 `parentGroupId` 의 「타 팀에는 위쪽 구조를 알려 주지 않는다」가 기본이고 이것이 예외다.
   *
   * `parentGroupId` 에 싣지 않고 칸을 따로 둔 이유: 위쪽 그룹은 목록의 줄이 아니다(내가 볼 수 있는
   * 설문이 직접 담기지 않았을 수 있다). 부모 id 로 실으면 트리를 묶는 화면들이 목록에 없는 부모를
   * 만나 그 줄을 뿌리로 올린다 — 그룹 화면·옮기기 창이 아니라 실사팀 사이드바만 읽는다.
   */
  foreignAncestors: z
    .array(z.object({ id: z.uuid(), name: z.string(), order: z.number().int() }))
    .optional(),
});
export type SurveyGroupListItem = z.infer<typeof SurveyGroupListItem>;

export const ListSurveyGroupsInput = z.object({ teamId: z.uuid() });
export type ListSurveyGroupsInput = z.infer<typeof ListSurveyGroupsInput>;

export const ListSurveyGroupsOutput = z.array(SurveyGroupListItem);
export type ListSurveyGroupsOutput = z.infer<typeof ListSurveyGroupsOutput>;

/**
 * 그룹 만들기 — `parentGroupId` 를 주면 그 그룹 밑의 하위 그룹이다(없거나 null 이면 최상위).
 *
 * 상위는 `teamId` 팀의 그룹이어야 하고 3단계 그룹 밑에는 만들 수 없다 — 서버가 본다.
 */
export const CreateSurveyGroupInput = z.object({
  teamId: z.uuid(),
  name: SurveyGroupNameField,
  parentGroupId: z.uuid().nullable().optional(),
});
export type CreateSurveyGroupInput = z.infer<typeof CreateSurveyGroupInput>;

/** 생성 직후 응답 — drizzle raw row(teamId·createdBy 등 내부 컬럼)를 노출하지 않는다. */
export const CreateSurveyGroupOutput = z.object({ id: z.uuid() });
export type CreateSurveyGroupOutput = z.infer<typeof CreateSurveyGroupOutput>;

export const RenameSurveyGroupInput = z.object({
  groupId: z.uuid(),
  name: SurveyGroupNameField,
});
export type RenameSurveyGroupInput = z.infer<typeof RenameSurveyGroupInput>;

/**
 * 정렬 — 화면이 보여주는 순서 전체를 통째로 보낸다.
 *
 * teamId 를 함께 받는 것은 장식이 아니라 권한 축이다. 서버는 요청자가 그 팀의 팀원인지 묻고,
 * UPDATE 도 그 teamId 로 좁힌다 — 타 팀 groupId 가 배열에 섞여도 아무 행에도 닿지 않는다.
 *
 * **한 번에 한 부모의 형제만 다시 매긴다.** `parentGroupId` 가 그 부모다(없거나 null 이면
 * 최상위끼리). 다른 부모 밑의 그룹 id 가 섞여 와도 같은 방식으로 닿지 않는다.
 */
export const ReorderSurveyGroupsInput = z.object({
  teamId: z.uuid(),
  parentGroupId: z.uuid().nullable().optional(),
  orderedGroupIds: z.array(z.uuid()).min(1).max(200),
});
export type ReorderSurveyGroupsInput = z.infer<typeof ReorderSurveyGroupsInput>;

export const SurveyGroupIdInput = z.object({ groupId: z.uuid() });
export type SurveyGroupIdInput = z.infer<typeof SurveyGroupIdInput>;

/**
 * 그룹 삭제가 이름 겹침으로 막혔을 때 CONFLICT 에 함께 실리는 것 (`ORPCError.data`).
 *
 * 그룹을 지우면 그 하위 그룹이 한 단계 위로 올라가는데, 올라갈 자리에 같은 이름의 그룹이 있으면
 * 아무것도 바꾸지 않고 거부한다. 무엇을 고치면 되는지 알려면 **겹치는 이름**이 필요해서 값으로 준다
 * (에러 메시지에는 이름이 없다 — 메시지는 실패 로그에 통째로 남는다). 화면은 이 모양으로 읽어 보고
 * (`safeParse`) 아니면 일반 오류로 다룬다.
 *
 * **이름은 요청자에게 보이는 것만 실린다.** 겹치는 두 그룹(올라갈 하위 그룹 · 그 자리에 이미 있는
 * 그룹)이 다 요청자의 그룹 목록에 없으면 그 이름은 빠지고 `hasHiddenConflicts` 가 참이 된다 — 그래서
 * `conflictingNames` 는 빌 수 있다.
 */
export const SurveyGroupRemoveConflict = z.object({
  conflictingNames: z.array(z.string()),
  /** 이름을 싣지 않은 겹침이 더 있다 — 요청자에게 보이지 않는 그룹끼리 겹친다. */
  hasHiddenConflicts: z.boolean(),
});
export type SurveyGroupRemoveConflict = z.infer<typeof SurveyGroupRemoveConflict>;

/**
 * 「설문 담기」 후보 — **미분류 설문만** 나온다 (.pen FLOW 2-2).
 *
 * 다른 그룹에 있는 설문을 여기서 빼오는 암묵 이동을 원천 차단하려는 것이다. 그룹 간 이동은
 * 설문 카드 케밥의 단건 동선(FLOW 2-4)만 쓴다.
 */
export const ListUngroupedSurveysInput = z.object({
  teamId: z.uuid(),
  query: z.string().trim().max(100).default(''),
});
export type ListUngroupedSurveysInput = z.infer<typeof ListUngroupedSurveysInput>;

export const UngroupedSurveyItem = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.date(),
  /** 담기 가능 여부 — 서버가 capability 로 판정한다. false 인 행은 화면에서 선택 비활성. */
  canMove: z.boolean(),
});
export type UngroupedSurveyItem = z.infer<typeof UngroupedSurveyItem>;

export const ListUngroupedSurveysOutput = z.array(UngroupedSurveyItem);
export type ListUngroupedSurveysOutput = z.infer<typeof ListUngroupedSurveysOutput>;

/**
 * 일괄 담기 — 같은 id 가 두 번 들어와도 한 번으로 접는다.
 *
 * 접지 않으면 "요청 수 == 조회된 행 수" 검증이 중복 때문에 오탐으로 NOT_FOUND 를 던진다.
 */
export const CollectSurveysIntoGroupInput = z.object({
  groupId: z.uuid(),
  surveyIds: z
    .array(z.uuid())
    .min(1)
    .max(200)
    .transform((ids) => [...new Set(ids)]),
});
export type CollectSurveysIntoGroupInput = z.infer<typeof CollectSurveysIntoGroupInput>;

/** 단건 이동 (카드 케밥) — `groupId: null` 은 미분류로 이동(그룹에서 빼기). */
export const MoveSurveyToGroupInput = z.object({
  surveyId: z.uuid(),
  groupId: z.uuid().nullable(),
});
export type MoveSurveyToGroupInput = z.infer<typeof MoveSurveyToGroupInput>;

/**
 * 그룹 옮기기 — 그룹을 **하위 그룹과 담긴 설문째** 다른 그룹 밑으로 옮긴다. `parentGroupId: null`
 * 은 최상위로.
 *
 * 위의 `MoveSurveyToGroupInput`(설문 한 건을 그룹에 넣고 빼기)과 다른 표면이다 — 이쪽은 그룹
 * 구조를 바꾸고 설문의 소속 그룹은 건드리지 않는다. 새 상위는 같은 팀의 그룹이어야 하고, 자기
 * 자신·자기 하위·옮긴 결과가 3단계를 넘는 자리·같은 이름이 있는 자리는 서버가 거부한다. 지금
 * 있는 자리로 옮기는 요청은 아무것도 바꾸지 않고 성공한다.
 *
 * `parentGroupId` 는 **기본값 없는 필수**다. 선택 칸으로 두면 칸을 빠뜨린 요청이 조용히
 * 「최상위로」가 된다.
 */
export const RelocateSurveyGroupInput = z.object({
  groupId: z.uuid(),
  parentGroupId: z.uuid().nullable(),
});
export type RelocateSurveyGroupInput = z.infer<typeof RelocateSurveyGroupInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 재배치 센터 (.pen FLOW 8-2~8-4·9-2) — 슈퍼어드민 전용 인박스
// ─────────────────────────────────────────────────────────────────────────────
//
// 해산이 만들어낸 두 종류의 고아를 한곳에서 처리한다: 팀을 잃은 **사람**(미배치)과 팀을 잃은
// **설문**(배치 대기). 팀 관리의 「메가리서치」 카드가 유일한 입구다 — 팀이 아니라 시스템
// 전체 보기라 재배치가 그 카드의 일이다(ADR-0006).

const SurveyVisibilitySchema = z.enum(surveyVisibilityValues);

/** 인박스 머리의 지표 셋 (.pen 8-2). 「처리 대기」 배지는 사용자 + 설문의 합이다. */
export const ReassignmentSummary = z.object({
  archivedTeamCount: z.number().int(),
  unassignedUserCount: z.number().int(),
  pendingSurveyCount: z.number().int(),
});
export type ReassignmentSummary = z.infer<typeof ReassignmentSummary>;

export const UnassignedUserItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  jobTitle: z.string().nullable(),
  /**
   * 직전 소속 팀 이름 (.pen 8-2 의 `연구1본부 - 1팀 (해산)`).
   *
   * 해산이 team_members 행을 **지우지 않기** 때문에 읽을 수 있는 값이다(ADR-0011, 티켓 13).
   * 미배치인데 멤버십 행이 남아 있다면 그 팀은 archived 일 수밖에 없으므로 별도 플래그를
   * 두지 않는다 — active 팀 행이 있으면 애초에 미배치가 아니다.
   * 제외로 미배치가 된 사람은 행이 지워져 null 이다.
   */
  previousTeamName: z.string().nullable(),
});
export type UnassignedUserItem = z.infer<typeof UnassignedUserItem>;

export const PendingSurveyItem = z.object({
  surveyId: z.uuid(),
  title: z.string(),
  ownerUserId: z.uuid().nullable(),
  /** 소유자 이름. null 이면 소유자가 없는 설문(팀 도입 이전 백필분)이라 화면이 메가리서치로 적는다. */
  ownerName: z.string().nullable(),
  /** 소유자도 지금 미배치인가 (.pen 8-4 의 `박도윤 · 미배치 (해산)`). */
  ownerIsUnassigned: z.boolean(),
  /**
   * 왜 인박스에 서 있는가 — 팀을 잃었는가(해산, 티켓 13) 소유자를 잃었는가(퇴사, 티켓 19).
   *
   * 처리자가 하는 일은 같아 목록도 하나지만(PENDING_SURVEY_WHERE) **상태 표기와 경고는
   * 갈린다**. 승계 대기 설문은 팀을 그대로 갖고 있고, 소유자 컬럼에는 떠난 사람이 남아 있어
   * 발송되는 메일의 회신이 계속 그 주소로 간다(티켓 20). 그 사실을 말하지 않으면 인박스는
   * 「나중에 해도 되는 정리 목록」으로 읽힌다.
   */
  pendingKind: z.enum(['assignment', 'succession']),
  /** 현재 소유 팀 이름. 배치 대기는 팀이 없어 null, 승계 대기는 팀을 그대로 갖는다. */
  teamName: z.string().nullable(),
  /** 감사(survey_ownership_events)에서 되짚은 출신 팀. 설문 행에는 남지 않는다. */
  previousTeamName: z.string().nullable(),
  updatedAt: z.string(),
});
export type PendingSurveyItem = z.infer<typeof PendingSurveyItem>;

export const ReassignmentInboxOutput = z.object({
  summary: ReassignmentSummary,
  unassignedUsers: z.array(UnassignedUserItem),
  pendingSurveys: z.array(PendingSurveyItem),
});
export type ReassignmentInboxOutput = z.infer<typeof ReassignmentInboxOutput>;

/**
 * 미배치 사용자 팀 배정 (.pen 8-3).
 *
 * 팀 상세의 「팀원 추가」와 같은 일을 하지만 입구가 다르다 — 저쪽은 팀장이 자기 팀으로
 * 당기는 pull, 이쪽은 슈퍼어드민이 목적지를 정해 밀어넣는 push 다. 직책을 함께 받는 것도
 * 이쪽뿐이다(해산으로 소속을 잃은 사람의 직책을 새 팀 기준으로 다시 적는 자리라서).
 */
export const AssignUserToTeamInput = z.object({
  userId: z.uuid(),
  teamId: z.uuid(),
  role: TeamRoleSchema,
  /** 빈 문자열은 「직책 없음」이다 — 화면의 선택 입력이라 미입력과 지우기를 가르지 않는다. */
  jobTitle: z.string().trim().max(50).nullable(),
});
export type AssignUserToTeamInput = z.infer<typeof AssignUserToTeamInput>;

/**
 * 배치 대기 설문 배치 (.pen 8-4 단건 · 9-2 일괄).
 *
 * 단건과 일괄이 **같은 입력**이다 — 화면 둘이 하는 일이 「선택한 설문들에 같은 목적지·소유자·
 * 공개 범위를 적용한다」로 정확히 같고, 단건은 그 목록의 길이가 1 인 경우다. 계약을 가르면
 * 원자성 규칙(한 건이라도 실패하면 전체 취소)이 두 벌이 된다.
 */
export const AssignSurveysInput = z.object({
  surveyIds: z
    .array(z.uuid())
    .min(1, '설문을 하나 이상 선택하세요.')
    .max(200, '한 번에 200건까지 배치할 수 있습니다.')
    .transform((ids) => [...new Set(ids)]),
  teamId: z.uuid(),
  ownerUserId: z.uuid(),
  visibility: SurveyVisibilitySchema,
});
export type AssignSurveysInput = z.infer<typeof AssignSurveysInput>;

/** 몇 건이 실제로 움직였는가 — 화면이 「N건을 배치했습니다」로 쓴다. */
export const AssignSurveysOutput = z.object({ assignedCount: z.number().int() });
export type AssignSurveysOutput = z.infer<typeof AssignSurveysOutput>;

/** 새 소유자 후보 = 목적지 팀의 **active internal 멤버**. 이유는 서비스 주석 참조. */
export const OwnerCandidateItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  jobTitle: z.string().nullable(),
  role: TeamRoleSchema,
});
export type OwnerCandidateItem = z.infer<typeof OwnerCandidateItem>;

export const ListOwnerCandidatesOutput = z.array(OwnerCandidateItem);
export type ListOwnerCandidatesOutput = z.infer<typeof ListOwnerCandidatesOutput>;

/** 단건 재배치 화면(.pen 8-4)이 여는 설문 하나. */
export const PendingSurveyDetailOutput = PendingSurveyItem;
export type PendingSurveyDetailOutput = z.infer<typeof PendingSurveyDetailOutput>;

export const SurveyIdOnlyInput = z.object({ surveyId: z.uuid() });
export type SurveyIdOnlyInput = z.infer<typeof SurveyIdOnlyInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 공유 설정 — 공개 범위 (.pen FLOW 4-2, 티켓 16)
// ─────────────────────────────────────────────────────────────────────────────
//
// 공개 범위만 별도 표면인 것은 권한 축이 다르기 때문이다. 설문 편집(`survey.edit`)은
// 팀원도 갖지만 범위 변경은 `survey.manageAccess` — 소유자·소유 팀 팀장·슈퍼어드민뿐이다
// (스펙 §7). 그래서 `UpdateSurveyDataSchema` 의 allowlist 에 `visibility` 가 없고,
// 그 컬럼을 만지는 유일한 경로가 여기다(재배치 센터의 최초 배치는 별개 흐름).

export const SetSurveyVisibilityInput = z.object({
  surveyId: z.uuid(),
  visibility: SurveyVisibilitySchema,
});
export type SetSurveyVisibilityInput = z.infer<typeof SetSurveyVisibilityInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 개인 표시 — 즐겨찾기 (설문 즐겨찾기·태그 티켓 06, workspace.personalMarks)
// ─────────────────────────────────────────────────────────────────────────────
//
// 한 사람이 자기 화면을 정리하는 표시라 나에게만 보인다. 토글이 아니라 **결과 상태 지정**이다 —
// 화면은 바라는 상태(`on`)를 보내고 서버는 그 상태로 맞춘다. 연타·재시도·탭 두 개가 같은
// 결과로 수렴하는 근거다. 내 태그(티켓 07)도 같은 모듈에 붙는다.

export const SetFavoriteInput = z.object({
  surveyId: z.uuid(),
  on: z.boolean(),
});
export type SetFavoriteInput = z.infer<typeof SetFavoriteInput>;

/** 맞춘 뒤의 상태 — 입력의 `on` 그대로다(이미 그 상태였어도 같다). */
export const SetFavoriteOutput = z.object({
  surveyId: z.uuid(),
  on: z.boolean(),
});
export type SetFavoriteOutput = z.infer<typeof SetFavoriteOutput>;

// ── 내 태그 (티켓 07) ─────────────────────────────────────────────────────
//
// 태그 소유는 언제나 요청자다 — 입력에 사용자 칸이 없고, 남의 태그 id 는 없는 태그와 같은
// NOT_FOUND 다. 태그 이름은 로그에 싣지 않는다: 거부 사유(issue message)에도 이름을 넣지 않는다.

/** 태그 이름 칸 — `normalizePersonalTagName` 하나가 정한다(앞뒤 공백 제거·1~20자). */
export const PersonalTagNameField = z
  .string()
  .max(200)
  .transform((raw, ctx) => {
    const checked = normalizePersonalTagName(raw);
    if (!checked.ok) {
      ctx.addIssue({ code: 'custom', message: PERSONAL_TAG_MESSAGE[checked.reason] });
      return z.NEVER;
    }
    return checked.name;
  });

export const PersonalTagColorSchema = z.enum(personalTagColorValues);

/**
 * 내 태그 한 줄 — `linkCount` 는 내가 붙인 설문 수(볼 수 없게 된 설문도 센다).
 * `recentFilterScore` 는 검색에 건 빈도를 지금 시각으로 감쇠한 값(0157) — 툴바 「자주 쓰는 태그」
 * 줄의 순서다. 서버 목록에는 늘 있고, 화면이 방금 만든 태그 행을 낙관적으로 그릴 때만 비어 있다(0 으로 본다).
 */
export const PersonalTagItem = z.object({
  id: z.uuid(),
  name: z.string(),
  color: PersonalTagColorSchema,
  linkCount: z.number().int().nonnegative(),
  recentFilterScore: z.number().nonnegative().optional(),
});
export type PersonalTagItem = z.infer<typeof PersonalTagItem>;

/** 내 태그 전부 — 태그 창·카드 표시·자동완성이 함께 쓴다. 순서는 화면이 정한다. */
export const MinePersonalTagsOutput = z.object({ tags: z.array(PersonalTagItem) });
export type MinePersonalTagsOutput = z.infer<typeof MinePersonalTagsOutput>;

/** 태그 연결 맞추기 — 즐겨찾기와 같은 결과 상태 지정. */
export const SetTagLinkInput = z.object({
  surveyId: z.uuid(),
  tagId: z.uuid(),
  on: z.boolean(),
});
export type SetTagLinkInput = z.infer<typeof SetTagLinkInput>;

export const SetTagLinkOutput = SetTagLinkInput;
export type SetTagLinkOutput = z.infer<typeof SetTagLinkOutput>;

/**
 * 태그 만들기(+ 붙이기). 같은 이름(공백·대소문자 무시)이 이미 있으면 새로 만들지 않고 그 태그를
 * 돌려준다(`created: false`) — 같은 Enter 두 번이 태그 하나로 수렴한다. 붙일 설문이 있으면 같은
 * 트랜잭션에서 붙인다.
 */
export const CreatePersonalTagInput = z.object({
  name: PersonalTagNameField,
  attachToSurveyId: z.uuid().nullable(),
});
export type CreatePersonalTagInput = z.infer<typeof CreatePersonalTagInput>;

export const CreatePersonalTagOutput = z.object({
  tag: PersonalTagItem,
  created: z.boolean(),
});
export type CreatePersonalTagOutput = z.infer<typeof CreatePersonalTagOutput>;

/**
 * 태그 고치기 (티켓 08) — 이름·색 중 보낸 것만 바꾼다. 이름 정규화는 만들기와 같은 칸이 한다.
 * 다른 내 태그와 이름이 겹치면(공백·대소문자 무시) CONFLICT 다 — 만들기처럼 기존 태그로 접지 않는다.
 */
export const UpdatePersonalTagInput = z
  .object({
    tagId: z.uuid(),
    name: PersonalTagNameField.optional(),
    color: PersonalTagColorSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.color !== undefined, {
    message: '바꿀 이름이나 색이 없습니다.',
  });
export type UpdatePersonalTagInput = z.infer<typeof UpdatePersonalTagInput>;

/** 고친 뒤의 한 줄 — 태그 창·카드가 캐시를 이 값으로 맞춘다. */
export const UpdatePersonalTagOutput = PersonalTagItem;
export type UpdatePersonalTagOutput = z.infer<typeof UpdatePersonalTagOutput>;

/** 태그 지우기 (티켓 08) — 붙어 있던 연결은 FK 연쇄로 함께 사라진다. 되돌리기는 없다. */
export const DeletePersonalTagInput = z.object({ tagId: z.uuid() });
export type DeletePersonalTagInput = z.infer<typeof DeletePersonalTagInput>;

export const DeletePersonalTagOutput = DeletePersonalTagInput;
export type DeletePersonalTagOutput = z.infer<typeof DeletePersonalTagOutput>;

/**
 * 태그를 검색에 걸었다 (0157) — 「자주 쓰는 태그」 순서의 재료. 거르기 자체는 주소가 하고 이것은
 * 기록만 한다(실패해도 거르기는 된다).
 */
export const RecordTagFilterInput = z.object({ tagId: z.uuid() });
export type RecordTagFilterInput = z.infer<typeof RecordTagFilterInput>;

export const RecordTagFilterOutput = RecordTagFilterInput;
export type RecordTagFilterOutput = z.infer<typeof RecordTagFilterOutput>;

/**
 * 설문 목록의 보는 자리 저장 (0158) — 「팀 전체 | 내 설문」을 고를 때마다 계정에 남긴다. 다음에 주소 없이
 * 목록을 열면 이 값으로 연다. 목록 조회 자체는 주소(`mine=`)가 한다 — 저장이 실패해도 지금 화면은 바뀐다.
 */
export const SetSurveyListWhoseInput = z.object({ whose: z.enum(surveyListWhoseValues) }).strict();
export type SetSurveyListWhoseInput = z.infer<typeof SetSurveyListWhoseInput>;

export const SetSurveyListWhoseOutput = SetSurveyListWhoseInput;
export type SetSurveyListWhoseOutput = z.infer<typeof SetSurveyListWhoseOutput>;

// ─────────────────────────────────────────────────────────────────────────────
// 설문 참여자 (.pen FLOW 4-2 참여자 블록, 티켓 18)
// ─────────────────────────────────────────────────────────────────────────────
//
// 추가와 제외의 권한 축이 다르다(스펙 §7·§11-5) — 추가는 그 설문에 접근 가능한 내부인
// 누구나(`survey.invite`), 제외는 소유자·소유 팀 팀장·슈퍼어드민만(`survey.manageAccess`).
// 계약을 하나로 합치지 않는 이유가 그것이다.

const SurveyParticipantKindSchema = z.enum(surveyParticipantKindValues);

/** 공유 모달의 참여자 행 (.pen 4-2). */
export const SurveyParticipantItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  kind: SurveyParticipantKindSchema,
  /** 권한 등급 (0123) — limited 는 응답 상세·컨택·메일·export·삭제가 없다. 화면이 필로 구별한다. */
  accessLevel: z.enum(surveyParticipantAccessLevelValues),
  /**
   * 소속 표기 — 내부 계정은 활성 팀 이름이 온다. 팀 미배치면 null.
   *
   * .pen 4-2 의 「부가」 줄은 팀 · 이메일 둘뿐이다. 직책은 팀 상세에서 다루는 값이라
   * 여기 싣지 않는다 — 화면이 안 그리는 필드를 계약이 나르면 죽은 채로 남는다.
   */
  teamName: z.string().nullable(),
  addedAt: z.date(),
});
export type SurveyParticipantItem = z.infer<typeof SurveyParticipantItem>;

/**
 * 참여자 목록 + **내가 제외할 수 있는가**.
 *
 * 화면이 역할을 다시 세지 않도록 서버가 답을 함께 준다 — 근사를 하나 더 만들면
 * 「목록엔 제외 버튼이 있는데 누르면 FORBIDDEN」이 생긴다.
 */
export const ListSurveyParticipantsOutput = z.object({
  participants: z.array(SurveyParticipantItem),
  canRemove: z.boolean(),
});
export type ListSurveyParticipantsOutput = z.infer<typeof ListSurveyParticipantsOutput>;

export const ListSurveyParticipantsInput = z.object({ surveyId: z.uuid() });
export type ListSurveyParticipantsInput = z.infer<typeof ListSurveyParticipantsInput>;

/**
 * 초대 후보 검색 — internal active 사용자 (팀 무관).
 *
 * 팀으로 좁히지 않는 것이 이 티켓의 요점이다. 참여자는 팀 경계를 넘고 팀 멤버십을 만들지
 * 않는다(스펙 §4). 이미 참여 중인 사람과 소유자는 후보에서 빠진다 — 목록에 있는 사람을
 * 다시 추가하는 동선은 실패밖에 없다.
 */
export const SearchParticipantCandidatesInput = z.object({
  surveyId: z.uuid(),
  query: z.string().trim().max(100),
});
export type SearchParticipantCandidatesInput = z.infer<typeof SearchParticipantCandidatesInput>;

export const ParticipantCandidateItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  teamName: z.string().nullable(),
});
export type ParticipantCandidateItem = z.infer<typeof ParticipantCandidateItem>;

export const SearchParticipantCandidatesOutput = z.array(ParticipantCandidateItem);
export type SearchParticipantCandidatesOutput = z.infer<typeof SearchParticipantCandidatesOutput>;

export const AddSurveyParticipantInput = z.object({
  surveyId: z.uuid(),
  userId: z.uuid(),
});
export type AddSurveyParticipantInput = z.infer<typeof AddSurveyParticipantInput>;

export const RemoveSurveyParticipantInput = AddSurveyParticipantInput;
export type RemoveSurveyParticipantInput = z.infer<typeof RemoveSurveyParticipantInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 설문 게스트 부여 (.pen FLOW 4-2 클라이언트 블록, 티켓 21)
// ─────────────────────────────────────────────────────────────────────────────
//
// 참여자와 같은 테이블·같은 권한 축이지만 계약을 따로 두는 이유는 **탭 화이트리스트**다.
// 참여자에게는 없는 축이라 한 계약으로 합치면 절반이 항상 null 인 필드가 되고, 화면도
// kind 로 다시 갈라야 한다(.pen 도 블록을 나눠 그린다).

/**
 * 탭 화이트리스트의 경계 모양.
 *
 * `satisfies` 로 어휘 타입에 묶는 것이 요점이다 — 탭이 늘었을 때 한쪽만 늘면 tsc 가
 * 그 자리에서 호명한다(둘이 따로 놀면 「계약에는 있는데 검증에서 떨어지는」 키가 생긴다).
 */
export const SurveyGuestTabsSchema = z.object({
  overview: z.boolean(),
  progressReport: z.boolean(),
  contactsMasked: z.boolean(),
  quota: z.boolean(),
}) satisfies z.ZodType<SurveyGuestTabs>;

/** 클라이언트 링크 칩의 경계 모양 — 게스트 넷 + 설문 보기·상세 통계·응답 내역. */
export const ClientLinkTabsSchema = SurveyGuestTabsSchema.extend({
  preview: z.boolean(),
  overviewDetail: z.boolean(),
  responses: z.boolean(),
  responsesExport: z.boolean(),
  responseView: z.boolean(),
}) satisfies z.ZodType<ClientLinkTabs>;

/** 공유 모달의 게스트 행 (.pen 4-2 클라이언트 블록). */
export const SurveyGuestItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  /**
   * 소속 기관 메모 — 게스트에게는 팀이 없으므로 이 칸이 「어디 사람인가」를 말한다
   * (users.organization, 0113). 안 적힌 계정은 null 이다.
   */
  organization: z.string().nullable(),
  tabs: SurveyGuestTabsSchema,
  addedAt: z.date(),
});
export type SurveyGuestItem = z.infer<typeof SurveyGuestItem>;

/**
 * 게스트 목록 + **내가 이 부여들을 관리할 수 있는가**(해제·탭 변경).
 *
 * 참여자 목록의 `canRemove` 와 이름이 다른 이유는 잠기는 것이 둘이기 때문이다. 스펙 §11-5
 * 는 「**초대** 제거·범위 변경」을 소유자·팀장·슈퍼어드민으로 묶는데, 게스트의 탭
 * 화이트리스트가 정확히 그 「초대의 범위」다 — 추가만 접근자 누구나이고, 이미 선 부여를
 * 넓히거나 좁히는 것은 관리 행위다.
 */
export const ListSurveyGuestsOutput = z.object({
  guests: z.array(SurveyGuestItem),
  canManage: z.boolean(),
});
export type ListSurveyGuestsOutput = z.infer<typeof ListSurveyGuestsOutput>;

export const ListSurveyGuestsInput = z.object({ surveyId: z.uuid() });
export type ListSurveyGuestsInput = z.infer<typeof ListSurveyGuestsInput>;

/**
 * 부여 후보 검색 — guest active 계정.
 *
 * 모집단이 참여자 검색과 정반대다: 저쪽은 internal, 이쪽은 guest. 한 검색으로 합치면
 * 「참여자 칸에서 클라이언트가 잡히는」 화면이 되고, 그 행을 추가하면 코어가 전부 거부한다.
 */
export const SearchGuestCandidatesInput = z.object({
  surveyId: z.uuid(),
  query: z.string().trim().max(100),
});
export type SearchGuestCandidatesInput = z.infer<typeof SearchGuestCandidatesInput>;

export const GuestCandidateItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  organization: z.string().nullable(),
});
export type GuestCandidateItem = z.infer<typeof GuestCandidateItem>;

export const SearchGuestCandidatesOutput = z.array(GuestCandidateItem);
export type SearchGuestCandidatesOutput = z.infer<typeof SearchGuestCandidatesOutput>;

/**
 * 부여 추가 — 탭은 받지 않는다.
 *
 * 새 부여는 언제나 기본값(응답 현황만)으로 선다. 추가와 동시에 탭을 넘기게 두면 화면이
 * 「추가 → 체크」 두 단계인데 계약은 한 단계라 두 경로가 생기고, 기본값의 정본도 둘이 된다.
 */
export const AddSurveyGuestInput = z.object({
  surveyId: z.uuid(),
  userId: z.uuid(),
});
export type AddSurveyGuestInput = z.infer<typeof AddSurveyGuestInput>;

/**
 * 탭 화이트리스트 저장 — **네 값을 통째로** 받는다. 관문은 `survey.manageAccess` 다.
 *
 * 부분 갱신(`{quota: true}`)을 받지 않는 것이 의도다. 체크박스 넷은 한 화면에서 함께
 * 보이므로 통째로 보내는 것이 화면과 같은 단위이고, 부분 갱신을 열면 나중에 탭이 늘었을 때
 * 「안 보낸 키는 유지」와 「안 보낸 키는 false」 중 무엇인지가 호출부마다 갈린다.
 */
export const SetSurveyGuestTabsInput = z.object({
  surveyId: z.uuid(),
  userId: z.uuid(),
  tabs: SurveyGuestTabsSchema,
});
export type SetSurveyGuestTabsInput = z.infer<typeof SetSurveyGuestTabsInput>;

export const RemoveSurveyGuestInput = AddSurveyGuestInput;
export type RemoveSurveyGuestInput = z.infer<typeof RemoveSurveyGuestInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 게스트 홈 — 부여 설문 카드 (.pen FLOW 5-2, 티켓 22)
// ─────────────────────────────────────────────────────────────────────────────
//
// RPC 가 아니라 **RSC 가 props 로 넘기는 read model 행**이라 zod 가 아니라 인터페이스다
// (survey-builder-io 의 SurveyListItem 과 같은 부류).

/**
 * 카드에 찍히는 설문의 진행 상태.
 *
 * 문자열 라벨이 아니라 판별자를 넘기는 것이 요점이다 — 「진행중」·「종료」는 화면 문구이고,
 * 서버가 그것을 만들어 보내면 같은 뜻이 두 자리에서 다르게 번역된다.
 */
export type GuestSurveyLifecycle = 'draft' | 'running' | 'paused' | 'closed';

/** 게스트 홈의 설문 카드 한 줄. */
export interface GuestSurveyCardRow {
  surveyId: string;
  title: string;
  /** 현재 배포 버전의 발행 시각 — 기간의 시작. 미발행이면 null. */
  publishedAt: Date | null;
  /** 마감일 — 기간의 끝. 없으면 「마감일 없음」. */
  endDate: Date | null;
  lifecycle: GuestSurveyLifecycle;
  /** 이 설문에서 이 게스트에게 열린 현황 탭. */
  tabs: SurveyGuestTabs;
}

/**
 * 열람 화면 머리 — 카드에서 탭을 뺀 것 (ADR-0029).
 *
 * 클라이언트 링크 입구가 쓴다. 탭이 없는 이유는 출처가 입구마다 달라서다(계정은 참여 행,
 * 링크는 링크 행) — 설문 행만으로 읽는 이 모양에는 실을 수 없다.
 */
export type ClientSurveyHeaderRow = Omit<GuestSurveyCardRow, 'tabs'>;

// ─────────────────────────────────────────────────────────────────────────────
// 게스트 「조사 대상 (마스킹)」 탭 — 서버에서 끝낸 투영 (티켓 22)
// ─────────────────────────────────────────────────────────────────────────────
//
// 운영 콘솔의 행(`ContactsRow`)을 그대로 쓰지 않는다. 그 행에는 `inviteToken`(그 사람의
// 응답 링크)과 컨택 id 가 실려 있어, 게스트에게 가면 열람이 대리 응답이 된다.
// **화면이 무엇을 안 그리는가가 아니라 무엇이 오지 않는가가 계약이다.**

/** 표 한 줄 — 표시 문자열만. 값이 없으면 null 이고 화면이 「—」로 그린다. */
export interface GuestContactRow {
  resid: number;
  cells: (string | null)[];
}

export interface GuestContactsPage {
  /** 표 머리 — 스킴이 정한 라벨뿐이다(정렬·필터가 없어 source 키가 필요 없다). */
  columns: string[];
  rows: GuestContactRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * 클라이언트 링크의 응답 내역 한 칸 (`.scratch/client-link-response-list` 티켓 03).
 *
 * 조사 대상 표와 같은 계약이다 — **표시 값만 싣는다.** 상태 칸만 모양이 다른 것은 내부 응답
 * 내역과 같은 알약(색 + 진행 위치 「4/33(61) · Q1」)을 그려야 해서다. 진행 위치는 문구로만 온다 —
 * 그 문구를 만든 페이지 id·문항 id 는 싣지 않는다.
 */
export type ClientResponseCell =
  | { kind: 'text'; text: string | null }
  | {
      kind: 'status';
      label: string;
      tone: 'green' | 'blue' | 'gray' | 'amber' | 'red';
      sub?: string;
    };

/**
 * 표 한 줄 — 줄의 이름은 접수 순번이다(행 key 로도 쓴다). 응답 id 는 기본으로 없고, 「응답 조회」
 * 칩이 열린 링크에서만 `viewId` 로 실린다(그 줄의 「조회」 주소).
 */
export interface ClientResponseRow {
  idx: number;
  viewId?: string;
  cells: ClientResponseCell[];
}

export interface ClientResponsesPage {
  /** 표 머리 — 내부 응답 내역의 열 라벨을 그대로 쓴다. */
  columns: string[];
  rows: ClientResponseRow[];
  total: number;
  page: number;
  pageSize: number;
  /** 해석된 상태 필터 — 주소의 값이 어휘 밖이거나 휴지통이면 `all` 로 접힌 값이다. */
  status: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 소유권 이전 · 승계 (.pen FLOW 4-4·9-3, 티켓 19)
// ─────────────────────────────────────────────────────────────────────────────
//
// 두 입구가 같은 이동을 만든다 — 공유 모달의 수동 이전과 퇴사 처리의 승계. 계약을 나누되
// 실행은 한 서비스로 모은다: 「소유자가 바뀐다」는 사실의 불변식(소유자는 소유 팀 사람이어야
// 한다, 그룹은 팀을 따라간다)이 두 벌이 되면 한쪽만 조여진다.

export const TransferSurveyOwnershipInput = z.object({
  surveyId: z.uuid(),
  newOwnerUserId: z.uuid(),
  /**
   * 화면이 보고 있던 소유자 — **낙관적 동시성 토큰**이다(티켓 19).
   *
   * `FOR UPDATE` 는 직렬화만 한다. 서로 다른 후임을 지목한 두 요청은 순서대로 들어가 **둘 다
   * 성공하고 나중 것이 이긴다** — 「현재 소유자: 김연구」를 보고 누른 요청이 이미 박도윤으로
   * 바뀐 위에 그대로 얹힌다. 기대 소유자를 함께 보내면 잠긴 값과 대조해 뒤늦은 요청을 거부할
   * 수 있다(티켓 체크박스 「동시 요청 중 하나만 성공」).
   *
   * 소유자를 모르는 옛 설문(0116 2단계 배포)은 null 을 보낸다.
   */
  expectedOwnerUserId: z.uuid().nullable(),
});
export type TransferSurveyOwnershipInput = z.infer<typeof TransferSurveyOwnershipInput>;

/**
 * 이전 후보 한 명 (.pen 4-4 「새 소유자」 드롭다운).
 *
 * 후보 모집단은 **같은 팀 active 멤버 + 이 설문 참여자**다(스펙 §4). `source` 를 함께 주는
 * 이유는 화면이 「박도윤 · 연구1본부 - 1팀」과 「정분석 · 참여자」를 갈라 적기 때문이다.
 */
export const TransferCandidateItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  teamName: z.string().nullable(),
  source: z.enum(['team_member', 'participant']),
});
export type TransferCandidateItem = z.infer<typeof TransferCandidateItem>;

export const ListTransferCandidatesOutput = z.array(TransferCandidateItem);
export type ListTransferCandidatesOutput = z.infer<typeof ListTransferCandidatesOutput>;

/**
 * 퇴사 처리 화면이 미리 보는 설문 한 건 (.pen 9-3).
 *
 * `proposedUserId` 가 null 이면 **승계 대기**로 간다는 뜻이다 — 「후보가 없다」와 「아직 안
 * 정했다」를 화면이 갈라야 하므로 null 을 그대로 노출한다.
 */
export const SuccessionPlanItem = z.object({
  surveyId: z.uuid(),
  title: z.string(),
  teamName: z.string().nullable(),
  proposedUserId: z.uuid().nullable(),
  proposedName: z.string().nullable(),
  /** 왜 이 사람이 제안됐는가 — 화면이 「참여자 (가장 먼저 초대됨)」/「팀장」으로 적는다. */
  proposedReason: z.enum(['participant', 'team_leader']).nullable(),
  /** 이 설문에서 고를 수 있는 후임 전체 — 처리자가 제안을 바꿀 수 있어야 한다. */
  candidates: z.array(TransferCandidateItem),
});
export type SuccessionPlanItem = z.infer<typeof SuccessionPlanItem>;

export const SuccessionPreviewInput = z.object({ userId: z.uuid() });
export type SuccessionPreviewInput = z.infer<typeof SuccessionPreviewInput>;

export const SuccessionPreviewOutput = z.object({ surveys: z.array(SuccessionPlanItem) });
export type SuccessionPreviewOutput = z.infer<typeof SuccessionPreviewOutput>;

/**
 * 퇴사 처리와 함께 확정하는 승계 지정.
 *
 * `newOwnerUserId: null` 은 **승계 대기로 보낸다**는 명시적 선택이다 — 목록에서 빠뜨린 것과
 * 구별해야 해서 설문 id 를 반드시 적게 한다. 서버는 소유 설문 전수가 이 목록에 있는지
 * 확인하고, 빠진 것이 있으면 거부한다(조용히 승계 대기로 흘려보내지 않는다).
 */
export const SuccessionAssignment = z.object({
  surveyId: z.uuid(),
  newOwnerUserId: z.uuid().nullable(),
});
export type SuccessionAssignment = z.infer<typeof SuccessionAssignment>;

// ─────────────────────────────────────────────────────────────────────────────
// 실사 업체 관리 (.pen FLOW 10-4, 티켓 24)
// ─────────────────────────────────────────────────────────────────────────────
//
// 사용자 관리의 하위 탭이라 화면은 auth 쪽 표면과 나란히 서지만, 엔티티는 워크스페이스
// 소관이다 — 팀과 같은 「소속 경계」 계열이고 관리 축도 슈퍼어드민으로 같다.

/** 업체 이름. 활성 업체 안에서 유일하다(fieldwork_orgs_active_name_uq). */
const FieldworkOrgNameField = z.string().trim().min(1, '업체 이름을 입력하세요.').max(100);

/** 운영 메모 — 비우고 보낼 수 있다. 공백만 남은 값은 미입력으로 접는다(자유 입력 관례). */
const FieldworkOrgMemoField = z
  .string()
  .trim()
  .max(200)
  .transform((value) => (value ? value : null))
  .nullable()
  .default(null);

/** 업체 카드가 펼쳐 보여주는 소속 계정 한 줄 (.pen 10-4 계정 행). */
export const FieldworkOrgAccountItem = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  fieldworkRole: z.enum(fieldworkRoleValues),
  status: z.enum(userStatusValues),
});
export type FieldworkOrgAccountItem = z.infer<typeof FieldworkOrgAccountItem>;

/**
 * 업체 카드 한 장.
 *
 * 계정 목록을 **행에 실어 함께 준다** — 협력 업체는 ~5곳이고 카드가 펼쳐지면 바로 명단을
 * 그리므로(.pen 10-4), 카드마다 두 번째 왕복을 만들 이유가 없다.
 */
export const FieldworkOrgListItem = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(fieldworkOrgStatusValues),
  memo: z.string().nullable(),
  /** 재직 중 계정만 센다 — 카드 부제의 「팀장 1 · 실사원 3」이 이 값이다. */
  leaderCount: z.number().int(),
  workerCount: z.number().int(),
  /**
   * 이 업체 소속원이 초대된 설문 수 (.pen 「초대된 설문 4건」).
   *
   * 초대는 개인 단위지만 카드가 세는 것은 **업체 단위 distinct 설문**이다 — 한 설문에 두
   * 사람이 초대돼 있어도 1건이다. 초대 표면은 티켓 25 라 지금은 늘 0 이지만, 자리를 지금
   * 두는 편이 낫다(나중에 넣으면 카드 레이아웃이 한 번 더 바뀐다).
   */
  invitedSurveyCount: z.number().int(),
  accounts: z.array(FieldworkOrgAccountItem),
});
export type FieldworkOrgListItem = z.infer<typeof FieldworkOrgListItem>;

/** 목록 — 활성 업체만. archived 는 계보로 남을 뿐 화면에 서지 않는다. */
export const ListFieldworkOrgsOutput = z.object({
  orgs: z.array(FieldworkOrgListItem),
});
export type ListFieldworkOrgsOutput = z.infer<typeof ListFieldworkOrgsOutput>;

export const CreateFieldworkOrgInput = z.object({
  name: FieldworkOrgNameField,
  memo: FieldworkOrgMemoField,
});
export type CreateFieldworkOrgInput = z.infer<typeof CreateFieldworkOrgInput>;

export const CreateFieldworkOrgOutput = z.object({ id: z.uuid() });
export type CreateFieldworkOrgOutput = z.infer<typeof CreateFieldworkOrgOutput>;

export const UpdateFieldworkOrgInput = z.object({
  orgId: z.uuid(),
  name: FieldworkOrgNameField,
  memo: FieldworkOrgMemoField,
});
export type UpdateFieldworkOrgInput = z.infer<typeof UpdateFieldworkOrgInput>;

/**
 * 업체 종료 — 이름 확인 문구가 **없다**(팀 해산과 다른 점).
 *
 * 해산은 소속 설문 전부를 배치 대기로 밀어내지만 업체 종료는 아무것도 움직이지 않는다.
 * 대신 서버가 **재직 중 계정이 하나도 없을 것**을 요구한다 — 실사 계정에는 「미배치」에
 * 해당하는 상태가 없어(user_type=fieldwork 면 소속이 NOT NULL 이다) 종료된 업체의 재직
 * 계정은 정의되지 않은 상태로 계속 로그인한다. 먼저 계정을 정리하게 하는 편이 정직하다.
 */
export const ArchiveFieldworkOrgInput = z.object({ orgId: z.uuid() });
export type ArchiveFieldworkOrgInput = z.infer<typeof ArchiveFieldworkOrgInput>;

/** 계정 발급 모달의 소속 업체 셀렉트가 쓰는 최소 모양 — 활성 업체만. */
export const FieldworkOrgOption = z.object({ id: z.uuid(), name: z.string() });
export type FieldworkOrgOption = z.infer<typeof FieldworkOrgOption>;

export const ListFieldworkOrgOptionsOutput = z.array(FieldworkOrgOption);
export type ListFieldworkOrgOptionsOutput = z.infer<typeof ListFieldworkOrgOptionsOutput>;

// ─────────────────────────────────────────────────────────────────────────────
// 실사 초대 (.pen FLOW 4-2 실사 블록, 티켓 25)
// ─────────────────────────────────────────────────────────────────────────────
//
// **초대는 개인 단위다**(ADR-0019) — 업체 단위 초대 + 업체 측 배정 UI 는 MVP 무게 때문에
// 기각했다. 내부가 공유 설정에서 「이 설문은 누가 뛴다」를 직접 지정한다. 실사 팀장의
// 업체 시야는 초대가 아니라 **파생**이라 여기 행이 생기지 않는다.

/** 실사 블록의 한 줄 — 업체명이 함께 온다(.pen 「그린리서치 · hwpark@…」). */
export const SurveyFieldworkItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  /** 소속 업체 이름 — 같은 이름이 여럿일 수 있어 사람 구분의 핵심 정보다. */
  orgName: z.string(),
  fieldworkRole: z.enum(fieldworkRoleValues),
  addedAt: z.date(),
});
export type SurveyFieldworkItem = z.infer<typeof SurveyFieldworkItem>;

export const ListSurveyFieldworkInput = z.object({ surveyId: z.uuid() });
export type ListSurveyFieldworkInput = z.infer<typeof ListSurveyFieldworkInput>;

/**
 * 목록 + 내가 이 초대들을 해제할 수 있는가.
 *
 * 판정은 참여자·게스트 블록과 **같은 술어**(`survey.manageAccess`)다 — 제외 권한이 초대
 * 종류마다 갈리면 한 모달 안에서 규칙이 세 벌이 된다.
 */
export const ListSurveyFieldworkOutput = z.object({
  members: z.array(SurveyFieldworkItem),
  canManage: z.boolean(),
});
export type ListSurveyFieldworkOutput = z.infer<typeof ListSurveyFieldworkOutput>;

export const SearchFieldworkCandidatesInput = z.object({
  surveyId: z.uuid(),
  query: z.string().trim().max(100).default(''),
});
export type SearchFieldworkCandidatesInput = z.infer<typeof SearchFieldworkCandidatesInput>;

export const FieldworkCandidateItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  orgName: z.string(),
  fieldworkRole: z.enum(fieldworkRoleValues),
});
export type FieldworkCandidateItem = z.infer<typeof FieldworkCandidateItem>;

export const SearchFieldworkCandidatesOutput = z.array(FieldworkCandidateItem);
export type SearchFieldworkCandidatesOutput = z.infer<typeof SearchFieldworkCandidatesOutput>;

export const AddSurveyFieldworkInput = z.object({ surveyId: z.uuid(), userId: z.uuid() });
export type AddSurveyFieldworkInput = z.infer<typeof AddSurveyFieldworkInput>;

export const RemoveSurveyFieldworkInput = z.object({ surveyId: z.uuid(), userId: z.uuid() });
export type RemoveSurveyFieldworkInput = z.infer<typeof RemoveSurveyFieldworkInput>;

// ─────────────────────────────────────────────────────────────────────────────
// 실사 홈 (.pen FLOW 10-1, 티켓 25)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 실사 홈의 범위 세그먼트.
 *
 * 실사원에게는 세그먼트 자체가 없다(초대뿐) — 값이 둘인 것은 팀장 화면의 사정이고,
 * 서버는 요청한 범위를 역할로 다시 검증한다(화면 값은 언제나 편의다).
 */
export const fieldworkHomeScopeValues = ['invited', 'org'] as const;
export type FieldworkHomeScope = (typeof fieldworkHomeScopeValues)[number];

/** 홈 목록 한 줄 (.pen 10-1 표). */
export const FieldworkHomeSurveyItem = z.object({
  surveyId: z.uuid(),
  title: z.string(),
  /** 소유 팀 이름 — 배치 대기 설문은 홈에 오지 않으므로 언제나 있다. */
  teamName: z.string().nullable(),
  /** 소유자 이름 — 초대 행에는 「소유 김새로」, 업체 시야 행에는 초대받은 소속원 이름을 쓴다. */
  ownerName: z.string().nullable(),
  /**
   * 이 줄이 왜 보이는가 — `invited`(내가 초대됨) / `org`(소속원이 초대됨).
   *
   * 화면의 「초대됨」·「업체 시야」 필이 이 값이고, 액션도 갈린다(조사 대상 / 열람).
   * 화면이 세그먼트로 추론하지 않는 이유는 「업체 전체」에 두 종류가 섞여 있어서다.
   */
  reason: z.enum(fieldworkHomeScopeValues),
  /** 업체 시야 줄에서 이 설문에 초대된 소속원 이름 — 내 초대 줄에서는 null. */
  invitedColleagueName: z.string().nullable(),
  completedCount: z.number().int(),
  /** 쿼터 목표 총합. 쿼터가 없으면 null — 화면은 「117 / —」로 그린다. */
  targetCount: z.number().int().nullable(),
  lastActivityAt: z.date().nullable(),
});
export type FieldworkHomeSurveyItem = z.infer<typeof FieldworkHomeSurveyItem>;

// ─────────────────────────────────────────────────────────────────────────────
// 실사 조사 대상 (.pen FLOW 10-2, 티켓 26)
// ─────────────────────────────────────────────────────────────────────────────
//
// **원본 전체**를 본다 — 게스트의 마스킹본과 정반대다(스펙 §6, 결정 2026-08-25).
// 대리 실사라는 업무가 연락처를 전제하므로 암호화 PII 를 복호해 보여주고, 대신 접근이
// 초대된 설문 하나로 한정된다. 그래서 이 모양에는 `inviteToken` 이 실릴 수 있다 —
// 게스트 행에서 그것을 뺀 이유(열람이 대리 응답이 된다)가 초대된 실사에게는 목적이다.
// 다만 **팀장의 파생 시야에서는 null** 이다(ADR-0019 — 본인이 초대돼야 대리 응답한다).

/** 표 헤더 한 칸 — 라벨만 건넌다(소스 문자열은 서버에 남는다). */
export const FieldworkContactColumn = z.object({ key: z.string(), label: z.string() });
export type FieldworkContactColumn = z.infer<typeof FieldworkContactColumn>;

export const FieldworkContactRow = z.object({
  contactTargetId: z.uuid(),
  resid: z.number().int(),
  /** 컬럼 순서대로의 표시 문자열 — PII 는 **복호된 원문**이다. */
  cells: z.array(z.string().nullable()),
  groupValue: z.string().nullable(),
  latestResultCode: z.string().nullable(),
  /** 시도 횟수 — 회차가 없으면 0(.pen 「시도」 열). */
  attemptCount: z.number().int(),
  /** 매칭 응답의 status. 없으면 null — 화면이 「미응답」으로 그린다. */
  responseStatus: z.string().nullable(),
  /** 컨택 메모 — 실사가 덮어쓸 수 있는 한 칸(회차의 note 와 다르다). */
  memo: z.string().nullable(),
  /** 연락 방법 — 메모와 같은 좁은 표면으로 함께 저장된다. */
  contactMethod: z.string().nullable(),
  /**
   * 대행 진입에 쓰는 초대 토큰 (.pen 「응답 대행」).
   *
   * **본인이 초대된 실사에게만** 실리고 팀장의 파생 시야에서는 null 이다. 화면에서 버튼만
   * 감추는 것으로는 부족하다 — 토큰이 payload 에 실려 나가면 그 링크는 `pub` 경로라 서버가
   * 다시 막지 못한다.
   *
   * 귀속 기록(fieldworkUserId)은 티켓 27 이 붙인다 — 이 티켓은 링크까지다.
   */
  inviteToken: z.string().nullable(),
});
export type FieldworkContactRow = z.infer<typeof FieldworkContactRow>;

export const FieldworkContactsPage = z.object({
  columns: z.array(FieldworkContactColumn),
  rows: z.array(FieldworkContactRow),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  /** 그룹 드롭다운의 선택지 — 이 설문에 실제로 있는 값만. */
  groups: z.array(z.string()),
  /** 결과코드 드롭다운의 선택지 — 설문이 정의한 어휘. */
  resultCodes: z.array(z.string()),
  /** 진척 배지 「완료 117 / 전체 142」 — 필터와 무관한 설문 전체 수다. */
  progress: z.object({ completed: z.number().int(), total: z.number().int() }),
});
export type FieldworkContactsPage = z.infer<typeof FieldworkContactsPage>;

// ─────────────────────────────────────────────────────────────────────────────
// 외주 실사 링크 (ADR-0026, .pen FLOW 10-2)
// ─────────────────────────────────────────────────────────────────────────────
//
// 계정이 아니라 **접속 수단**이다. 설문당 하나이며 주소는 영구 고정이고 만료일이 없다 —
// 설문 중단이 링크를 닫고, 사람을 막는 일은 비밀번호 변경이 한다.
//
// 비밀번호 평문이 이 모양에 **없다.** 화면이 그 값을 들고 다니면 목록 응답에 실려 캐시·로그·
// RSC payload 로 번진다. 연구원이 볼 때는 전용 표면(revealPassword)을 한 번 더 부른다.

export const AccessLinkView = z.object({
  id: z.uuid(),
  /** 종류 — 외주 실사 링크 | 클라이언트 링크(ADR-0029). 주소 접두가 여기서 갈린다. */
  kind: z.enum(accessLinkKindValues),
  /**
   * 주소에 실리는 값. 화면은 이것으로 링크를 조립한다 — 종류마다 접두가 다르다
   * (`buildFieldworkLinkUrl` · `buildClientLinkUrl`).
   */
  token: z.string(),
  /**
   * 클라이언트 링크의 현황 탭 화이트리스트 — **정규화를 끝낸 값**이다(컬럼이 비어 있으면
   * 기본값 = 응답 현황 하나). 외주 링크에는 그 축이 없어 null 이다: 전부 false 인 객체와
   * 갈라 두는 이유는 「탭이 전부 꺼진 클라이언트 링크」와 「탭 개념이 없는 링크」가 다른
   * 화면이기 때문이다.
   */
  clientTabs: ClientLinkTabsSchema.nullable(),
  /**
   * 외주 링크의 연구원용 이름표 — 없으면 null(클라이언트 링크는 언제나 null). 관리 표면(연구원)만
   * 받는 모양이다 — 링크 세션이 여는 표면에는 이 모양이 나가지 않는다.
   */
  label: z.string().nullable(),
  /** 마지막으로 비밀번호를 바꾼 시각 — 「언제 바꿨는지」를 화면이 보여 준다. */
  passwordUpdatedAt: z.date(),
  createdAt: z.date(),
});
export type AccessLinkView = z.infer<typeof AccessLinkView>;

/**
 * 클라이언트 링크 응답 내역의 열 설정 — 고르는 화면이 받는 모양 (`.scratch/client-link-response-list`
 * 티켓 04).
 *
 * `candidates` 에는 **보일 수 있는 열만** 있다 — 개인정보 열·암호화 응답 칸·IP 해시는 후보에서부터
 * 빠진다. `keys` 는 지금 저장된 열을 같은 판정으로 거른 결과라 언제나 후보 안에 있고 순번이 맨
 * 앞이다. `version` 을 저장 요청에 그대로 돌려보낸다(낙관 잠금).
 */
export const ClientResponseColumnCandidateView = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(['sys', 'entry', 'attrs', 'answer']),
  /** 응답값 열이면 내보내기 변수명. */
  varName: z.string().optional(),
});
export type ClientResponseColumnCandidateView = z.infer<typeof ClientResponseColumnCandidateView>;

export const ClientResponseColumnsOutput = z.object({
  candidates: z.array(ClientResponseColumnCandidateView),
  keys: z.array(z.string()),
  version: z.number().int().min(0),
});
export type ClientResponseColumnsOutput = z.infer<typeof ClientResponseColumnsOutput>;

/**
 * 목록의 링크 한 줄 — 발급 순번이 붙는다. 이름표가 없는 링크도 「링크 2」로 구별되게 하는 재료다
 * (`fieldworkLinkName`). 순번은 종료된 링크까지 센 값이라 목록에서 빈 번호가 보일 수 있다.
 */
export const AccessLinkListItem = AccessLinkView.extend({
  ordinal: z.number().int().min(1),
  /**
   * 외주 링크의 담당 범위 요약 — 나눈 적 있음과 지금 인원(ADR-0035, fieldwork-multi-company 티켓 03).
   * 나누지 않았으면 그 링크는 설문 전체를 본다. 클라이언트 링크에는 담당 범위 축이 없어 null 이다.
   */
  share: z.object({ divided: z.boolean(), count: z.number().int().min(0) }).nullable(),
});
export type AccessLinkListItem = z.infer<typeof AccessLinkListItem>;

/**
 * 링크 블록의 상태 — 그 종류의 **열린** 링크 목록(발급 순). 클라이언트 링크는 0~1개, 외주 링크는
 * 업체 수만큼이다(fieldwork-multi-company 티켓 02).
 *
 * `canManage` 를 함께 싣는 이유는 화면이 판정을 다시 하지 않기 위해서다. 다만 이 블록의 읽기
 * 자체가 이미 `survey.manageAccess` 를 요구하므로 여기서 false 가 오는 일은 없다 —
 * 그럼에도 싣는 것은 참여자·게스트 블록과 모양을 맞춰 두려는 것이고, 요구가 나중에 느슨해지면
 * 화면이 저절로 따라오게 하려는 것이다.
 */
export const SurveyAccessLinksOutput = z.object({
  links: z.array(AccessLinkListItem),
  canManage: z.boolean(),
  /**
   * 이 종류의 링크가 **설문 상태 때문에** 지금 닫혀 있는 사유 — 중단(외주만) | 종료 | null(열림).
   * 링크마다가 아니라 블록에 하나다: 설문 상태는 그 종류의 모든 링크를 함께 닫는다. 목록은 여전히
   * 「열린 링크」(종료하지 않은 링크)를 싣는다 — 이 값은 그 링크들로 지금 들어올 수 있는지다.
   */
  surveyBlock: z.enum(accessLinkSurveyBlockValues).nullable(),
});
export type SurveyAccessLinksOutput = z.infer<typeof SurveyAccessLinksOutput>;

/**
 * 발급·재설정 직후 응답 — **이때만** 평문 비밀번호가 함께 나온다.
 *
 * 자동 생성을 골랐을 때 연구원이 그 값을 알 방법이 이것뿐이다. 이후에 다시 보려면
 * revealPassword 를 부르며, 그 호출은 구조화 로그에 한 줄로 남는다.
 */
export const IssuedAccessLinkOutput = z.object({
  link: AccessLinkView,
  password: z.string(),
});
export type IssuedAccessLinkOutput = z.infer<typeof IssuedAccessLinkOutput>;

export const RevealedAccessLinkPasswordOutput = z.object({ password: z.string() });
export type RevealedAccessLinkPasswordOutput = z.infer<typeof RevealedAccessLinkPasswordOutput>;

// ─────────────────────────────────────────────────────────────────────────────
// 외주 실사 링크 세션 (ADR-0026, 티켓 05)
// ─────────────────────────────────────────────────────────────────────────────
//
// 관리 표면(위)과 달리 이쪽은 **외주가 부르는 pub 표면**이다. 그래서 모양이 최소다 —
// 링크 주소와 비밀번호 한 칸이 입력의 전부이고, 응답에는 조사 이름도 링크 id 도 없다.

/**
 * 비밀번호 검증 결과.
 *
 * **에러로 던지지 않고 결과로 돌려준다.** 「틀렸다」와 「닫혔다」는 둘 다 정상 경로이고,
 * 화면이 하는 일이 다르기 때문이다 — 틀렸으면 같은 자리에서 다시 받고, 닫혔으면 페이지를
 * 다시 열어 닫힘 화면으로 갈아탄다.
 *
 * `denied` 하나가 **없는 토큰과 틀린 비밀번호를 함께** 받는다. 갈라 주면 이 응답이 곧 링크
 * 존재 확인 창구가 된다(server/access-link 주석).
 */
export const AccessLinkAuthOutput = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true) }),
  z.object({ ok: z.literal(false), reason: z.enum(['denied', 'closed']) }),
]);
export type AccessLinkAuthOutput = z.infer<typeof AccessLinkAuthOutput>;
