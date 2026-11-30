import { describe, expect, it } from 'vitest';

import { defaultSurveyListWhose, remembersSurveyListWhose } from './survey-builder-io';

// 설문 목록 보는 자리의 역할 기본값 (0158) — 고른 적이 없을 때만 쓴다.

describe('defaultSurveyListWhose', () => {
  it('팀 범위의 팀원은 내 설문이 기본이다', () => {
    expect(
      defaultSurveyListWhose({
        isSuperadmin: false,
        isLeaderOfScopeTeam: false,
        scopeKind: 'team',
      }),
    ).toBe('mine');
  });

  it('그 팀의 팀장과 슈퍼어드민은 팀 전체가 기본이다', () => {
    expect(
      defaultSurveyListWhose({ isSuperadmin: false, isLeaderOfScopeTeam: true, scopeKind: 'team' }),
    ).toBe('team');
    expect(
      defaultSurveyListWhose({ isSuperadmin: true, isLeaderOfScopeTeam: false, scopeKind: 'team' }),
    ).toBe('team');
  });

  it('시스템 전체 보기·미배치는 늘 팀 전체다 — 「내 설문」이라는 자리가 없다', () => {
    expect(
      defaultSurveyListWhose({
        isSuperadmin: true,
        isLeaderOfScopeTeam: false,
        scopeKind: 'system',
      }),
    ).toBe('team');
    expect(
      defaultSurveyListWhose({
        isSuperadmin: false,
        isLeaderOfScopeTeam: false,
        scopeKind: 'none',
      }),
    ).toBe('team');
  });
});

// 저장된 선택·역할 기본값을 쓰는 자리 — 내 소속 팀의 첫 화면뿐 (2026-11-30).
describe('remembersSurveyListWhose', () => {
  const ownRoot = {
    scopeKind: 'team' as const,
    isMemberOfScopeTeam: true,
    groupId: null,
    narrowedTeamId: null,
  };

  it('내 소속 팀의 첫 화면은 저장된 선택을 쓴다', () => {
    expect(remembersSurveyListWhose(ownRoot)).toBe(true);
  });

  it('그룹을 열면 풀린다', () => {
    expect(remembersSurveyListWhose({ ...ownRoot, groupId: 'g' })).toBe(false);
  });

  it('소속이 아닌 팀(슈퍼어드민이 고른 남의 팀)·팀 좁힘은 풀린다', () => {
    expect(remembersSurveyListWhose({ ...ownRoot, isMemberOfScopeTeam: false })).toBe(false);
    expect(remembersSurveyListWhose({ ...ownRoot, narrowedTeamId: 't' })).toBe(false);
  });

  it('시스템 전체 보기·미배치는 자리가 없다', () => {
    expect(remembersSurveyListWhose({ ...ownRoot, scopeKind: 'system' })).toBe(false);
    expect(remembersSurveyListWhose({ ...ownRoot, scopeKind: 'none' })).toBe(false);
  });
});
