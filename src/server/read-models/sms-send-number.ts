import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import 'server-only';

import type { DbOrTx } from '@/db';
import { contactPii, contactTargets, surveys } from '@/db/schema';
import { smsOptoutNumbers } from '@/db/schema/sms';
import { type SmsMobileOrder, resolveSmsMobileOrder } from '@/lib/contacts/sms-mobile-order';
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
 *  - 순서: `order` — 컬럼 설정의 문자 발송 순서(`smsOrder`). 순위를 준 열만 후보이고 순위
 *    오름차순이다. 어느 열에도 순위가 없으면(null) 휴대폰 열 전부가 후보이고 열 키 오름차순이다.
 *    파티션마다 스킴이 따로라 순서도 따로다.
 *  - 수신거부 번호: `exclusions.isOptedOut` — 전사 공통 목록(`sms_optout_numbers`)의 blind index 대조
 *    (`loadOptedOutBlindIndexes`). 메일 수신거부(조사 대상 단위)는 재료가 아니다 — 두 수신거부는 섞지 않는다.
 *  - 없는 번호: `exclusions.isDead` — 이 설문에서 그 번호로 간 가장 최근 문자의 결과
 *    (`loadDeadNumberBlindIndexes`). 설문 단위다 — 파티션 · 조사 대상과 무관하게 같은 번호면 같이 빠진다.
 */

/** 번호 판정의 재료 — 한 설문 · 한 파티션 기준으로 한 번 읽어 대상 전부에 쓴다. */
export interface SendNumberMaterials {
  /** 문자 발송 순서. null = 지정 없음(휴대폰 열 전부, 열 키 오름차순) */
  order: SmsMobileOrder;
  exclusions: SendNumberExclusions;
}

/** 한 파티션의 문자 발송 순서 — 컬럼 설정에서 읽는다. */
export async function loadSmsMobileOrder(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
): Promise<SmsMobileOrder> {
  const [row] = await executor
    .select({ real: surveys.contactColumns, test: surveys.testContactColumns })
    .from(surveys)
    .where(eq(surveys.id, surveyId))
    .limit(1);
  return resolveSmsMobileOrder(isTest ? row?.test : row?.real);
}

/**
 * 번호 판정 재료를 읽는다. 회차 만들기는 스코프 잠금을 쥔 트랜잭션(executor)으로 부른다 —
 * 재료를 읽은 뒤 수신자를 넣기까지 컬럼 설정 저장(설문 행 UPDATE 잠금)도 다른 회차도 끼어들지 않는다.
 */
export async function loadSendNumberMaterials(
  executor: DbOrTx,
  surveyId: string,
  isTest: boolean,
): Promise<SendNumberMaterials> {
  const order = await loadSmsMobileOrder(executor, surveyId, isTest);
  const optedOut = await loadOptedOutBlindIndexes(executor, surveyId, isTest);
  const dead = await loadDeadNumberBlindIndexes(executor, surveyId);
  return {
    order,
    exclusions: {
      isOptedOut: (number) => optedOut.size > 0 && optedOut.has(blindIndex('mobile', number)),
      isDead: (number) => dead.size > 0 && dead.has(blindIndex('mobile', number)),
    },
  };
}

/**
 * 이 설문에서 「없는 번호」인 번호의 blind index — **그 번호로 간 가장 최근 문자의 결과**가 없는 번호인 것.
 *
 * 설문 단위다(파티션 · 조사 대상을 가리지 않는다 — 테스트 회차에서 없는 번호가 된 번호는 실제 회차에서도
 * 빠진다). 번호의 영구 속성이 아니라서, 담당자가 그 번호를 직접 골라 보낸 문자가 「받음」이 되면 그 뒤로는
 * 다시 대상이다.
 *
 * 「가장 최근」을 가릴 때 번호에 대해 아무것도 말해 주지 않는 줄은 세지 않는다 — 아직 결과가 없는 줄
 * (대기 · 발송 중), 보내지 않은 줄(건너뜀), 「우리 쪽 문제」 · 「결과 미확인」으로 끝난 줄. 그런 줄이 뒤에
 * 붙었다고 없는 번호가 되살아나지 않는다. 받음 · 없는 번호 · 시간초과 · 수신거부만 그 번호의 결과다.
 *
 * 보관기한이 지나 번호가 파기된 수신자는 blind index 가 NULL 이라 재료에서 빠진다.
 * 인덱스: `sms_recipients_phone_blind_created_idx`(안쪽 조회) — 없는 번호가 나온 번호만 다시 훑는다.
 */
