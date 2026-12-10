import { describe, expect, it } from 'vitest';

import {
  type SmsMonthBatchInput,
  estimateProvisionalBatchCostKrw,
  parseSmsMonthKey,
  smsMonthKeyOf,
  smsMonthRange,
  summarizeSmsMonth,
} from './sms-month-settlement';

const T1 = '00000000-0000-4000-8000-0000000000a1';
const T3 = '00000000-0000-4000-8000-0000000000a3';
const T5 = '00000000-0000-4000-8000-0000000000a5';
const TX = '00000000-0000-4000-8000-0000000000a9';

const teams = [
  { id: T1, name: '1팀', archivedAt: null },
  { id: T3, name: '3팀', archivedAt: null },
  { id: T5, name: '5팀', archivedAt: null },
  { id: TX, name: '옛 팀', archivedAt: new Date('2026-10-01T00:00:00Z') },
];
const links = [
  { surveyId: 's1', teamId: T1 },
  { surveyId: 's3', teamId: T3 },
];

let seq = 0;
function batch(over: Partial<SmsMonthBatchInput> = {}): SmsMonthBatchInput {
  seq += 1;
  return {
    batchId: `b${seq}`,
    campaignId: `c${seq}`,
    surveyId: 's1',
    surveyTitle: '중소기업 실태조사',
    surveyDeleted: false,
    kind: 'bulk',
    runNumber: seq,
    isTest: false,
    campaignStatus: 'completed',
    sentAt: new Date('2026-12-09T01:00:00Z'),
    sent: 10,
    deliveredRcs: 0,
    deliveredLms: 10,
    failed: 0,
    chargedFailed: 0,
    chargeState: 'charged',
    chargedAmount: 450,
    estimatedUnitPriceKrw: 45,
    ...over,
  };
}

const DEC_NOW = new Date('2026-12-10T03:00:00Z');
const JAN_NOW = new Date('2027-01-05T03:00:00Z');

