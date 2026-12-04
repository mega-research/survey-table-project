import * as z from 'zod';

import { superadmin } from '@/server/orpc';
import { CancelSettlementInput, ConfirmSettlementInput } from '@/shared/contracts/mail-io';

import * as svc from '../services/billing-settlements';

/**
 * 정산 확정 — 끝난 주기의 팀별·설문별 숫자를 굳힌다(관리자 전용). 확정자는 세션 사용자 id 와 그때 이메일.
 * 판정(끝난 주기 · 몫 저장 · 대조값 · 동시 확정)은 서비스가 한 트랜잭션에서 한다.
 */
const confirm = superadmin
  .input(ConfirmSettlementInput)
  .output(z.object({ settlementId: z.string() }))
  .handler(async ({ input, context }) => {
    return svc.confirmSettlement(input, { id: context.user.id, email: context.user.email });
  });

/** 정산 확정 취소 — 주기 순서로 가장 늦은 확정만. 이미 취소된 줄이면 그대로 ok. */
const cancel = superadmin
  .input(CancelSettlementInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input, context }) => {
    await svc.cancelSettlement(input, { id: context.user.id, email: context.user.email });
    return { ok: true as const };
  });

export const billingSettlements = {
  confirm,
  cancel,
};
