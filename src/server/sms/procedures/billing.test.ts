import { createRouterClient } from '@orpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/settlements', () => ({
  confirmSmsSettlement: vi.fn(),
  cancelSmsSettlement: vi.fn(),
}));

import * as svc from '../services/settlements';
import { billing } from './billing';

const SETTLEMENT_ID = '7231b5bc-c40e-4605-92cc-b4ded7afeff8';

type UserType = 'internal' | 'guest' | 'fieldwork';

function userOf(
  id: string,
  email: string | null,
  userType: UserType = 'internal',
  isSuperadmin = userType === 'internal',
): NonNullable<ORPCContext['user']> {
  return { id, email, name: id, status: 'active', isSuperadmin, userType };
}

const clientFor = (user: ORPCContext['user']) =>
  createRouterClient({ sms: { billing } }, { context: { db: {} as never, user } });

describe('sms.billing procedures — 문자 달 정산 확정 · 취소', () => {
  beforeEach(() => vi.clearAllMocks());

  it('confirm 은 달과 세션 사용자 id · 이메일을 서비스에 넘긴다', async () => {
    vi.mocked(svc.confirmSmsSettlement).mockResolvedValue({ settlementId: SETTLEMENT_ID });
    const res = await clientFor(userOf('admin-1', 'a@b.com')).sms.billing.confirm({ month: '2026-11' });
    expect(svc.confirmSmsSettlement).toHaveBeenCalledWith({ month: '2026-11' }, { id: 'admin-1', email: 'a@b.com' });
    expect(res).toEqual({ settlementId: SETTLEMENT_ID });
  });

  it('cancel 은 확정 id 와 세션 사용자를 넘기고 ok 를 돌려준다', async () => {
    vi.mocked(svc.cancelSmsSettlement).mockResolvedValue(undefined);
    const res = await clientFor(userOf('admin-1', null)).sms.billing.cancel({ settlementId: SETTLEMENT_ID });
    expect(svc.cancelSmsSettlement).toHaveBeenCalledWith({ settlementId: SETTLEMENT_ID }, { id: 'admin-1', email: null });
    expect(res).toEqual({ ok: true });
  });

  it('달 모양이 틀리면 서비스를 부르지 않고 BAD_REQUEST', async () => {
    const client = clientFor(userOf('admin-1', 'a@b.com'));
    for (const month of ['2026-13', '2026-1', 'nope']) {
      await expect(client.sms.billing.confirm({ month })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(svc.confirmSmsSettlement).not.toHaveBeenCalled();
  });

  it('인증 없으면 UNAUTHORIZED', async () => {
    await expect(clientFor(null).sms.billing.confirm({ month: '2026-11' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('슈퍼어드민이 아닌 내부 계정 · 게스트 · 실사는 FORBIDDEN — 서비스를 부르지 않는다', async () => {
    const users = [
      userOf('staff-1', 's@b.com', 'internal', false),
      userOf('guest-1', 'g@b.com', 'guest'),
      userOf('fw-1', 'f@b.com', 'fieldwork'),
    ];
    for (const user of users) {
      const client = clientFor(user);
      await expect(client.sms.billing.confirm({ month: '2026-11' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(client.sms.billing.cancel({ settlementId: SETTLEMENT_ID })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(svc.confirmSmsSettlement).not.toHaveBeenCalled();
    expect(svc.cancelSmsSettlement).not.toHaveBeenCalled();
  });
});
