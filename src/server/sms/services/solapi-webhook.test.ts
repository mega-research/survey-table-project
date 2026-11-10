import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { applyMock, warnMock } = vi.hoisted(() => ({ applyMock: vi.fn(), warnMock: vi.fn() }));

// 전이만 갈아 끼운다 — 같은 모듈의 식별자 판별(isSmsRecipientId)은 원본을 쓴다.
vi.mock('./recipient-transition', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./recipient-transition')>()),
  applySmsRecipientResult: applyMock,
}));
vi.mock('@/lib/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/logger')>()),
  logger: { warn: warnMock, info: vi.fn(), error: vi.fn() },
}));

import {
  parseSolapiSingleReports,
  processSolapiSingleReports,
  solapiWebhookSecretDigest,
  verifySolapiWebhookSecret,
} from './solapi-webhook';

const RECIPIENT = '11111111-2222-4333-8444-555555555555';

/** 문서 기준 — 실측 전. 솔라피 웹훅 문서의 SINGLE-REPORT 필드 목록으로 만든 한 줄 */
function report(over: Record<string, unknown> = {}) {
  return {
    messageId: 'M4V20261110000000000000000000001',
    groupId: 'G4V20261110000000000000000000001',
    type: 'LMS',
    to: '01000007771',
    from: '0200000000',
    statusCode: '4000',
    statusMessage: '수신완료',
    dateProcessed: '2026-11-10T01:00:00.000Z',
    dateReported: '2026-11-10T01:00:05.000Z',
    dateReceived: '2026-11-10T01:00:03.000Z',
    networkCode: '11',
    customFields: { recipientId: RECIPIENT },
    ...over,
  };
}

describe('verifySolapiWebhookSecret — secret 의 SHA1 을 실은 헤더', () => {
  const secret = 'test-webhook-secret';
  const digest = createHash('sha1').update(secret).digest('hex');

  it('secret 의 SHA1(16진)과 같으면 통과한다 — 대소문자 · 앞뒤 공백은 가리지 않는다', () => {
    expect(solapiWebhookSecretDigest(secret)).toBe(digest);
    expect(verifySolapiWebhookSecret(digest, secret)).toBe(true);
    expect(verifySolapiWebhookSecret(` ${digest.toUpperCase()} `, secret)).toBe(true);
  });

  it.each([null, '', 'wrong', 'test-webhook-secret', createHash('sha1').update('other').digest('hex')])(
    '헤더 %s 는 거부한다',
    (header) => {
      expect(verifySolapiWebhookSecret(header, secret)).toBe(false);
    },
  );

  it('secret 이 설정되지 않았으면 무엇이 와도 거부한다(연결 전에는 웹훅을 받지 않는다)', () => {
    expect(verifySolapiWebhookSecret(digest, undefined)).toBe(false);
    expect(verifySolapiWebhookSecret(createHash('sha1').update('').digest('hex'), '')).toBe(false);
  });
});

