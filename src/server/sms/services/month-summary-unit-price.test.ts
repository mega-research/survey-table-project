import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { type SmsGateway, SmsGatewayError } from '../domain/sms-gateway';
import { loadSmsUnitPriceLine } from './month-summary';

function gatewayWith(getUnitPrice: SmsGateway['getUnitPrice']): SmsGateway {
  return { kind: 'solapi', getUnitPrice } as unknown as SmsGateway;
}

describe('loadSmsUnitPriceLine — 지금 솔라피 단가 한 줄', () => {
  it('연결 전이면 조회하지 않는다', async () => {
    expect(await loadSmsUnitPriceLine({ gateway: null })).toEqual({ kind: 'not_connected' });
  });

  it('연결돼 있으면 LMS · RCS LMS 단가를 돌려준다', async () => {
    const line = await loadSmsUnitPriceLine({ gateway: gatewayWith(async () => ({ lms: 45, rcsLms: 45 })) });
    expect(line).toEqual({ kind: 'ok', lms: 45, rcsLms: 45 });
  });

  it('조회가 실패해도 던지지 않는다 — 화면은 나머지를 그린다', async () => {
    const line = await loadSmsUnitPriceLine({
      gateway: gatewayWith(async () => {
        throw new SmsGatewayError('unavailable', 'timeout');
      }),
    });
    expect(line).toEqual({ kind: 'unavailable' });
  });
});
