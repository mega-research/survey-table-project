import { describe, expect, it } from 'vitest';

import {
  SMS_SEND_BLOCK_MESSAGE,
  SMS_TEST_REAL_SEND_NOTICE,
  type SmsSendAvailabilityInput,
  type SmsSendFunds,
  decideSmsSendAvailability,
  isSmsNightTime,
  isStandingSmsSendBlock,
  smsConnectionNotice,
  smsFallbackPendingNotice,
  smsSendBlockMessage,
} from './send-availability';

/** KST 시각을 UTC Date 로 — 2026-11-10 은 화요일, KST = UTC+9 */
function kst(hhmm: string, date = '2026-11-10'): Date {
  return new Date(`${date}T${hhmm}:00+09:00`);
}

const NOON = kst('12:00');
const FUNDS: SmsSendFunds = { quotaRemaining: 1000, quotaLimit: 1000, balance: 100_000, unitPrice: 45 };

/** 낮 · 연결됨 · 실 파티션 · 보관기한 없음 · 넉넉한 한도와 잔액 — 테스트마다 한 가지만 바꾼다. */
function input(overrides: Partial<SmsSendAvailabilityInput> = {}): SmsSendAvailabilityInput {
  return {
    connected: true,
    isProduction: true,
    isTest: false,
    now: NOON,
    piiRetentionUntil: null,
    recipientCount: 10,
    funds: FUNDS,
    ...overrides,
  };
}

describe('isSmsNightTime — 야간 창(Asia/Seoul, 밤 9시 ~ 아침 8시)', () => {
  it('20:59 는 통과 · 21:00 은 막힘 · 07:59 는 막힘 · 08:00 은 통과', () => {
    expect(isSmsNightTime(kst('20:59'))).toBe(false);
    expect(isSmsNightTime(kst('21:00'))).toBe(true);
    expect(isSmsNightTime(kst('07:59'))).toBe(true);
    expect(isSmsNightTime(kst('08:00'))).toBe(false);
  });

  it('자정 앞뒤도 야간이다', () => {
    expect(isSmsNightTime(kst('23:59'))).toBe(true);
    expect(isSmsNightTime(kst('00:00'))).toBe(true);
    expect(isSmsNightTime(kst('03:30'))).toBe(true);
  });

  it('서버 시간대가 아니라 한국 시각으로 본다 — UTC 12:00 은 KST 21:00 이다', () => {
    expect(isSmsNightTime(new Date('2026-11-10T11:59:00Z'))).toBe(false);
    expect(isSmsNightTime(new Date('2026-11-10T12:00:00Z'))).toBe(true);
    expect(isSmsNightTime(new Date('2026-11-10T22:59:00Z'))).toBe(true);
    expect(isSmsNightTime(new Date('2026-11-10T23:00:00Z'))).toBe(false);
  });
});

describe('decideSmsSendAvailability — 연결(솔라피 키)', () => {
  it('연결돼 있고 걸리는 것이 없으면 파티션 · 환경과 무관하게 실제 발송이다', () => {
    for (const isProduction of [true, false]) {
      for (const isTest of [true, false]) {
        expect(decideSmsSendAvailability(input({ isProduction, isTest })).kind).toBe('real');
      }
    }
  });

  it('연결 전 + 운영 + 실 파티션은 막힌다', () => {
    const result = decideSmsSendAvailability(input({ connected: false, funds: null }));
    expect(result).toMatchObject({ kind: 'blocked', reason: 'not_configured' });
    expect(SMS_SEND_BLOCK_MESSAGE.not_configured).toBe('문자 발송이 설정되지 않았습니다');
  });

  it('연결 전 + 운영의 테스트 모드는 가짜로 돈다', () => {
    expect(
      decideSmsSendAvailability(input({ connected: false, isTest: true, funds: null })),
    ).toEqual({ kind: 'simulated', quote: null });
  });

  it('연결 전 + 로컬 · staging 은 양쪽 파티션 다 가짜로 돈다', () => {
    for (const isTest of [true, false]) {
      expect(
        decideSmsSendAvailability(
          input({ connected: false, isProduction: false, isTest, funds: null }),
        ),
      ).toEqual({ kind: 'simulated', quote: null });
    }
  });
});

