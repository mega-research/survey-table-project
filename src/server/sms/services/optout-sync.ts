import 'server-only';

import { db } from '@/db';
import { smsSettings, smsTeamSenderNumbers } from '@/db/schema/sms';
import { logger } from '@/lib/logger';
import { retryOnTxConflict } from '@/lib/pg-error';
import { normalizeOptoutNumber } from '@/lib/sms/optout-number';

import { type SmsGateway, SmsGatewayError, type SmsGatewayKind } from '../domain/sms-gateway';
import { getRealSmsGateway } from './gateway';
import { fakeSmsGateway } from './gateway-fake';
import { type SmsOptoutEntry, addSmsOptoutNumbers } from './optout-numbers';

/**
 * 솔라피 080 수신거부 목록을 우리 목록으로 가져온다 — 하루 한 번 잡(`smsOptoutSync`)이 부른다.
 *
 * 발신번호마다(솔라피는 080 거부를 번호마다 따로 적는다) 목록 전체를 쪽마다 읽어 넣는다. 이미 있는 번호는
 * 유일 제약이 건너뛰므로 몇 번을 돌려도 같다.
 * 가져오기만 한다 — 솔라피 목록에서 빠진 번호를 우리 목록에서 지우지 않는다(엑셀로 들여온 번호 ·
 * 발송 결과로 들어온 번호가 같은 표에 있고, 해제는 관리자가 목록에서 지울 때만이다).
 *
 * 문자 발송 서비스가 연결되기 전에는 가짜 발송기가 빈 목록을 준다 — 아무것도 하지 않는다.
 * 로그에 남길 것은 건수와 발신번호 끝 네 자리뿐이다(받은 휴대폰 번호는 싣지 않는다).
 */

/** 쪽을 끝없이 도는 것을 막는 상한 — 같은 열쇠가 되풀이되거나 응답이 이상할 때 멈춘다. */
const MAX_PAGES = 2_000;

export interface SmsOptoutSyncResult {
  /** 솔라피가 준 항목 수 */
  fetched: number;
  /** 새로 들어간 번호 */
  added: number;
  /** 휴대폰 번호 모양이 아니라 넣지 않은 항목 */
  skipped: number;
  /** 080 목록을 물은 발신번호 수 */
  senderCount: number;
  /** 080 목록을 읽지 못한 발신번호 수 — 다음 날 다시 돈다 */
  failedSenderCount: number;
  /**
   * 솔라피에 쓸 수 있는(ACTIVE) 발신번호가 하나도 없었다 — 그날은 080 목록이 비어 와도 「거부 없음」인지 알 수
   * 없다(솔라피는 활성 번호가 없는 계정에 빈 목록을 준다). 0건과 구별하려고 남긴다. 연결 전(가짜)은 false.
   */
  noActiveSender: boolean;
  /** 어느 구현에서 가져왔는가 — 연결 전에는 가짜(`fake`)라 늘 빈 목록이다 */
  gatewayKind: SmsGatewayKind;
}

/**
 * 080 목록을 물을 발신번호 — 솔라피에 등록된 번호 전부(삭제한 번호 말고는 만료 · 심사 중도 — 예전 번호로 받은
 * 문자를 보고 뒤늦게 080 에 거는 사람이 있다) ∪ DB 의 대표 · 팀 발신번호. 솔라피 목록을 읽지 못하면 DB 번호만.
 * 숫자 순으로 돈다(로그 · 시험이 같은 순서를 본다).
 */
