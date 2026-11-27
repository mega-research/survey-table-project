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

function contextFor(user: ORPCContext['user']): ORPCContext {
  return { db: {} as never, supabase: {} as never, user };
}

const clientFor = (user: ORPCContext['user']) =>
  createRouterClient({ mail: { billing: { settlements: billingSettlements } } }, { context: contextFor(user) });

describe('billing.settlements procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('confirm 은 입력과 세션 사용자 id·이메일을 서비스에 넘긴다', async () => {
    vi.mocked(svc.confirmSettlement).mockResolvedValue({ settlementId: SETTLEMENT_ID });
    const res = await clientFor({ id: 'admin-1', email: 'a@b.com' }).mail.billing.settlements.confirm(confirmInput);
    expect(svc.confirmSettlement).toHaveBeenCalledWith(confirmInput, { id: 'admin-1', email: 'a@b.com' });
    expect(res).toEqual({ settlementId: SETTLEMENT_ID });
  });

  it('cancel 은 입력과 세션 사용자를 서비스에 넘기고 ok 를 돌려준다', async () => {
    vi.mocked(svc.cancelSettlement).mockResolvedValue(undefined);
    const res = await clientFor({ id: 'admin-1', email: null }).mail.billing.settlements.cancel({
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

  it('관리자 목록 밖 사용자는 FORBIDDEN — 서비스를 부르지 않는다', async () => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    const client = clientFor({ id: 'staff-2', email: 's@b.com' });
    await expect(client.mail.billing.settlements.confirm(confirmInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(client.mail.billing.settlements.cancel({ settlementId: SETTLEMENT_ID })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.confirmSettlement).not.toHaveBeenCalled();
    expect(svc.cancelSettlement).not.toHaveBeenCalled();
  });

  it('게스트는 FORBIDDEN', async () => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:sv-1');
    await expect(
      clientFor({ id: 'guest-1', email: 'g@b.com' }).mail.billing.settlements.confirm(confirmInput),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(svc.confirmSettlement).not.toHaveBeenCalled();
  });

  it('cycleKey 가 비었거나 대조 지문이 비었으면 BAD_REQUEST', async () => {
    const client = clientFor({ id: 'admin-1', email: 'a@b.com' });
    await expect(
      client.mail.billing.settlements.confirm({ cycleKey: '', expectedFingerprint: 'fp' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(
      client.mail.billing.settlements.confirm({ cycleKey: confirmInput.cycleKey, expectedFingerprint: '' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