describe('decideSmsSendAvailability — 야간 · 한도 · 잔액', () => {
  it('야간이면 막힌다 — 아침에 보내라고 알린다', () => {
    const result = decideSmsSendAvailability(input({ now: kst('21:00') }));
    expect(result).toMatchObject({ kind: 'blocked', reason: 'night' });
    expect(smsSendBlockMessage(result as never)).toContain('아침에 보내세요');
  });

  it('야간 경계 — 20:59 통과 · 21:00 막힘 · 07:59 막힘 · 08:00 통과', () => {
    expect(decideSmsSendAvailability(input({ now: kst('20:59') })).kind).toBe('real');
    expect(decideSmsSendAvailability(input({ now: kst('21:00') })).kind).toBe('blocked');
    expect(decideSmsSendAvailability(input({ now: kst('07:59') })).kind).toBe('blocked');
    expect(decideSmsSendAvailability(input({ now: kst('08:00') })).kind).toBe('real');
  });

  it('정상이면 예상 비용(인원 × 단가) · 잔액 · 오늘 남은 한도를 같이 돌려준다', () => {
    expect(decideSmsSendAvailability(input({ recipientCount: 30 }))).toEqual({
      kind: 'real',
      quote: {
        recipientCount: 30,
        unitPrice: 45,
        estimatedCost: 1350,
        balance: 100_000,
        quotaRemaining: 1000,
        quotaLimit: 1000,
      },
    });
  });

  it('인원이 남은 한도를 넘으면 「오늘은 N건까지」로 막힌다 — 나눠 보내지 않는다', () => {
    const result = decideSmsSendAvailability(
      input({ recipientCount: 301, funds: { ...FUNDS, quotaRemaining: 300 } }),
    );
    expect(result).toMatchObject({ kind: 'blocked', reason: 'quota_exceeded' });
    expect(smsSendBlockMessage(result as never)).toBe('오늘은 300건까지 보낼 수 있습니다');
  });

  it('인원이 남은 한도와 같으면 통과한다', () => {
    expect(
      decideSmsSendAvailability(
        input({ recipientCount: 300, funds: { ...FUNDS, quotaRemaining: 300 } }),
      ).kind,
    ).toBe('real');
  });

  it('예상 비용이 잔액을 넘으면 「N원이 더 필요합니다」로 막힌다', () => {
    // 100명 × 45원 = 4,500원, 잔액 3,000원 → 1,500원 모자란다
    const result = decideSmsSendAvailability(
      input({ recipientCount: 100, funds: { ...FUNDS, balance: 3000 } }),
    );
    expect(result).toMatchObject({ kind: 'blocked', reason: 'insufficient_balance' });
    expect(smsSendBlockMessage(result as never)).toBe('1,500원이 더 필요합니다');
  });

  it('예상 비용이 잔액과 같으면 통과한다', () => {
    expect(
      decideSmsSendAvailability(input({ recipientCount: 100, funds: { ...FUNDS, balance: 4500 } }))
        .kind,
    ).toBe('real');
  });

  it('한도와 잔액이 둘 다 모자라면 한도를 먼저 알린다', () => {
    const result = decideSmsSendAvailability(
      input({ recipientCount: 100, funds: { ...FUNDS, quotaRemaining: 10, balance: 0 } }),
    );
    expect(result).toMatchObject({ kind: 'blocked', reason: 'quota_exceeded' });
  });

  it('막힌 결과에도 조회한 숫자가 실린다 — 확인 창이 예상 비용 · 잔액 · 한도를 같이 보인다', () => {
    const result = decideSmsSendAvailability(
      input({ recipientCount: 100, funds: { ...FUNDS, balance: 3000 } }),
    );
    expect(result).toMatchObject({
      quote: { estimatedCost: 4500, balance: 3000, quotaRemaining: 1000 },
    });
  });

  it('한도 · 잔액 조회가 실패하면 막는다 — 모르는 채 보내지 않는다', () => {
    const result = decideSmsSendAvailability(input({ funds: 'unavailable' }));
    expect(result).toMatchObject({ kind: 'blocked', reason: 'gateway_unavailable', quote: null });
    expect(smsSendBlockMessage(result as never)).toBe('솔라피에 연결하지 못했습니다');
  });

  it('실제 발송인데 한도 · 잔액을 받지 못했으면(조회하지 않음) 막는다', () => {
    expect(decideSmsSendAvailability(input({ funds: null }))).toMatchObject({
      kind: 'blocked',
      reason: 'gateway_unavailable',
    });
  });

  it('인원을 아직 모르면(화면을 여는 때) 한도 · 잔액은 보지 않는다', () => {
    expect(decideSmsSendAvailability(input({ recipientCount: null, funds: null }))).toEqual({
      kind: 'real',
      quote: null,
    });
  });

  it('가짜 발송은 야간 · 한도 · 잔액을 보지 않고 비용도 세지 않는다', () => {
    expect(
      decideSmsSendAvailability(
        input({
          connected: false,
          isTest: true,
          now: kst('23:00'),
          recipientCount: 5000,
          funds: { ...FUNDS, quotaRemaining: 0, balance: 0 },
        }),
      ),
    ).toEqual({ kind: 'simulated', quote: null });
  });

  it('「지금을 야간으로」(연습)는 시각을 바꾸지 않고 야간만 켠다 — 보관기한 판정은 그대로다', () => {
    const base = { connected: false, isTest: true, enforceOnSimulated: true, forceNight: true } as const;
    expect(decideSmsSendAvailability(input({ ...base, now: NOON }))).toMatchObject({
      kind: 'blocked',
      reason: 'night',
    });
    expect(
      decideSmsSendAvailability(
        input({ ...base, now: NOON, piiRetentionUntil: new Date(NOON.getTime() - 1000) }),
      ),
    ).toMatchObject({ kind: 'blocked', reason: 'retention_expired' });
    // 연습을 켜지 않은 가짜 발송에는 걸리지 않는다.
    expect(
      decideSmsSendAvailability(input({ connected: false, isTest: true, forceNight: true })),
    ).toEqual({ kind: 'simulated', quote: null });
  });

  it('연습용으로 켜면 가짜 발송도 야간 · 한도 · 잔액에 막힌다(화면 확인용) — 가짜인 것은 그대로다', () => {
    const base = { connected: false, isTest: true, enforceOnSimulated: true } as const;
    expect(decideSmsSendAvailability(input({ ...base, now: kst('23:00') }))).toMatchObject({
      kind: 'blocked',
      reason: 'night',
    });
    expect(
      decideSmsSendAvailability(
        input({ ...base, recipientCount: 11, funds: { ...FUNDS, quotaRemaining: 10 } }),
      ),
    ).toMatchObject({ kind: 'blocked', reason: 'quota_exceeded' });
    expect(decideSmsSendAvailability(input({ ...base, recipientCount: 2 }))).toMatchObject({
      kind: 'simulated',
      quote: { estimatedCost: 90 },
    });
  });
});

