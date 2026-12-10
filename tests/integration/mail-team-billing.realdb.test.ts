import { eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/db';
import {
  billingTeamShares,
  mailBillingPeriods,
  mailCampaigns,
  mailRecipients,
  surveys,
  webhookEvents,
} from '@/db/schema';
import {
  REPLY_FORWARD_EVENT_TYPE,
  REPLY_FORWARD_SLOT_EVENT_TYPE,
  REPLY_RELAY_DELIVERY_EVENT_TYPE,
  replyRelayDeliveryId,
} from '@/server/mail/domain/reply-forward';
import { computeCycleBreakdown, computeCycleSummary } from '@/server/mail/services/billing-cycle-summary';
import type { MailCampaignKind, MailRecipientStatus } from '@/shared/contracts/mail';
import type { CycleSummary } from '@/shared/contracts/mail-io';

import { serializeBillingRealdbFiles } from '../helpers/billing-realdb-serial';
import {
  deleteBillingTestTeams,
  insertBillingTestTeams,
  setSurveyTeam,
  surveyTeamColumns,
} from '../helpers/billing-realdb-teams';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

/**
 * 팀별 정산의 통수 세기 (PRD §2) — 메일 비용 화면이 받는 주기 요약으로 확인한다.
 *
 * 정산은 전역 집계라 다른 테스트·개발 데이터와 섞이지 않도록 아무도 쓰지 않는 먼 주기(2031년)에
 * 요금제 행을 하나 넣고 그 주기만 본다. 결제일 5일 → 주기 경계는 2031-04-05 00:00 UTC(한국 09:00).
 */
run('메일 비용 팀별 정산 — 통수 세기 (mail team billing)', () => {
  serializeBillingRealdbFiles();

  const PERIOD_START = '2031-03-05';
  const CYCLE1 = new Date('2031-03-05T00:00:00Z');
  const CYCLE2 = new Date('2031-04-05T00:00:00Z');
  const BEFORE_BOUNDARY = new Date('2031-04-04T23:59:00Z'); // 한국 08:59 — 앞 주기
  const AT_BOUNDARY = new Date('2031-04-05T00:00:00Z'); // 한국 09:00 — 뒤 주기

  const surveyA = randomUUID();
  const surveyB = randomUUID();
  const surveyUnassigned = randomUUID();
  const teamOne = randomUUID();
  const teamThree = randomUUID();
  let periodId = '';
  const campaignIds: string[] = [];
  const eventIds: string[] = [];
  let runNumber = 0;

  beforeAll(async () => {
    await insertBillingTestTeams([
      { id: teamOne, name: `정산시험1팀-${teamOne.slice(0, 6)}` },
      { id: teamThree, name: `정산시험3팀-${teamThree.slice(0, 6)}` },
    ]);
    await db.insert(surveys).values([
      { id: surveyA, title: '정산 A 설문', ...surveyTeamColumns(teamOne) },
      { id: surveyB, title: '정산 B 설문', ...surveyTeamColumns(teamThree) },
      { id: surveyUnassigned, title: '팀 없는 설문' },
    ]);
    const [period] = await db
      .insert(mailBillingPeriods)
      .values({
        startDate: PERIOD_START,
        billingDayOfMonth: 5,
        planLabel: '시험 요금제',
        monthlyFeeKrw: 28_000,
        includedEmails: 4,
        overagePer1kKrw: 1_300,
      })
      .returning({ id: mailBillingPeriods.id });
    periodId = period!.id;
  });

  afterAll(async () => {
    if (eventIds.length > 0) await db.delete(webhookEvents).where(inArray(webhookEvents.id, eventIds));
    await db.delete(surveys).where(inArray(surveys.id, [surveyA, surveyB, surveyUnassigned]));
    await db.delete(mailBillingPeriods).where(eq(mailBillingPeriods.id, periodId));
    await deleteBillingTestTeams([teamOne, teamThree]);
  });

  async function seedCampaign(
    surveyId: string,
    startedAt: Date,
    opts: { kind?: MailCampaignKind; isTest?: boolean; archived?: boolean } = {},
  ): Promise<string> {
    const id = randomUUID();
    runNumber += 1;
    await db.insert(mailCampaigns).values({
      id,
      surveyId,
      runNumber,
      kind: opts.kind ?? 'bulk',
      isTest: opts.isTest ?? false,
      title: `${runNumber}차 안내`,
      subjectSnapshot: '제목',
      bodyHtmlSnapshot: '<p>본문</p>',
      fromLocalSnapshot: 'survey',
      fromNameSnapshot: '조사',
      status: 'completed',
      startedAt,
      archivedAt: opts.archived ? startedAt : null,
    });
    campaignIds.push(id);
    return id;
  }

  async function seedRecipients(
    campaignId: string,
    rows: Array<{
      status?: MailRecipientStatus;
      sentAt?: Date | null;
      sendAttemptedAt?: Date | null;
      deliveredAt?: Date | null;
      openedAt?: Date | null;
    }>,
  ): Promise<void> {
    await db.insert(mailRecipients).values(
      rows.map((r) => ({
        campaignId,
        status: r.status ?? 'delivered',
        sentAt: r.sentAt === undefined ? null : r.sentAt,
        sendAttemptedAt: r.sendAttemptedAt ?? null,
        deliveredAt: r.deliveredAt ?? null,
        openedAt: r.openedAt ?? null,
      })),
    );
  }

  async function seedEvent(eventType: string, receivedAt: Date, id = `mtb-${randomUUID()}`): Promise<void> {
    eventIds.push(id);
    await db.insert(webhookEvents).values({ id, eventType, receivedAt });
  }

  async function cycleAt(start: Date, now?: Date): Promise<CycleSummary> {
    const { cycles } = await computeCycleBreakdown(now ? { now } : {});
    const cycle = cycles.find((c) => c.startedAt.getTime() === start.getTime());
    if (!cycle) throw new Error(`주기 ${start.toISOString()} 가 없다`);
    return cycle;
  }

  const campaignRow = (cycle: CycleSummary, id: string) => cycle.campaigns.find((c) => c.campaignId === id);
  const teamRow = (cycle: CycleSummary, id: string) => cycle.teams.find((t) => t.teamId === id);

  describe('보낸 메일', () => {
    let boundaryCampaign = '';
    let fallbackTimes = '';
    let kinds: string[] = [];

    beforeAll(async () => {
      // 결제일 경계를 넘겨 나간 한 회차 — 앞 주기 2통, 뒤 주기 1통.
      boundaryCampaign = await seedCampaign(surveyA, new Date('2031-04-04T23:00:00Z'));
      await seedRecipients(boundaryCampaign, [
        { sentAt: BEFORE_BOUNDARY },
        { sentAt: BEFORE_BOUNDARY, status: 'opened' },
        { sentAt: AT_BOUNDARY, status: 'sent' },
        // 청구 외 상태는 세지 않는다.
        { status: 'queued' },
        { status: 'failed', sendAttemptedAt: BEFORE_BOUNDARY },
        { status: 'skipped_unsubscribed' },
      ]);

      // 발송 시각이 비면 시도 시각, 그것도 비면 회차 시작 시각으로 든다. 회차는 경계 직전에 시작했다
      // (발송 시도가 회차 시작보다 앞설 수는 없다).
      fallbackTimes = await seedCampaign(surveyB, new Date('2031-04-04T23:00:00Z'));
      await seedRecipients(fallbackTimes, [
        { sentAt: null, sendAttemptedAt: AT_BOUNDARY }, // 시도 시각 → 뒤 주기
        { sentAt: null, sendAttemptedAt: null }, // 회차 시작 → 앞 주기
      ]);

      // 단건·대체·테스트·보관 회차도 실제로 나간 메일이라 센다.
      kinds = [
        await seedCampaign(surveyA, new Date('2031-03-10T00:00:00Z'), { kind: 'single' }),
        await seedCampaign(surveyA, new Date('2031-03-11T00:00:00Z'), { kind: 'fallback' }),
        await seedCampaign(surveyA, new Date('2031-03-12T00:00:00Z'), { isTest: true }),
        await seedCampaign(surveyA, new Date('2031-03-13T00:00:00Z'), { isTest: true, archived: true }),
      ];
      for (const id of kinds) await seedRecipients(id, [{ sentAt: new Date('2031-03-14T00:00:00Z') }]);
    });

    it('발송 결과 저장보다 웹훅이 먼저 와 발송·시도 시각이 비면 가장 이른 웹훅 시각으로 든다', async () => {
      // sending → delivered 전이는 send_attempted_at 을 지우고 sent_at 은 비어 있다(recipient-status-transition).
      const raced = await seedCampaign(surveyA, new Date('2031-04-04T23:30:00Z'));
      await seedRecipients(raced, [
        { status: 'opened', sentAt: null, sendAttemptedAt: null, deliveredAt: new Date('2031-04-05T00:05:00Z'), openedAt: new Date('2031-04-05T02:00:00Z') },
      ]);
      expect(campaignRow(await cycleAt(CYCLE1), raced)?.billableCount).toBe(0);
      expect(campaignRow(await cycleAt(CYCLE2), raced)?.billableCount).toBe(1);
    });

    it('경계를 넘겨 나간 회차는 수신자의 발송 시각대로 두 주기에 나뉜다', async () => {
      const first = await cycleAt(CYCLE1);
      const second = await cycleAt(CYCLE2);
      expect(campaignRow(first, boundaryCampaign)?.billableCount).toBe(2);
      expect(campaignRow(second, boundaryCampaign)?.billableCount).toBe(1);
    });

    it('발송 시각이 빈 행은 시도 시각, 그다음 회차 시작 시각으로 든다', async () => {
      expect(campaignRow(await cycleAt(CYCLE1), fallbackTimes)?.billableCount).toBe(1);
      expect(campaignRow(await cycleAt(CYCLE2), fallbackTimes)?.billableCount).toBe(1);
    });

    it('단건·대체·테스트·보관 회차도 한 번씩 센다', async () => {
      const first = await cycleAt(CYCLE1);
      for (const id of kinds) expect(campaignRow(first, id)?.billableCount).toBe(1);
      expect(campaignRow(first, kinds[3]!)).toMatchObject({ isTest: true, archivedAt: expect.any(Date) });
    });

    it('회차 줄과 팀 줄에 설문의 팀이 붙는다', async () => {
      const first = await cycleAt(CYCLE1);
      // 앞 주기: A 설문(1팀) 경계 회차 2 + 종류별 4 = 6, B 설문(3팀) 1.
      expect(teamRow(first, teamOne)?.sent).toBe(6);
      expect(teamRow(first, teamThree)?.sent).toBe(1);
      expect(campaignRow(first, boundaryCampaign)?.teamName).toBe(teamRow(first, teamOne)?.name);
    });
  });

  describe('받은 메일과 회신 전달', () => {
    beforeAll(async () => {
      const at = new Date('2031-04-20T03:00:00Z');
      await seedEvent(REPLY_FORWARD_EVENT_TYPE.forwarded, at); // 받은 1 + 전달 1
      // 대상이 여럿인 답장 중계 — 받은 1, 나간 통은 그 알림의 발송 기록 줄마다(id 는 알림 id 에서 파생).
      const multi = `mtb-${randomUUID()}`;
      await seedEvent(REPLY_FORWARD_EVENT_TYPE.relayed, at, multi);
      await seedEvent(REPLY_RELAY_DELIVERY_EVENT_TYPE, at, replyRelayDeliveryId(multi, 'a')); // 전달 1
      await seedEvent(REPLY_RELAY_DELIVERY_EVENT_TYPE, at, replyRelayDeliveryId(multi, 'b')); // 전달 1
      // 대상이 하나인 답장 중계는 발송 기록 줄을 쓰지 않는다 — 받은 1 + 나간 1.
      await seedEvent(REPLY_FORWARD_EVENT_TYPE.relayed, at);
      await seedEvent(REPLY_FORWARD_EVENT_TYPE.skipped, at); // 받은 1
      await seedEvent('email.received', at); // 결과를 가르기 전의 옛 줄 — 받은 1
      await seedEvent(REPLY_FORWARD_SLOT_EVENT_TYPE, at); // 발송 전 예약 — 세지 않는다
      await seedEvent('email.delivered', at); // 수신자 상태 알림 — 세지 않는다
    });

    it('받은 메일은 결과 줄마다, 나간 전달 메일은 넘김 줄 · 발송 기록 줄 · 기록 줄 없는 중계마다 미배정으로 센다', async () => {
      const second = await cycleAt(CYCLE2);
      // 받은: 넘김 1 + 중계 2 + 넘기지 않음 1 + 옛 줄 1
      expect(second.unassigned.receivedCount).toBe(5);
      // 나간: 넘김 1 + 여럿 중계의 발송 기록 2 + 하나 중계 1
      expect(second.unassigned.forwardedCount).toBe(4);
    });
  });

  describe('미배정 설문과 팀 연결', () => {
    let unassignedCampaign = '';

    beforeAll(async () => {
      unassignedCampaign = await seedCampaign(surveyUnassigned, new Date('2031-04-21T00:00:00Z'));
      await seedRecipients(unassignedCampaign, [
        { sentAt: new Date('2031-04-21T00:00:00Z') },
        { sentAt: new Date('2031-04-21T00:00:00Z') },
      ]);
    });

    it('팀 없는 설문의 발송은 미배정 줄과 경고 목록에 든다', async () => {
      const second = await cycleAt(CYCLE2);
      expect(second.unassigned.surveys).toEqual([{ surveyId: surveyUnassigned, title: '팀 없는 설문', count: 2 }]);
      // 미배정 = 설문 2 + 받은 메일 5 + 전달 4
      expect(second.unassigned.sent).toBe(11);
      expect(campaignRow(second, unassignedCampaign)?.teamName).toBeNull();
    });

    it('설문의 팀을 바꾸면 확정 전 주기는 지금 연결로 다시 세고, 미배정으로 되돌리면 다시 미배정으로 센다', async () => {
      await setSurveyTeam(surveyUnassigned, teamThree);
      try {
        const second = await cycleAt(CYCLE2);
        expect(second.unassigned.surveys).toEqual([]);
        // 뒤 주기 3팀: B 설문 1 + 옮긴 설문 2
        expect(teamRow(second, teamThree)?.sent).toBe(3);
        expect(campaignRow(second, unassignedCampaign)?.teamName).toBe(teamRow(second, teamThree)?.name);
      } finally {
        await setSurveyTeam(surveyUnassigned, null);
      }
      const back = await cycleAt(CYCLE2);
      expect(teamRow(back, teamThree)?.sent).toBe(1);
      expect(back.unassigned.surveys).toEqual([{ surveyId: surveyUnassigned, title: '팀 없는 설문', count: 2 }]);
      expect(campaignRow(back, unassignedCampaign)?.teamName).toBeNull();
    });
  });

  describe('주기 하나만 구하기', () => {
    it('주기 하나만 센 요약은 모든 주기를 센 요약의 그 주기와 똑같다 — 경계를 넘긴 회차·늦은 알림·중계 장부 포함', async () => {
      const now = new Date('2031-07-01T00:00:00Z');
      // 두 계산을 한 스냅샷에서 한다 — 팀은 전역이라 다른 실DB 파일이 그 사이 팀을 만들거나 지우면, 몫을 저장하지
      // 않은 주기의 균등 분할이 달라져 같은 규칙인데도 결과가 갈린다(2026-12-08 staging CI 에서 실측, 재현은 팀을
      // 만들었다 지우는 루프를 옆에 돌리면 셋 중 둘). 이 테스트가 보는 것은 「같은 데이터면 같은 결과」다.
      await db.transaction(
        async (tx) => {
          const { cycles } = await computeCycleBreakdown({ now, executor: tx });
          const ours = cycles.filter((c) => c.startedAt.getUTCFullYear() === 2031);
          expect(ours.length).toBeGreaterThanOrEqual(3);
          for (const full of ours) {
            expect(await computeCycleSummary(full.cycleKey, { now, executor: tx })).toEqual(full);
          }
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    });

    it('주기 시작이 아닌 키는 null 이다', async () => {
      expect(await computeCycleSummary('2031-03-06T00:00:00.000Z')).toBeNull();
      expect(await computeCycleSummary('아무 글자')).toBeNull();
    });
  });

  describe('발송이 없는 주기', () => {
    it('등록한 요금제 기간의 끝난 주기는 발송·수신이 하나도 없어도 기본료만 있는 주기로 목록에 나온다', async () => {
      // 2031-05-05 ~ 06-05 에는 아무것도 보내지도 받지도 않았다.
      const empty = await cycleAt(new Date('2031-05-05T00:00:00Z'), new Date('2031-07-01T00:00:00Z'));
      expect(empty.totalBillable).toBe(0);
      expect(empty.overageCostKrw).toBe(0);
      expect(empty.totalCostKrw).toBe(28_000);
      expect(empty.campaigns).toEqual([]);
      expect(empty.endsAt.toISOString()).toBe('2031-06-05T00:00:00.000Z');
    });

    it('아직 오지 않은 주기는 만들지 않는다', async () => {
      const { cycles } = await computeCycleBreakdown({ now: new Date('2031-07-01T00:00:00Z') });
      expect(cycles.some((c) => c.startedAt.getTime() >= new Date('2031-07-05T00:00:00Z').getTime())).toBe(false);
    });
  });

  describe('팀 몫', () => {
    it('몫을 저장하지 않은 기간은 활성 팀 균등으로 임시 계산한다', async () => {
      const first = await cycleAt(CYCLE1);
      // 팀은 전역이라 병렬로 도는 다른 실DB 파일의 팀도 활성 팀으로 든다 — 몇 팀이든 성립하는 것만 본다:
      // 포함 4통을 활성 팀끼리 나눠 합이 4이고, 팀마다 넘긴 양 = 보낸 통수 − 몫이다.
      expect(first.shareStatus).toBe('provisional-equal');
      const active = first.teams.filter((t) => !t.archived);
      expect(active.reduce((sum, t) => sum + t.share, 0)).toBe(4);
      const one = teamRow(first, teamOne)!;
      expect(one.sent).toBe(6);
      expect(one.overShare).toBe(Math.max(0, 6 - one.share));
      expect(one.costKrw).toBeGreaterThan(0);
      expect(first.canConfirm).toBe(false);
    });

    it('저장한 몫으로 계산하고, 몫을 넘긴 팀끼리 초과 비용을 나눈다', async () => {
      await db.insert(billingTeamShares).values([
        { periodId, teamId: teamOne, shareEmails: 1 },
        { periodId, teamId: teamThree, shareEmails: 3 },
      ]);
      try {
        const first = await cycleAt(CYCLE1, new Date('2031-05-01T00:00:00Z'));
        expect(first.shareStatus).toBe('saved');
        // 앞 주기 총 7통(1팀 6 + 3팀 1), 포함 4 → 초과 3통 = 1묶음 1,300원, 1팀만 몫을 넘김(5통).
        expect(first.totalBillable).toBe(7);
        expect(first.overageBundles).toBe(1);
        expect(teamRow(first, teamOne)).toMatchObject({ share: 1, overShare: 5, costKrw: 1_300 });
        expect(teamRow(first, teamThree)).toMatchObject({ share: 3, overShare: 0, costKrw: 0 });
        // 끝난 주기이고 몫이 저장돼 있어 확정할 수 있다(확정 버튼은 04 가 단다).
        expect(first.canConfirm).toBe(true);
        expect(first.settlement).toBeNull();
      } finally {
        await db.delete(billingTeamShares).where(eq(billingTeamShares.periodId, periodId));
      }
    });

    it('진행 중인 주기는 확정할 수 없고 확정 권고 시각은 끝난 뒤 24시간이다', async () => {
      const second = await cycleAt(CYCLE2, new Date('2031-04-20T00:00:00Z'));
      expect(second.isCurrent).toBe(true);
      expect(second.canConfirm).toBe(false);
      expect(second.confirmRecommendedAfter.toISOString()).toBe('2031-05-06T00:00:00.000Z');
    });
  });
});
