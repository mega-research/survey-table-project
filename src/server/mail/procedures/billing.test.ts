import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

vi.mock('../services/billing', () => ({
  createBillingPeriod: vi.fn(),
  deleteLatestBillingPeriod: vi.fn(),
}));

import * as svc from '../services/billing';
import { billing } from './billing';

function authedContext(): ORPCContext {
  return { db: {} as never, user: { id: 'admin-1', email: 'a@b.com', name: '관리자', status: 'active', isSuperadmin: true, userType: 'internal' } };
}

const validCreateInput = {
  startDate: '2026-06-01',
  planLabel: 'Pro 50K',
  monthlyFeeKrw: 28600,
  includedEmails: 50000,
  overagePer1kKrw: 1290,
};

describe('billing procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('create는 input과 user.id를 service.createBillingPeriod에 위임하고 ok를 반환한다', async () => {
    vi.mocked(svc.createBillingPeriod).mockResolvedValue(undefined as never);
    const client = createRouterClient({ mail: { billing } }, { context: authedContext() });
    const res = await client.mail.billing.create(validCreateInput);
    expect(svc.createBillingPeriod).toHaveBeenCalledWith(validCreateInput, 'admin-1');
    expect(res).toEqual({ ok: true });
  });

  it('create는 service throw(day 범위/unique 변환 메시지)를 그대로 전파한다', async () => {
    vi.mocked(svc.createBillingPeriod).mockRejectedValue(
      new Error('동일한 시작일의 요금제가 이미 등록되어 있습니다.') as never,
    );
    const client = createRouterClient({ mail: { billing } }, { context: authedContext() });
    await expect(client.mail.billing.create(validCreateInput)).rejects.toThrow(
      '동일한 시작일의 요금제가 이미 등록되어 있습니다.',
    );
  });

  it('deleteLatest는 id를 service.deleteLatestBillingPeriod에 위임하고 ok를 반환한다', async () => {
    vi.mocked(svc.deleteLatestBillingPeriod).mockResolvedValue(undefined as never);
    const client = createRouterClient({ mail: { billing } }, { context: authedContext() });
    const res = await client.mail.billing.deleteLatest({
      id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8',
    });
    expect(svc.deleteLatestBillingPeriod).toHaveBeenCalledWith(
      '7231b5bc-c40e-4605-92cc-b4ded7afeff8',
    );
    expect(res).toEqual({ ok: true });
  });

  it('deleteLatest는 service throw(더 최근 행 존재 등)를 그대로 전파한다', async () => {
    vi.mocked(svc.deleteLatestBillingPeriod).mockRejectedValue(
      new Error('더 최근의 요금제가 존재합니다. 가장 최근 행부터 차례로 삭제해주세요.') as never,
    );
    const client = createRouterClient({ mail: { billing } }, { context: authedContext() });
    await expect(
      client.mail.billing.deleteLatest({ id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8' }),
    ).rejects.toThrow('더 최근의 요금제가 존재합니다');
  });

  it('인증 없으면 create가 UNAUTHORIZED로 막힌다', async () => {
    const client = createRouterClient(
      { mail: { billing } },
      { context: { db: {} as never, user: null } },
    );
    await expect(client.mail.billing.create(validCreateInput)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('인증 없으면 deleteLatest가 UNAUTHORIZED로 막힌다', async () => {
    const client = createRouterClient(
      { mail: { billing } },
      { context: { db: {} as never, user: null } },
    );
    await expect(
      client.mail.billing.deleteLatest({ id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('슈퍼어드민이 아닌 내부 계정은 요금제 등록·삭제가 FORBIDDEN — 서비스에 닿지 않는다', async () => {
    const staff = authedContext();
    const client = createRouterClient(
      { mail: { billing } },
      { context: { ...staff, user: { ...staff.user!, id: 'staff-1', isSuperadmin: false } } },
    );
    await expect(client.mail.billing.create(validCreateInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      client.mail.billing.deleteLatest({ id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(svc.createBillingPeriod).not.toHaveBeenCalled();
    expect(svc.deleteLatestBillingPeriod).not.toHaveBeenCalled();
  });

  it('게스트 계정은 billing.create 가 FORBIDDEN', async () => {
    const client = createRouterClient(
      { mail: { billing } },
      { context: { db: {} as never, user: { id: 'guest-1', email: 'g@b.com', name: '게스트', status: 'active', isSuperadmin: false, userType: 'guest' } } },
    );
    await expect(client.mail.billing.create(validCreateInput)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(svc.createBillingPeriod).not.toHaveBeenCalled();
  });
});
