import { inArray } from 'drizzle-orm';

import { db } from '@/db';
import { billingTeamShares, surveys, teams } from '@/db/schema';

/**
 * 메일 비용 팀별 정산 실DB 파일이 쓰는 팀 — 역할 v2 팀(`teams`)과 설문의 소유 팀(`surveys.team_id`) 그대로다.
 *
 * 팀은 전역이라 다른 실DB 파일(정산 밖 포함)의 팀도 같은 표에 있다 — 이름에 무작위 꼬리를 붙이고(활성 팀 이름은
 * 유일하다) 단언은 내 팀 id 로만 한다. 설문의 팀과 배치 상태는 DB CHECK 가 한 몸으로 묶는다
 * (`assigned` ⇔ 팀 있음, `assignment_pending` ⇔ 팀 없음) — 둘을 함께 바꾸는 `setSurveyTeam` 을 쓸 것.
 */

export interface BillingTestTeam {
  id: string;
  name: string;
  /** 해산한 팀(`status='archived'`)으로 만든다 */
  archived?: boolean;
}

export async function insertBillingTestTeams(rows: readonly BillingTestTeam[]): Promise<void> {
  if (rows.length === 0) return;
  await db.insert(teams).values(
    rows.map((t) => ({
      id: t.id,
      name: t.name,
      status: t.archived ? ('archived' as const) : ('active' as const),
      archivedAt: t.archived ? new Date() : null,
    })),
  );
}

/** 설문 행 값의 팀 칸 — 팀이 있으면 배치됨, 없으면 배치 대기. */
export function surveyTeamColumns(teamId: string | null) {
  return teamId
    ? { teamId, assignmentStatus: 'assigned' as const }
    : { teamId: null, assignmentStatus: 'assignment_pending' as const };
}

/** 설문의 팀을 바꾼다(null = 미배정). 확정 전 주기는 다음 집계부터 이 연결로 센다. */
export async function setSurveyTeam(surveyIds: string | readonly string[], teamId: string | null): Promise<void> {
  const ids = typeof surveyIds === 'string' ? [surveyIds] : [...surveyIds];
  if (ids.length === 0) return;
  await db.update(surveys).set(surveyTeamColumns(teamId)).where(inArray(surveys.id, ids));
}

/**
 * 내 팀을 지운다. 팀을 가리키는 줄이 전부 RESTRICT 라 먼저 걷는다 — 설문의 팀(배치 대기로 되돌림) · 몫 줄.
 * 정산 확정 줄(`mail_billing_settlement_teams`·`_surveys`)은 호출부가 먼저 지운다(확정 줄은 주기로 지운다).
 */
export async function deleteBillingTestTeams(teamIds: readonly string[]): Promise<void> {
  const ids = teamIds.filter(Boolean);
  if (ids.length === 0) return;
  await db.update(surveys).set(surveyTeamColumns(null)).where(inArray(surveys.teamId, ids));
  await db.delete(billingTeamShares).where(inArray(billingTeamShares.teamId, ids));
  await db.delete(teams).where(inArray(teams.id, ids));
}
