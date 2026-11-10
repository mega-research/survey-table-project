import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
// 가짜 발송기는 우리 표를 읽는다 — 고르기 규칙만 보는 이 테스트는 DB 를 열지 않는다.
vi.mock('./gateway-fake', () => ({ fakeSmsGateway: { kind: 'fake' } }));

import { SmsGatewayError } from '../domain/sms-gateway';
import {
  getSmsConnectionNotice,
  getSmsGatewayFor,
  isSmsGatewayConnected,
  isSmsProductionDeploy,
  resolveSmsSendAvailability,
} from './gateway';

describe('문자 게이트웨이 고르기', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('솔라피 구현이 걸리기 전에는 연결 전이다', () => {
    expect(isSmsGatewayConnected()).toBe(false);
  });

  it('운영 배포는 VERCEL_ENV=production 일 때만이다 — staging(preview) · 로컬은 아니다', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(isSmsProductionDeploy()).toBe(true);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(isSmsProductionDeploy()).toBe(false);
    vi.stubEnv('VERCEL_ENV', '');
    expect(isSmsProductionDeploy()).toBe(false);
  });

  it('연결 전 운영: 실 파티션은 막히고 테스트 파티션은 가짜다', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(resolveSmsSendAvailability(false)).toEqual({ kind: 'blocked', reason: 'not_configured' });
    expect(resolveSmsSendAvailability(true)).toEqual({ kind: 'simulated' });
    expect(getSmsConnectionNotice()).toBe('솔라피 연결 전 — 테스트 모드에서 가짜 발송만 됩니다');
  });

  it('연결 전 로컬 · staging: 양쪽 파티션 다 가짜다', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(resolveSmsSendAvailability(false)).toEqual({ kind: 'simulated' });
    expect(resolveSmsSendAvailability(true)).toEqual({ kind: 'simulated' });
    expect(getSmsConnectionNotice()).toContain('가짜 발송만');
  });

  it('가짜 회차는 늘 가짜 발송기로 돈다', () => {
    expect(getSmsGatewayFor({ simulated: true }).kind).toBe('fake');
  });

  it('실제 회차인데 연결이 없으면 가짜로 흘려보내지 않고 멈춘다', () => {
    expect(() => getSmsGatewayFor({ simulated: false })).toThrow(SmsGatewayError);
  });
});