describe('decideSmsSendAvailability — 개인정보 보관기한', () => {
  it('보관기한이 지난 설문은 막힌다', () => {
    const result = decideSmsSendAvailability(
      input({ piiRetentionUntil: new Date(NOON.getTime() - 1000) }),
    );
    expect(result).toMatchObject({ kind: 'blocked', reason: 'retention_expired' });
    expect(smsSendBlockMessage(result as never)).toBe(
      '개인정보 보관기한이 지나 문자를 보낼 수 없습니다',
    );
  });

  it('보관기한이 아직 남았으면 통과한다 — 파기 스윕과 같은 경계(기한 < 지금)', () => {
    expect(
      decideSmsSendAvailability(input({ piiRetentionUntil: new Date(NOON.getTime() + 1000) })).kind,
    ).toBe('real');
    expect(decideSmsSendAvailability(input({ piiRetentionUntil: NOON })).kind).toBe('real');
  });

  it('가짜 발송도 보관기한이 지나면 막힌다 — 번호를 수신자 기록에 새로 적지 않는다', () => {
    expect(
      decideSmsSendAvailability(
        input({
          connected: false,
          isTest: true,
          piiRetentionUntil: new Date(NOON.getTime() - 1000),
        }),
      ),
    ).toMatchObject({ kind: 'blocked', reason: 'retention_expired' });
  });

  it('보관기한은 다른 이유보다 먼저다 — 야간이어도, 연결 전이어도 보관기한을 알린다', () => {
    const expired = new Date(NOON.getTime() - 1000);
    expect(
      decideSmsSendAvailability(
        input({ piiRetentionUntil: expired, now: kst('23:00'), connected: false }),
      ),
    ).toMatchObject({ reason: 'retention_expired' });
  });
});

