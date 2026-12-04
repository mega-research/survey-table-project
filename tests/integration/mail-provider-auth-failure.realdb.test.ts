import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactPii, contactTargets, mailCampaigns, mailRecipients, surveys } from '@/db/schema';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { dispatchCampaignChunk } from '@/server/mail/services/campaign-dispatch';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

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

const ADDRESS_REJECTED = {
  data: null,
  error: { name: 'validation_error', message: 'invalid email', statusCode: 422 },
};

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
  // 다음 순위 주소가 실제로 있어야 「대체 발송을 걸지 않는다」가 「걸 곳이 없었다」와 갈린다.
  const scheme: ContactColumnScheme = {
    version: 1,
    headerRow: 1,
    columns: [
      { key: 'ceo', label: '대표자 e-mail', source: 'pii.ceo', piiType: 'email', order: 1, mailOrder: 1 },
      { key: 'staff', label: '실무자 e-mail', source: 'pii.staff', piiType: 'email', order: 2, mailOrder: 2 },
      { key: 'staff2', label: '실무자 e-mail 2', source: 'pii.staff2', piiType: 'email', order: 3, mailOrder: 3 },
    ],
  };
  let resid = 0;
  let runNumber = 0;

  beforeAll(async () => {
    await db.insert(surveys).values({ id: surveyId, title: '메일 인증 오류 실DB 테스트', contactColumns: scheme });
  });

  afterAll(async () => {
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  beforeEach(() => {
    sendMock.mockReset();
    sentryMessageMock.mockReset();
    inngestSend.mockClear();
  });

  /** 세 순위 이메일 열에 모두 주소가 있는 조사 대상. */
  async function seedContact(): Promise<{ id: string; emails: Record<'ceo' | 'staff' | 'staff2', string> }> {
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
    const emails = {
      ceo: `ceo-${id}@example.com`,
      staff: `staff-${id}@example.com`,
      staff2: `staff2-${id}@example.com`,
    };
    for (const [columnKey, email] of Object.entries(emails)) {
      await db.insert(contactPii).values({
        contactTargetId: id,
        fieldType: 'email',
        columnKey,
        cipher: encryptPii(email),
        blindIndex: blindIndex('email', email),
      });
    }
    return { id, emails };
  }

  /**
   * 대기 수신자가 있는 회차. `fallbackOf` 를 주면 그 회차 아래 대체 회차로 만들고 수신자는 2순위 주소(staff)로,
   * 아니면 단체 회차에 1순위 주소(ceo)로 넣는다.
   */
  async function seedBulkCampaign(
    recipientCount: number,
    opts: { fallbackOf?: string } = {},
  ): Promise<{ campaignId: string; recipientIds: string[] }> {
    const campaignId = randomUUID();
    runNumber += 1;
    const column = opts.fallbackOf ? 'staff' : 'ceo';
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId,
      runNumber: opts.fallbackOf ? 2_000_000 + runNumber : runNumber,
      ...(opts.fallbackOf ? { kind: 'fallback' as const, parentCampaignId: opts.fallbackOf } : {}),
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
      const contact = await seedContact();
      await db.insert(mailRecipients).values({
        id,
        campaignId,
        contactTargetId: contact.id,
        emailSnapshot: contact.emails[column],
        emailColumnKey: column,
        status: 'queued',
      });
      recipientIds.push(id);
    }
    return { campaignId, recipientIds };
  }

  async function childCampaignsOf(campaignId: string) {
    return db
      .select({ id: mailCampaigns.id })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.parentCampaignId, campaignId));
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
    expect(campaign).toMatchObject({ status: 'partial', queuedCount: 0, failedCount: 3 });

    // 다음 순위 주소가 있는데도 대체 회차가 생기지 않았다 — 키 문제로 다음 순위 주소에 줄줄이 보내지 않는다.
    expect(await childCampaignsOf(campaignId)).toHaveLength(0);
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

  it('주소 거부(422)는 종전대로 다음 순위 주소로 대체 회차를 만들고 인증 경보를 내지 않는다', async () => {
    const { campaignId, recipientIds } = await seedBulkCampaign(1);
    sendMock.mockResolvedValue(ADDRESS_REJECTED);

    await dispatchCampaignChunk(campaignId, recipientIds);

    expect((await recipientOf(recipientIds[0]!))?.status).toBe('failed');
    expect(await childCampaignsOf(campaignId)).toHaveLength(1);
    expect(inngestSend).toHaveBeenCalledTimes(1);
    expect(sentryMessageMock).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tags: expect.objectContaining({ operation: 'campaign_send_auth_error' }) }),
    );
  });

  it('대체 회차의 인증 오류도 3순위 주소로 넘어가지 않는다 — 422 라면 넘어간다', async () => {
    const parent = await seedBulkCampaign(0);
    const authFallback = await seedBulkCampaign(1, { fallbackOf: parent.campaignId });
    sendMock.mockResolvedValue(AUTH_ERROR);
    await dispatchCampaignChunk(authFallback.campaignId, authFallback.recipientIds);

    expect(await childCampaignsOf(authFallback.campaignId)).toHaveLength(0);
    expect(inngestSend).not.toHaveBeenCalled();
    const [authCampaign] = await db
      .select({ status: mailCampaigns.status, failedCount: mailCampaigns.failedCount })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, authFallback.campaignId));
    expect(authCampaign).toMatchObject({ status: 'partial', failedCount: 1 });

    // 부모 회차당 대체 회차는 하나(부분 유일 인덱스)라 부모를 따로 둔다.
    const otherParent = await seedBulkCampaign(0);
    const rejectedFallback = await seedBulkCampaign(1, { fallbackOf: otherParent.campaignId });
    sendMock.mockResolvedValue(ADDRESS_REJECTED);
    await dispatchCampaignChunk(rejectedFallback.campaignId, rejectedFallback.recipientIds);
    expect(await childCampaignsOf(rejectedFallback.campaignId)).toHaveLength(1);
    expect(inngestSend).toHaveBeenCalledTimes(1);
  });

  it('경보는 실패 확정을 커밋하기 전에 낸다 — 커밋 뒤 워커가 죽어도 회차 경보가 빠지지 않는다', async () => {
    const { campaignId, recipientIds } = await seedBulkCampaign(1);
    sendMock.mockResolvedValue(AUTH_ERROR);
    // 경보 호출에서 실행이 끊긴 것처럼 던진다 — 경보가 커밋 전이면 실패 확정이 함께 되돌아가고, 커밋 뒤라면 이미 실패로 남는다.
    sentryMessageMock.mockImplementationOnce(() => {
      throw new Error('worker terminated');
    });

    await expect(dispatchCampaignChunk(campaignId, recipientIds)).rejects.toThrow('worker terminated');

    expect((await recipientOf(recipientIds[0]!))?.status).toBe('sending');
    const [campaign] = await db
      .select({ failedCount: mailCampaigns.failedCount, queuedCount: mailCampaigns.queuedCount })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId));
    expect(campaign).toMatchObject({ failedCount: 0, queuedCount: 1 });
  });

  it('lease 를 잃은 요청만 인증 오류를 받아도 회차 경보를 낸다 — 수신자는 새 소유자의 결과를 지킨다', async () => {
    const { campaignId, recipientIds } = await seedBulkCampaign(1);
    const recipientId = recipientIds[0]!;
    const otherLease = randomUUID();
    // 첫 요청이 늦는 사이 다른 실행이 lease 를 인수했다 — 그 뒤 첫 요청이 403 을 받는다.
    sendMock.mockImplementation(async () => {
      await db
        .update(mailRecipients)
        .set({ sendLeaseToken: otherLease, sendLeaseExpiresAt: new Date(Date.now() + 30_000) })
        .where(eq(mailRecipients.id, recipientId));
      return AUTH_ERROR;
    });

    await dispatchCampaignChunk(campaignId, recipientIds);

    expect(await recipientOf(recipientId)).toMatchObject({ status: 'sending', sendLeaseToken: otherLease });
    const [campaign] = await db
      .select({ failedCount: mailCampaigns.failedCount })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId));
    expect(campaign?.failedCount).toBe(0);
    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
    expect(sentryMessageMock.mock.calls[0]?.[1]).toMatchObject({ fingerprint: ['mail-provider-auth', campaignId] });
    // 새 소유자가 성공했을 수 있으니 「실패」라고 알리지 않는다.
    expect(sentryMessageMock.mock.calls[0]?.[0]).not.toContain('실패');
  });
});
