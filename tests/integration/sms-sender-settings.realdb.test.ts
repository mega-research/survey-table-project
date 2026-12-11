/**
 * 발신번호 등록 · 수정 — 대표 발신번호 · 팀 발신번호를 저장할 때 솔라피 목록과 대조한다 (real local DB).
 *
 * 티켓 02 · PRD `.scratch/sms-team-sender/PRD.md` 5. 대표 발신번호는 전사 공통 한 줄이고 다른 문자 스위트가
 * **병렬로** 그 값(`IN_MEMORY_DEFAULT_SENDER`)에 기댄다 — 그래서 저장 사례는 늘 같은 값을 저장한다(하이픈 입력 →
 * 숫자 저장을 본다). 다른 값을 잠깐이라도 넣으면 그 사이 다른 스위트의 회차가 「쓸 번호 없음」으로 막힌다.
 * 저장한 뒤에는 원래 행을 그대로 되돌린다 — 공유 개발 DB 에서 돌아도 관리자가 등록한 번호를 남기지 않게.
 *
 * 실행 조건: RUN_REALDB=1 + 로컬 DATABASE_URL. 일반 pnpm test 에서는 스킵.
 */

import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { db } from '@/db';
import { teams } from '@/db/schema';
import { smsSettings, smsTeamSenderNumbers } from '@/db/schema/sms';
import { SmsGatewayError } from '@/server/sms/domain/sms-gateway';
import {
  getSmsSendersOverview,
  setDefaultSmsSender,
  setTeamSmsSender,
} from '@/server/sms/services/sender-settings';

import { IN_MEMORY_DEFAULT_SENDER, createInMemorySmsGateway } from '../helpers/in-memory-sms-gateway';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

const ADMIN_ID = '00000000-0000-4000-8000-0000000000ab';
const NEW_DEFAULT = '0200001287';
const TEAM_NUMBER = '0200001288';
const EXPIRES = new Date('2027-03-02T00:00:00.000Z');

function gatewayWith(entries: { number: string; status: 'active' | 'inactive' }[]) {
  const gateway = createInMemorySmsGateway();
  gateway.setSenderNumbers(entries.map((e) => ({ ...e, expiresAt: EXPIRES })));
  return gateway;
}

