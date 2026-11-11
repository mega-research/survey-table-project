import { describe, expect, it, vi } from 'vitest';

import { SMS_CAMPAIGN_QUEUED_EVENT } from '@/server/sms/domain/sms-campaign';

import { type SmsSweepOps, type SmsSweepStep, runSmsFallbackSweep } from './sms-fallback-sweeper';

// 잡 모듈을 불러오면 서비스(= DB)까지 딸려 온다 — 흐름만 보므로 서비스는 통째로 갈아 끼운다.
vi.mock('@/server/sms/services/fallback-sweep', () => ({
  confirmPendingSmsFallbacks: vi.fn(),
  listStalledSmsBatches: vi.fn(),
  listStalledSendingSmsBatches: vi.fn(),
  closeOverdueSmsBatches: vi.fn(),
}));

function fakeStep() {
  const order: string[] = [];
  const events: { id: string; events: { name: string; data: unknown }[] }[] = [];
  const step: SmsSweepStep = {
    run: async (id, callback) => {
      order.push(id);
      return callback();
    },
    sendEvent: async (id, sent) => {
      order.push(id);
      events.push({ id, events: sent });
    },
  };
  return { step, order, events };
}

function ops(overrides: Partial<SmsSweepOps> = {}): SmsSweepOps {
  return {
    confirmPending: async () => ({ recipients: 0, batchIds: [], held: 0, failedBatches: 0 }),
    listStalled: async () => [],
    listStalledSending: async () => [],
    closeOverdue: async () => ({ batchIds: [], closed: 0, failedBatches: 0 }),
    ...overrides,
  };
}

describe('runSmsFallbackSweep — 문자 대체 발송 정기 점검', () => {
  it('표식 확인 → 큐에 못 오른 묶음 → 「메시지 넣음」에 멈춘 묶음 → 사흘 지난 묶음 순서로 본다. 다시 올릴 묶음이 없으면 발행하지 않는다', async () => {
    const { step, order, events } = fakeStep();
    const info = vi.fn();

    const result = await runSmsFallbackSweep(step, { info }, ops());

    expect(order).toEqual([
      'confirm-pending-fallbacks',
      'list-stalled-batches',
      'list-stalled-sending-batches',
      'close-overdue-batches',
    ]);
    expect(events).toEqual([]);
    expect(info).not.toHaveBeenCalled();
    expect(result).toEqual({
      pendingRecipients: 0,
      held: 0,
      requeued: 0,
      resumed: 0,
      closedUnconfirmed: 0,
    });
  });

  it('큐에 오르지 못한 묶음은 묶음마다 `sms/campaign.queued` 를 다시 낸다 — 로그에는 묶음 id 만', async () => {
    const { step, order, events } = fakeStep();
    const info = vi.fn();
    const stalled = [
      { campaignId: 'c-1', surveyId: 'sv-1', batchId: 'b-1' },
      { campaignId: 'c-2', surveyId: 'sv-1', batchId: 'b-2' },
    ];

    const result = await runSmsFallbackSweep(
      step,
      { info },
      ops({
        confirmPending: async () => ({
          recipients: 3,
          batchIds: ['b-9'],
          held: 1,
          failedBatches: 0,
        }),
        listStalled: async () => stalled,
        closeOverdue: async () => ({ batchIds: ['b-7'], closed: 4, failedBatches: 0 }),
      }),
    );

    expect(order).toEqual([
      'confirm-pending-fallbacks',
      'list-stalled-batches',
      'requeue-stalled-batches',
      'list-stalled-sending-batches',
      'close-overdue-batches',
    ]);
    expect(events).toEqual([
      {
        id: 'requeue-stalled-batches',
        events: stalled.map((data) => ({ name: SMS_CAMPAIGN_QUEUED_EVENT, data })),
      },
    ]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toEqual({
      functionId: 'sms-fallback-sweeper',
      batchIds: ['b-1', 'b-2'],
    });
    expect(result).toEqual({
      pendingRecipients: 3,
      held: 1,
      requeued: 2,
      resumed: 0,
      closedUnconfirmed: 4,
    });
  });

  it('「메시지 넣음」에 멈춘 묶음도 묶음마다 `sms/campaign.queued` 를 다시 낸다 — 복구는 경고 로그 한 줄, 묶음 id 만', async () => {
    const { step, order, events } = fakeStep();
    const info = vi.fn();
    const warn = vi.fn();
    const sending = [{ campaignId: 'c-3', surveyId: 'sv-1', batchId: 'b-3' }];

    const result = await runSmsFallbackSweep(
      step,
      { info, warn },
      ops({ listStalledSending: async () => sending }),
    );

    expect(order).toEqual([
      'confirm-pending-fallbacks',
      'list-stalled-batches',
      'list-stalled-sending-batches',
      'requeue-sending-batches',
      'close-overdue-batches',
    ]);
    // 스위퍼는 다시 올리기만 한다 — 그룹 확인 · 기록 맞추기 · 이어 보내기 · 닫기는 발송 잡의 몫이다.
    expect(events).toEqual([
      {
        id: 'requeue-sending-batches',
        events: sending.map((data) => ({ name: SMS_CAMPAIGN_QUEUED_EVENT, data })),
      },
    ]);
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toEqual({
      functionId: 'sms-fallback-sweeper',
      batchIds: ['b-3'],
    });
    expect(warn.mock.calls[0]![1]).toContain('메시지 넣음');
    expect(result).toMatchObject({ requeued: 0, resumed: 1 });
  });
});
