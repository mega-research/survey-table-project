import 'server-only';

import { createHash, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { logger } from '@/lib/logger';
import type { SmsDeliveryChannel } from '@/shared/contracts/sms';

import { SMS_GATEWAY_RECIPIENT_FIELD } from '../domain/sms-gateway';
import { applySmsRecipientResult, isSmsRecipientId } from './recipient-transition';

/**
 * 솔라피 웹훅(`SINGLE-REPORT` — 메시지 하나의 결과가 확정되면 온다)을 읽어 전이에 넘긴다.
 *
 * **문서 기준 — 실측 전이다**(`.scratch/sms-channel/research/solapi-api.md` Q3). 계정이 열리면
 * 실제 페이로드로 아래 셋을 확인하고 고친다: secret 헤더 값의 모양(SHA1 16진 글자로 읽었다) ·
 * `type` 이 대체 발송된 메시지에서 무엇으로 오는가 · 테스트 페이로드가 실제와 같은가.
 *
 * 믿는 범위:
 *  - 서명은 본문 HMAC 이 아니라 등록할 때 정한 secret 의 SHA1 을 그대로 실은 **공유 토큰**이다.
 *    본문 위변조 · 재전송을 막지 못한다. 그래서 웹훅은 「아직 결과 없는 수신자의 결과를 정하는」
 *    일만 하고(정해진 결과는 못 바꾼다), 재조정이 조회 API 로 한 번 더 확인한다(조회가 이긴다).
 *  - 수신자 id(`customFields.recipientId`)와 솔라피 메시지 id 가 **둘 다** 우리 기록과 맞을 때만 반영한다.
 *    하나라도 안 맞으면 버리고 경고 로그만 남긴다.
 *  - 받은 방식은 `type` 이 LMS 계열일 때만 「LMS 로 받음」으로 적는다. RCS 계열은 비워 둔다 — RCS 가
 *    LMS 로 대체된 메시지가 웹훅에 어떤 `type` 으로 오는지 문서에 없어, 조회(`replacement`)가 채운다.
 *
 * 개인정보: 페이로드의 `to` · `from`(번호)은 읽지 않는다 — 파싱이 아래 네 필드만 남긴다.
 * 로그에는 수신자 id · 솔라피 메시지 id · 상태코드 · 건수만 싣는다.
 */

export const SOLAPI_WEBHOOK_SECRET_HEADER = 'x-solapi-secret';
export const SOLAPI_WEBHOOK_EVENT_HEADER = 'x-solapi-event-name';
export const SOLAPI_SINGLE_REPORT_EVENT = 'SINGLE-REPORT';

/** secret 헤더에 실려 올 값 — 등록한 secret 의 SHA1(16진 소문자). */
export function solapiWebhookSecretDigest(secret: string): string {
  return createHash('sha1').update(secret).digest('hex');
}

/**
 * secret 헤더가 우리 secret 의 해시와 같은가. secret 이 설정되지 않았으면 늘 false 다 —
 * 연결 전에는 어떤 웹훅도 받지 않는다(닫힌 쪽).
 */
export function verifySolapiWebhookSecret(
  headerValue: string | null,
  secret: string | undefined,
): boolean {
  if (!secret || !headerValue) return false;
  const expected = Buffer.from(solapiWebhookSecretDigest(secret), 'utf8');
  const given = Buffer.from(headerValue.trim().toLowerCase(), 'utf8');
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}

/** 웹훅이 알려 준 메시지 하나의 결과 — 번호는 담지 않는다. */
export interface SolapiWebhookReport {
  messageId: string;
  /** `customFields.recipientId`. 없거나 uuid 모양이 아니면 null */
  recipientId: string | null;
  statusCode: string;
  channel: SmsDeliveryChannel | null;
}

const reportSchema = z.object({
  messageId: z.string().min(1).max(200),
  statusCode: z.union([z.string().min(1).max(20), z.number().int()]).transform(String),
  type: z.string().max(40).nullish(),
  customFields: z.record(z.string(), z.unknown()).nullish(),
});

/** `type` → 받은 방식. LMS 계열만 확정하고 RCS 계열 · 모르는 값은 null(조회가 채운다). */
function channelFromWebhookType(type: string | null | undefined): SmsDeliveryChannel | null {
  const upper = (type ?? '').toUpperCase();
  return upper === 'LMS' || upper === 'SMS' || upper === 'MMS' ? 'lms' : null;
}

/**
 * 웹훅 본문(JSON 배열)에서 결과 줄을 꺼낸다. 모양이 안 맞는 줄은 버리고 그 수만 센다.
 * 배열이 아닌 객체 하나가 와도 한 줄로 읽는다.
 */
export function parseSolapiSingleReports(body: unknown): {
  reports: SolapiWebhookReport[];
  invalid: number;
} {
  const items: unknown[] = Array.isArray(body) ? body : body !== null && typeof body === 'object' ? [body] : [];
  const reports: SolapiWebhookReport[] = [];
  let invalid = 0;
  for (const item of items) {
    const parsed = reportSchema.safeParse(item);
    if (!parsed.success) {
      invalid += 1;
      continue;
    }
    const rawRecipientId = parsed.data.customFields?.[SMS_GATEWAY_RECIPIENT_FIELD];
    reports.push({
      messageId: parsed.data.messageId,
      recipientId: isSmsRecipientId(rawRecipientId) ? rawRecipientId.toLowerCase() : null,
      statusCode: parsed.data.statusCode,
      channel: channelFromWebhookType(parsed.data.type),
    });
  }
  return { reports, invalid };
}

export interface SolapiWebhookProcessResult {
  received: number;
  /** 수신자의 결과가 이 웹훅으로 정해진 수 */
  applied: number;
  /** 짝이 맞지 않아 버린 수(수신자 id 없음 · 없는 수신자 · 메시지 id 불일치) */
  unmatched: number;
  /** 아직 결과가 아닌 상태코드(접수 · 이통사 접수) */
  pending: number;
  /** 이미 끝난 수신자라 건드리지 않은 수(같은 결과 재전송 포함) */
  settled: number;
  /** 반영하다 오류가 난 수 — 재조정이 메운다 */
  failed: number;
  /** 첫 오류(없으면 null) — 호출부가 Sentry 로 보낸다 */
  firstError: unknown;
}

/**
 * 결과 줄들을 차례로 전이에 넘긴다. 줄 하나의 오류가 나머지를 막지 않는다(세어 두고 계속한다).
 * 같은 줄이 다시 와도(솔라피 재시도) 전이가 한 번만 반영한다.
 */
export async function processSolapiSingleReports(
  reports: readonly SolapiWebhookReport[],
): Promise<SolapiWebhookProcessResult> {
  const result: SolapiWebhookProcessResult = {
    received: reports.length,
    applied: 0,
    unmatched: 0,
    pending: 0,
    settled: 0,
    failed: 0,
    firstError: null,
  };
  const unmatched = (report: SolapiWebhookReport, reason: string) => {
    result.unmatched += 1;
    logger.warn(
      {
        solapiMessageId: report.messageId,
        ...(report.recipientId !== null ? { recipientId: report.recipientId } : {}),
        statusCode: report.statusCode,
        reason,
      },
      '[sms-webhook] 짝이 맞지 않는 결과 — 반영하지 않음',
    );
  };

  for (const report of reports) {
    if (report.recipientId === null) {
      unmatched(report, 'no_recipient_id');
      continue;
    }
    try {
      const transition = await applySmsRecipientResult({
        recipientId: report.recipientId,
        messageId: report.messageId,
        statusCode: report.statusCode,
        channel: report.channel,
        source: 'webhook',
      });
      if (transition.changed) {
        result.applied += 1;
        // 「없는 번호」여도 여기서는 다음 순위로 보내지 않는다 — 전이가 처리 대기 표식만 남기고,
        // 재조정(또는 스위퍼)의 조회가 같은 결과를 확인한 뒤에 나간다. 웹훅은 본문 서명이 없어
        // 위조된 결과 한 줄로 문자가 나가면 되돌릴 수 없다.
      } else if (transition.reason === 'pending') {
        result.pending += 1;
      } else if (transition.reason === 'settled') {
        result.settled += 1;
      } else {
        unmatched(report, transition.reason);
      }
    } catch (error) {
      result.failed += 1;
      result.firstError ??= error;
    }
  }
  return result;
}