describe('decideSmsSendAvailability — 대체 발송(다음 순위로 보내기)', () => {
  const fallback = { purpose: 'fallback', inheritedSimulated: false } as const;

  it('야간 · 한도 · 잔액 · 조회 실패는 막지 않고 보류한다', () => {
    expect(decideSmsSendAvailability(input({ ...fallback, now: kst('22:00') }))).toMatchObject({
      kind: 'held',
      reason: 'night',
    });
    expect(
      decideSmsSendAvailability(
        input({ ...fallback, recipientCount: 2, funds: { ...FUNDS, quotaRemaining: 1 } }),
      ),
    ).toMatchObject({ kind: 'held', reason: 'quota_exceeded' });
    expect(
      decideSmsSendAvailability(
        input({ ...fallback, recipientCount: 2, funds: { ...FUNDS, balance: 89 } }),
      ),
    ).toMatchObject({ kind: 'held', reason: 'insufficient_balance' });
    expect(decideSmsSendAvailability(input({ ...fallback, funds: 'unavailable' }))).toMatchObject({
      kind: 'held',
      reason: 'gateway_unavailable',
    });
  });

  it('걸리는 것이 없으면 실제로 보내고 예상 비용을 돌려준다', () => {
    expect(decideSmsSendAvailability(input({ ...fallback, recipientCount: 1 }))).toMatchObject({
      kind: 'real',
      quote: { estimatedCost: 45 },
    });
  });

  it('보관기한이 지난 설문의 대체 발송은 보류가 아니라 하지 않는다', () => {
    expect(
      decideSmsSendAvailability(
        input({ ...fallback, piiRetentionUntil: new Date(NOON.getTime() - 1000) }),
      ),
    ).toMatchObject({ kind: 'blocked', reason: 'retention_expired' });
  });

  it('가짜 표식은 부모 회차에서 물려받는다 — 키가 들어온 뒤에도 가짜 회차의 대체 발송은 가짜다', () => {
    expect(
      decideSmsSendAvailability(
        input({ purpose: 'fallback', inheritedSimulated: true, connected: true, now: kst('23:00') }),
      ),
    ).toEqual({ kind: 'simulated', quote: null });
  });

  it('실제 회차의 대체 발송인데 연결이 끊겼으면 가짜로 흘려보내지 않고 보류한다', () => {
    expect(
      decideSmsSendAvailability(input({ ...fallback, connected: false, isProduction: false })),
    ).toMatchObject({ kind: 'held', reason: 'not_configured' });
  });
});

