import * as z from 'zod';

/**
 * 「팀 관리」 창의 쓰기 입력 — 정산 팀 만들기·이름 바꾸기·보관·순서와 설문 → 팀 지정.
 *
 * 팀은 지우지 않고 보관한다(ADR 0045, PRD 결정 12). 이름은 보관된 팀과도 겹치지 않는다(DB 유일 제약).
 */

/** 팀 이름 — 앞뒤 공백을 걷고 1~40자. 겹침 판정은 DB 유일 제약이 한다(대소문자·공백은 그대로 비교). */
export const BillingTeamName = z.string().trim().min(1, '팀 이름을 입력해 주세요.').max(40, '팀 이름은 40자까지입니다.');

export const CreateBillingTeamInput = z.object({ name: BillingTeamName });
export type CreateBillingTeamInput = z.infer<typeof CreateBillingTeamInput>;

export const RenameBillingTeamInput = z.object({ id: z.string().uuid(), name: BillingTeamName });
export type RenameBillingTeamInput = z.infer<typeof RenameBillingTeamInput>;

export const SetBillingTeamArchivedInput = z.object({ id: z.string().uuid(), archived: z.boolean() });
export type SetBillingTeamArchivedInput = z.infer<typeof SetBillingTeamArchivedInput>;

/** 순서 — 보관 팀을 포함한 **모든** 팀 id 를 원하는 순서대로. 목록이 그사이 바뀌었으면 거부한다. */
export const ReorderBillingTeamsInput = z.object({
  ids: z
    .array(z.string().uuid())
    .min(1)
    .max(200)
    .refine((ids) => new Set(ids).size === ids.length, '같은 팀이 두 번 들어 있습니다.'),
});
export type ReorderBillingTeamsInput = z.infer<typeof ReorderBillingTeamsInput>;

/** 설문 여럿을 한 팀(teamId) 또는 미배정(null)으로. 결과 상태를 정하는 쓰기라 두 번 보내도 같다. */
export const AssignSurveysToTeamInput = z.object({
  surveyIds: z
    .array(z.string().uuid())
    .min(1)
    .max(1000)
    .transform((ids) => [...new Set(ids)]),
  teamId: z.string().uuid().nullable(),
});
export type AssignSurveysToTeamInput = z.infer<typeof AssignSurveysToTeamInput>;

/**
 * 요금제 기간 하나의 팀 몫 — 그 기간의 몫을 통째로 바꾼다. 입력에서 빠진 활성 팀은 0 으로 저장한다.
 * 합 = 포함 통수 검사는 서버가 기간 행을 잠근 채 한다(화면의 합 표시는 버튼 활성에만 쓴다).
 */
export const SaveTeamSharesInput = z.object({
  periodId: z.string().uuid(),
  shares: z
    .array(
      z.object({
        teamId: z.string().uuid(),
        shareEmails: z.number().int('몫은 정수여야 합니다.').min(0, '몫은 0 이상이어야 합니다.').max(100_000_000),
      }),
    )
    .max(200)
    .refine((shares) => new Set(shares.map((s) => s.teamId)).size === shares.length, '같은 팀이 두 번 들어 있습니다.'),
});
export type SaveTeamSharesInput = z.infer<typeof SaveTeamSharesInput>;