describe('parseSolapiSingleReports — 결과 줄만 꺼낸다', () => {
  it('메시지 id · 수신자 id · 상태코드 · 받은 방식만 남긴다 — 번호는 읽지 않는다', () => {
    const { reports, invalid } = parseSolapiSingleReports([report()]);
    expect(invalid).toBe(0);
    expect(reports).toEqual([
      {
        messageId: 'M4V20261110000000000000000000001',
        recipientId: RECIPIENT,
        statusCode: '4000',
        channel: 'lms',
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain('7771');
  });

  it('RCS 계열 · 모르는 type 은 받은 방식을 비워 둔다(조회가 채운다)', () => {
    const { reports } = parseSolapiSingleReports([
      report({ type: 'RCS_LMS' }),
      report({ type: 'ATA' }),
      report({ type: undefined }),
    ]);
    expect(reports.map((r) => r.channel)).toEqual([null, null, null]);
  });

  it('수신자 id 가 없거나 uuid 모양이 아니면 null 이다 — DB 에 그 값을 넘기지 않는다', () => {
    const { reports } = parseSolapiSingleReports([
      report({ customFields: undefined }),
      report({ customFields: {} }),
      report({ customFields: { recipientId: "x'; DROP TABLE sms_recipients; --" } }),
      report({ customFields: { recipientId: 42 } }),
    ]);
    expect(reports.map((r) => r.recipientId)).toEqual([null, null, null, null]);
  });

  it('숫자로 온 상태코드도 글자로 읽는다', () => {
    expect(parseSolapiSingleReports([report({ statusCode: 3032 })]).reports[0]).toMatchObject({
      statusCode: '3032',
    });
  });

  it('모양이 안 맞는 줄은 버리고 센다. 배열이 아니면 줄이 없다', () => {
    expect(
      parseSolapiSingleReports([report(), { groupId: 'G1', count: { total: 3 } }, null, 'x']),
    ).toMatchObject({ invalid: 3, reports: [{ recipientId: RECIPIENT }] });
    expect(parseSolapiSingleReports('nope')).toEqual({ reports: [], invalid: 0 });
    expect(parseSolapiSingleReports(null)).toEqual({ reports: [], invalid: 0 });
    // 객체 하나가 와도 한 줄로 읽는다
    expect(parseSolapiSingleReports(report()).reports).toHaveLength(1);
  });
});

describe('processSolapiSingleReports — 줄마다 전이에 넘긴다', () => {
  beforeEach(() => {
    applyMock.mockReset();
    warnMock.mockReset();
  });

  const line = (over: Partial<ReturnType<typeof parseSolapiSingleReports>['reports'][number]> = {}) => ({
    messageId: 'M-1',
    recipientId: RECIPIENT,
    statusCode: '4000',
    channel: 'lms' as const,
    ...over,
  });

  it('웹훅 출처로 전이를 부르고 결과를 센다', async () => {
    applyMock
      .mockResolvedValueOnce({ changed: true, campaignId: 'c', status: 'delivered', failureCategory: null })
      .mockResolvedValueOnce({ changed: false, reason: 'settled' })
      .mockResolvedValueOnce({ changed: false, reason: 'pending' });

    const result = await processSolapiSingleReports([line(), line(), line({ statusCode: '3000' })]);

    expect(applyMock).toHaveBeenNthCalledWith(1, {
      recipientId: RECIPIENT,
      messageId: 'M-1',
      statusCode: '4000',
      channel: 'lms',
      source: 'webhook',
    });
    expect(result).toMatchObject({ received: 3, applied: 1, settled: 1, pending: 1, unmatched: 0, failed: 0 });
    expect(warnMock).not.toHaveBeenCalled();
  });

  it('수신자 id 가 없는 줄 · 없는 수신자 · 메시지 id 가 다른 줄은 버리고 경고 로그를 남긴다', async () => {
    applyMock
      .mockResolvedValueOnce({ changed: false, reason: 'not_found' })
      .mockResolvedValueOnce({ changed: false, reason: 'mismatch' });

    const result = await processSolapiSingleReports([
      line({ recipientId: null }),
      line(),
      line({ messageId: 'M-other' }),
    ]);

    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ received: 3, applied: 0, unmatched: 3 });
    expect(warnMock.mock.calls.map((call) => (call[0] as { reason: string }).reason)).toEqual([
      'no_recipient_id',
      'not_found',
      'mismatch',
    ]);
    // 로그에는 식별자와 상태코드뿐이다
    for (const [fields] of warnMock.mock.calls) {
      expect(Object.keys(fields as object).every((key) =>
        ['solapiMessageId', 'recipientId', 'statusCode', 'reason'].includes(key),
      )).toBe(true);
    }
  });

  it('한 줄의 오류가 나머지를 막지 않는다 — 세어 두고 첫 오류를 돌려준다', async () => {
    const boom = new Error('db down');
    applyMock
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce({ changed: true, campaignId: 'c', status: 'failed', failureCategory: 'timeout' });

    const result = await processSolapiSingleReports([line(), line({ statusCode: '3040' })]);

    expect(result).toMatchObject({ received: 2, applied: 1, failed: 1 });
    expect(result.firstError).toBe(boom);
  });
});
