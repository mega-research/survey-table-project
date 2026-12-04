import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactTargets, mailCampaigns, mailRecipients, surveys } from '@/db/schema';
import { dispatchCampaignChunk } from '@/server/mail/services/campaign-dispatch';

const { sendMock, sentryMessageMock, inngestSend } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  sentryMessageMock: vi.fn(),
  inngestSend: vi.fn(async () => undefined),
}));

vi.mock('@/server/mail/services/resend-client', () => ({
  getResend: () => ({ emails: { send: sendMock } }),
}));

vi.mock('@sentry/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nextjs')>()),
  captureMessage: sentryMessageMock,
}));

vi.mock('@/lib/inngest/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/inngest/client')>()),
  inngest: { send: inngestSend },
}));

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

process.env['NEXT_PUBLIC_APP_URL'] = 'https://example.com';
process.env['RESEND_FROM_DOMAIN'] = 'mail.example.com';

const AUTH_ERROR = {
  data: null,
  error: {
    name: 'validation_error',
    message: 'The mail.example.com domain is not verified for target@example.com',
    statusCode: 403,
  },
};

/**
 * 메일 서비스 인증 오류(401·403) — 2026-12-03 아키텍처 리뷰 D5, 2026-12-04 사용자 결정 「라」.
 *
 * 키·발송 도메인 문제는 받는 주소와 무관하다. 실패로 끝내되 다음 순위 주소로 대체 발송을 걸지 않고,
 * 회차마다 Sentry 경보를 한 번 낸다. 재시도·대기 복귀·자동 재개는 하지 않는다 — 키를 고친 뒤 다시 보내기는 운영자 몫.
 */
run('메일 서비스 인증 오류 (mail provider auth failure)', () => {
  const surveyId = randomUUID();
  let resid = 0;
  let runNumber = 0;

  beforeAll(async () => {
    await db.insert(surveys).values({ id: surveyId, title: '메일 인증 오류 실DB 테스트' });
  });

  afterAll(async () => {
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  beforeEach(() => {
    sendMock.mockReset();
    sentryMessageMock.mockReset();
    inngestSend.mockClear();
  });

  async function seedContact(): Promise<string> {
    const id = randomUUID();
    resid += 1;
    await db.insert(contactTargets).values({
      id,
      surveyId,
      resid,
      inviteCode: `auth-${id}`,
      unsubscribeToken: randomUUID(),
      attrs: {},
    });
    return id;
  }

  async function seedBulkCampaign(recipientCount: number): Promise<{ campaignId: string; recipientIds: string[] }> {
    const campaignId = randomUUID();
    runNumber += 1;
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId,
      runNumber,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      replyToSnapshot: 'reply@example.com',
      status: 'sending',
      recipientCount,
      queuedCount: recipientCount,
    });
    const recipientIds: string[] = [];
    for (let i = 0; i < recipientCount; i += 1) {
      const id = randomUUID();
      await db.insert(mailRecipients).values({
        id,
        campaignId,
        contactTargetId: await seedContact(),
        emailSnapshot: `r-${id}@example.com`,
        status: 'queued',
      });
      recipientIds.push(id);
    }
    return { campaignId, recipientIds };
  }

  async function recipientOf(id: string) {
    const [row] = await db
      .select({
        status: mailRecipients.status,
        errorReason: mailRecipients.errorReason,
        fallbackPendingAt: mailRecipients.fallbackPendingAt,
        sendPayloadSnapshot: mailRecipients.sendPayloadSnapshot,
        sendLeaseToken: mailRecipients.sendLeaseToken,
      })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, id));
    return row;
  }

  it('인증 오류는 실패로 끝내고 대체 발송을 걸지 않는다 — 회차의 묶음이 여럿이어도 경보는 한 번', async () => {
    const { campaignId, recipientIds } = await seedBulkCampaign(3);
    const [a, b, c] = recipientIds as [string, string, string];
    sendMock.mockResolvedValue(AUTH_ERROR);

    await expect(dispatchCampaignChunk(campaignId, [a, b])).resolves.toEqual({ sent: 0, failed: 2 });
    await expect(dispatchCampaignChunk(campaignId, [c], { finalChunk: true })).resolves.toEqual({
      sent: 0,
      failed: 1,
    });

    for (const id of recipientIds) {
      const row = await recipientOf(id);
      expect(row).toMatchObject({
        status: 'failed',
        fallbackPendingAt: null,
        sendPayloadSnapshot: null,
        sendLeaseToken: null,
      });
      expect(row?.errorReason).toContain('메일 서비스 인증 오류(403)');
      expect(row?.errorReason).not.toContain('example.com');
    }

    const [campaign] = await db
      .select({
        status: mailCampaigns.status,
        queuedCount: mailCampaigns.queuedCount,
        failedCount: mailCampaigns.failedCount,
      })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId));
    expect(campaign).toMatchObject({ queuedCount: 0, failedCount: 3 });
    expect(campaign?.status).not.toBe('sending');

    // 대체 회차가 생기지 않았다 — 키 문제로 다음 순위 주소에 줄줄이 보내지 않는다.
    const children = await db
      .select({ id: mailCampaigns.id })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.parentCampaignId, campaignId));
    expect(children).toHaveLength(0);
    expect(inngestSend).not.toHaveBeenCalled();

    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
    const [message, context] = sentryMessageMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(context).toMatchObject({
      level: 'error',
      fingerprint: ['mail-provider-auth', campaignId],
      tags: { operation: 'campaign_send_auth_error', statusCode: '403' },
    });
    expect(JSON.stringify([message, context])).not.toContain('example.com');
  });

  it('다른 회차의 인증 오류는 그 회차의 경보를 따로 낸다', async () => {
    const first = await seedBulkCampaign(1);
    const second = await seedBulkCampaign(1);
    sendMock.mockResolvedValue(AUTH_ERROR);

    await dispatchCampaignChunk(first.campaignId, first.recipientIds);
    await dispatchCampaignChunk(second.campaignId, second.recipientIds);

    expect(sentryMessageMock).toHaveBeenCalledTimes(2);
    const fingerprints = sentryMessageMock.mock.calls.map(
      (call) => (call[1] as { fingerprint: string[] }).fingerprint,
    );
    expect(fingerprints).toEqual([
      ['mail-provider-auth', first.campaignId],
      ['mail-provider-auth', second.campaignId],
    ]);
  });

  it('주소 거부(422)는 종전대로 실패 + 대체 발송 경로이고 인증 경보를 내지 않는다', async () => {
    const { campaignId, recipientIds } = await seedBulkCampaign(1);
    sendMock.mockResolvedValue({
      data: null,
      error: { name: 'validation_error', message: 'invalid email', statusCode: 422 },
    });

    await dispatchCampaignChunk(campaignId, recipientIds);

    const row = await recipientOf(recipientIds[0]!);
    expect(row?.status).toBe('failed');
    expect(sentryMessageMock).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tags: expect.objectContaining({ operation: 'campaign_send_auth_error' }) }),
    );
  });
});