describe('막힌 이유의 글자', () => {
  it('이유마다 기본 문구가 있다', () => {
    expect(SMS_SEND_BLOCK_MESSAGE.night).toContain('아침에 보내세요');
    expect(SMS_SEND_BLOCK_MESSAGE.gateway_unavailable).toBe('솔라피에 연결하지 못했습니다');
    expect(SMS_SEND_BLOCK_MESSAGE.retention_expired).toBe(
      '개인정보 보관기한이 지나 문자를 보낼 수 없습니다',
    );
  });

  it('숫자를 모르면 숫자 없는 기본 문구로 물러선다', () => {
    expect(smsSendBlockMessage({ reason: 'quota_exceeded', quote: null })).toBe(
      SMS_SEND_BLOCK_MESSAGE.quota_exceeded,
    );
    expect(smsSendBlockMessage({ reason: 'insufficient_balance', quote: null })).toBe(
      SMS_SEND_BLOCK_MESSAGE.insufficient_balance,
    );
  });

  it('화면째 막는 이유는 연결 전과 보관기한뿐이다 — 야간 · 한도 · 잔액은 확인 창에서 알린다', () => {
    expect(isStandingSmsSendBlock('not_configured')).toBe(true);
    expect(isStandingSmsSendBlock('retention_expired')).toBe(true);
    expect(isStandingSmsSendBlock('night')).toBe(false);
    expect(isStandingSmsSendBlock('quota_exceeded')).toBe(false);
    expect(isStandingSmsSendBlock('insufficient_balance')).toBe(false);
    expect(isStandingSmsSendBlock('gateway_unavailable')).toBe(false);
  });

  it('테스트 회차가 실제로 나갈 때의 안내', () => {
    expect(SMS_TEST_REAL_SEND_NOTICE).toBe('실제로 발송되며 요금이 나갑니다');
  });
});

describe('smsFallbackPendingNotice — 회차 상세의 다음 순위 발송 안내', () => {
  it('기다리는 수신자가 없으면 글자가 없다', () => {
    expect(smsFallbackPendingNotice(0, { kind: 'held', reason: 'night', quote: null })).toBeNull();
  });

  it('보류면 「보류」와 이유를 알리고 풀리면 자동으로 나간다고 적는다', () => {
    expect(smsFallbackPendingNotice(2, { kind: 'held', reason: 'night', quote: null })).toBe(
      '다음 순위 발송 2건 보류 — 밤 9시부터 아침 8시까지는 보내지 않습니다. 풀리면 자동으로 보냅니다.',
    );
    expect(
      smsFallbackPendingNotice(1, { kind: 'held', reason: 'quota_exceeded', quote: null }),
    ).toContain('보류 — 오늘 남은 발송 한도가 모자랍니다');
    expect(
      smsFallbackPendingNotice(1, { kind: 'held', reason: 'insufficient_balance', quote: null }),
    ).toContain('보류 — 솔라피 잔액이 모자랍니다');
  });

  it('보낼 수 있는데 표식이 남아 있으면 대기로 알린다(보류가 아니다)', () => {
    expect(smsFallbackPendingNotice(3, { kind: 'real', quote: null })).toBe(
      '다음 순위 발송 3건 대기 — 결과 확인이 끝나는 대로 보냅니다.',
    );
    expect(smsFallbackPendingNotice(3, { kind: 'simulated', quote: null })).toContain('대기');
  });

  it('보관기한이 지나 대체 발송을 하지 않을 때는 중단으로 알린다', () => {
    expect(
      smsFallbackPendingNotice(1, { kind: 'blocked', reason: 'retention_expired', quote: null }),
    ).toBe('다음 순위 발송 1건 중단 — 개인정보 보관기한이 지나 문자를 보낼 수 없습니다.');
  });
});

describe('smsConnectionNotice — 문자 탭 머리 안내', () => {
  it('연결돼 있으면 안내가 없다', () => {
    expect(smsConnectionNotice({ connected: true, isProduction: true })).toBeNull();
    expect(smsConnectionNotice({ connected: true, isProduction: false })).toBeNull();
  });

  it('연결 전 운영에는 테스트 모드에서만 가짜 발송이 된다고 알린다', () => {
    expect(smsConnectionNotice({ connected: false, isProduction: true })).toBe(
      '솔라피 연결 전 — 테스트 모드에서 가짜 발송만 됩니다',
    );
  });

  it('연결 전 로컬 · staging 에는 가짜 발송만 된다고 알린다', () => {
    expect(smsConnectionNotice({ connected: false, isProduction: false })).toContain('가짜 발송만');
  });
});
