import { createRouterClient } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/billing-shares', () => ({
  getTeamShareOverview: vi.fn(),
  saveTeamShares: vi.fn(),
}));

import * as svc from '../services/billing-shares';
import { billingShares } from './billing-shares';

const TEAM = '7231b5bc-c40e-4605-92cc-b4ded7afeff8';
const PERIOD = '5b0c8f1e-2a3d-4c5b-8e7f-9a0b1c2d3e4f';

type UserType = 'internal' | 'guest' | 'fieldwork';

interface TestUser {
  id: string;
  userType: UserType;
  isSuperadmin?: boolean;
}

function contextFor(user: TestUser | null): ORPCContext {
  return {
    db: {} as never,
    user: user && {
      id: user.id,
      email: `${user.id}@b.com`,
      name: user.id,
      status: 'active',
      isSuperadmin: user.isSuperadmin ?? false,
      userType: user.userType,
    },
  };
}

const clientFor = (user: TestUser | null) =>
  createRouterClient({ mail: { billing: { shares: billingShares } } }, { context: contextFor(user) }).mail.billing
    .shares;

const validInput = { periodId: PERIOD, shares: [{ teamId: TEAM, shareEmails: 50_000 }] };

describe('billing.shares procedures', () => {
  beforeEach(() => vi.clearAllMocks());

  it('세션이 없으면 UNAUTHORIZED', async () => {
    await expect(clientFor(null).save(validInput)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it.each(['guest', 'fieldwork'] as const)('%s 계정은 FORBIDDEN 이고 서비스에 닿지 않는다', async (userType) => {
    await expect(clientFor({ id: 'ext-1', userType }).save(validInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(svc.saveTeamShares).not.toHaveBeenCalled();
  });

  it('슈퍼어드민이 아닌 내부 계정은 FORBIDDEN — 몫은 슈퍼어드민만 정한다', async () => {
    await expect(clientFor({ id: 'staff-1', userType: 'internal' }).save(validInput)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.saveTeamShares).not.toHaveBeenCalled();
  });

  it('save 는 세션 사용자 id 를 고친 사람으로 넘긴다', async () => {
    vi.mocked(svc.saveTeamShares).mockResolvedValue();
    await expect(clientFor({ id: 'admin-1', userType: 'internal', isSuperadmin: true }).save(validInput)).resolves.toEqual({
      ok: true,
    });
    expect(svc.saveTeamShares).toHaveBeenCalledWith(validInput, 'admin-1');
  });

  it('save 는 같은 팀이 두 번 들었거나 음수·소수인 몫을 서비스에 닿기 전에 거부한다', async () => {
    const c = clientFor({ id: 'admin-1', userType: 'internal', isSuperadmin: true });
    const bad = [
      [{ teamId: TEAM, shareEmails: 1 }, { teamId: TEAM, shareEmails: 2 }],
      [{ teamId: TEAM, shareEmails: -1 }],
      [{ teamId: TEAM, shareEmails: 1.5 }],
    ];
    for (const shares of bad) {
      await expect(c.save({ periodId: PERIOD, shares })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(svc.saveTeamShares).not.toHaveBeenCalled();
  });
});
