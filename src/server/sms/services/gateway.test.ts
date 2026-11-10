import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
// 가짜 발송기는 우리 표를 읽는다 — 고르기 규칙만 보는 이 테스트는 DB 를 열지 않는다.
vi.mock('./gateway-fake', () => ({ fakeSmsGateway: { kind: 'fake' } }));

import { decideSmsSendAvailability } from '@/lib/sms/send-availability';

import { SmsGatewayError } from '../domain/sms-gateway';
import {
  getRealSmsGateway,
  getSmsConnectionNotice,
  getSmsGatewayFor,
  isSmsGatewayConnected,
  isSmsProductionDeploy,
} from './gateway';
import { SOLAPI_REQUIRED_ENV } from './gateway-solapi';

/**
 * 지금 연결 상태로 이 파티션의 발송이 어느 쪽으로 가는가 — 연결 · 운영 판별을 순수 판정에 넘긴다
 * (낮 · 보관기한 없음 · 인원 모름: 연결과 파티션만 보는 자리). 재료를 다 읽는 얼굴은
 * `services/send-availability` 다.
 */
function sendModeOf(isTest: boolean) {
  const result = decideSmsSendAvailability({
    connected: isSmsGatewayConnected(),
    isProduction: isSmsProductionDeploy(),
    isTest,
    now: new Date('2026-11-10T03:00:00Z'),
    piiRetentionUntil: null,
    recipientCount: null,
    funds: null,
  });
  return result.kind === 'blocked' ? `blocked:${result.reason}` : result.kind;
}

/** 개발자 셸에 솔라피 키가 있어도 「연결 전」에서 시작한다. */
function clearSolapiEnv() {
  for (const key of [...SOLAPI_REQUIRED_ENV, 'SOLAPI_RCS_BRAND_ID']) vi.stubEnv(key, '');
}

function stubSolapiEnv() {
  vi.stubEnv('SOLAPI_API_KEY', 'TESTAPIKEY0000001');
  vi.stubEnv('SOLAPI_API_SECRET', 'test-secret-do-not-use');
  vi.stubEnv('SOLAPI_SENDER_NUMBER', '02-0000-0000');
  vi.stubEnv('SOLAPI_WEBHOOK_SECRET', 'test-webhook-secret');
}

describe('문자 게이트웨이 고르기', () => {
  beforeEach(() => clearSolapiEnv());
  afterEach(() => vi.unstubAllEnvs());

  it('솔라피 env 가 없으면 연결 전이다', () => {
    expect(getRealSmsGateway()).toBeNull();
    expect(isSmsGatewayConnected()).toBe(false);
  });

  it('env 넷이 다 있으면 솔라피 구현이 선택된다', () => {
    stubSolapiEnv();
    expect(getRealSmsGateway()?.kind).toBe('solapi');
    expect(isSmsGatewayConnected()).toBe(true);
    expect(getSmsConnectionNotice()).toBeNull();
    // 연결됐으면 운영의 실 파티션도 실제로 나간다.
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(sendModeOf(false)).toBe('real');
    expect(getSmsGatewayFor({ simulated: false }).kind).toBe('solapi');
  });

  it.each([...SOLAPI_REQUIRED_ENV])('%s 하나만 빠져도 솔라피 구현이 선택되지 않는다', (missing) => {
    stubSolapiEnv();
    vi.stubEnv(missing, '');
    expect(getRealSmsGateway()).toBeNull();
    expect(isSmsGatewayConnected()).toBe(false);
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(sendModeOf(false)).toBe('blocked:not_configured');
    expect(sendModeOf(true)).toBe('simulated');
  });

  it('키가 들어온 뒤에도 가짜 회차는 가짜 발송기로만 돈다', () => {
    stubSolapiEnv();
    expect(getSmsGatewayFor({ simulated: true }).kind).toBe('fake');
  });

  it('.env.example 에 솔라피 env 넷이 올라 있다', () => {
    const example = readFileSync(join(process.cwd(), '.env.example'), 'utf8');
    expect(SOLAPI_REQUIRED_ENV).toEqual([
      'SOLAPI_API_KEY',
      'SOLAPI_API_SECRET',
      'SOLAPI_SENDER_NUMBER',
      'SOLAPI_WEBHOOK_SECRET',
    ]);
    for (const key of SOLAPI_REQUIRED_ENV) {
      // 값은 비워 둔다 — 키를 예시 파일에 적지 않는다.
      expect(example).toMatch(new RegExp(`^${key}=\\s*$`, 'm'));
    }
  });

  it('운영 배포는 VERCEL_ENV=production 일 때만이다 — staging(preview) · 로컬은 아니다', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(isSmsProductionDeploy()).toBe(true);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(isSmsProductionDeploy()).toBe(false);
    vi.stubEnv('VERCEL_ENV', '');
    expect(isSmsProductionDeploy()).toBe(false);
  });

  it('연결 전 운영의 탭 머리 안내 — 테스트 모드에서만 가짜 발송이 된다', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    expect(getSmsConnectionNotice()).toBe('솔라피 연결 전 — 테스트 모드에서 가짜 발송만 됩니다');
  });

  it('연결 전 로컬 · staging 의 탭 머리 안내 — 가짜 발송만 된다', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(getSmsConnectionNotice()).toContain('가짜 발송만');
  });

  it('가짜 회차는 늘 가짜 발송기로 돈다', () => {
    expect(getSmsGatewayFor({ simulated: true }).kind).toBe('fake');
  });

  it('실제 회차인데 연결이 없으면 가짜로 흘려보내지 않고 멈춘다', () => {
    expect(() => getSmsGatewayFor({ simulated: false })).toThrow(SmsGatewayError);
  });
});
