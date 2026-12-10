import * as z from 'zod';

import { superadmin } from '@/server/orpc';
import { CancelSmsSettlementInput, ConfirmSmsSettlementInput } from '@/shared/contracts/sms-io';

import * as svc from '../services/settlements';

/**
 * 문자 달 정산 확정 — 끝난 달의 팀별 · 설문별 숫자를 굳힌다(슈퍼어드민 전용, 메일 정산과 같다). 확정자는 세션 사용자
 * id 와 그때 이메일. 판정(달 끝남 · 잠정 0 · 같은 달 확정)은 서비스가 한 트랜잭션에서 다시 센 숫자로 한다.
 * 설문 id 를 받지 않는 전역 정산이라 설문 관문이 없다.
 */
const confirm = superadmin
  .input(ConfirmSmsSettlementInput)
  .output(z.object({ settlementId: z.string() }))
  .handler(async ({ input, context }) => {
    return svc.confirmSmsSettlement(input, { id: context.user.id, email: context.user.email });
  });

/** 문자 정산 확정 취소 — 달 순서로 가장 늦은 살아 있는 확정만. */
const cancel = superadmin
  .input(CancelSmsSettlementInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input, context }) => {
    await svc.cancelSmsSettlement(input, { id: context.user.id, email: context.user.email });
    return { ok: true as const };
  });

export const billing = {
  confirm,
  cancel,
};
