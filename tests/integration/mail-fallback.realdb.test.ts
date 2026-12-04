import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactPii, contactTargets, mailCampaigns, mailRecipients, surveys } from '@/db/schema';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { dispatchCampaignChunk } from '@/server/mail/services/campaign-dispatch';
import { getCampaignDetail } from '@/server/mail/services/campaigns-read';
import {
  listPendingFallbackRecipientIds,
  listStalledFallbackCampaigns,
  requestRecipientFallbacks,
  retryPendingRecipientFallbacks,
} from '@/server/mail/services/campaign-fallback';
import {
  processResendEvent,
  processResendWebhookEvent,
} from '@/server/mail/services/resend-webhook';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

const { inngestSend } = vi.hoisted(() => ({ inngestSend: vi.fn(async () => undefined) }));
vi.mock('@/lib/inngest/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/inngest/client')>()),
  inngest: { send: inngestSend },
}));

// 대체 발송 등록 트랜잭션 안에서 DB 오류가 나는 경우를 흉내 낸다 — 켜면 결과코드 조회가 한 번 실패한다.
const { failNextResultCodeRead } = vi.hoisted(() => ({ failNextResultCodeRead: { on: false } }));
vi.mock('@/server/read-models/result-code-statuses', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/read-models/result-code-statuses')>();
  return {
    ...actual,
    getResultCodeStatuses: async (surveyId: string) => {
      if (failNextResultCodeRead.on) {
        failNextResultCodeRead.on = false;
        throw new Error('connection terminated unexpectedly');
      }
      return actual.getResultCodeStatuses(surveyId);
    },
  };
});

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

process.env['NEXT_PUBLIC_APP_URL'] = 'https://example.com';
process.env['RESEND_FROM_DOMAIN'] = 'mail.example.com';

/**
 * 대체 발송 — 실패·반송된 수신자를 발송 주소 순서의 다음 이메일 열로 자동 재발송한다.
 * 0135 의 CHECK·부분 유일 인덱스·발번 함수와 서비스 판정을 실 Postgres 로 왕복한다.
 */
