import { describe, expect, it, vi } from 'vitest';

import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import type { SmsBatchReconcileResult } from '@/server/sms/services/campaign-reconcile';

import {
  SMS_RECONCILE_SCHEDULE,
  type SmsReconcileOps,
  type SmsReconcileStep,
  handleSmsCampaignDispatched,
  runSmsBatchReconcile,
} from './sms-campaign-reconciler';

const DATA = { campaignId: 'campaign-1', surveyId: 'survey-1', batchId: 'batch-1' };

/** 단계를 그대로 실행하는 가짜 step — 부른 순서를 모은다. */
function fakeStep() {
  const order: string[] = [];
  const step: SmsReconcileStep = {
    run: async (id, callback) => {
      order.push(id);
      return callback();
    },
    sleep: async (id, duration) => {
      order.push(`${id}(${duration})`);
    },
  };
  return { step, order };
}

const round = (over: Partial<SmsBatchReconcileResult> = {}): SmsBatchReconcileResult => ({
  checked: 3,
  updated: 0,
  corrected: 0,
  pending: 0,
  remaining: 0,
  ...over,
});

function opsOf(over: Partial<SmsReconcileOps> = {}): SmsReconcileOps {
  return {
    load: vi.fn(async () => ({ campaignId: 'campaign-1', simulated: false })),
    reconcile: vi.fn(async () => round()),
    closeUnconfirmed: vi.fn(async () => ({ closed: 0, campaignId: 'campaign-1', campaignCompleted: false })),
    confirmCost: vi.fn(async () => ({
      confirmed: true,
      reason: null,
      chargedAmount: 135,
      campaignId: 'campaign-1',
      campaignConfirmed: true,
    })),
    ...over,
  };
}