run('발신번호 등록 · 수정 (real local DB)', () => {
  const createdTeamIds: string[] = [];

  afterAll(async () => {
    for (const id of createdTeamIds) await db.delete(teams).where(eq(teams.id, id));
  });

  afterEach(() => vi.unstubAllEnvs());

  async function newTeam(status: 'active' | 'archived' = 'active'): Promise<string> {
    const [team] = await db
      .insert(teams)
      .values({ name: `발신번호-저장-팀-${randomUUID().slice(0, 8)}`, status })
      .returning({ id: teams.id });
    if (!team) throw new Error('team 삽입 실패');
    createdTeamIds.push(team.id);
    return team.id;
  }

  async function defaultNumber(): Promise<string | undefined> {
    const [row] = await db.select().from(smsSettings).where(eq(smsSettings.id, true));
    return row?.defaultSenderNumber;
  }

  it('솔라피에 ACTIVE 로 등록된 번호면 대표 발신번호를 숫자만으로 저장하고, 현황에 상태 · 만료일이 보인다', async () => {
    // 공유 개발 DB 에서 돌아도 흔적을 남기지 않는다 — 원래 행(번호 · 수정자 · 시각)을 그대로 되돌리거나, 없었으면 지운다.
    const [original] = await db.select().from(smsSettings).where(eq(smsSettings.id, true));
    onTestFinished(async () => {
      if (original) {
        await db
          .update(smsSettings)
          .set({
            defaultSenderNumber: original.defaultSenderNumber,
            updatedBy: original.updatedBy,
            updatedAt: original.updatedAt,
          })
          .where(eq(smsSettings.id, true));
      } else {
        await db.delete(smsSettings).where(eq(smsSettings.id, true));
      }
    });
    const gateway = gatewayWith([{ number: IN_MEMORY_DEFAULT_SENDER, status: 'active' }]);
    await setDefaultSmsSender({ number: '02-0000-0000' }, ADMIN_ID, { gateway });
    const [row] = await db.select().from(smsSettings).where(eq(smsSettings.id, true));
    expect(row).toMatchObject({ defaultSenderNumber: IN_MEMORY_DEFAULT_SENDER, updatedBy: ADMIN_ID });

    const overview = await getSmsSendersOverview({ gateway });
    expect(overview.defaultSender).toEqual({
      number: IN_MEMORY_DEFAULT_SENDER,
      status: 'active',
      expiresAt: EXPIRES.toISOString(),
    });
    expect(overview.lookupFailed).toBe(false);
  });

  it('저장을 거부하는 넷 — 모양 · 미등록 · 쓸 수 없음 · 조회 실패. 지금 번호는 그대로', async () => {
    const before = await defaultNumber();
    const cases: [string, ReturnType<typeof gatewayWith>, string, string][] = [
      ['내선 1287', gatewayWith([]), 'BAD_REQUEST', 'invalid_format'],
      ['0200009999', gatewayWith([{ number: NEW_DEFAULT, status: 'active' }]), 'BAD_REQUEST', 'not_registered'],
      ['0200001289', gatewayWith([{ number: '0200001289', status: 'inactive' }]), 'BAD_REQUEST', 'not_active'],
    ];
    for (const [number, gateway, code, reason] of cases) {
      await expect(setDefaultSmsSender({ number }, ADMIN_ID, { gateway })).rejects.toMatchObject({
        code,
        data: { reason },
      });
    }
    const failing = gatewayWith([{ number: '0200001290', status: 'active' }]);
    failing.failNext('listSenderNumbers', new SmsGatewayError('unavailable', '솔라피에 연결하지 못했습니다'));
    await expect(setDefaultSmsSender({ number: '0200001290' }, ADMIN_ID, { gateway: failing })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      data: { reason: 'lookup_failed' },
    });
    expect(await defaultNumber()).toBe(before);
  });

  it('운영에서 솔라피에 연결되지 않았으면(설정 누락) 확인하지 못한 번호를 저장하지 않는다 — 지금 번호는 그대로', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const before = await defaultNumber();
    await expect(setDefaultSmsSender({ number: '0200009997' }, ADMIN_ID, { gateway: null })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      data: { reason: 'lookup_failed' },
    });
    const teamId = await newTeam();
    await expect(
      setTeamSmsSender({ teamId, number: '0200009997' }, ADMIN_ID, { gateway: null }),
    ).rejects.toMatchObject({ data: { reason: 'lookup_failed' } });
    expect(await defaultNumber()).toBe(before);
  });

  it('연결 전 연습 환경(운영 아님)에서는 대조 없이 받는다 — 로컬 · staging 에서 화면을 눌러 볼 수 있게', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    const teamId = await newTeam();
    await setTeamSmsSender({ teamId, number: '0200009996' }, ADMIN_ID, { gateway: null });
    const [row] = await db.select().from(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, teamId));
    expect(row?.senderNumber).toBe('0200009996');
  });

  it('대표 발신번호는 비울 수 없다', async () => {
    await expect(
      setDefaultSmsSender({ number: '   ' }, ADMIN_ID, { gateway: gatewayWith([]) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { reason: 'invalid_format' } });
  });

  it('팀 번호 — 등록하면 현황의 팀 목록에, 빈 칸으로 저장하면 행이 지워져 대표로 돌아간다', async () => {
    const teamId = await newTeam();
    const gateway = gatewayWith([{ number: TEAM_NUMBER, status: 'active' }]);

    await setTeamSmsSender({ teamId, number: '02-0000-1288' }, ADMIN_ID, { gateway });
    const [row] = await db.select().from(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, teamId));
    expect(row).toMatchObject({ senderNumber: TEAM_NUMBER, updatedBy: ADMIN_ID });
    expect((await getSmsSendersOverview({ gateway })).teams).toContainEqual({
      teamId,
      number: TEAM_NUMBER,
      status: 'active',
      expiresAt: EXPIRES.toISOString(),
    });

    // 같은 팀을 다시 저장하면 한 행이 바뀐다(upsert)
    const other = gatewayWith([{ number: NEW_DEFAULT, status: 'active' }]);
    await setTeamSmsSender({ teamId, number: NEW_DEFAULT }, ADMIN_ID, { gateway: other });
    expect(
      await db.select().from(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, teamId)),
    ).toHaveLength(1);

    await setTeamSmsSender({ teamId, number: null }, ADMIN_ID, { gateway });
    expect(
      await db.select().from(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, teamId)),
    ).toEqual([]);
  });

  it('팀 번호도 솔라피 대조를 거친다 — 미등록이면 저장하지 않는다', async () => {
    const teamId = await newTeam();
    await expect(
      setTeamSmsSender({ teamId, number: '0200009998' }, ADMIN_ID, { gateway: gatewayWith([]) }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', data: { reason: 'not_registered' } });
    expect(
      await db.select().from(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, teamId)),
    ).toEqual([]);
  });

  it('없는 팀 · 해산한 팀에는 번호를 줄 수 없다', async () => {
    const gateway = gatewayWith([{ number: TEAM_NUMBER, status: 'active' }]);
    for (const teamId of [randomUUID(), await newTeam('archived')]) {
      await expect(setTeamSmsSender({ teamId, number: TEAM_NUMBER }, ADMIN_ID, { gateway })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
  });

  it('솔라피 목록을 받지 못하면 현황은 번호만 — 상태는 unknown, lookupFailed', async () => {
    const gateway = createInMemorySmsGateway();
    gateway.failNext('listSenderNumbers', new SmsGatewayError('unavailable', '솔라피에 연결하지 못했습니다'));
    const overview = await getSmsSendersOverview({ gateway });
    expect(overview.lookupFailed).toBe(true);
    expect(overview.defaultSender).toMatchObject({ status: 'unknown', expiresAt: null });
  });
});