async function loadDeadNumberBlindIndexes(
  executor: DbOrTx,
  surveyId: string,
): Promise<Set<string>> {
  const rows = await executor.execute<{ phone_blind_index: string }>(sql`
    SELECT latest.phone_blind_index
      FROM (
        SELECT DISTINCT ON (r.phone_blind_index) r.phone_blind_index, r.failure_category
          FROM sms_recipients AS r
          JOIN sms_campaigns AS c ON c.id = r.campaign_id
         WHERE c.survey_id = ${surveyId}
           AND r.phone_blind_index IN (
             SELECT d.phone_blind_index
               FROM sms_recipients AS d
               JOIN sms_campaigns AS dc ON dc.id = d.campaign_id
              WHERE dc.survey_id = ${surveyId}
                AND d.failure_category = 'dead_number'
                AND d.phone_blind_index IS NOT NULL
           )
           AND (
             r.status = 'delivered'
             OR (r.status = 'failed' AND r.failure_category IN ('dead_number', 'timeout', 'optout'))
           )
         ORDER BY r.phone_blind_index, r.created_at DESC, r.id DESC
      ) AS latest
     WHERE latest.failure_category = 'dead_number'
  `);
  return new Set(Array.from(rows, (row) => row.phone_blind_index));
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
 * 후보 행을 문자 발송 순서로 — 순위 밖 열은 빼고, 대상 안에서 순위 오름차순으로 세운다.
 * 순서가 없으면(null) 받은 그대로다(읽을 때 열 키 오름차순으로 읽는다). 대상끼리의 순서는 건드리지
 * 않는다(안정 정렬).
 */
export function orderMobileRows<T extends { contactTargetId: string; columnKey: string }>(
  rows: readonly T[],
  order: SmsMobileOrder,
): T[] {
  if (!order || order.length === 0) return [...rows];
  const rankOf = new Map(order.map((key, rank) => [key, rank]));
  const byTarget = new Map<string, T[]>();
  for (const row of rows) {
    if (!rankOf.has(row.columnKey)) continue;
    const list = byTarget.get(row.contactTargetId);
    if (list) list.push(row);
    else byTarget.set(row.contactTargetId, [row]);
  }
  const out: T[] = [];
  for (const list of byTarget.values()) {
    list.sort((a, b) => rankOf.get(a.columnKey)! - rankOf.get(b.columnKey)!);
    out.push(...list);
  }
  return out;
}

/** contact_pii 행이 번호 후보인가 — 휴대폰 열이고, 순서가 지정된 설문이면 순위에 든 열. */
function mobileCandidateWhere(contactTargetIds: readonly string[], order: SmsMobileOrder) {
  return and(
    inArray(contactPii.contactTargetId, [...contactTargetIds]),
    eq(contactPii.fieldType, 'mobile'),
    order && order.length > 0 ? inArray(contactPii.columnKey, [...order]) : undefined,
  );
}

/**
 * 대상들의 번호 후보 행을 (contact_target_id, 문자 발송 순서)로 읽는다. 전 행을 돌려준다 —
 * 첫 칸이 비거나 보낼 수 없으면 다음 칸으로 넘어가므로 「첫 칸」 선택은 판정 쪽이 맡는다.
 */
export async function selectMobilePiiRows(
  executor: DbOrTx,
  contactTargetIds: readonly string[],
  order: SmsMobileOrder,
): Promise<MobilePiiRow[]> {
  if (contactTargetIds.length === 0) return [];
  const rows = await executor
    .select({
      contactTargetId: contactPii.contactTargetId,
      columnKey: contactPii.columnKey,
      cipher: contactPii.cipher,
    })
    .from(contactPii)
    .where(mobileCandidateWhere(contactTargetIds, order))
    .orderBy(asc(contactPii.contactTargetId), asc(contactPii.columnKey));
  return orderMobileRows(rows, order);
}

/**
 * 대상마다 문자 발송 순서상 첫 휴대폰 칸의 마스킹 힌트 — 마법사 대상 표의 「휴대폰」 칸.
 * 복호화하지 않는다(가린 값만). 표시는 순서상 첫 칸이고, 그 칸이 보낼 수 없는 번호여도 건너뛰지
 * 않는다 — 실제로 어느 번호로 나가는지는 발송 확인 창의 사전 점검이 정확히 센다.
 */
export async function loadMobileMaskHints(
  executor: DbOrTx,
  contactTargetIds: readonly string[],
  order: SmsMobileOrder,
): Promise<Map<string, string>> {
  const hints = new Map<string, string>();
  if (contactTargetIds.length === 0) return hints;
  const rows = await executor
    .select({
      contactTargetId: contactPii.contactTargetId,
      columnKey: contactPii.columnKey,
      maskHint: contactPii.maskHint,
    })
    .from(contactPii)
    .where(mobileCandidateWhere(contactTargetIds, order))
    .orderBy(asc(contactPii.contactTargetId), asc(contactPii.columnKey));
  for (const row of orderMobileRows(rows, order)) {
    if (!hints.has(row.contactTargetId)) hints.set(row.contactTargetId, row.maskHint ?? '');
  }
  return hints;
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
  const cells = decryptSendNumberCells(
    await selectMobilePiiRows(executor, contactTargetIds, materials.order),
  );
  const result = new Map<string, SendNumberResolution>();
  for (const id of contactTargetIds) {
    result.set(id, resolveSendNumber(cells.get(id) ?? [], materials.exclusions));
  }
  return result;
}
