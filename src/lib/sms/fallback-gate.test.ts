import { describe, expect, it } from 'vitest';

import {
  SMS_FALLBACK_ON_BLOCK,
  decideSmsFallbackGate,
  smsFallbackPendingNotice,
} from './fallback-gate';
import type { SmsSendAvailability, SmsSendBlockReason } from './send-availability';

const blocked = (reason: SmsSendBlockReason): SmsSendAvailability => ({
  kind: 'blocked',
  reason,
  quote: null,
});
const REAL: SmsSendAvailability = { kind: 'real', quote: null };
const SIMULATED: SmsSendAvailability = { kind: 'simulated', quote: null };

describe('decideSmsFallbackGate — 대체 발송을 지금 내는가', () => {
  it('가짜 회차의 대체 발송은 가짜로 낸다 — 가짜 발송은 한도 · 잔액을 세지 않는다', () => {
    expect(decideSmsFallbackGate({ parentSimulated: true, availability: SIMULATED })).toBe('send');
  });

  it('실제 회차는 지금 실제로 보낼 수 있을 때만 낸다', () => {
    expect(decideSmsFallbackGate({ parentSimulated: false, availability: REAL })).toBe('send');
  });

  it('실제 회차인데 지금은 가짜로만 보낼 수 있으면(연결이 끊겼다) 가짜로 흘려보내지 않고 보류한다', () => {
    expect(decideSmsFallbackGate({ parentSimulated: false, availability: SIMULATED })).toBe('hold');
  });

  it('막힌 발송은 이유마다 정해 둔 대로 보류하거나 하지 않는다', () => {
    for (const [reason, gate] of Object.entries(SMS_FALLBACK_ON_BLOCK)) {
      expect(
        decideSmsFallbackGate({
          parentSimulated: false,
          availability: blocked(reason as SmsSendBlockReason),
        }),
      ).toBe(gate);
    }
  });

  it('풀릴 수 있는 사정(연결 전 · 야간 · 한도 · 잔액 · 조회 실패)은 보류다 — 표식을 남기고 다시 본다', () => {
    expect(SMS_FALLBACK_ON_BLOCK).toMatchObject({
      not_configured: 'hold',
      night: 'hold',
      quota_exceeded: 'hold',
      insufficient_balance: 'hold',
      gateway_unavailable: 'hold',
    });
  });

  it('보관기한이 지난 설문의 대체 발송은 보류가 아니라 하지 않는다 — 가짜 회차의 대체 발송도', () => {
    expect(SMS_FALLBACK_ON_BLOCK.retention_expired).toBe('drop');
    for (const parentSimulated of [true, false]) {
      expect(
        decideSmsFallbackGate({ parentSimulated, availability: blocked('retention_expired') }),
      ).toBe('drop');
    }
  });
});

describe('smsFallbackPendingNotice — 회차 상세의 다음 순위 발송 안내', () => {
  const real = (availability: SmsSendAvailability) => ({ parentSimulated: false, availability });

  it('기다리는 수신자가 없으면 글자가 없다', () => {
    expect(smsFallbackPendingNotice(0, real(blocked('night')))).toBeNull();
  });

  it('보류면 「보류」와 이유를 알리고 풀리면 자동으로 나간다고 적는다', () => {
    expect(smsFallbackPendingNotice(2, real(blocked('night')))).toBe(
      '다음 순위 발송 2건 보류 — 밤 9시부터 아침 8시까지는 보내지 않습니다. 풀리면 자동으로 보냅니다.',
    );
    expect(smsFallbackPendingNotice(1, real(blocked('quota_exceeded')))).toContain(
      '보류 — 오늘 남은 발송 한도가 모자랍니다',
    );
    expect(smsFallbackPendingNotice(1, real(blocked('insufficient_balance')))).toContain(
      '보류 — 솔라피 잔액이 모자랍니다',
    );
    expect(smsFallbackPendingNotice(1, real(blocked('gateway_unavailable')))).toContain(
      '보류 — 솔라피에 연결하지 못했습니다',
    );
  });

  it('실제 회차인데 연결이 끊겼으면 보류로 알린다', () => {
    expect(smsFallbackPendingNotice(1, real(SIMULATED))).toContain(
      '보류 — 문자 발송이 설정되지 않았습니다',
    );
  });

  it('보낼 수 있는데 표식이 남아 있으면 대기로 알린다(보류가 아니다)', () => {
    expect(smsFallbackPendingNotice(3, real(REAL))).toBe(
      '다음 순위 발송 3건 대기 — 결과 확인이 끝나는 대로 보냅니다.',
    );
    expect(
      smsFallbackPendingNotice(3, { parentSimulated: true, availability: SIMULATED }),
    ).toContain('대기');
  });

  it('보관기한이 지나 대체 발송을 하지 않을 때는 중단으로 알린다', () => {
    expect(smsFallbackPendingNotice(1, real(blocked('retention_expired')))).toBe(
      '다음 순위 발송 1건 중단 — 개인정보 보관기한이 지나 문자를 보낼 수 없습니다.',
    );
  });
});
