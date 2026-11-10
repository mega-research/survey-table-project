import 'server-only';

import { db } from '@/db';
import { retryOnTxConflict } from '@/lib/pg-error';
import { normalizeOptoutNumber } from '@/lib/sms/optout-number';

import type { SmsGateway, SmsGatewayKind } from '../domain/sms-gateway';
import { getRealSmsGateway } from './gateway';
import { fakeSmsGateway } from './gateway-fake';
import { type SmsOptoutEntry, addSmsOptoutNumbers } from './optout-numbers';

/**
 * 솔라피 080 수신거부 목록을 우리 목록으로 가져온다 — 하루 한 번 잡(`smsOptoutSync`)이 부른다.
 *
 * 목록 전체를 쪽마다 읽어 넣는다. 이미 있는 번호는 유일 제약이 건너뛰므로 몇 번을 돌려도 같다.
 * 가져오기만 한다 — 솔라피 목록에서 빠진 번호를 우리 목록에서 지우지 않는다(엑셀로 들여온 번호 ·
 * 발송 결과로 들어온 번호가 같은 표에 있고, 해제는 관리자가 목록에서 지울 때만이다).
 *
 * 문자 발송 서비스가 연결되기 전에는 가짜 발송기가 빈 목록을 준다 — 아무것도 하지 않는다.
 * 로그에 남길 것은 건수뿐이다.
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
  /** 어느 구현에서 가져왔는가 — 연결 전에는 가짜(`fake`)라 늘 빈 목록이다 */
  gatewayKind: SmsGatewayKind;
}

export async function syncSmsOptoutNumbers(
  deps: { gateway?: SmsGateway } = {},
): Promise<SmsOptoutSyncResult> {
  const gateway = deps.gateway ?? getRealSmsGateway() ?? fakeSmsGateway;

  let fetched = 0;
  let added = 0;
  let skipped = 0;
  let startKey: string | undefined;
  const seenKeys = new Set<string>();

  for (let pageNo = 0; pageNo < MAX_PAGES; pageNo++) {
    const page = await gateway.listOptoutNumbers(startKey ? { startKey } : undefined);
    fetched += page.entries.length;

    const entries: SmsOptoutEntry[] = [];
    for (const entry of page.entries) {
      const number = normalizeOptoutNumber(entry.number);
      if (number === null) {
        skipped++;
        continue;
      }
      entries.push({ number, registeredAt: entry.registeredAt });
    }
    if (entries.length > 0) {
      const result = await retryOnTxConflict(() =>
        db.transaction((tx) => addSmsOptoutNumbers(tx, entries, { source: 'solapi_080' })),
      );
      added += result.added;
    }

    if (!page.nextKey || seenKeys.has(page.nextKey)) break;
    seenKeys.add(page.nextKey);
    startKey = page.nextKey;
  }

  return { fetched, added, skipped, gatewayKind: gateway.kind };
}
