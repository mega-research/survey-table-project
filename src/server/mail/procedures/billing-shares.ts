import * as z from 'zod';

import { superadmin } from '@/server/orpc';

import { SaveTeamSharesInput } from '../domain/billing-shares';
import * as svc from '../services/billing-shares';

/**
 * 요금제 기간마다 팀 몫 (`mail.billing.shares.*`) — 합 = 포함 통수 판정은 서비스가 기간 행을 잠근 채 한다.
 * 정산 쓰기는 슈퍼어드민만 한다(PRD 결정 10 을 v2 로 옮긴 것 — 2026-12-02 사용자 결정). 고친 사람은 세션 사용자 id.
 *
 * 팀 만들기·이름·해산과 설문의 팀은 여기 없다 — 역할 v2 의 팀 관리·재배치 센터가 정한다(ADR 0045 덧붙임).
 * 창 데이터는 RSC 가 서비스를 직접 불러 싣는다(`getTeamShareOverview`).
 */

const ok = z.object({ ok: z.literal(true) });

const save = superadmin
  .input(SaveTeamSharesInput)
  .output(ok)
  .handler(async ({ input, context }) => {
    await svc.saveTeamShares(input, context.user.id);
    return { ok: true as const };
  });

export const billingShares = { save };