describe('문자 결과 재조정 잡 — 5분 · 1시간 · 24시간 · 73시간', () => {
  it('일정은 누적 5분 · 1시간 · 24시간 · 73시간이다', () => {
    expect(SMS_RECONCILE_SCHEDULE.map((s) => [s.id, s.wait])).toEqual([
      ['5m', '5m'],
      ['1h', '55m'],
      ['24h', '23h'],
      ['73h', '49h'],
    ]);
  });

  it('결과가 끝내 오지 않으면 네 번 조회하고 73시간 뒤 「결과 미확인」으로 닫는다', async () => {
    const ops = opsOf({
      reconcile: vi.fn(async () => round({ pending: 2, remaining: 2 })),
      closeUnconfirmed: vi.fn(async () => ({ closed: 2, campaignId: 'campaign-1', campaignCompleted: true })),
    });
    const { step, order } = fakeStep();

    const result = await runSmsBatchReconcile(DATA, step, ops);

    expect(order).toEqual([
      'load',
      'wait-5m(5m)',
      'reconcile-5m',
      'wait-1h(55m)',
      'reconcile-1h',
      'wait-24h(23h)',
      'reconcile-24h',
      'wait-73h(49h)',
      'reconcile-73h',
      'close-unconfirmed',
      'confirm-cost',
    ]);
    expect(ops.reconcile).toHaveBeenCalledTimes(4);
    expect(ops.closeUnconfirmed).toHaveBeenCalledWith('batch-1');
    expect(result).toMatchObject({ skipped: false, closedUnconfirmed: 2 });
  });

  it('조회에서 전부 정해졌으면 남은 회차를 기다리지 않고 끝낸다 — 닫을 것도 없다', async () => {
    const reconcile = vi
      .fn()
      .mockResolvedValueOnce(round({ updated: 1, pending: 2, remaining: 2 }))
      .mockResolvedValueOnce(round({ updated: 2 }));
    const ops = opsOf({ reconcile });
    const { step, order } = fakeStep();

    const result = await runSmsBatchReconcile(DATA, step, ops);

    expect(order).toEqual([
      'load',
      'wait-5m(5m)',
      'reconcile-5m',
      'wait-1h(55m)',
      'reconcile-1h',
      'confirm-cost',
    ]);
    expect(ops.closeUnconfirmed).not.toHaveBeenCalled();
    expect(result).toMatchObject({ skipped: false, closedUnconfirmed: null });
  });

  it('우리 쪽은 다 끝났어도 조회가 아직 결과 없음이라 하면 다음 회차에 다시 본다(웹훅만 믿고 끝내지 않는다)', async () => {
    const reconcile = vi
      .fn()
      .mockResolvedValueOnce(round({ pending: 1, remaining: 0 }))
      .mockResolvedValueOnce(round({ corrected: 1, updated: 1 }));
    const { step, order } = fakeStep();

    await runSmsBatchReconcile(DATA, step, opsOf({ reconcile }));

    expect(order).toContain('reconcile-1h');
    expect(order).not.toContain('reconcile-24h');
  });

  it('가짜 회차는 기다리지 않고 바로 돈다', async () => {
    const ops = opsOf({ load: vi.fn(async () => ({ campaignId: 'campaign-1', simulated: true })) });
    const { step, order } = fakeStep();

    const result = await runSmsBatchReconcile(DATA, step, ops);

    expect(order).toEqual(['load', 'reconcile-5m']);
    expect(result).toMatchObject({ simulated: true, closedUnconfirmed: null });
  });

  it('결과가 다 정해지면 묶음의 과금 합계로 실제 비용을 확정한다 — 일찍 끝났어도', async () => {
    const ops = opsOf();
    const { step, order } = fakeStep();

    const result = await runSmsBatchReconcile(DATA, step, ops);

    expect(order).toEqual(['load', 'wait-5m(5m)', 'reconcile-5m', 'confirm-cost']);
    expect(ops.confirmCost).toHaveBeenCalledWith('batch-1');
    expect(result).toMatchObject({ cost: { confirmed: true, chargedAmount: 135 } });
  });

  it('가짜 회차는 비용이 없다 — 확정 단계를 돌지 않는다', async () => {
    const ops = opsOf({ load: vi.fn(async () => ({ campaignId: 'campaign-1', simulated: true })) });

    const result = await runSmsBatchReconcile(DATA, fakeStep().step, ops);

    expect(ops.confirmCost).not.toHaveBeenCalled();
    expect(result).toMatchObject({ cost: null });
  });

  it('결과를 끝내 확인하지 못했으면(마지막 조회 실패) 비용도 확정하지 않는다', async () => {
    const reconcile = vi
      .fn()
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockRejectedValueOnce(new SmsGatewayError('unavailable', '응답 없음'));
    const ops = opsOf({ reconcile });

    await expect(runSmsBatchReconcile(DATA, fakeStep().step, ops)).rejects.toThrow('응답 없음');
    expect(ops.confirmCost).not.toHaveBeenCalled();
  });

  it('발송되지 않았거나 없는 묶음이면 아무것도 하지 않는다', async () => {
    const ops = opsOf({ load: vi.fn(async () => null) });
    const { step, order } = fakeStep();

    expect(await runSmsBatchReconcile(DATA, step, ops)).toEqual({ skipped: true, batchId: 'batch-1' });
    expect(order).toEqual(['load']);
    expect(ops.reconcile).not.toHaveBeenCalled();
  });

  it('앞 회차에서 서비스가 답하지 않아도 다음 회차로 넘어간다', async () => {
    const reconcile = vi
      .fn()
      .mockRejectedValueOnce(new SmsGatewayError('unavailable', '응답 없음'))
      .mockResolvedValueOnce(round({ updated: 3 }));
    const { step, order } = fakeStep();

    const result = await runSmsBatchReconcile(DATA, step, opsOf({ reconcile }));

    expect(order).toEqual([
      'load',
      'wait-5m(5m)',
      'reconcile-5m',
      'wait-1h(55m)',
      'reconcile-1h',
      'confirm-cost',
    ]);
    expect(result).toMatchObject({
      rounds: [
        { round: '5m', ok: false, error: 'unavailable' },
        { round: '1h', ok: true, updated: 3 },
      ],
    });
  });

  it('마지막 회차의 조회가 실패하면 「결과 미확인」으로 닫지 않고 오류를 올린다(잡의 재시도에 맡긴다)', async () => {
    const reconcile = vi
      .fn()
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockResolvedValueOnce(round({ pending: 1, remaining: 1 }))
      .mockRejectedValueOnce(new SmsGatewayError('unavailable', '응답 없음'));
    const ops = opsOf({ reconcile });

    await expect(runSmsBatchReconcile(DATA, fakeStep().step, ops)).rejects.toThrow('응답 없음');
    expect(ops.closeUnconfirmed).not.toHaveBeenCalled();
  });

  it('게이트웨이 오류가 아닌 실패(DB 등)는 앞 회차에서도 삼키지 않는다', async () => {
    const reconcile = vi.fn().mockRejectedValueOnce(new Error('connection reset'));

    await expect(runSmsBatchReconcile(DATA, fakeStep().step, opsOf({ reconcile }))).rejects.toThrow(
      'connection reset',
    );
  });

  it('한 줄 로그에는 회차 · 묶음 id 와 건수만 싣고, 결과 미확인으로 닫았으면 경고로 남긴다', async () => {
    const info = vi.fn();
    const warn = vi.fn();
    const ops = opsOf({
      reconcile: vi.fn(async () => round({ pending: 1, remaining: 1 })),
      closeUnconfirmed: vi.fn(async () => ({ closed: 1, campaignId: 'campaign-1', campaignCompleted: true })),
    });

    await handleSmsCampaignDispatched(DATA, fakeStep().step, { info, warn }, ops);

    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    const [fields] = warn.mock.calls[0]!;
    expect(fields).toMatchObject({
      functionId: 'sms-campaign-reconciler',
      campaignId: 'campaign-1',
      batchId: 'batch-1',
      closedUnconfirmed: 1,
    });
    expect(Object.keys(fields as object).sort()).toEqual([
      'batchId',
      'campaignId',
      'chargedAmount',
      'closedUnconfirmed',
      'costConfirmed',
      'functionId',
      'rounds',
      'simulated',
    ]);
  });
});
