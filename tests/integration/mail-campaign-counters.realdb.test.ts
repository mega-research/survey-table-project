import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/db';
import { contactTargets, mailCampaigns, mailRecipients, surveys } from '@/db/schema';
import { listCampaignsForSurvey } from '@/server/mail/services/campaigns-read';
import { processResendWebhookEvent } from '@/server/mail/services/resend-webhook';
import { archiveTestMailForTargets } from '@/server/workflows/test-mail-archive';

vi.mock('@/lib/inngest/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/inngest/client')>()),
  inngest: { send: vi.fn(async () => undefined) },
}));
// 요청 밖이라 쿠키가 없다 — 콘솔은 실데이터 파티션을 본다(server/data-scope).
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 회차 집계 — 열람한 수신자에게 늦게 반송 · 신고가 와도 한 사람이 성공(전달 + 열람)과 오류(반송 · 신고) 양쪽에
 * 남지 않고, 이미 끝난 회차는 「일부 실패」가 된다(2026-12-03 아키텍처 리뷰 D2 와 Codex 가 짚은 늦은 신고).
 * 회차 칸은 「지금 상태별」 수다 — 전달 → 열람 때 전달 수를 빼듯 열람 → 반송 · 신고 때 열람 수를 뺀다.
 */
run('회차 집계 — 열람 뒤 반송 · 신고', () => {
  const surveyId = randomUUID();
  let resid = 0;
  let runNumber = 0;
  const completedAt = new Date('2026-11-20T06:00:00.000Z');

  beforeAll(async () => {
    await db.insert(surveys).values({ id: surveyId, title: '회차 집계 실DB 테스트' });
  });

  afterAll(async () => {
    await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  /** 열람한 수신자 하나만 있는 끝난 회차 — 집계 칸도 그 상태에 맞춘다. */
  async function seedOpenedCampaign(): Promise<{ campaignId: string; messageId: string }> {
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
      status: 'completed',
      completedAt,
      recipientCount: 1,
      openedCount: 1,
    });
    const contactId = randomUUID();
    resid += 1;
    await db.insert(contactTargets).values({ id: contactId, surveyId, resid, inviteCode: `cc-${contactId}` });
    const messageId = `msg-${randomUUID()}`;
    await db.insert(mailRecipients).values({
      id: randomUUID(),
      campaignId,
      contactTargetId: contactId,
      emailSnapshot: 'someone@example.com',
      status: 'opened',
      resendMessageId: messageId,
    });
    return { campaignId, messageId };
  }

  async function notify(messageId: string, type: 'email.complained' | 'email.bounced', id = `evt-${randomUUID()}`) {
    return processResendWebhookEvent({
      id,
      type,
      createdAt: '2026-11-21T01:00:00.000Z',
      resendMessageId: messageId,
    });
  }

  async function campaignRow(campaignId: string) {
    const { rows } = await listCampaignsForSurvey({ surveyId, scope: 'real', pageSize: 100 });
    const row = rows.find((r) => r.id === campaignId);
    if (!row) throw new Error('회차가 목록에 없다');
    return row;
  }

  it.each(['email.complained', 'email.bounced'] as const)(
    '열람한 사람에게 %s 가 오면 열람 수에서 빠지고 오류 쪽에만 남는다 — 같은 알림이 다시 와도 그대로다',
    async (type) => {
      const { campaignId, messageId } = await seedOpenedCampaign();
      const eventId = `evt-${randomUUID()}`;

      expect(await notify(messageId, type, eventId)).toBe('processed');
      expect(await notify(messageId, type, eventId)).toBe('deduped');

      const row = await campaignRow(campaignId);
      expect(row.openedCount).toBe(0);
      if (type === 'email.complained') {
        expect(row.complainedCount).toBe(1);
        expect(row.bouncedCount).toBe(0);
      } else {
        expect(row.bouncedCount).toBe(1);
        expect(row.complainedCount).toBe(0);
      }
      // 회차 목록의 「성공」(전달 + 열람)과 「오류」(반송 · 신고 · 실패)에 한 사람이 겹쳐 들지 않는다
      expect(row.deliveredCount + row.openedCount).toBe(0);
    },
  );

  it('이미 끝난 회차에 늦은 신고가 오면 「일부 실패」가 되고 끝난 시각은 그대로다', async () => {
    const { campaignId, messageId } = await seedOpenedCampaign();

    await notify(messageId, 'email.complained');

    const row = await campaignRow(campaignId);
    expect(row.status).toBe('partial');
    expect(row.completedAt?.toISOString()).toBe(completedAt.toISOString());
  });

  it('신고한 테스트 대상을 보관해 오류가 0건이 되면 「일부 실패」 회차가 「완료」로 돌아간다 — 끝난 시각은 그대로다', async () => {
    // 보관은 남은 수신자로 집계를 다시 세고 종결 판정을 부른다(workflows/test-mail-archive). 오류가 0건인데
    // 「일부 실패」로 남으면 목록에 오류 0 과 일부 실패가 함께 보인다(Codex 적대적 리뷰).
    const { campaignId, messageId } = await seedOpenedCampaign();
    const second = randomUUID();
    resid += 1;
    await db.insert(contactTargets).values({ id: second, surveyId, resid, inviteCode: `cc-${second}` });
    await db.insert(mailRecipients).values({
      id: randomUUID(),
      campaignId,
      contactTargetId: second,
      emailSnapshot: 'other@example.com',
      status: 'opened',
      resendMessageId: `msg-${randomUUID()}`,
    });
    await db.update(mailCampaigns).set({ recipientCount: 2, openedCount: 2 }).where(eq(mailCampaigns.id, campaignId));

    await notify(messageId, 'email.complained');
    expect((await campaignRow(campaignId)).status).toBe('partial');

    const [complainer] = await db
      .select({ contactTargetId: mailRecipients.contactTargetId })
      .from(mailRecipients)
      .where(eq(mailRecipients.resendMessageId, messageId));
    await db.transaction((tx) => archiveTestMailForTargets(tx, [complainer!.contactTargetId!]));

    const row = await campaignRow(campaignId);
    expect(row.complainedCount).toBe(0);
    expect(row.openedCount).toBe(1);
    expect(row.status).toBe('completed');
    expect(row.completedAt?.toISOString()).toBe(completedAt.toISOString());
  });

  it('보관한 회차는 늦은 신고에도 상태 · 집계가 그대로다', async () => {
    const { campaignId, messageId } = await seedOpenedCampaign();
    // 보관은 회차와 그 수신자 둘 다에 표시를 남긴다(workflows/test-mail-archive) — 집계는 수신자 표시로 건너뛴다
    const archivedAt = new Date();
    await db.update(mailCampaigns).set({ archivedAt }).where(eq(mailCampaigns.id, campaignId));
    await db.update(mailRecipients).set({ archivedAt }).where(eq(mailRecipients.campaignId, campaignId));

    await notify(messageId, 'email.complained');

    const [stored] = await db
      .select({
        status: mailCampaigns.status,
        openedCount: mailCampaigns.openedCount,
        complainedCount: mailCampaigns.complainedCount,
      })
      .from(mailCampaigns)
      .where(eq(mailCampaigns.id, campaignId));
    expect(stored).toEqual({ status: 'completed', openedCount: 1, complainedCount: 0 });
  });
});
