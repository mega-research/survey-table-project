import 'server-only';

import { ORPCError } from '@orpc/server';
import { and, eq } from 'drizzle-orm';

import { db } from '@/db';
import { teams } from '@/db/schema';
import { smsSettings, smsTeamSenderNumbers } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import { normalizeSenderNumberInput } from '@/lib/sms/sender-number';
import {
  SMS_SENDER_SAVE_REJECT_MESSAGE,
  type SetDefaultSmsSenderInput,
  type SetTeamSmsSenderInput,
  type SmsSenderNumberView,
  type SmsSenderSaveRejectReason,
  type SmsSendersOverview,
} from '@/shared/contracts/sms-io';

import { type SmsGateway, SmsGatewayError, type SmsSenderNumberInfo } from '../domain/sms-gateway';
import { getRealSmsGateway, isSmsProductionDeploy } from './gateway';

/**
 * 발신번호 등록 · 수정 — 대표 발신번호(`sms_settings`)와 팀 발신번호(`sms_team_sender_numbers`)를 쓰는 길은
 * 여기 둘뿐이다(`setDefaultSmsSender` · `setTeamSmsSender`, procedure `sms.senders.*` 슈퍼어드민 전용).
 * PRD `.scratch/sms-team-sender/PRD.md` 5 · CONTEXT.md 「문자 발신번호」.
 *
 * 저장하기 전에 솔라피 발신번호 목록과 대조한다 — DB 는 「솔라피에 등록된 번호」를 막지 못한다. 목록을 받지
 * 못하면 저장하지 않는다(D10 — 확인 못 한 번호를 들이지 않는다). 연결 전(가짜 발송)에는 물을 곳이 없어
 * 대조 없이 받는다 — 로컬 · staging 에서 화면을 눌러 볼 수 있게(PRD 정한 것 5). 단 운영에서 연결 전이면
 * 설정 누락이라 저장하지 않는다(Codex 1회차).
 *
 * 변경 이력은 남기지 않는다(D6) — 실제로 나간 번호는 회차마다 적혀 있다. 같은 팀을 동시에 저장하면 나중 것이
 * 이긴다(행 하나 upsert — 교착 없음).
 */

export interface SmsSenderSettingsDeps {
  /** 테스트가 게이트웨이를 넘기는 자리 — 빠지면 실제 게이트웨이(연결 전이면 null) */
  gateway?: SmsGateway | null;
}

function gatewayOf(deps: SmsSenderSettingsDeps): SmsGateway | null {
  return deps.gateway ?? getRealSmsGateway();
}

function reject(reason: SmsSenderSaveRejectReason): ORPCError<string, { reason: SmsSenderSaveRejectReason }> {
  const code = reason === 'lookup_failed' ? 'SERVICE_UNAVAILABLE' : 'BAD_REQUEST';
  return new ORPCError(code, { message: SMS_SENDER_SAVE_REJECT_MESSAGE[reason], data: { reason } });
}

async function listSenderNumbersOrNull(gateway: SmsGateway): Promise<SmsSenderNumberInfo[] | null> {
  try {
    return await gateway.listSenderNumbers();
  } catch (error) {
    logger.warn(
      {
        gatewayKind: gateway.kind,
        errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected',
      },
      '[sms-sender] 솔라피 발신번호 목록 조회 실패',
    );
    return null;
  }
}

/** 입력을 숫자로 정리하고 솔라피 목록과 대조한다 — 통과하면 저장할 숫자, 아니면 거부를 던진다. */
async function verifySenderNumber(raw: string, deps: SmsSenderSettingsDeps): Promise<string> {
  const number = normalizeSenderNumberInput(raw);
  if (number === null) throw reject('invalid_format');
  const gateway = gatewayOf(deps);
  if (!gateway) {
    // 연결 전 — 연습 환경(로컬 · staging)은 대조 없이 받는다. 운영에서 연결이 안 된 것은 설정 누락(웹훅 비밀 ·
    // 중계 짝)이라 확인하지 못한 번호를 들이지 않는다 — 연결이 돌아온 뒤 그 번호가 모든 회차를 막을 수 있다.
    if (isSmsProductionDeploy()) throw reject('lookup_failed');
    return number;
  }
  const list = await listSenderNumbersOrNull(gateway);
  if (list === null) throw reject('lookup_failed');
  const found = list.find((entry) => entry.number === number);
  if (!found) throw reject('not_registered');
  if (found.status !== 'active') throw reject('not_active');
  return number;
}

