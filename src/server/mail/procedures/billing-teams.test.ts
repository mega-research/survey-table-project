import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/billing-teams', () => ({
  createBillingTeam: vi.fn(),
  renameBillingTeam: vi.fn(),
  setBillingTeamArchived: vi.fn(),
  reorderBillingTeams: vi.fn(),
  assignSurveysToTeam: vi.fn(),
  getTeamManageOverview: vi.fn(),
  saveTeamShares: vi.fn(),
}));

import * as svc from '../services/billing-teams';
import { billingShares, billingTeams } from './billing-teams';

const TEAM = '7231b5bc-c40e-4605-92cc-b4ded7afeff8';
const SURVEY = '0f9a2c4e-7d1b-4a3c-9e8f-1b2c3d4e5f60';
const PERIOD = '5b0c8f1e-2a3d-4c5b-8e7f-9a0b1c2d3e4f';

function contextFor(user: { id: string; email: string } | null): ORPCContext {
  return {
    db: {} as never,
    user: user && { ...user, name: user.id, status: 'active', isSuperadmin: false, userType: 'internal' },
  };
}

const routerClientFor = (user: { id: string; email: string } | null) =>
  createRouterClient(
    { mail: { billing: { teams: billingTeams, shares: billingShares } } },
    { context: contextFor(user) },
  ).mail.billing;

const clientFor = (user: { id: string; email: string } | null) => routerClientFor(user).teams;
const sharesClientFor = (user: { id: string; email: string } | null) => routerClientFor(user).shares;

/** 모든 쓰기·읽기 procedure — 관문 시험을 한 번에 돈다. */
const calls: Array<[string, (c: ReturnType<typeof clientFor>) => Promise<unknown>]> = [
  ['create', (c) => c.create({ name: '1팀' })],
  ['rename', (c) => c.rename({ id: TEAM, name: '3팀' })],
  ['setArchived', (c) => c.setArchived({ id: TEAM, archived: true })],
  ['reorder', (c) => c.reorder({ ids: [TEAM] })],
  ['assignSurveys', (c) => c.assignSurveys({ surveyIds: [SURVEY], teamId: TEAM })],
  ['overview', (c) => c.overview()],
];

/** 몫 저장 — 같은 관문 시험을 돈다. */
const shareCalls: Array<[string, (c: ReturnType<typeof sharesClientFor>) => Promise<unknown>]> = [
  ['shares.save', (c) => c.save({ periodId: PERIOD, shares: [{ teamId: TEAM, shareEmails: 50_000 }] })],
];

describe('billing.teams procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it.each(calls)('%s — 세션이 없으면 UNAUTHORIZED', async (_name, call) => {
    await expect(call(clientFor(null))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it.each(calls)('%s — 게스트는 FORBIDDEN 이고 서비스에 닿지 않는다', async (_name, call) => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', `guest-1:${SURVEY}`);
    await expect(call(clientFor({ id: 'guest-1', email: 'g@b.com' }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(calls)('%s — 관리자 목록에 없는 계정은 FORBIDDEN', async (_name, call) => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    await expect(call(clientFor({ id: 'staff-9', email: 's@b.com' }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled();
  });

  it.each(shareCalls)('%s — 세션이 없으면 UNAUTHORIZED', async (_name, call) => {
    await expect(call(sharesClientFor(null))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it.each(shareCalls)('%s — 게스트는 FORBIDDEN 이고 서비스에 닿지 않는다', async (_name, call) => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', `guest-1:${SURVEY}`);
    await expect(call(sharesClientFor({ id: 'guest-1', email: 'g@b.com' }))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.saveTeamShares).not.toHaveBeenCalled();
  });

  it.each(shareCalls)('%s — 관리자 목록에 없는 계정은 FORBIDDEN', async (_name, call) => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    await expect(call(sharesClientFor({ id: 'staff-9', email: 's@b.com' }))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.saveTeamShares).not.toHaveBeenCalled();
  });

  it('shares.save 는 세션 사용자 id 를 고친 사람으로 넘긴다', async () => {
    vi.mocked(svc.saveTeamShares).mockResolvedValue();
    const input = { periodId: PERIOD, shares: [{ teamId: TEAM, shareEmails: 50_000 }] };
    await expect(sharesClientFor({ id: 'admin-1', email: 'a@b.com' }).save(input)).resolves.toEqual({ ok: true });
    expect(svc.saveTeamShares).toHaveBeenCalledWith(input, 'admin-1');
  });

  it('shares.save 는 같은 팀이 두 번 들었거나 음수·소수인 몫을 서비스에 닿기 전에 거부한다', async () => {
    const c = sharesClientFor({ id: 'admin-1', email: 'a@b.com' });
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

  it('create 는 이름 앞뒤 공백을 걷고 세션 사용자 id 를 만든 사람으로 넘긴다', async () => {
    vi.mocked(svc.createBillingTeam).mockResolvedValue({ id: TEAM });
    const res = await clientFor({ id: 'admin-1', email: 'a@b.com' }).create({ name: '  1팀 ' });
    expect(svc.createBillingTeam).toHaveBeenCalledWith({ name: '1팀' }, 'admin-1');
    expect(res).toEqual({ id: TEAM });
  });

  it('빈 이름은 서비스에 닿기 전에 거부한다', async () => {
    await expect(clientFor({ id: 'admin-1', email: 'a@b.com' }).create({ name: '   ' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(svc.createBillingTeam).not.toHaveBeenCalled();
  });

  it('assignSurveys 는 겹친 설문 id 를 하나로 접고 지정자를 넘긴다 — 미배정(null)도 받는다', async () => {
    vi.mocked(svc.assignSurveysToTeam).mockResolvedValue();
    const c = clientFor({ id: 'admin-1', email: 'a@b.com' });
    await c.assignSurveys({ surveyIds: [SURVEY, SURVEY], teamId: null });
    expect(svc.assignSurveysToTeam).toHaveBeenCalledWith({ surveyIds: [SURVEY], teamId: null }, 'admin-1');
  });

  it('reorder 는 같은 팀이 두 번 들어 있으면 거부한다', async () => {
    await expect(clientFor({ id: 'admin-1', email: 'a@b.com' }).reorder({ ids: [TEAM, TEAM] })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(svc.reorderBillingTeams).not.toHaveBeenCalled();
  });
});
