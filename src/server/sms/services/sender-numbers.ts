import 'server-only';

import { eq } from 'drizzle-orm';

import type { DbOrTx } from '@/db';
import { smsSettings, smsTeamSenderNumbers } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import { type SmsSenderResolution, resolveSmsSender } from '@/lib/sms/sender-number';
import { loadSurveyTeam } from '@/server/read-models/billing-team-source';


/**
 * 문자 회차의 발신번호를 정하는 재료 읽기 — CONTEXT.md 「문자 발신번호」, PRD `.scratch/sms-team-sender` 3.
 *
 * 판정은 순수 함수 `resolveSmsSender`(lib/sms/sender-number) 하나이고, 여기는 재료를 모은다:
 *   - 솔라피에서 쓸 수 있는(ACTIVE) 번호들 — **쓰기 트랜잭션을 열기 전에** 읽는다(`send-availability` 의
 *     `preloadSmsActiveSenders` — 한도 · 잔액 미리 읽기 옆). 잠금을 쥔 채 외부 서비스를 기다리지 않는다.
 *   - 설문의 지금 팀 · 그 팀의 번호 · 대표 발신번호 — 회차를 쓰는 트랜잭션 안에서 읽는다.
 *
 * 단체 회차 만들기 · 재발송 · 단건 발송 · 사전 점검 · 단건 창이 이 둘을 부른다. 대체 회차는 부모 번호를
 * 물려받아 부르지 않는다.
 */

/** 쓸 수 있는 발신번호가 없을 때 — 회차 만들기 · 단건 발송이 입력 오류로, 화면이 막힘으로 보인다. */
export const SMS_NO_SENDER_MESSAGE =
  '발신번호가 정해지지 않았습니다 — 슈퍼어드민에게 팀 발신번호나 대표 발신번호를 등록해 달라고 하세요.';

export interface SmsSenderMaterials {
  /** 설문의 지금 팀 — 배정되지 않았으면 null */
  team: { id: string; name: string; number: string | null } | null;
  /** 대표 발신번호 — 등록돼 있지 않으면 null */
  defaultNumber: string | null;
}

export async function loadSmsSenderMaterials(
  executor: DbOrTx,
  surveyId: string,
): Promise<SmsSenderMaterials> {
  const [surveyTeam, settings] = await Promise.all([
    loadSurveyTeam(executor, surveyId),
    executor.select({ number: smsSettings.defaultSenderNumber }).from(smsSettings).limit(1),
  ]);
  let team: SmsSenderMaterials['team'] = null;
  if (surveyTeam) {
    const [row] = await executor
      .select({ number: smsTeamSenderNumbers.senderNumber })
      .from(smsTeamSenderNumbers)
      .where(eq(smsTeamSenderNumbers.teamId, surveyTeam.teamId))
      .limit(1);
    team = { id: surveyTeam.teamId, name: surveyTeam.name, number: row?.number ?? null };
  }
  return { team, defaultNumber: settings[0]?.number ?? null };
}

/** 설문 하나의 발신번호 판정 — 재료를 읽어 `resolveSmsSender` 에 넘기고, 넘어감 · 막힘은 경고 로그. */
export async function resolveSurveySmsSender(
  executor: DbOrTx,
  surveyId: string,
  active: ReadonlySet<string> | null,
): Promise<SmsSenderResolution> {
  const materials = await loadSmsSenderMaterials(executor, surveyId);
  const resolution = resolveSmsSender({
    team: materials.team ? { name: materials.team.name, number: materials.team.number } : null,
    defaultNumber: materials.defaultNumber,
    active,
  });
  if (resolution.kind === 'blocked') {
    logger.warn({ surveyId, teamId: materials.team?.id ?? null }, '[sms-sender] 쓸 수 있는 발신번호가 없다');
  } else if (resolution.teamNumberUnusable) {
    logger.warn(
      {
        surveyId,
        teamId: materials.team?.id ?? null,
        teamNumberTail: resolution.teamNumberUnusable.teamNumber.slice(-4),
      },
      '[sms-sender] 팀 발신번호를 솔라피에서 쓸 수 없어 대표 발신번호로 보낸다',
    );
  }
  return resolution;
}
