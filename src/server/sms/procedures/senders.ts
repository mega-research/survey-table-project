import * as z from 'zod';

import { superadmin } from '@/server/orpc';
import {
  SetDefaultSmsSenderInput,
  SetTeamSmsSenderInput,
  smsSendersOverviewSchema,
} from '@/shared/contracts/sms-io';

import * as svc from '../services/sender-settings';

/**
 * 문자 발신번호 — 대표 발신번호 · 팀 발신번호 현황과 저장(슈퍼어드민 전용, CONTEXT.md 「문자 발신번호」).
 * 설문 id 를 받지 않는 전역 설정이라 설문 관문이 없다. 저장은 서비스가 솔라피 목록과 대조한 뒤에 한다 —
 * 거부 이유는 `ORPCError` 의 `data.reason`(`smsSenderSaveRejectReasons`).
 */
const overview = superadmin.output(smsSendersOverviewSchema).handler(async () => svc.getSmsSendersOverview());

const setDefault = superadmin
  .input(SetDefaultSmsSenderInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input, context }) => {
    await svc.setDefaultSmsSender(input, context.user.id);
    return { ok: true as const };
  });

const setTeam = superadmin
  .input(SetTeamSmsSenderInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ input, context }) => {
    await svc.setTeamSmsSender(input, context.user.id);
    return { ok: true as const };
  });

export const senders = { overview, setDefault, setTeam };
