import * as z from 'zod';

/**
 * 메일 비용 화면 「팀 몫」 창의 쓰기 입력. 팀 자체는 역할 v2 팀(`teams`)이라 여기서 만들거나 바꾸지 않는다(ADR 0045 덧붙임).
 */

/**
 * 요금제 기간 하나의 팀 몫 — 그 기간의 몫을 통째로 바꾼다. 입력에서 빠진 팀은 몫 0 이다.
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
    // v2 팀 수에 상한이 없어 넉넉히 둔다 — 창은 보이는 팀을 전부(0 포함) 보낸다.
    .max(1000)
    .refine((shares) => new Set(shares.map((s) => s.teamId)).size === shares.length, '같은 팀이 두 번 들어 있습니다.'),
});
export type SaveTeamSharesInput = z.infer<typeof SaveTeamSharesInput>;
