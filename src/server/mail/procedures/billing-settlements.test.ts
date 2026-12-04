import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/billing-settlements', () => ({
  confirmSettlement: vi.fn(),
  cancelSettlement: vi.fn(),
}));

import * as svc from '../services/billing-settlements';
import { billingSettlements } from './billing-settlements';

const SETTLEMENT_ID = '7231b5bc-c40e-4605-92cc-b4ded7afeff8';
const confirmInput = { cycleKey: '2026-11-21T00:00:00.000Z', expectedFingerprint: 'fp-seen' };

type UserType = 'internal' | 'guest' | 'fieldwork';

function userOf(
  id: string,
  email: string | null,
  userType: UserType = 'internal',
  isSuperadmin = userType === 'internal',
): NonNullable<ORPCContext['user']> {
  return { id, email, name: id, status: 'active', isSuperadmin, userType };
}

function contextFor(user: ORPCContext['user']): ORPCContext {
  return { db: {} as never, user };
}

const clientFor = (user: ORPCContext['user']) =>
  createRouterClient({ mail: { billing: { settlements: billingSettlements } } }, { context: contextFor(user) });

describe('billing.settlements procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('confirm 은 입력과 세션 사용자 id·이메일을 서비스에 넘긴다', async () => {
    vi.mocked(svc.confirmSettlement).mockResolvedValue({ settlementId: SETTLEMENT_ID });
    const res = await clientFor(userOf('admin-1', 'a@b.com')).mail.billing.settlements.confirm(confirmInput);
    expect(svc.confirmSettlement).toHaveBeenCalledWith(confirmInput, { id: 'admin-1', email: 'a@b.com' });
    expect(res).toEqual({ settlementId: SETTLEMENT_ID });
  });

  it('cancel 은 입력과 세션 사용자를 서비스에 넘기고 ok 를 돌려준다', async () => {
    vi.mocked(svc.cancelSettlement).mockResolvedValue(undefined);
    const res = await clientFor(userOf('admin-1', null)).mail.billing.settlements.cancel({
      settlementId: SETTLEMENT_ID,
    });
    expect(svc.cancelSettlement).toHaveBeenCalledWith({ settlementId: SETTLEMENT_ID }, { id: 'admin-1', email: null });
    expect(res).toEqual({ ok: true });
  });

  it('인증 없으면 UNAUTHORIZED', async () => {
    await expect(clientFor(null).mail.billing.settlements.confirm(confirmInput)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    await expect(
      clientFor(null).mail.billing.settlements.cancel({ settlementId: SETTLEMENT_ID }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('슈퍼어드민이 아닌 내부 계정은 FORBIDDEN — 정산 쓰기는 슈퍼어드민만 한다', async () => {
    const client = clientFor(userOf('staff-1', 's@b.com', 'internal', false));
    await expect(client.mail.billing.settlements.confirm(confirmInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(client.mail.billing.settlements.cancel({ settlementId: SETTLEMENT_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.confirmSettlement).not.toHaveBeenCalled();
    expect(svc.cancelSettlement).not.toHaveBeenCalled();
  });

  it('내부 계정이 아니면(게스트·실사) FORBIDDEN — 서비스를 부르지 않는다', async () => {
    for (const userType of ['guest', 'fieldwork'] as const) {
      const client = clientFor(userOf('ext-1', 'x@b.com', userType));
      await expect(client.mail.billing.settlements.confirm(confirmInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(client.mail.billing.settlements.cancel({ settlementId: SETTLEMENT_ID })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(svc.confirmSettlement).not.toHaveBeenCalled();
    expect(svc.cancelSettlement).not.toHaveBeenCalled();
  });

  it('cycleKey 가 비었거나 대조 지문이 비었으면 BAD_REQUEST', async () => {
    const client = clientFor(userOf('admin-1', 'a@b.com'));
    await expect(
      client.mail.billing.settlements.confirm({ cycleKey: '', expectedFingerprint: 'fp' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      client.mail.billing.settlements.confirm({ cycleKey: confirmInput.cycleKey, expectedFingerprint: '' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
