import 'server-only';

import {
  type SmsSendAvailability,
  decideSmsSendAvailability,
  smsConnectionNotice,
} from '@/lib/sms/send-availability';

import { type SmsGateway, SmsGatewayError } from '../domain/sms-gateway';
import { fakeSmsGateway } from './gateway-fake';
import { createSolapiSmsGateway, readSolapiConfig } from './gateway-solapi';

/**
 * 문자 게이트웨이 고르기 — 어느 구현으로 보내는가를 한 곳이 정한다.
 *
 * 실제 구현(솔라피 — `gateway-solapi`)은 env 넷(SOLAPI_API_KEY · SOLAPI_API_SECRET ·
 * SOLAPI_SENDER_NUMBER · SOLAPI_WEBHOOK_SECRET)이 다 있을 때만 선택된다. 하나라도 빠지면 null 이고
 * 「연결 전」이다 — 발송 가능 판정(`lib/sms/send-availability`)이 가짜 발송 또는 막음으로 가른다.
 * 메시지 타입(LMS ↔ RCS LMS)은 선택 env SOLAPI_RCS_BRAND_ID 하나가 정한다(없으면 LMS).
 */
export function getRealSmsGateway(): SmsGateway | null {
  const config = readSolapiConfig();
  return config ? createSolapiSmsGateway(config) : null;
}

/** 문자 발송 서비스가 연결됐는가. */
export function isSmsGatewayConnected(): boolean {
  return getRealSmsGateway() !== null;
}

/**
 * 운영 배포인가. Vercel 은 운영 배포에 `VERCEL_ENV=production` 을 준다 — staging 은 같은 프로젝트의
 * 프리뷰 환경(`preview`)이고 로컬은 값이 없다.
 */
export function isSmsProductionDeploy(): boolean {
  return process.env['VERCEL_ENV'] === 'production';
}

/** 이 파티션의 회차를 지금 보낼 수 있는가 — 회차 만들기 · 화면이 같이 쓴다. */
export function resolveSmsSendAvailability(isTest: boolean): SmsSendAvailability {
  return decideSmsSendAvailability({
    connected: isSmsGatewayConnected(),
    isProduction: isSmsProductionDeploy(),
    isTest,
  });
}

/** 문자 탭 머리 안내 — 연결 전에만 글자가 있다. */
export function getSmsConnectionNotice(): string | null {
  return smsConnectionNotice({
    connected: isSmsGatewayConnected(),
    isProduction: isSmsProductionDeploy(),
  });
}

/**
 * 회차가 쓸 게이트웨이. 가짜 회차는 늘 가짜 발송기로 돈다 — 표식은 회차를 만들 때 한 번 정해지고,
 * 나중에 키가 들어와도 가짜 회차가 실제로 나가지 않는다. 실제 회차인데 연결이 끊겼으면(키를 뺐다)
 * 가짜로 흘려보내지 않고 멈춘다.
 */
export function getSmsGatewayFor(campaign: { simulated: boolean }): SmsGateway {
  if (campaign.simulated) return fakeSmsGateway;
  const real = getRealSmsGateway();
  if (!real) {
    throw new SmsGatewayError('unavailable', '문자 발송이 설정되지 않았습니다');
  }
  return real;
}
