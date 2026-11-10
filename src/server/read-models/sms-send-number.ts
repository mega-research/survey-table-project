import { and, asc, eq, inArray } from 'drizzle-orm';
import 'server-only';

import type { DbOrTx } from '@/db';
import { contactPii, contactTargets } from '@/db/schema';
import { smsOptoutNumbers } from '@/db/schema/sms';
import { decryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import {
  type SendNumberCell,
  type SendNumberExclusions,
  type SendNumberResolution,
  resolveSendNumber,
} from '@/lib/sms/send-number';

/**
 * 번호 판정 — DB 쪽 얼굴. 규칙 자체는 `lib/sms/send-number.ts` 이고 여기는 그 재료를 읽는다.
 * 메일의 `server/read-models/send-address` 에 대응한다.
 *
 * 번호 후보는 **휴대폰으로 암호화된 명단 열**(contact_pii.field_type='mobile')이다. 일반 전화
 * (`phone`) 열은 후보가 아니다. 「이 대상의 휴대폰 번호」를 읽는 자리는 field_type 을 직접 거르지
 * 말고 이 모듈을 쓴다 — 단체 발송 · 사전 점검 · 대체 발송 · 단건 창이 같은 판정을 타야 한다.
 *
 * 재료가 붙는 자리는 `loadSendNumberMaterials` 하나다.
 *  - 순서: 지금은 열 키 오름차순(`selectMobilePiiRows` 의 정렬). 컬럼 설정의 문자 발송 순서
 *    (`smsOrder`)가 생기면 재료에 순서를 더하고 후보 · 정렬식을 그 순위로 바꾼다.
 *  - 수신거부 번호: `exclusions.isOptedOut` — 전사 공통 목록(`sms_optout_numbers`)의 blind index 대조
 *    (`loadOptedOutBlindIndexes`). 메일 수신거부(`contact_targets.unsubscribed_at`)는 재료가 아니다.
 *  - 없는 번호: `exclusions.isDead` — 이 설문에서 그 번호로 간 가장 최근 문자의 결과
 */

/** 번호 판정의 재료 — 한 설문 · 한 파티션 기준으로 한 번 읽어 대상 전부에 쓴다. */
export interface SendNumberMaterials {
  exclusions: SendNumberExclusions;
}

/**
 * 번호 판정 재료를 읽는다. 회차 만들기는 스코프 잠금을 쥔 트랜잭션(executor)으로 부른다 —
 * 재료를 읽은 뒤 수신자를 넣기까지 다른 회차가 끼어들지 않는다.
 */
export async function loadSendNumberMaterials(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
): Promise<SendNumberMaterials> {
  const optedOut = await loadOptedOutBlindIndexes(executor, surveyId, isTest);
  return {
    exclusions: {
      isOptedOut: (number) => optedOut.size > 0 && optedOut.has(blindIndex('mobile', number)),
    },
  };
}

/**
 * 이 설문 · 이 파티션의 휴대폰 칸 가운데 문자 수신거부 번호에 든 것의 blind index.
 *
 * 수신거부 번호는 전사 공통이라 목록이 설문과 무관하게 자란다 — 통째로 읽지 않고 이 설문의 명단에
 * 실제로 있는 번호만 추린다. 대조는 해시끼리다(`contact_pii.blind_index` = 숫자만 남긴 휴대폰 번호의
 * blind index = `sms_optout_numbers.phone_blind_index`). 평문을 비교하지 않는다.
 */
async function loadOptedOutBlindIndexes(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
): Promise<Set<string>> {
  const rows = await executor
    .selectDistinct({ blindIndex: smsOptoutNumbers.phoneBlindIndex })
    .from(smsOptoutNumbers)
    .innerJoin(contactPii, eq(contactPii.blindIndex, smsOptoutNumbers.phoneBlindIndex))
    .innerJoin(contactTargets, eq(contactTargets.id, contactPii.contactTargetId))
    .where(
      and(
        eq(contactTargets.surveyId, surveyId),
        eq(contactTargets.isTest, isTest),
        eq(contactPii.fieldType, 'mobile'),
      ),
    );
  return new Set(rows.map((row) => row.blindIndex));
}

export interface MobilePiiRow {
  contactTargetId: string;
  columnKey: string;
  cipher: string;
}

/**
 * 대상들의 번호 후보 행을 (contact_target_id, 문자 발송 순서)로 읽는다. 전 행을 돌려준다 —
 * 첫 칸이 비거나 보낼 수 없으면 다음 칸으로 넘어가므로 「첫 칸」 선택은 판정 쪽이 맡는다.
 */
export async function selectMobilePiiRows(
  executor: DbOrTx,
  contactTargetIds: readonly string[],
): Promise<MobilePiiRow[]> {
  if (contactTargetIds.length === 0) return [];
  return executor
    .select({
      contactTargetId: contactPii.contactTargetId,
      columnKey: contactPii.columnKey,
      cipher: contactPii.cipher,
    })
    .from(contactPii)
    .where(
      and(inArray(contactPii.contactTargetId, [...contactTargetIds]), eq(contactPii.fieldType, 'mobile')),
    )
    .orderBy(asc(contactPii.contactTargetId), asc(contactPii.columnKey));
}

/** 후보 행(문자 발송 순서로 정렬된) → 대상별 칸 목록. 복호화 실패 칸은 value=null 로 남긴다. */
export function decryptSendNumberCells(
  rows: readonly MobilePiiRow[],
): Map<string, SendNumberCell[]> {
  const cells = new Map<string, SendNumberCell[]>();
  for (const row of rows) {
    let value: string | null;
    try {
      value = decryptPii(row.cipher);
    } catch {
      value = null; // cipher 손상 · 키 불일치 — 판정이 건너뛴다
    }
    const list = cells.get(row.contactTargetId);
    if (list) list.push({ columnKey: row.columnKey, value });
    else cells.set(row.contactTargetId, [{ columnKey: row.columnKey, value }]);
  }
  return cells;
}

/** 대상들의 번호 해석 — 요청한 id 전부가 결과에 있다(후보 열이 없으면 missing). */
export async function resolveSendNumbers(
  executor: DbOrTx,
  contactTargetIds: readonly string[],
  materials: SendNumberMaterials,
): Promise<Map<string, SendNumberResolution>> {
  const cells = decryptSendNumberCells(await selectMobilePiiRows(executor, contactTargetIds));
  const result = new Map<string, SendNumberResolution>();
  for (const id of contactTargetIds) {
    result.set(id, resolveSendNumber(cells.get(id) ?? [], materials.exclusions));
  }
  return result;
}
