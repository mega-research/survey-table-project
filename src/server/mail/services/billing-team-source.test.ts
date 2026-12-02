import { describe, expect, it, vi } from 'vitest';

vi.mock('@/db', () => ({ db: {} }));

import { withLinkedTeams, type BillingTeam, type SurveyTeamLink } from './billing-team-source';

const listed: BillingTeam[] = [
  { id: 't1', name: '1팀', sortOrder: 0, archivedAt: null },
  { id: 't3', name: '3팀', sortOrder: 1, archivedAt: null },
];

const link = (surveyId: string, teamId: string, name: string): SurveyTeamLink => ({
  surveyId,
  teamId,
  team: { id: teamId, name, archivedAt: null },
});

describe('withLinkedTeams — 팀 목록과 설문 소속을 따로 읽은 틈', () => {
  it('목록에 있는 팀만 가리키면 목록을 그대로 돌려준다', () => {
    expect(withLinkedTeams(listed, [link('s1', 't1', '1팀'), link('s2', 't3', '3팀')])).toEqual(listed);
  });

  it('목록 조회 뒤 생긴 팀을 소속이 가리키면 그 팀을 맨 뒤에 한 번만 더한다 — 그 설문의 발송이 합계에서 빠지지 않게', () => {
    const merged = withLinkedTeams(listed, [link('s1', 't9', '새 9팀'), link('s2', 't9', '새 9팀')]);
    expect(merged).toEqual([...listed, { id: 't9', name: '새 9팀', sortOrder: 2, archivedAt: null }]);
  });
});
