import { asc, eq, isNotNull } from 'drizzle-orm';
import 'server-only';

import type { DbOrTx } from '@/db';
import { surveys, teams } from '@/db/schema';

/**
 * 정산이 쓰는 팀 — 역할 v2 의 팀(`teams`)과 설문의 소유 팀(`surveys.team_id`) 그대로다(ADR 0045 덧붙임, 2026-12-02).
 *
 * 메일 비용 정산과 문자 비용 정산이 함께 읽는다 — 서버 도메인 간 import 금지라 mail 이 아니라 read-models 에 둔다.
 *
 * 정산 전용 팀 표를 두지 않는다. 팀 만들기·이름 바꾸기·해산은 팀 관리(`/teams`), 설문의 팀은 재배치 센터가 정하고
 * 메일 비용 화면은 읽기만 한다. 해산한 팀(`status='archived'`)은 화면에 「해산」으로 붙는다 — 해산은 그 팀 설문의 `team_id` 를
 * 비우므로(재배치 대기) 확정 전 주기에서는 그 설문의 발송이 미배정으로 옮겨 간다. 확정한 주기는 스냅샷이라 그대로다.
 */

export interface BillingTeam {
  id: string;
  name: string;
  /** 정산 표의 줄 순서 — 팀 관리의 순서(`teams.order`) → 이름으로 늘어놓은 자리(0부터). 같은 값이 없다 */
  sortOrder: number;
  /** 해산한 시각. 활성 팀이면 null */
  archivedAt: Date | null;
}

/** 팀 전부(해산 포함) — 정산 표의 순서대로. */
export async function loadBillingTeams(executor: DbOrTx): Promise<BillingTeam[]> {
  const rows = await executor
    .select({
      id: teams.id,
      name: teams.name,
      status: teams.status,
      archivedAt: teams.archivedAt,
      updatedAt: teams.updatedAt,
    })
    .from(teams)
    .orderBy(asc(teams.order), asc(teams.name), asc(teams.id));
  return rows.map((t, index) => ({
    id: t.id,
    name: t.name,
    sortOrder: index,
    archivedAt: t.status === 'archived' ? (t.archivedAt ?? t.updatedAt) : null,
  }));
}

export interface SurveyTeamLink {
  surveyId: string;
  teamId: string;
  /** 그 팀 — 소속과 **같은 문장**에서 읽은 값이라 팀 목록 조회 뒤 생긴 팀이어도 이름을 안다 */
  team: Omit<BillingTeam, 'sortOrder'>;
}

/**
 * 팀이 있는 설문 → 팀. 지운(soft delete) 설문도 싣는다 — 지운 설문이 보낸 메일도 그 팀의 발송이다.
 * 팀이 없는 설문(재배치 대기)은 줄이 없고 미배정이다. 팀 정보를 함께 읽는 것은 `withLinkedTeams` 의 재료다.
 */
export async function loadSurveyTeamLinks(executor: DbOrTx): Promise<SurveyTeamLink[]> {
  const rows = await executor
    .select({
      surveyId: surveys.id,
      teamId: teams.id,
      name: teams.name,
      status: teams.status,
      archivedAt: teams.archivedAt,
      updatedAt: teams.updatedAt,
    })
    .from(surveys)
    .innerJoin(teams, eq(teams.id, surveys.teamId))
    .where(isNotNull(surveys.teamId));
  return rows.map((r) => ({
    surveyId: r.surveyId,
    teamId: r.teamId,
    team: {
      id: r.teamId,
      name: r.name,
      archivedAt: r.status === 'archived' ? (r.archivedAt ?? r.updatedAt) : null,
    },
  }));
}

/**
 * 팀 목록에 설문 소속이 가리키는 팀을 빠짐없이 더한다. 팀 목록과 소속은 따로 읽는 두 조회라, 그 사이에 새 팀이
 * 생기고 설문이 그리로 옮겨 가면 소속만 새 팀을 안다 — 그대로 두면 그 설문의 발송이 팀 합계에도 미배정에도 들지
 * 않아 주기 총 통수가 줄어든다(Codex 리뷰 2026-12-02). 빠진 팀은 목록 맨 뒤에 붙는다.
 */
export function withLinkedTeams(teamRows: readonly BillingTeam[], links: readonly SurveyTeamLink[]): BillingTeam[] {
  const out = [...teamRows];
  const known = new Set(teamRows.map((t) => t.id));
  for (const link of links) {
    if (known.has(link.teamId)) continue;
    known.add(link.teamId);
    out.push({ ...link.team, sortOrder: out.length });
  }
  return out;
}

/** 설문 하나의 팀(활성·해산 무관). 팀이 없으면 null. */
export async function loadSurveyTeam(
  executor: DbOrTx,
  surveyId: string,
): Promise<{ teamId: string; name: string } | null> {
  const [row] = await executor
    .select({ teamId: teams.id, name: teams.name })
    .from(surveys)
    .innerJoin(teams, eq(teams.id, surveys.teamId))
    .where(eq(surveys.id, surveyId))
    .limit(1);
  return row ?? null;
}
