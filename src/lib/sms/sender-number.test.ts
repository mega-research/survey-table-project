import { describe, expect, it } from 'vitest';

import { resolveSmsSender } from './sender-number';

const TEAM = { name: '연구2본부 - 3팀', number: '0234472210' };
const DEFAULT = '0234471087';

describe('resolveSmsSender — 회차에 적을 발신번호 (PRD 표 3)', () => {
  it('팀 번호가 솔라피에서 ACTIVE 면 팀 번호로 보낸다', () => {
    expect(
      resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set(['0234472210', DEFAULT]) }),
    ).toEqual({ kind: 'ok', number: '0234472210', teamNumberUnusable: null });
  });

  it('팀 번호가 없으면 대표 발신번호로 보낸다 — 안내 없음', () => {
    expect(
      resolveSmsSender({
        team: { name: TEAM.name, number: null },
        defaultNumber: DEFAULT,
        active: new Set([DEFAULT]),
      }),
    ).toEqual({ kind: 'ok', number: DEFAULT, teamNumberUnusable: null });
  });

  it('설문이 팀에 배정되지 않았으면 대표 발신번호로 보낸다', () => {
    expect(resolveSmsSender({ team: null, defaultNumber: DEFAULT, active: new Set([DEFAULT]) })).toEqual({
      kind: 'ok',
      number: DEFAULT,
      teamNumberUnusable: null,
    });
  });

  it('팀 번호를 솔라피에서 쓸 수 없으면 대표 발신번호로 보내고 그 사실을 알린다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set([DEFAULT]) })).toEqual({
      kind: 'ok',
      number: DEFAULT,
      teamNumberUnusable: { teamName: '연구2본부 - 3팀', teamNumber: '0234472210' },
    });
  });

  it('팀 번호도 대표 발신번호도 쓸 수 없으면 막는다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: new Set() })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
    expect(
      resolveSmsSender({ team: { name: TEAM.name, number: null }, defaultNumber: DEFAULT, active: new Set() }),
    ).toEqual({ kind: 'blocked', reason: 'no_sender' });
  });

  it('대표 발신번호가 없고 팀 번호도 없으면 막는다 — 솔라피 조회 여부와 무관', () => {
    expect(resolveSmsSender({ team: null, defaultNumber: null, active: new Set(['0234472210']) })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
    expect(resolveSmsSender({ team: null, defaultNumber: null, active: null })).toEqual({
      kind: 'blocked',
      reason: 'no_sender',
    });
  });

  it('솔라피 조회가 실패하면 저장된 번호를 확인 없이 그대로 쓴다 — 팀 번호 먼저', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: DEFAULT, active: null })).toEqual({
      kind: 'ok',
      number: '0234472210',
      teamNumberUnusable: null,
    });
    expect(
      resolveSmsSender({ team: { name: TEAM.name, number: null }, defaultNumber: DEFAULT, active: null }),
    ).toEqual({ kind: 'ok', number: DEFAULT, teamNumberUnusable: null });
  });

  it('대표 발신번호가 없어도 팀 번호가 ACTIVE 면 보낸다', () => {
    expect(resolveSmsSender({ team: TEAM, defaultNumber: null, active: new Set(['0234472210']) })).toEqual({
      kind: 'ok',
      number: '0234472210',
      teamNumberUnusable: null,
    });
  });
});
