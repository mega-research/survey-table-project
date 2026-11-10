import { describe, expect, it } from 'vitest';

import {
  SMS_SEND_BLOCK_MESSAGE,
  decideSmsSendAvailability,
  smsConnectionNotice,
} from './send-availability';

describe('decideSmsSendAvailability — 발송 가능 판정', () => {
  it('연결돼 있으면 파티션 · 환경과 무관하게 실제 발송이다', () => {
    for (const isProduction of [true, false]) {
      for (const isTest of [true, false]) {
        expect(decideSmsSendAvailability({ connected: true, isProduction, isTest })).toEqual({
          kind: 'real',
        });
      }
    }
  });

  it('연결 전 + 운영 + 실 파티션은 막힌다', () => {
    const result = decideSmsSendAvailability({ connected: false, isProduction: true, isTest: false });
    expect(result).toEqual({ kind: 'blocked', reason: 'not_configured' });
    expect(SMS_SEND_BLOCK_MESSAGE.not_configured).toBe('문자 발송이 설정되지 않았습니다');
  });

  it('연결 전 + 운영의 테스트 모드는 가짜로 돈다', () => {
    expect(decideSmsSendAvailability({ connected: false, isProduction: true, isTest: true })).toEqual({
      kind: 'simulated',
    });
  });

  it('연결 전 + 로컬 · staging 은 양쪽 파티션 다 가짜로 돈다', () => {
    for (const isTest of [true, false]) {
      expect(decideSmsSendAvailability({ connected: false, isProduction: false, isTest })).toEqual({
        kind: 'simulated',
      });
    }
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
