import * as z from 'zod';

import { superadmin } from '@/server/orpc';

import {
  CreateBillingPeriodInput,
  DeleteLatestBillingPeriodInput,
} from '../domain/mail-billing';
import * as svc from '../services/billing';

/**
 * 요금제 행 등록.
 * 원본 action 이 data 미반환(ok-only) 이므로 output 도 ok-only 로 최소화.
 * 쓰기는 슈퍼어드민만(2026-12-02 사용자 결정 — 정산 쓰기 권한). createdBy 는 세션 user.id 를 service 로 주입.
 */
const create = superadmin
  .input(CreateBillingPeriodInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input, context }) => {
    await svc.createBillingPeriod(input, context.user.id);
    return { ok: true as const };
  });

/** 가장 최근 요금제 행 삭제. */
const deleteLatest = superadmin
  .input(DeleteLatestBillingPeriodInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input }) => {
    await svc.deleteLatestBillingPeriod(input.id);
    return { ok: true as const };
  });

export const billing = {
  create,
  deleteLatest,
};
