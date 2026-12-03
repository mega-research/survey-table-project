import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactTargets, mailCampaigns, mailRecipients, surveys } from '@/db/schema';
import {
  dispatchCampaignChunk,
  terminalizeUnresolvedCampaignDispatch,
} from '@/server/mail/services/campaign-dispatch';

const { sendMock, sentryMessageMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  sentryMessageMock: vi.fn(),
}));

vi.mock('@/server/mail/services/resend-client', () => ({
  getResend: () => ({ emails: { send: sendMock } }),
}));

vi.mock('@sentry/nextjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nextjs')>()),
  captureMessage: sentryMessageMock,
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
 * 메일 서비스 인증 오류(401·403) — 2026-12-03 아키텍처 리뷰 D5.
 *
 * 키·발송 도메인 문제는 받는 주소와 무관하다. 영구 실패로 확정하면 수신자마다 대체 발송이 줄줄이 나가므로
 * 묶음 단계 재시도로 보낸다. 그 뒤 23시간 정리·재인수가 실제 행을 어떻게 다루는지를 실 Postgres 로 본다.
 */
run('메일 서비스 인증 오류 (mail provider auth error)', () => {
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
  });

  async function seedContact(opts: { respondedAt?: Date } = {}): Promise<string> {
    const id = randomUUID();
    resid += 1;
    await db.insert(contactTargets).values({
      id,
      surveyId,
      resid,
      inviteCode: `auth-${id}`,
      unsubscribeToken: randomUUID(),
      attrs: {},
      ...(opts.respondedAt ? { respondedAt: opts.respondedAt } : {}),
    });
    return id;
  }

  /** 원래 회차 + 그 아래 대체 회차(queued). 대체 회차 id 를 돌려준다. */
  async function seedFallbackCampaign(queuedCount: number): Promise<string> {
    const parentId = randomUUID();
    const fallbackId = randomUUID();
    runNumber += 1;
    await db.insert(mailCampaigns).values({
      id: parentId,
      surveyId,
      runNumber,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
    });
    await db.insert(mailCampaigns).values({
      id: fallbackId,
      surveyId,
      runNumber: 2_000_000 + runNumber,
      kind: 'fallback',
      parentCampaignId: parentId,
      title: `${runNumber}차 안내 · 대체 발송`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      replyToSnapshot: 'reply@example.com',
      status: 'sending',
      recipientCount: queuedCount,
      queuedCount,
    });
    return fallbackId;
  }

  async function seedQueuedRecipient(
    campaignId: string,
    contactId: string,
    createdAt: Date,
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(mailRecipients).values({
      id,
      campaignId,
      contactTargetId: contactId,
      emailSnapshot: `r-${id}@example.com`,
      status: 'queued',
      createdAt,
    });
    return id;
  }

  async function recipientOf(id: string) {
    const [row] = await db
      .select({
        status: mailRecipients.status,
        errorReason: mailRecipients.errorReason,
        fallbackPendingAt: mailRecipients.fallbackPendingAt,
        sendPayloadSnapshot: mailRecipients.sendPayloadSnapshot,
        resendMessageId: mailRecipients.resendMessageId,
      })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, id));
    return row;
  }

  async function campaignOf(id: string) {
    const [row] = await db
      .select({
        status: mailCampaigns.status,
        queuedCount: mailCampaigns.queuedCount,
        sentCount: mailCampaigns.sentCount,
        failedCount: mailCampaigns.failedCount,
        skippedUnsubscribedCount: mailCampaigns.skippedUnsubscribedCount,
      })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, id));
    return row;
  }

  it('인증 오류는 실패로 확정하지 않고 대기로 되돌려 재시도를 기다린다 — 대체 발송 표식도, 오류 원문도 남기지 않는다', async () => {
    const campaignId = await seedFallbackCampaign(2);
    const a = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    const b = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    sendMock.mockResolvedValue(AUTH_ERROR);

    const error = await dispatchCampaignChunk(campaignId, [a, b]).then(
      () => null,
      (err: unknown) => err,
    );
    expect(error).toMatchObject({ reason: 'provider_auth' });
    expect((error as Error).message).not.toContain('example.com');

    // 접수되지 않은 것이 확실한 거절이라 「보냈는지 모르는」 발송 중으로 두지 않는다 — 다음 인수가 처음 인수와 같은
    // 확인(응답 완료·수신거부·모집단 제외)을 다시 하고, 주소·본문 스냅샷도 남지 않는다.
    for (const id of [a, b]) {
      expect(await recipientOf(id)).toMatchObject({
        status: 'queued',
        fallbackPendingAt: null,
        sendPayloadSnapshot: null,
      });
    }
    expect(await campaignOf(campaignId)).toMatchObject({ queuedCount: 2, failedCount: 0 });

    // 묶음 하나에 한 번만 알린다 — 동시에 돌던 수신자가 같은 오류를 받아도 늘지 않는다.
    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
    const [, context] = sentryMessageMock.mock.calls[0]!;
    expect(context).toMatchObject({
      level: 'error',
      tags: { operation: 'campaign_send_auth_error' },
      fingerprint: ['campaign_send_auth_error', campaignId],
    });
    expect(JSON.stringify(sentryMessageMock.mock.calls[0])).not.toContain('example.com');
  });

  it('같은 묶음에서 다른 오류(500)가 먼저 끝나도 인증 오류를 알린다', async () => {
    const campaignId = await seedFallbackCampaign(2);
    const a = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    const b = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    sendMock
      .mockResolvedValueOnce({
        data: null,
        error: { name: 'internal_server_error', message: 'boom', statusCode: 500 },
      })
      .mockResolvedValue(AUTH_ERROR);

    await expect(dispatchCampaignChunk(campaignId, [a, b])).rejects.toMatchObject({
      reason: 'other',
    });
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(sentryMessageMock).toHaveBeenCalledTimes(1);
  });

  it('옛 실행의 23시간 정리는 그 실행 뒤에 붙은 대체 수신자를 건드리지 않고, 새 실행이 그 수신자를 보낸다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const oldRunStartedAt = new Date(Date.now() - 60_000);
    const a = await seedQueuedRecipient(
      campaignId,
      await seedContact(),
      new Date(oldRunStartedAt.getTime() - 1_000),
    );

    // 이벤트 뒤 · 옛 실행의 준비 전에 같은 대체 회차에 새 반송의 대체 수신자가 붙는다 — 준비는 시각 제한 없이
    // 회차의 대기 수신자를 모두 가져가므로 옛 실행이 그 수신자까지 맡는다(그 수신자의 이벤트 발행이 실패했다고 치자).
    const b = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    await db
      .update(mailCampaigns)
      .set({ recipientCount: 2, queuedCount: 2 })
      .where(eq(mailCampaigns.id, campaignId));

    // 옛 실행 — 인증 오류로 재시도를 다 쓴다. 둘 다 대기로 돌아가 b 는 옛 정리 범위 밖의 대기로 남는다
    // (정기 점검이 대기 수신자가 오래 남은 대체 회차를 다시 큐에 올린다).
    sendMock.mockResolvedValue(AUTH_ERROR);
    await expect(dispatchCampaignChunk(campaignId, [a, b])).rejects.toMatchObject({
      reason: 'provider_auth',
    });

    // 옛 실행의 정리 — 23시간 뒤. 그 실행이 맡은 수신자만 실패로 바꾼다.
    await expect(
      terminalizeUnresolvedCampaignDispatch(
        campaignId,
        new Date(Date.now() + 23 * 60 * 60 * 1_000),
        { createdBefore: oldRunStartedAt },
      ),
    ).resolves.toEqual({ terminalized: 1, busyUntil: null });

    expect(await recipientOf(a)).toMatchObject({
      status: 'failed',
      errorReason: '발송 작업의 최종 재시도까지 실패했습니다.',
      fallbackPendingAt: null,
      sendPayloadSnapshot: null,
    });
    expect(await recipientOf(b)).toMatchObject({ status: 'queued' });
    expect(await campaignOf(campaignId)).toMatchObject({
      status: 'sending',
      queuedCount: 1,
      failedCount: 1,
    });

    // 키를 고친 뒤 새 실행이 새 수신자를 보낸다.
    sendMock.mockResolvedValue({ data: { id: `msg-${b}` }, error: null });
    await expect(dispatchCampaignChunk(campaignId, [b])).resolves.toEqual({ sent: 1, failed: 0 });
    expect(await recipientOf(b)).toMatchObject({ status: 'sent', resendMessageId: `msg-${b}` });
  });

  it('옛 정리는 다른 실행이 방금 처음 보내고 lease 를 푼 발송 중 행을 복구 창이 끝날 때까지 종결하지 않는다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const cutoff = new Date(Date.now() - 23 * 60 * 60 * 1_000);
    const id = randomUUID();
    const attemptedAt = new Date(Date.now() - 60_000);
    await db.insert(mailRecipients).values({
      id,
      campaignId,
      contactTargetId: await seedContact(),
      emailSnapshot: `r-${id}@example.com`,
      status: 'sending',
      createdAt: new Date(cutoff.getTime() - 1_000),
      sendAttemptedAt: attemptedAt,
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
      sendPayloadSnapshot: {
        from: 'Survey <survey@mail.example.com>',
        replyTo: 'reply@example.com',
        to: `r-${id}@example.com`,
        subject: '제목',
        html: '<p>본문</p>',
        attachments: [],
      },
    });

    const result = await terminalizeUnresolvedCampaignDispatch(campaignId, new Date(), {
      createdBefore: cutoff,
    });

    expect(result).toEqual({
      terminalized: 0,
      busyUntil: new Date(attemptedAt.getTime() + 23 * 60 * 60 * 1_000).toISOString(),
    });
    expect(await recipientOf(id)).toMatchObject({ status: 'sending' });
  });

  it('발송 중을 다시 인수한 요청의 인증 거절은 최초 시도 기록을 지우지 않는다 — 앞선 요청이 접수됐을 수 있다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const id = randomUUID();
    const attemptedAt = new Date(Date.now() - 60 * 60 * 1_000);
    const payload = {
      from: 'Survey <survey@mail.example.com>',
      replyTo: 'reply@example.com',
      to: `r-${id}@example.com`,
      subject: '제목',
      html: '<p>본문</p>',
      attachments: [],
    };
    await db.insert(mailRecipients).values({
      id,
      campaignId,
      contactTargetId: await seedContact(),
      emailSnapshot: `r-${id}@example.com`,
      status: 'sending',
      sendAttemptedAt: attemptedAt,
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
      sendPayloadSnapshot: payload,
    });
    sendMock.mockResolvedValue(AUTH_ERROR);

    await expect(dispatchCampaignChunk(campaignId, [id])).rejects.toMatchObject({
      reason: 'provider_auth',
    });

    const [row] = await db
      .select({
        status: mailRecipients.status,
        sendAttemptedAt: mailRecipients.sendAttemptedAt,
        sendPayloadSnapshot: mailRecipients.sendPayloadSnapshot,
        sendLeaseToken: mailRecipients.sendLeaseToken,
      })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, id));
    expect(row).toEqual({
      status: 'sending',
      sendAttemptedAt: attemptedAt,
      sendPayloadSnapshot: payload,
      sendLeaseToken: null,
    });
  });

  it('발송 요청 중에 보관된 수신자는 인증 거절 뒤 그 행만 종결한다 — 회차의 다음 수신자는 키를 고친 뒤 나간다', async () => {
    // 테스트 대상 삭제 보관은 수신자의 연락처를 끊고(contactTargetId null) 회차는 활성으로 둔다. 발송 중으로 남기면 다음
    // 묶음 재시도가 recovery_blocked 로 던져 뒤 수신자까지 막는다.
    const campaignId = await seedFallbackCampaign(1);
    const archived = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    const next = await seedQueuedRecipient(campaignId, await seedContact(), new Date());
    sendMock.mockImplementationOnce(async () => {
      await db
        .update(mailRecipients)
        .set({ archivedAt: new Date(), contactTargetId: null })
        .where(eq(mailRecipients.id, archived));
      return AUTH_ERROR;
    });
    sendMock.mockResolvedValue(AUTH_ERROR);

    await expect(dispatchCampaignChunk(campaignId, [archived])).rejects.toMatchObject({
      reason: 'provider_auth',
    });
    expect(await recipientOf(archived)).toMatchObject({
      status: 'failed',
      errorReason: null,
      fallbackPendingAt: null,
      sendPayloadSnapshot: null,
    });
    // 보관이 활성 카운터를 다시 센다 — 이 종결은 카운터를 건드리지 않는다.
    expect(await campaignOf(campaignId)).toMatchObject({ queuedCount: 1, failedCount: 0 });

    sendMock.mockReset();
    sendMock.mockResolvedValue({ data: { id: `msg-${next}` }, error: null });
    await expect(dispatchCampaignChunk(campaignId, [archived, next])).resolves.toEqual({
      sent: 1,
      failed: 0,
    });
  });

  it('429 뒤 403 을 받아도 대기로 돌아가 응답 완료 확인을 다시 탄다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const contactId = await seedContact();
    const a = await seedQueuedRecipient(campaignId, contactId, new Date());
    sendMock
      .mockResolvedValueOnce({
        data: null,
        error: { name: 'rate_limit_exceeded', message: 'slow down', statusCode: 429 },
      })
      .mockResolvedValue(AUTH_ERROR);

    await expect(dispatchCampaignChunk(campaignId, [a])).rejects.toMatchObject({
      reason: 'provider_auth',
    });
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(await recipientOf(a)).toMatchObject({ status: 'queued', sendPayloadSnapshot: null });

    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, contactId));
    sendMock.mockReset();
    sendMock.mockResolvedValue({ data: { id: `msg-${a}` }, error: null });
    await expect(dispatchCampaignChunk(campaignId, [a])).resolves.toEqual({ sent: 0, failed: 0 });
    expect(sendMock).not.toHaveBeenCalled();
    expect(await recipientOf(a)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '응답 완료로 대체 발송 생략',
    });
  });

  it('단체 회차의 정리는 이벤트 시각 범위를 쓰지 않는다 — 시계가 어긋나도 제 수신자를 남기지 않는다', async () => {
    runNumber += 1;
    const campaignId = randomUUID();
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId,
      runNumber,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'sending',
      recipientCount: 1,
      queuedCount: 1,
    });
    const eventTs = new Date(Date.now() - 60_000);
    const a = await seedQueuedRecipient(campaignId, await seedContact(), new Date());

    await expect(
      terminalizeUnresolvedCampaignDispatch(campaignId, new Date(), { createdBefore: eventTs }),
    ).resolves.toEqual({ terminalized: 1, busyUntil: null });
    expect(await recipientOf(a)).toMatchObject({ status: 'failed' });
  });

  it('정리가 처음 돈 뒤에 시도된 발송 중 행은 옛 정리가 맡지 않는다 — 기다림에 끝이 있다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const cleanupStartedAt = new Date(Date.now() - 5 * 60 * 1_000);
    const id = randomUUID();
    await db.insert(mailRecipients).values({
      id,
      campaignId,
      contactTargetId: await seedContact(),
      emailSnapshot: `r-${id}@example.com`,
      status: 'sending',
      createdAt: new Date(cleanupStartedAt.getTime() - 60 * 60 * 1_000),
      sendAttemptedAt: new Date(Date.now() - 60_000),
      sendLeaseExpiresAt: new Date(Date.now() - 1_000),
    });

    await expect(
      terminalizeUnresolvedCampaignDispatch(campaignId, new Date(), {
        createdBefore: cleanupStartedAt,
        attemptedBefore: cleanupStartedAt,
      }),
    ).resolves.toEqual({ terminalized: 0, busyUntil: null });
    expect(await recipientOf(id)).toMatchObject({ status: 'sending' });
  });

  it('인증 오류로 대기에 돌아간 대체 수신자가 그 사이 응답을 마치면, 재시도가 보내지 않고 사유를 남긴다', async () => {
    const campaignId = await seedFallbackCampaign(1);
    const contactId = await seedContact();
    const a = await seedQueuedRecipient(campaignId, contactId, new Date());

    sendMock.mockResolvedValue(AUTH_ERROR);
    await expect(dispatchCampaignChunk(campaignId, [a])).rejects.toMatchObject({
      reason: 'provider_auth',
    });
    expect(await recipientOf(a)).toMatchObject({ status: 'queued' });

    // 응답 완료 → 키 복구 → 재시도.
    await db
      .update(contactTargets)
      .set({ respondedAt: new Date() })
      .where(eq(contactTargets.id, contactId));
    sendMock.mockReset();
    sendMock.mockResolvedValue({ data: { id: `msg-${a}` }, error: null });

    await expect(dispatchCampaignChunk(campaignId, [a])).resolves.toEqual({ sent: 0, failed: 0 });
    expect(sendMock).not.toHaveBeenCalled();
    expect(await recipientOf(a)).toMatchObject({
      status: 'skipped_unsubscribed',
      errorReason: '응답 완료로 대체 발송 생략',
      sendPayloadSnapshot: null,
    });
    expect(await campaignOf(campaignId)).toMatchObject({
      queuedCount: 0,
      skippedUnsubscribedCount: 1,
    });
  });
});