run('대체 발송 (mail fallback)', () => {
  const surveyId = randomUUID();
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
  let parentRun = 0;

  beforeAll(async () => {
    await db.insert(surveys).values({ id: surveyId, title: '대체 발송 실DB 테스트', contactColumns: scheme });
  });

  afterAll(async () => {
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  beforeEach(() => inngestSend.mockClear());

  async function seedContact(
    emails: Partial<Record<'ceo' | 'staff' | 'staff2', string>>,
    opts: { respondedAt?: Date } = {},
  ): Promise<string> {
    const id = randomUUID();
    resid += 1;
    await db.insert(contactTargets).values({
      id,
      surveyId,
      resid,
      inviteCode: `fb-${id}`,
      ...(opts.respondedAt ? { respondedAt: opts.respondedAt } : {}),
    });
    for (const [columnKey, email] of Object.entries(emails)) {
      await db.insert(contactPii).values({
        contactTargetId: id,
        fieldType: 'email',
        columnKey,
        cipher: encryptPii(email),
        blindIndex: blindIndex('email', email),
      });
    }
    return id;
  }

  /** 원래 회차 + 발송된(sent) 수신자 하나. 반송은 webhook 으로 일으킨다. */
  async function seedSentRecipient(
    contactId: string,
    email: string,
    columnKey: string | null,
    opts: { fallbackEnabled?: boolean } = {},
  ) {
    const campaignId = randomUUID();
    const recipientId = randomUUID();
    const messageId = `msg-${recipientId}`;
    parentRun += 1;
    await db.insert(mailCampaigns).values({
      id: campaignId,
      surveyId,
      runNumber: parentRun,
      title: `${parentRun}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'sending',
      recipientCount: 1,
      sentCount: 1,
      // 넘기지 않으면 열 기본값(켜짐) — 스위치가 생기기 전 회차·옛 앱이 만든 회차와 같다.
      ...(opts.fallbackEnabled !== undefined ? { fallbackEnabled: opts.fallbackEnabled } : {}),
    });
    await db.insert(mailRecipients).values({
      id: recipientId,
      campaignId,
      contactTargetId: contactId,
      emailSnapshot: email,
      emailColumnKey: columnKey,
      status: 'sent',
      resendMessageId: messageId,
    });
    return { campaignId, recipientId, messageId };
  }

  async function pendingOf(recipientId: string): Promise<Date | null> {
    const [row] = await db
      .select({ at: mailRecipients.fallbackPendingAt })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, recipientId));
    return row?.at ?? null;
  }

  async function fallbackOf(parentCampaignId: string) {
    const [campaign] = await db
      .select()
      .from(mailCampaigns)
      .where(and(eq(mailCampaigns.parentCampaignId, parentCampaignId), eq(mailCampaigns.kind, 'fallback')));
    if (!campaign) return null;
    const recipients = await db
      .select()
      .from(mailRecipients)
      .where(eq(mailRecipients.campaignId, campaign.id));
    return { campaign, recipients };
  }

  it('반송되면 다음 순위 열 주소로 대체 회차를 만들어 큐에 넣는다', async () => {
    const contactId = await seedContact({ ceo: 'ceo@a.com', staff: 'staff@a.com', staff2: 'staff2@a.com' });
    const { campaignId, recipientId, messageId } = await seedSentRecipient(contactId, 'ceo@a.com', 'ceo');

    await processResendEvent(messageId, 'email.bounced', new Date().toISOString());

    const fb = await fallbackOf(campaignId);
    expect(fb?.campaign).toMatchObject({
      kind: 'fallback',
      status: 'queued',
      recipientCount: 1,
      queuedCount: 1,
      title: `${parentRun}차 안내 · 대체 발송`,
      subjectSnapshot: '제목',
    });
    expect(fb!.campaign.runNumber).toBeGreaterThan(2_000_000);
    expect(fb?.recipients).toEqual([
      expect.objectContaining({
        contactTargetId: contactId,
        emailSnapshot: 'staff@a.com',
        emailColumnKey: 'staff',
        sourceRecipientId: recipientId,
        status: 'queued',
      }),
    ]);
    expect(inngestSend).toHaveBeenCalledWith({
      name: 'mail/campaign.queued',
      data: { campaignId: fb!.campaign.id, surveyId, lane: 'bulk' },
    });

    // 처리하면 처리 대기 표식이 지워진다
    expect(await pendingOf(recipientId)).toBeNull();
    // 같은 수신자로 다시 불려도(webhook 재전송·재시도) 한 줄만
    await requestRecipientFallbacks([recipientId]);
    expect((await fallbackOf(campaignId))?.recipients).toHaveLength(1);

    // 대체 발송도 반송되면 3순위로 — 대체의 대체 회차(2차)
    const fbRecipient = fb!.recipients[0]!;
    await db
      .update(mailRecipients)
      .set({ status: 'sent', resendMessageId: `msg-${fbRecipient.id}` })
      .where(eq(mailRecipients.id, fbRecipient.id));
    await processResendEvent(`msg-${fbRecipient.id}`, 'email.bounced', new Date().toISOString());
    const fb2 = await fallbackOf(fb!.campaign.id);
    expect(fb2?.campaign.title).toBe(`${parentRun}차 안내 · 대체 발송 2차`);
    expect(fb2?.recipients).toEqual([
      expect.objectContaining({ emailSnapshot: 'staff2@a.com', emailColumnKey: 'staff2' }),
    ]);

    // 마지막 순위까지 반송되면 더 만들지 않는다
    const fb2Recipient = fb2!.recipients[0]!;
    await db
      .update(mailRecipients)
      .set({ status: 'bounced', fallbackPendingAt: new Date() })
      .where(eq(mailRecipients.id, fb2Recipient.id));
    await requestRecipientFallbacks([fb2Recipient.id]);
    expect(await fallbackOf(fb2!.campaign.id)).toBeNull();
  });

  it('쓴 열을 모르는 옛 수신자도 주소 값으로 쓴 열을 찾아 다음 순위로 보낸다', async () => {
    const contactId = await seedContact({ ceo: 'old@a.com', staff: 'next@a.com' });
    const { campaignId, recipientId } = await seedSentRecipient(contactId, 'old@a.com', null);
    await db
      .update(mailRecipients)
      .set({ status: 'failed', fallbackPendingAt: new Date() })
      .where(eq(mailRecipients.id, recipientId));

    await requestRecipientFallbacks([recipientId]);

    expect((await fallbackOf(campaignId))?.recipients).toEqual([
      expect.objectContaining({ emailSnapshot: 'next@a.com', emailColumnKey: 'staff' }),
    ]);
  });

  it('응답을 마쳤거나 수신거부한 사람, 다음 순위가 없는 사람에게는 보내지 않는다', async () => {
    const responded = await seedContact({ ceo: 'r@a.com', staff: 'r2@a.com' }, { respondedAt: new Date() });
    const r1 = await seedSentRecipient(responded, 'r@a.com', 'ceo');
    const unsubscribed = await seedContact({ ceo: 'u@a.com', staff: 'u2@a.com' });
    await db.update(contactTargets).set({ unsubscribedAt: new Date() }).where(eq(contactTargets.id, unsubscribed));
    const r2 = await seedSentRecipient(unsubscribed, 'u@a.com', 'ceo');
    const single = await seedContact({ ceo: 'only@a.com' });
    const r3 = await seedSentRecipient(single, 'only@a.com', 'ceo');
    const sameAddress = await seedContact({ ceo: 'dup@a.com', staff: 'DUP@a.com' });
    const r4 = await seedSentRecipient(sameAddress, 'dup@a.com', 'ceo');

    for (const r of [r1, r2, r3, r4]) {
      await processResendEvent(r.messageId, 'email.bounced', new Date().toISOString());
    }

    for (const r of [r1, r2, r3, r4]) expect(await fallbackOf(r.campaignId)).toBeNull();
    expect(inngestSend).not.toHaveBeenCalled();
    // 보내지 않기로 판정한 것도 처리다 — 표식을 지워 정기 점검이 다시 부르지 않는다
    for (const r of [r1, r2, r3, r4]) expect(await pendingOf(r.recipientId)).toBeNull();
  });

  it('스팸 신고·전달 완료는 대체 발송을 일으키지 않는다', async () => {
    const contactId = await seedContact({ ceo: 'c@a.com', staff: 'c2@a.com' });
    const complained = await seedSentRecipient(contactId, 'c@a.com', 'ceo');
    await processResendEvent(complained.messageId, 'email.complained', new Date().toISOString());
    const other = await seedContact({ ceo: 'd@a.com', staff: 'd2@a.com' });
    const delivered = await seedSentRecipient(other, 'd@a.com', 'ceo');
    await processResendEvent(delivered.messageId, 'email.delivered', new Date().toISOString());

    expect(await fallbackOf(complained.campaignId)).toBeNull();
    expect(await fallbackOf(delivered.campaignId)).toBeNull();
  });

  it('이미 끝난 대체 회차에 늦게 온 반송이 들어오면 회차를 다시 연다', async () => {
    const a = await seedContact({ ceo: 'la@a.com', staff: 'la2@a.com' });
    const b = await seedContact({ ceo: 'lb@a.com', staff: 'lb2@a.com' });
    const first = await seedSentRecipient(a, 'la@a.com', 'ceo');
    const secondRecipientId = randomUUID();
    await db.insert(mailRecipients).values({
      id: secondRecipientId,
      campaignId: first.campaignId,
      contactTargetId: b,
      emailSnapshot: 'lb@a.com',
      emailColumnKey: 'ceo',
      status: 'bounced',
      fallbackPendingAt: new Date(),
    });

    await processResendEvent(first.messageId, 'email.bounced', new Date().toISOString());
    const fb = await fallbackOf(first.campaignId);
    await db
      .update(mailCampaigns)
      .set({ status: 'completed', queuedCount: 0, completedAt: new Date() })
      .where(eq(mailCampaigns.id, fb!.campaign.id));

    await requestRecipientFallbacks([secondRecipientId]);

    const reopened = await fallbackOf(first.campaignId);
    expect(reopened?.campaign).toMatchObject({ status: 'queued', completedAt: null, recipientCount: 2, queuedCount: 1 });
    expect(reopened?.recipients.map((r) => r.emailSnapshot).sort()).toEqual(['la2@a.com', 'lb2@a.com']);
  });

  it('다음 칸에 이미 보낸 주소가 섞여 있으면 새 주소만 보내고, 주소 하나로 반송된 주소는 다른 칸에서도 뺀다', async () => {
    const contactId = await seedContact({ ceo: 'm@a.com', staff: 'm@a.com / dead@a.com / fresh@a.com' });
    // 다른 회차에서 dead@a.com 하나로 보낸 메일이 반송된 이력
    const other = await seedContact({ ceo: 'dead@a.com' });
    const deadRun = await seedSentRecipient(other, 'dead@a.com', 'ceo');
    await db.update(mailRecipients).set({ status: 'bounced' }).where(eq(mailRecipients.id, deadRun.recipientId));

    const { campaignId, messageId } = await seedSentRecipient(contactId, 'm@a.com', 'ceo');
    await processResendEvent(messageId, 'email.bounced', new Date().toISOString());

    expect((await fallbackOf(campaignId))?.recipients).toEqual([
      expect.objectContaining({ emailSnapshot: 'fresh@a.com', emailColumnKey: 'staff' }),
    ]);
  });

  it('다른 회차에서 칸째 반송된 칸(여러 주소 한 통)은 건너뛴다 — 단체 발송과 같은 규칙 (2026-10-19)', async () => {
    const contactId = await seedContact({
      ceo: 'p@a.com',
      staff: 'pair1@a.com / pair2@a.com',
      staff2: 'solo@a.com',
    });
    // 다른 회차에서 같은 칸 값을 한 통으로 보낸 메일이 반송된 이력 — 어느 주소인지 몰라 칸째 막는다
    const other = await seedContact({ ceo: 'pair1@a.com / pair2@a.com' });
    const pairRun = await seedSentRecipient(other, 'pair1@a.com / pair2@a.com', 'ceo');
    await db.update(mailRecipients).set({ status: 'bounced' }).where(eq(mailRecipients.id, pairRun.recipientId));

    const { campaignId, messageId } = await seedSentRecipient(contactId, 'p@a.com', 'ceo');
    await processResendEvent(messageId, 'email.bounced', new Date().toISOString());

    expect((await fallbackOf(campaignId))?.recipients).toEqual([
      expect.objectContaining({ emailSnapshot: 'solo@a.com', emailColumnKey: 'staff2' }),
    ]);
  });

  it('대기 중에 응답을 마친 사람에게는 대체 발송을 보내지 않고 사유를 남긴다', async () => {
    const contactId = await seedContact({ ceo: 'w@a.com', staff: 'w2@a.com' });
    const { campaignId, messageId } = await seedSentRecipient(contactId, 'w@a.com', 'ceo');
    await processResendEvent(messageId, 'email.bounced', new Date().toISOString());
    const fb = await fallbackOf(campaignId);
    const queued = fb!.recipients[0]!;

    await db.update(contactTargets).set({ respondedAt: new Date() }).where(eq(contactTargets.id, contactId));
    await expect(dispatchCampaignChunk(fb!.campaign.id, [queued.id])).resolves.toEqual({ sent: 0, failed: 0 });

    const [after] = await db
      .select({ status: mailRecipients.status, errorReason: mailRecipients.errorReason })
      .from(mailRecipients)
      .where(eq(mailRecipients.id, queued.id));
    expect(after).toEqual({ status: 'skipped_unsubscribed', errorReason: '응답 완료로 대체 발송 생략' });
  });

  it('큐 등록이 실패해 대기 수신자가 오래 남은 대체 회차를 정기 점검이 찾는다', async () => {
    inngestSend.mockRejectedValueOnce(new Error('inngest down'));
    const contactId = await seedContact({ ceo: 's@a.com', staff: 's2@a.com' });
    const { campaignId, messageId } = await seedSentRecipient(contactId, 's@a.com', 'ceo');
    await processResendEvent(messageId, 'email.bounced', new Date().toISOString());
    const fb = await fallbackOf(campaignId);
    expect(fb?.recipients[0]?.status).toBe('queued');

    // 방금 만든 회차는 아직 멈춘 것으로 보지 않는다
    const ids = async (now: Date) => (await listStalledFallbackCampaigns(now)).map((c) => c.campaignId);
    expect(await ids(new Date())).not.toContain(fb!.campaign.id);
    // 2분이 넘도록 아무도 집어 가지 않으면 다시 깨울 대상이다
    const later = new Date(Date.now() + 3 * 60_000);
    expect(await ids(later)).toContain(fb!.campaign.id);
    // 대기 수신자가 처리되면 대상이 아니다
    await db.update(mailRecipients).set({ status: 'sent' }).where(eq(mailRecipients.id, fb!.recipients[0]!.id));
    expect(await ids(later)).not.toContain(fb!.campaign.id);
  });

  it('대체 발송 등록이 DB 오류로 빠지면 같은 webhook 재전송은 중복 제거되지만 정기 점검이 복구한다', async () => {
    const contactId = await seedContact({ ceo: 'x@a.com', staff: 'x2@a.com' });
    const { campaignId, recipientId, messageId } = await seedSentRecipient(contactId, 'x@a.com', 'ceo');
    const event = {
      id: `evt-${recipientId}`,
      type: 'email.bounced',
      createdAt: new Date().toISOString(),
      resendMessageId: messageId,
    };

    failNextResultCodeRead.on = true;
    await expect(processResendWebhookEvent(event)).resolves.toBe('processed');
    // 반송 전이는 커밋됐고 대체 발송은 등록되지 않았다 — 처리 대기 표식이 남는다
    expect(await fallbackOf(campaignId)).toBeNull();
    expect(await pendingOf(recipientId)).not.toBeNull();

    // 같은 이벤트가 다시 와도 중복 제거로 아무것도 하지 않는다
    await expect(processResendWebhookEvent(event)).resolves.toBe('deduped');
    expect(await fallbackOf(campaignId)).toBeNull();

    // 즉시 경로와 겹치지 않게 2분이 지나야 정기 점검 대상이다
    expect(await listPendingFallbackRecipientIds(new Date())).not.toContain(recipientId);
    const later = new Date(Date.now() + 3 * 60_000);
    expect(await listPendingFallbackRecipientIds(later)).toContain(recipientId);

    await retryPendingRecipientFallbacks(later);
    const fb = await fallbackOf(campaignId);
    expect(fb?.recipients).toEqual([
      expect.objectContaining({ emailSnapshot: 'x2@a.com', sourceRecipientId: recipientId, status: 'queued' }),
    ]);
    expect(inngestSend).toHaveBeenCalledWith({
      name: 'mail/campaign.queued',
      data: { campaignId: fb!.campaign.id, surveyId, lane: 'bulk' },
    });
    expect(await pendingOf(recipientId)).toBeNull();
    expect(await listPendingFallbackRecipientIds(later)).not.toContain(recipientId);
  });

  it('처리 대기 표식이 3일보다 오래되면 늦은 대체 발송이 되므로 정기 점검이 건너뛴다', async () => {
    const contactId = await seedContact({ ceo: 'o@a.com', staff: 'o2@a.com' });
    const { recipientId } = await seedSentRecipient(contactId, 'o@a.com', 'ceo');
    const markedAt = new Date(Date.now() - 4 * 24 * 60 * 60_000);
    await db
      .update(mailRecipients)
      .set({ status: 'bounced', fallbackPendingAt: markedAt })
      .where(eq(mailRecipients.id, recipientId));

    expect(await listPendingFallbackRecipientIds(new Date())).not.toContain(recipientId);
  });

  describe('다음 순위로 보내기 스위치 (mail_campaigns.fallback_enabled, 0157)', () => {
    async function campaignOf(campaignId: string) {
      const [row] = await db.select().from(mailCampaigns).where(eq(mailCampaigns.id, campaignId));
      return row!;
    }

    it('값을 주지 않고 만든 회차는 켜져 있다 — 기존 회차·옛 앱 INSERT 가 그대로 대체 발송된다', async () => {
      const contactId = await seedContact({ ceo: 'def@a.com', staff: 'def2@a.com' });
      const { campaignId } = await seedSentRecipient(contactId, 'def@a.com', 'ceo');

      expect((await campaignOf(campaignId)).fallbackEnabled).toBe(true);
    });

    it('회차 상세가 스위치를 읽는다 — 끈 회차는 꺼짐, 그냥 만든 회차는 켜짐', async () => {
      const contactId = await seedContact({ ceo: 'detail@a.com', staff: 'detail2@a.com' });
      const on = await seedSentRecipient(contactId, 'detail@a.com', 'ceo');
      const off = await seedSentRecipient(contactId, 'detail2@a.com', 'staff', { fallbackEnabled: false });

      expect((await getCampaignDetail(surveyId, on.campaignId, 'real'))?.fallbackEnabled).toBe(true);
      expect((await getCampaignDetail(surveyId, off.campaignId, 'real'))?.fallbackEnabled).toBe(false);
    });

    it('끈 회차는 반송돼도 처리 대기 표식이 서지 않고 대체 회차가 생기지 않는다', async () => {
      const contactId = await seedContact({ ceo: 'off@a.com', staff: 'off2@a.com' });
      const { campaignId, recipientId, messageId } = await seedSentRecipient(contactId, 'off@a.com', 'ceo', {
        fallbackEnabled: false,
      });

      await processResendEvent(messageId, 'email.bounced', new Date().toISOString());

      const [after] = await db
        .select({ status: mailRecipients.status, pending: mailRecipients.fallbackPendingAt })
        .from(mailRecipients)
        .where(eq(mailRecipients.id, recipientId));
      // 반송 자체는 그대로 기록된다 — 꺼지는 것은 한 통 더 보내는 것뿐이다
      expect(after).toEqual({ status: 'bounced', pending: null });
      expect((await campaignOf(campaignId)).bouncedCount).toBe(1);
      expect(await fallbackOf(campaignId)).toBeNull();
      expect(inngestSend).not.toHaveBeenCalled();
      // 표식이 없으니 정기 점검도 집지 않는다
      const later = new Date(Date.now() + 3 * 60_000);
      expect(await listPendingFallbackRecipientIds(later)).not.toContain(recipientId);
    });

    it('끈 회차에 표식이 남아 있어도 대체 발송 처리는 보내지 않고 표식만 지운다', async () => {
      const contactId = await seedContact({ ceo: 'stale@a.com', staff: 'stale2@a.com' });
      const { campaignId, recipientId } = await seedSentRecipient(contactId, 'stale@a.com', 'ceo', {
        fallbackEnabled: false,
      });
      await db
        .update(mailRecipients)
        .set({ status: 'bounced', fallbackPendingAt: new Date() })
        .where(eq(mailRecipients.id, recipientId));

      await requestRecipientFallbacks([recipientId]);

      expect(await fallbackOf(campaignId)).toBeNull();
      expect(inngestSend).not.toHaveBeenCalled();
      expect(await pendingOf(recipientId)).toBeNull();
    });

    it('대체 회차는 부모 회차의 값을 물려받고, 꺼진 대체 회차의 반송은 사슬을 잇지 않는다', async () => {
      const contactId = await seedContact({ ceo: 'inh@a.com', staff: 'inh2@a.com', staff2: 'inh3@a.com' });
      const { campaignId, messageId } = await seedSentRecipient(contactId, 'inh@a.com', 'ceo', {
        fallbackEnabled: true,
      });
      await processResendEvent(messageId, 'email.bounced', new Date().toISOString());
      const fb = await fallbackOf(campaignId);
      expect(fb?.campaign.fallbackEnabled).toBe(true);

      // 사슬을 이을지는 그 대체 회차 자신의 값이 정한다 — 꺼 두면 3순위로 넘어가지 않는다.
      await db.update(mailCampaigns).set({ fallbackEnabled: false }).where(eq(mailCampaigns.id, fb!.campaign.id));
      const fbRecipient = fb!.recipients[0]!;
      await db
        .update(mailRecipients)
        .set({ status: 'sent', resendMessageId: `msg-${fbRecipient.id}` })
        .where(eq(mailRecipients.id, fbRecipient.id));
      await processResendEvent(`msg-${fbRecipient.id}`, 'email.bounced', new Date().toISOString());

      expect(await pendingOf(fbRecipient.id)).toBeNull();
      expect(await fallbackOf(fb!.campaign.id)).toBeNull();
    });
  });
});