export async function setDefaultSmsSender(input: SetDefaultSmsSenderInput, userId: string, deps: SmsSenderSettingsDeps = {}): Promise<void> {
  const number = await verifySenderNumber(input.number, deps);
  const now = new Date();
  await db
    .insert(smsSettings)
    .values({ id: true, defaultSenderNumber: number, updatedBy: userId, updatedAt: now })
    .onConflictDoUpdate({
      target: smsSettings.id,
      set: { defaultSenderNumber: number, updatedBy: userId, updatedAt: now },
    });
}

export async function setTeamSmsSender(input: SetTeamSmsSenderInput, userId: string, deps: SmsSenderSettingsDeps = {}): Promise<void> {
  const [team] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.id, input.teamId), eq(teams.status, 'active')))
    .limit(1);
  if (!team) throw new ORPCError('NOT_FOUND', { message: '팀을 찾을 수 없습니다.' });

  const raw = input.number?.trim() ?? '';
  if (raw === '') {
    await db.delete(smsTeamSenderNumbers).where(eq(smsTeamSenderNumbers.teamId, team.id));
    return;
  }
  const number = await verifySenderNumber(raw, deps);
  const now = new Date();
  await db
    .insert(smsTeamSenderNumbers)
    .values({ teamId: team.id, senderNumber: number, updatedBy: userId, updatedAt: now })
    .onConflictDoUpdate({
      target: smsTeamSenderNumbers.teamId,
      set: { senderNumber: number, updatedBy: userId, updatedAt: now },
    });
}

/**
 * 번호 현황 — 대표 발신번호 · 번호를 등록한 팀(해산 제외) · 솔라피 상태와 만료일. 팀 관리 화면 · 팀 설정 창이
 * 읽는다. 연결 전이면 상태는 unknown(조회하지 않음), 조회 실패면 unknown + `lookupFailed`.
 */
export async function getSmsSendersOverview(deps: SmsSenderSettingsDeps = {}): Promise<SmsSendersOverview> {
  const [settings, teamRows] = await Promise.all([
    db.select({ number: smsSettings.defaultSenderNumber }).from(smsSettings).limit(1),
    db
      .select({ teamId: smsTeamSenderNumbers.teamId, number: smsTeamSenderNumbers.senderNumber })
      .from(smsTeamSenderNumbers)
      .innerJoin(teams, eq(teams.id, smsTeamSenderNumbers.teamId))
      .where(eq(teams.status, 'active')),
  ]);

  const gateway = gatewayOf(deps);
  const list = gateway ? await listSenderNumbersOrNull(gateway) : null;
  const lookupFailed = gateway !== null && list === null;
  const byNumber = new Map((list ?? []).map((entry) => [entry.number, entry]));

  const viewOf = (number: string): SmsSenderNumberView => {
    if (list === null) return { number, status: 'unknown', expiresAt: null };
    const entry = byNumber.get(number);
    return {
      number,
      status: entry?.status === 'active' ? 'active' : 'inactive',
      expiresAt: entry?.expiresAt ? entry.expiresAt.toISOString() : null,
    };
  };

  const defaultNumber = settings[0]?.number ?? null;
  return {
    defaultSender: defaultNumber === null ? null : viewOf(defaultNumber),
    teams: teamRows.map((row) => ({ teamId: row.teamId, ...viewOf(row.number) })),
    lookupFailed,
  };
}
