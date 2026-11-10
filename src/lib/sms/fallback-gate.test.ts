import { describe, expect, it } from 'vitest';

import { SMS_FALLBACK_ON_BLOCK, decideSmsFallbackGate } from './fallback-gate';

describe('decideSmsFallbackGate — 대체 발송을 지금 내는가', () => {
  it('가짜 회차의 대체 발송은 판정을 보지 않고 낸다 — 가짜 발송은 한도 · 잔액을 세지 않는다', () => {
    expect(
      decideSmsFallbackGate({
        parentSimulated: true,
        availability: { kind: 'blocked', reason: 'not_configured' },
      }),
    ).toBe('send');
  });

  it('실제 회차는 지금 실제로 보낼 수 있을 때만 낸다', () => {
    expect(decideSmsFallbackGate({ parentSimulated: false, availability: { kind: 'real' } })).toBe(
      'send',
    );
  });

  it('실제 회차인데 지금은 가짜로만 보낼 수 있으면(연결이 끊겼다) 가짜로 흘려보내지 않고 보류한다', () => {
    expect(
      decideSmsFallbackGate({ parentSimulated: false, availability: { kind: 'simulated' } }),
    ).toBe('hold');
  });

  it('막힌 발송은 이유마다 정해 둔 대로 보류하거나 하지 않는다', () => {
    for (const [reason, gate] of Object.entries(SMS_FALLBACK_ON_BLOCK)) {
      expect(
        decideSmsFallbackGate({
          parentSimulated: false,
          availability: { kind: 'blocked', reason: reason as keyof typeof SMS_FALLBACK_ON_BLOCK },
        }),
      ).toBe(gate);
    }
    // 연결 전(키 없음)은 풀릴 수 있는 사정이라 표식을 남겨 두고 다시 본다.
    expect(SMS_FALLBACK_ON_BLOCK.not_configured).toBe('hold');
  });
});
