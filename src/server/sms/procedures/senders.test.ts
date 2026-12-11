import { createRouterClient } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/sender-settings', () => ({
  getSmsSendersOverview: vi.fn(),
  setDefaultSmsSender: vi.fn(),
  setTeamSmsSender: vi.fn(),
}));

import * as svc from '../services/sender-settings';
import { senders } from './senders';

const TEAM_ID = '5f2b8a8e-8c1e-4f6a-9d39-1c2a3b4c5d6e';

type UserType = 'internal' | 'guest' | 'fieldwork';

function userOf(
  id: string,
  userType: UserType = 'internal',
  isSuperadmin = userType === 'internal',
): NonNullable<ORPCContext['user']> {
  return { id, email: `${id}@b.com`, name: id, status: 'active', isSuperadmin, userType };
}

const clientFor = (user: ORPCContext['user']) =>
  createRouterClient({ sms: { senders } }, { context: { db: {} as never, user } });

describe('sms.senders procedures — 대표 발신번호 · 팀 발신번호 (슈퍼어드민 전용)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('overview 는 서비스의 현황을 그대로 돌려준다', async () => {
    const overview = { defaultSender: null, teams: [], lookupFailed: false };
    vi.mocked(svc.getSmsSendersOverview).mockResolvedValue(overview);
    expect(await clientFor(userOf('admin-1')).sms.senders.overview()).toEqual(overview);
  });

  it('setDefault · setTeam 은 입력과 세션 사용자 id 를 서비스에 넘긴다', async () => {
    vi.mocked(svc.setDefaultSmsSender).mockResolvedValue(undefined);
    vi.mocked(svc.setTeamSmsSender).mockResolvedValue(undefined);
    const client = clientFor(userOf('admin-1'));
    expect(await client.sms.senders.setDefault({ number: '02-3447-1087' })).toEqual({ ok: true });
    expect(svc.setDefaultSmsSender).toHaveBeenCalledWith({ number: '02-3447-1087' }, 'admin-1');
    expect(await client.sms.senders.setTeam({ teamId: TEAM_ID, number: null })).toEqual({ ok: true });
    expect(svc.setTeamSmsSender).toHaveBeenCalledWith({ teamId: TEAM_ID, number: null }, 'admin-1');
  });

  it('팀 id 모양이 틀리면 서비스를 부르지 않고 BAD_REQUEST', async () => {
    await expect(
      clientFor(userOf('admin-1')).sms.senders.setTeam({ teamId: 'nope', number: '0234471087' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(svc.setTeamSmsSender).not.toHaveBeenCalled();
  });

  it('인증 없으면 UNAUTHORIZED', async () => {
    await expect(clientFor(null).sms.senders.overview()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('슈퍼어드민이 아닌 내부 계정 · 게스트 · 실사는 FORBIDDEN — 서비스를 부르지 않는다', async () => {
    for (const user of [userOf('staff-1', 'internal', false), userOf('guest-1', 'guest'), userOf('fw-1', 'fieldwork')]) {
      const client = clientFor(user);
      await expect(client.sms.senders.overview()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(client.sms.senders.setDefault({ number: '0234471087' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(client.sms.senders.setTeam({ teamId: TEAM_ID, number: null })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(svc.getSmsSendersOverview).not.toHaveBeenCalled();
    expect(svc.setDefaultSmsSender).not.toHaveBeenCalled();
    expect(svc.setTeamSmsSender).not.toHaveBeenCalled();
  });
});