describe('달 열쇠 · 경계 — 한국 시간 달력 월', () => {
  it('YYYY-MM 만 받는다', () => {
    expect(parseSmsMonthKey('2026-11')).toEqual({ year: 2026, month: 11 });
    expect(parseSmsMonthKey('2026-13')).toBeNull();
    expect(parseSmsMonthKey('2026-1')).toBeNull();
    expect(parseSmsMonthKey('abc')).toBeNull();
    expect(parseSmsMonthKey(undefined)).toBeNull();
  });

  it('한 달은 한국 시간 1일 0시부터 다음 달 1일 0시 전까지다', () => {
    const { start, end } = smsMonthRange('2026-11');
    expect(start.toISOString()).toBe('2026-10-31T15:00:00.000Z');
    expect(end.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(smsMonthRange('2026-12').end.toISOString()).toBe('2026-12-31T15:00:00.000Z');
  });

  it('11/30 23:30 KST 는 11월, 12/1 0시 KST 는 12월이다', () => {
    expect(smsMonthKeyOf(new Date('2026-11-30T23:30:00+09:00'))).toBe('2026-11');
    expect(smsMonthKeyOf(new Date('2026-12-01T00:00:00+09:00'))).toBe('2026-12');
  });
});

describe('잠정 묶음의 금액', () => {
  it('나간 통수 × 회차 예상 단가를 묶음마다 반올림한다', () => {
    expect(estimateProvisionalBatchCostKrw(3, 44.5)).toBe(134); // 133.5 → 134
    expect(estimateProvisionalBatchCostKrw(7, 45)).toBe(315);
  });

  it('예상 단가를 모르면 0원으로 둔다(잠정 표시는 남는다)', () => {
    expect(estimateProvisionalBatchCostKrw(7, null)).toBe(0);
  });
});

describe('summarizeSmsMonth', () => {
  it('팀별 줄 · 미배정 줄 · 합계 — 합계는 줄의 합이다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [
        batch({ surveyId: 's1', sent: 10, deliveredRcs: 4, deliveredLms: 5, failed: 1, chargedAmount: 450 }),
        batch({ surveyId: 's3', sent: 20, deliveredLms: 20, chargedAmount: 900 }),
        batch({ surveyId: 's9', surveyTitle: '공공기관 고객만족도', sent: 4, deliveredLms: 4, chargedAmount: 180 }),
      ],
    });

    const one = s.teams.find((t) => t.teamId === T1);
    expect(one).toMatchObject({ sent: 10, deliveredRcs: 4, deliveredLms: 5, failed: 1, costKrw: 450, resultPending: 0 });
    expect(s.teams.find((t) => t.teamId === T3)).toMatchObject({ sent: 20, costKrw: 900 });
    // 쓴 것이 없는 활성 팀도 줄이 선다(0) · 해산한 팀은 쓴 것이 없으면 줄이 없다
    expect(s.teams.find((t) => t.teamId === T5)).toMatchObject({ sent: 0, costKrw: 0, averageUnitPriceKrw: null });
    expect(s.teams.some((t) => t.teamId === TX)).toBe(false);
    expect(s.teams.map((t) => t.name)).toEqual(['1팀', '3팀', '5팀']);

    expect(s.unassigned).toMatchObject({ sent: 4, costKrw: 180 });
    expect(s.unassigned.surveys).toEqual([{ surveyId: 's9', title: '공공기관 고객만족도', sent: 4 }]);

    expect(s.total).toMatchObject({ sent: 34, deliveredRcs: 4, deliveredLms: 29, failed: 1, costKrw: 1530 });
    const sumTeams = s.teams.reduce((n, t) => n + t.costKrw, 0) + s.unassigned.costKrw;
    expect(s.total.costKrw).toBe(sumTeams);
  });

  it('해산한 팀이라도 그 달에 쓴 것이 있으면 줄이 서고 「해산」 표시가 붙는다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links: [...links, { surveyId: 'sx', teamId: TX }],
      batches: [batch({ surveyId: 'sx', sent: 2, chargedAmount: 90 })],
    });
    expect(s.teams.find((t) => t.teamId === TX)).toMatchObject({ archived: true, sent: 2, costKrw: 90 });
  });

  it('잠정 묶음은 통수 × 예상 단가로 더하고, 평균 단가는 확정 묶음만으로 센다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [
        batch({ surveyId: 's1', sent: 100, deliveredLms: 100, chargedAmount: 4000 }), // 확정 — 40원
        batch({
          surveyId: 's1',
          sent: 3,
          deliveredLms: 0,
          chargeState: 'provisional',
          chargedAmount: null,
          estimatedUnitPriceKrw: 44.5,
        }),
      ],
    });
    const one = s.teams.find((t) => t.teamId === T1);
    expect(one?.costKrw).toBe(4000 + 134);
    expect(one?.provisionalBatches).toBe(1);
    expect(one?.averageUnitPriceKrw).toBe(40);
    expect(s.total.averageUnitPriceKrw).toBe(40);
    expect(s.pendingBatches).toBe(1);
    expect(s.overdueBatches).toBe(0);
  });

  it('확정 묶음이 없으면 평균 단가는 null 이다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [batch({ chargeState: 'provisional', chargedAmount: null })],
    });
    expect(s.teams.find((t) => t.teamId === T1)?.averageUnitPriceKrw).toBeNull();
    expect(s.total.averageUnitPriceKrw).toBeNull();
  });

  it('결과 대기 = 보냄 − 받음 − 실패', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [batch({ sent: 10, deliveredRcs: 2, deliveredLms: 3, failed: 1 })],
    });
    expect(s.total.resultPending).toBe(4);
    expect(s.teams.find((t) => t.teamId === T1)?.resultPending).toBe(4);
  });

  it('테스트 회차의 통수는 「그중 테스트」로도 센다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [batch({ sent: 10 }), batch({ sent: 3, isTest: true, kind: 'single', chargedAmount: 135 })],
    });
    expect(s.total).toMatchObject({ sent: 13, testSent: 3 });
  });

  it('잠정 · 과금 미정 수를 세고, 그 달은 확정할 수 없다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: JAN_NOW,
      teams,
      links,
      batches: [
        batch({ chargeState: 'provisional', chargedAmount: null }),
        batch({ chargeState: 'overdue', chargedAmount: null }),
        batch(),
      ],
    });
    expect(s.pendingBatches).toBe(2);
    expect(s.overdueBatches).toBe(1);
    expect(s.isCurrent).toBe(false);
    expect(s.canConfirm).toBe(false);
    expect(s.confirmBlock).toBe('pending_batches');
  });

  it('진행 중인 달은 확정할 수 없고, 끝났고 잠정이 없으면 확정할 수 있다', () => {
    const current = summarizeSmsMonth({ monthKey: '2026-12', now: DEC_NOW, teams, links, batches: [batch()] });
    expect(current.isCurrent).toBe(true);
    expect(current.confirmBlock).toBe('month_not_ended');
    expect(current.canConfirm).toBe(false);

    const ended = summarizeSmsMonth({ monthKey: '2026-12', now: JAN_NOW, teams, links, batches: [batch()] });
    expect(ended.confirmBlock).toBeNull();
    expect(ended.canConfirm).toBe(true);
  });

  it('회차별 줄은 회차의 이 달 묶음을 모아 첫 발송 시각 · 통수 · 금액 · 잠정을 보인다(최근 발송 순)', () => {
    const early = new Date('2026-12-02T01:00:00Z');
    const late = new Date('2026-12-09T05:00:00Z');
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [
        batch({ campaignId: 'cf', kind: 'fallback', runNumber: 2000001, sentAt: late, sent: 2, chargedAmount: 90 }),
        batch({
          campaignId: 'cf',
          kind: 'fallback',
          runNumber: 2000001,
          sentAt: early,
          sent: 1,
          chargeState: 'provisional',
          chargedAmount: null,
        }),
        batch({ campaignId: 'cb', surveyId: 's9', surveyTitle: '미배정 설문', sentAt: new Date('2026-12-01T01:00:00Z'), sent: 5, chargedAmount: 225 }),
      ],
    });
    expect(s.campaigns.map((c) => c.campaignId)).toEqual(['cf', 'cb']);
    expect(s.campaigns[0]).toMatchObject({
      kind: 'fallback',
      teamName: '1팀',
      firstSentAt: early,
      sent: 3,
      costKrw: 90 + 45,
      provisional: true,
      provisionalBatches: 1,
    });
    expect(s.campaigns[1]).toMatchObject({ teamName: null, provisional: false });
  });

  it('설문별 줄은 종류(단체 · 단건 · 대체) · 테스트 · 실패 · 그중 과금 실패를 나눠 센다', () => {
    const s = summarizeSmsMonth({
      monthKey: '2026-12',
      now: DEC_NOW,
      teams,
      links,
      batches: [
        batch({ kind: 'bulk', sent: 10, failed: 2, chargedFailed: 1 }),
        batch({ kind: 'single', sent: 1, isTest: true, chargedAmount: 45 }),
        batch({ kind: 'fallback', sent: 2, chargedAmount: 90 }),
      ],
    });
    expect(s.surveys).toEqual([
      {
        surveyId: 's1',
        surveyTitle: '중소기업 실태조사',
        teamId: T1,
        teamName: '1팀',
        bulkSent: 10,
        singleSent: 1,
        fallbackSent: 2,
        testSent: 1,
        failed: 2,
        chargedFailed: 1,
        sent: 13,
        costKrw: 450 + 45 + 90,
        provisional: false,
      },
    ]);
  });

  it('묶음이 없으면 모든 줄이 0 이고 평균 단가는 없다', () => {
    const s = summarizeSmsMonth({ monthKey: '2026-12', now: DEC_NOW, teams, links, batches: [] });
    expect(s.total).toMatchObject({ sent: 0, costKrw: 0, averageUnitPriceKrw: null, resultPending: 0 });
    expect(s.campaigns).toEqual([]);
    expect(s.startLabel).toBe('2026-12-01');
    expect(s.endLabel).toBe('2026-12-31');
  });
});