async function loadOptoutSenderNumbers(
  gateway: SmsGateway,
): Promise<{ numbers: string[]; noActiveSender: boolean }> {
  const numbers = new Set<string>();
  let noActiveSender = false;
  try {
    const list = await gateway.listSenderNumbers();
    for (const entry of list) numbers.add(entry.number);
    // 연결 전의 가짜 발송기는 늘 빈 목록이라 판단하지 않는다.
    noActiveSender = gateway !== fakeSmsGateway && !list.some((entry) => entry.status === 'active');
  } catch (error) {
    logger.warn(
      { gatewayKind: gateway.kind, errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected' },
      '[sms-optout-sync] 솔라피 발신번호 목록 조회 실패 — DB 의 대표 · 팀 번호로만 가져온다',
    );
  }
  const [settings, teamRows] = await Promise.all([
    db.select({ number: smsSettings.defaultSenderNumber }).from(smsSettings),
    db.select({ number: smsTeamSenderNumbers.senderNumber }).from(smsTeamSenderNumbers),
  ]);
  for (const row of [...settings, ...teamRows]) numbers.add(row.number);
  return { numbers: [...numbers].sort(), noActiveSender };
}

export async function syncSmsOptoutNumbers(
  deps: { gateway?: SmsGateway } = {},
): Promise<SmsOptoutSyncResult> {
  const gateway = deps.gateway ?? getRealSmsGateway() ?? fakeSmsGateway;
  const { numbers: senders, noActiveSender } = await loadOptoutSenderNumbers(gateway);
  if (noActiveSender) {
    logger.warn(
      { gatewayKind: gateway.kind, senderCount: senders.length },
      '[sms-optout-sync] 솔라피에 쓸 수 있는 발신번호가 없다 — 오늘 080 가져오기는 빈 목록이어도 확인할 수 없다',
    );
  }

  // 쪽마다 커밋하므로 누계도 쪽마다 더한다 — 뒤 쪽에서 실패해도 앞 쪽에서 넣은 건수가 남는다.
  const totals = { fetched: 0, added: 0, skipped: 0 };
  let failedSenderCount = 0;

  for (const senderNumber of senders) {
    try {
      await syncOneSender(gateway, senderNumber, totals);
    } catch (error) {
      // 솔라피 조회 오류만 번호 하나의 실패로 보고 다음 번호로 간다. 우리 쪽 실패(DB 쓰기 등)는 삼키지 않고
      // 잡으로 올린다 — 잡이 다시 돈다(넣기만 하므로 다시 돌아도 같다).
      if (!(error instanceof SmsGatewayError)) throw error;
      failedSenderCount++;
      logger.warn(
        {
          gatewayKind: gateway.kind,
          senderTail: senderNumber.slice(-4),
          errorKind: error instanceof SmsGatewayError ? error.kind : 'unexpected',
        },
        '[sms-optout-sync] 발신번호 하나의 080 목록을 읽지 못했다 — 다음 번호로',
      );
    }
  }

  return { ...totals, senderCount: senders.length, failedSenderCount, noActiveSender, gatewayKind: gateway.kind };
}

/** 발신번호 하나의 080 목록을 쪽마다 끝까지 읽어 넣는다 — 누계(`totals`)는 쪽마다 더한다. */
async function syncOneSender(
  gateway: SmsGateway,
  senderNumber: string,
  totals: { fetched: number; added: number; skipped: number },
): Promise<void> {
  let startKey: string | undefined;
  const seenKeys = new Set<string>();

  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
    const page = await gateway.listOptoutNumbers({ senderNumber, ...(startKey ? { startKey } : {}) });
    totals.fetched += page.entries.length;

    const entries: SmsOptoutEntry[] = [];
    for (const entry of page.entries) {
      const number = normalizeOptoutNumber(entry.number);
      if (number === null) {
        totals.skipped++;
        continue;
      }
      entries.push({ number, registeredAt: entry.registeredAt });
    }
    if (entries.length > 0) {
      const result = await retryOnTxConflict(() =>
        db.transaction((tx) => addSmsOptoutNumbers(tx, entries, { source: 'solapi_080' })),
      );
      totals.added += result.added;
    }

    if (!page.nextKey || seenKeys.has(page.nextKey)) break;
    seenKeys.add(page.nextKey);
    startKey = page.nextKey;
  }
}
