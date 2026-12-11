/**
 * 문자 회차의 발신번호 — 설문의 지금 팀의 번호 → 대표 발신번호 → 막힘 (real local DB).
 *
 * 0187(`sms_settings` · `sms_team_sender_numbers`)이 빈 DB 에서 재생된 뒤 회차를 만드는 길(단체 · 단건)이
 * 회차에 어떤 번호를 적는지 고정한다 — PRD `.scratch/sms-team-sender/PRD.md` 표 3 · 티켓 01.
 *
 * 대표 발신번호는 전사 공통 한 줄이라 이 스위트가 지우거나 바꾸지 않는다 — 실DB 전역 준비가 넣어 둔
 * `IN_MEMORY_DEFAULT_SENDER` 를 그대로 쓰고, 「대표 번호를 쓸 수 없음」은 게이트웨이의 등록 목록에서 빼서 만든다.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import { contactPii, contactTargets, surveys as surveysTable, teams } from '@/db/schema';
import { smsCampaigns, smsTeamSenderNumbers, smsTemplates } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { inngest } from '@/lib/inngest/client';
import { maskHint } from '@/lib/crypto/mask-hint';
import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import {
  SmsCampaignInputError,
  createSmsCampaign,
  preflightSmsCampaign,
} from '@/server/sms/services/campaigns';
import { setTeamSmsSender } from '@/server/sms/services/sender-settings';
import { getSingleSmsOptions, sendSingleSms } from '@/server/sms/services/single-send';

import { IN_MEMORY_DEFAULT_SENDER, createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const LINK_BASE = 'https://survey.example.kr';
const NOON = new Date('2026-11-10T12:00:00+09:00');
const TEAM_NUMBER = '0200001187';
const NO_SENDER_MESSAGE =
  '발신번호가 정해지지 않았습니다 — 슈퍼어드민에게 팀 발신번호나 대표 발신번호를 등록해 달라고 하세요.';

run('문자 회차의 발신번호 (real local DB)', () => {
  const createdSurveyIds: string[] = [];
  const createdTeamIds: string[] = [];

  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', LINK_BASE);
    vi.stubEnv('VERCEL_ENV', '');
    vi.spyOn(inngest, 'send').mockResolvedValue({ ids: [] } as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const id of createdSurveyIds) await db.delete(surveysTable).where(eq(surveysTable.id, id));
    // 팀 발신번호 행은 팀 CASCADE 로 함께 지워진다.
    for (const id of createdTeamIds) await db.delete(teams).where(eq(teams.id, id));
  });

  async function newTeam(senderNumber: string | null): Promise<string> {
    const [team] = await db
      .insert(teams)
      .values({ name: `발신번호-테스트-팀-${randomUUID().slice(0, 8)}` })
      .returning({ id: teams.id });
    if (!team) throw new Error('team 삽입 실패');
    createdTeamIds.push(team.id);
    if (senderNumber) await db.insert(smsTeamSenderNumbers).values({ teamId: team.id, senderNumber });
    return team.id;
  }

  /** 설문 하나 + 템플릿 + 휴대폰 한 칸짜리 조사 대상 한 명 */
  async function newSurvey(teamId: string | null) {
    const [survey] = await db
      .insert(surveysTable)
      .values({
        title: '문자-발신번호-테스트-설문',
        teamId,
        assignmentStatus: teamId ? 'assigned' : 'assignment_pending',
      })
      .returning({ id: surveysTable.id });
    if (!survey) throw new Error('survey 삽입 실패');
    createdSurveyIds.push(survey.id);
    const [template] = await db
      .insert(smsTemplates)
      .values({ surveyId: survey.id, name: '안내', title: '설문 안내', body: '안녕하세요', buttonLabel: '설문하기' })
      .returning({ id: smsTemplates.id });
    const [target] = await db
      .insert(contactTargets)
      .values({ surveyId: survey.id, resid: 1, isTest: false, inviteCode: `s${randomUUID().slice(0, 9)}`, attrs: {} })
      .returning({ id: contactTargets.id });
    if (!template || !target) throw new Error('template · target 삽입 실패');
    const phone = '010-0011-8701';
    await db.insert(contactPii).values({
      contactTargetId: target.id,
      fieldType: 'mobile',
      columnKey: '휴대폰',
      cipher: encryptPii(phone),
      blindIndex: blindIndex('mobile', phone),
      maskHint: maskHint('mobile', phone),
    });
    return { surveyId: survey.id, templateId: template.id, targetId: target.id };
  }

  async function senderOf(campaignId: string): Promise<string> {
    const [row] = await db
      .select({ sender: smsCampaigns.senderNumberSnapshot })
      .from(smsCampaigns)
      .where(eq(smsCampaigns.id, campaignId));
    if (!row) throw new Error('회차 없음');
    return row.sender;
  }

  async function bulk(setup: Awaited<ReturnType<typeof newSurvey>>, gateway = createInMemorySmsGateway()) {
    return createSmsCampaign(
      {
        surveyId: setup.surveyId,
        smsTemplateId: setup.templateId,
        contactTargetIds: [setup.targetId],
        requestId: randomUUID(),
      },
      USER_ID,
      { gateway, now: NOON },
    );
  }

  it('팀 번호가 솔라피에서 ACTIVE 면 회차에 팀 번호를 적는다', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([
      { number: TEAM_NUMBER, status: 'active', expiresAt: null },
      { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
    ]);
    const created = await bulk(setup, gateway);
    expect(created.simulated).toBe(false);
    expect(await senderOf(created.campaignId)).toBe(TEAM_NUMBER);
  });

  it('팀 번호가 없거나 설문이 팀에 배정되지 않았으면 대표 발신번호를 적는다', async () => {
    const noNumber = await bulk(await newSurvey(await newTeam(null)));
    expect(await senderOf(noNumber.campaignId)).toBe(IN_MEMORY_DEFAULT_SENDER);
    const noTeam = await bulk(await newSurvey(null));
    expect(await senderOf(noTeam.campaignId)).toBe(IN_MEMORY_DEFAULT_SENDER);
  });

  it('팀 번호를 솔라피에서 쓸 수 없으면(만료 등) 대표 발신번호를 적는다', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([
      { number: TEAM_NUMBER, status: 'inactive', expiresAt: new Date('2026-11-01T00:00:00Z') },
      { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
    ]);
    const created = await bulk(setup, gateway);
    expect(await senderOf(created.campaignId)).toBe(IN_MEMORY_DEFAULT_SENDER);
  });

  it('솔라피 발신번호 목록을 받지 못하면 저장된 팀 번호를 확인 없이 적는다', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([]);
    gateway.failNext('listSenderNumbers', new SmsGatewayError('unavailable', '솔라피에 연결하지 못했습니다'));
    const created = await bulk(setup, gateway);
    expect(await senderOf(created.campaignId)).toBe(TEAM_NUMBER);
  });

  it('쓸 수 있는 번호가 없으면 회차를 만들지 않는다 — 아무 행도 쓰지 않는다', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([]);
    const attempt = bulk(setup, gateway);
    await expect(attempt).rejects.toBeInstanceOf(SmsCampaignInputError);
    await expect(attempt).rejects.toThrow(NO_SENDER_MESSAGE);
    expect(await db.select().from(smsCampaigns).where(eq(smsCampaigns.surveyId, setup.surveyId))).toEqual([]);
  });

  it('가짜 발송 회차는 지금처럼 번호를 적지 않는다', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const created = await createSmsCampaign(
      { surveyId: setup.surveyId, smsTemplateId: setup.templateId, contactTargetIds: [setup.targetId], requestId: randomUUID() },
      USER_ID,
    );
    expect(created.simulated).toBe(true);
    expect(await senderOf(created.campaignId)).toBe('');
  });

  it('팀 설정에서 번호를 등록하면 그 팀 설문의 다음 회차가 그 번호로, 지우면 대표 발신번호로', async () => {
    const teamId = await newTeam(null);
    const setup = await newSurvey(teamId);
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([
      { number: TEAM_NUMBER, status: 'active', expiresAt: null },
      { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
    ]);

    await setTeamSmsSender({ teamId, number: '02-0000-1187' }, USER_ID, { gateway });
    expect(await senderOf((await bulk(setup, gateway)).campaignId)).toBe(TEAM_NUMBER);

    await setTeamSmsSender({ teamId, number: null }, USER_ID, { gateway });
    expect(await senderOf((await bulk(setup, gateway)).campaignId)).toBe(IN_MEMORY_DEFAULT_SENDER);
  });

  it('사전 점검 · 단건 창이 회차와 같은 판정의 발신번호를 싣는다 — 팀 번호를 못 쓰면 그 사실, 쓸 번호가 없으면 막힘', async () => {
    const teamId = await newTeam(TEAM_NUMBER);
    const setup = await newSurvey(teamId);
    const [team] = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, teamId));
    const gateway = createInMemorySmsGateway();
    const preflight = () =>
      preflightSmsCampaign(
        { surveyId: setup.surveyId, smsTemplateId: setup.templateId, contactTargetIds: [setup.targetId] },
        { gateway, now: NOON },
      );
    const options = () =>
      getSingleSmsOptions({ surveyId: setup.surveyId, contactTargetId: setup.targetId }, { gateway, now: NOON });

    gateway.setSenderNumbers([{ number: TEAM_NUMBER, status: 'active', expiresAt: null }]);
    expect((await preflight()).sender).toEqual({ kind: 'ok', number: TEAM_NUMBER, teamNumberUnusable: null });
    expect((await options()).sender).toEqual({ kind: 'ok', number: TEAM_NUMBER, teamNumberUnusable: null });

    gateway.setSenderNumbers([
      { number: TEAM_NUMBER, status: 'inactive', expiresAt: null },
      { number: IN_MEMORY_DEFAULT_SENDER, status: 'active', expiresAt: null },
    ]);
    expect((await preflight()).sender).toEqual({
      kind: 'ok',
      number: IN_MEMORY_DEFAULT_SENDER,
      teamNumberUnusable: { teamName: team!.name, teamNumber: TEAM_NUMBER },
    });

    gateway.setSenderNumbers([]);
    expect((await preflight()).sender).toEqual({ kind: 'blocked', reason: 'no_sender' });
    expect((await options()).sender).toEqual({ kind: 'blocked', reason: 'no_sender' });
  });

  it('단건 문자도 같은 판정 — 팀 번호, 쓸 번호가 없으면 거부', async () => {
    const setup = await newSurvey(await newTeam(TEAM_NUMBER));
    const gateway = createInMemorySmsGateway();
    gateway.setSenderNumbers([{ number: TEAM_NUMBER, status: 'active', expiresAt: null }]);
    const input = {
      surveyId: setup.surveyId,
      contactTargetId: setup.targetId,
      smsTemplateId: setup.templateId,
      columnKey: '휴대폰',
      requestId: randomUUID(),
    };
    const sent = await sendSingleSms(input, USER_ID, { gateway, now: NOON });
    expect(await senderOf(sent.campaignId)).toBe(TEAM_NUMBER);

    gateway.setSenderNumbers([]);
    await expect(
      sendSingleSms({ ...input, requestId: randomUUID() }, USER_ID, { gateway, now: NOON }),
    ).rejects.toThrow(NO_SENDER_MESSAGE);
  });
});
