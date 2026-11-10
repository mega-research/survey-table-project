import 'server-only';

import { desc, eq, sql } from 'drizzle-orm';

import { type DbOrTx, db } from '@/db';
import { smsOptoutNumbers } from '@/db/schema/sms';
import { encryptPii } from '@/lib/crypto/aes';
import { blindIndex } from '@/lib/crypto/blind';
import { retryOnTxConflict } from '@/lib/pg-error';
import {
  type OptoutImportResult,
  SMS_OPTOUT_IMPORT_MAX_NUMBERS,
  collectOptoutNumbers,
  normalizeOptoutNumber,
  optoutImportFileKind,
  optoutImportFileProblem,
  pickOptoutColumnValues,
} from '@/lib/sms/optout-number';
import { SMS_PHONE_REDACTED_MARKER } from '@/lib/sms/phone-redaction';
import { maskPhoneNumber } from '@/lib/sms/send-number';
import type { SmsOptoutSource } from '@/shared/contracts/sms';
import { SMS_OPTOUT_PAGE_SIZE, type SmsOptoutList } from '@/shared/contracts/sms-io';

import { SmsOptoutFileError, readOptoutFileRows } from './optout-sheet';

/**
 * 문자 수신거부 번호 — 전사 공통 목록(`sms_optout_numbers`)에 넣고 · 읽고 · 지운다.
 *
 * 모이는 길은 셋이다 — 엑셀 들여오기(`importSmsOptoutFile`) · 솔라피 080 목록(`optout-sync`) ·
 * 발송 결과의 080 수신거부(`addSmsOptoutFromRecipient`, 전이 트랜잭션 안). 어느 길이든 「같은 번호는
 * 한 행」은 DB 의 유일 제약(blind index)이 막는다 — 앱은 먼저 있는지 묻지 않고 넣고, 겹치면 조용히
 * 건너뛴다(`ON CONFLICT DO NOTHING`).
 *
 * 번호 평문은 이 모듈의 메모리에서만 산다 — 표에는 암호문 · blind index · 가린 표시만 들어가고,
 * 돌려주는 값 · 오류 · 로그에 번호를 싣지 않는다.
 *
 * 발송 대상에서 빼는 자리는 여기가 아니다 — 번호 판정(`server/read-models/sms-send-number`)과
 * 발송 직전 재확인(`campaign-dispatch`)이 이 표를 blind index 로 대조한다.
 */

export { SmsOptoutFileError };

/** 한 문장에 넣는 행 수 */
const INSERT_CHUNK = 1_000;

/** 목록에 넣을 번호 하나. `number` 는 숫자만 남긴 휴대폰 번호다(`normalizeOptoutNumber` 의 결과). */
export interface SmsOptoutEntry {
  number: string;
  /** 등록일 — 솔라피 080 은 그쪽의 등록 시각. 없으면 지금 */
  registeredAt?: Date;
}

/**
 * 번호들을 목록에 넣는다. 이미 있는 번호는 건드리지 않는다(출처 · 등록일은 처음 넣은 쪽이 남는다).
 * 새로 들어간 행 수를 돌려준다.
 *
 * blind index 순으로 넣는다 — 같은 번호들을 서로 다른 순서로 넣는 두 트랜잭션이 유일 인덱스에서
 * 마주 기다리지 않게(교착 방지).
 */
export async function addSmsOptoutNumbers(
  executor: DbOrTx,
  entries: readonly SmsOptoutEntry[],
  opts: { source: SmsOptoutSource; registeredBy?: string | null },
): Promise<{ added: number }> {
  const byBlindIndex = new Map<string, typeof smsOptoutNumbers.$inferInsert>();
  for (const entry of entries) {
    const phoneBlindIndex = blindIndex('mobile', entry.number);
    if (!phoneBlindIndex || byBlindIndex.has(phoneBlindIndex)) continue;
    byBlindIndex.set(phoneBlindIndex, {
      phoneBlindIndex,
      phoneCipher: encryptPii(entry.number),
      phoneMask: maskPhoneNumber(entry.number),
      source: opts.source,
      registeredBy: opts.registeredBy ?? null,
      ...(entry.registeredAt ? { registeredAt: entry.registeredAt } : {}),
    });
  }
  const rows = [...byBlindIndex.values()].sort((a, b) =>
    a.phoneBlindIndex < b.phoneBlindIndex ? -1 : a.phoneBlindIndex > b.phoneBlindIndex ? 1 : 0,
  );

  let added = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const inserted = await executor
      .insert(smsOptoutNumbers)
      .values(rows.slice(i, i + INSERT_CHUNK))
      .onConflictDoNothing({ target: smsOptoutNumbers.phoneBlindIndex })
      .returning({ id: smsOptoutNumbers.id });
    added += inserted.length;
  }
  return { added };
}

/**
 * 080 수신거부로 실패한 문자 수신자의 번호를 목록에 넣는다 — 결과 전이의 트랜잭션 안에서 부른다.
 *
 * 수신자 행의 암호문 · blind index · 가린 표시를 그대로 옮긴다(복호화하지 않는다). 같은 번호가
 * 동시에 들어와도 유일 제약이 한 행으로 만든다. 새로 넣었으면 true.
 *
 * **파기된 수신자는 옮기지 않는다** — 보관기한이 지나 파기 스윕이 번호를 지운 행은 blind index 가
 * NULL 이고 암호문이 파기 표식이다(`lib/sms/phone-redaction`). 둘 중 하나만 걸려도 건너뛴다:
 * 대조할 해시가 없으면 목록에 넣을 수 없고, 표식을 암호문 자리에 옮기면 목록에 번호 없는 행이 선다.
 * (그 번호는 솔라피 080 목록 가져오기가 다음 날 넣는다.)
 *
 * 잠금 순서는 회차 → 수신자 → 이 삽입이다. 이 삽입은 다른 행 잠금을 더 잡지 않으므로 순서가 꼬일
 * 자리가 없다.
 */
export async function addSmsOptoutFromRecipient(tx: DbOrTx, recipientId: string): Promise<boolean> {
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO sms_optout_numbers (phone_blind_index, phone_cipher, phone_mask, source)
    SELECT r.phone_blind_index, r.phone_cipher, r.phone_mask, 'send_result'
      FROM sms_recipients AS r
     WHERE r.id = ${recipientId}::uuid
       AND r.phone_blind_index IS NOT NULL
       AND r.phone_cipher <> ${SMS_PHONE_REDACTED_MARKER}
    ON CONFLICT (phone_blind_index) DO NOTHING
    RETURNING id
  `);
  return inserted.length > 0;
}

/** 들여오기를 할 수 없다 — 담당자에게 그대로 보이는 문구를 담는다. */
export class SmsOptoutImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmsOptoutImportError';
  }
}

/**
 * 수신거부 엑셀(또는 csv · txt)을 들여온다. 열 모양을 묻지 않고 휴대폰 번호가 가장 많은 열을 읽는다.
 *
 * 여러 번 올려도 같은 번호는 한 번만 들어간다. 결과는 「새로 · 이미 있음 · 번호 아님」 셋이고,
 * 파일 안에서 겹친 번호는 「이미 있음」에 센다. 한 트랜잭션이라 중간에 실패하면 아무것도 들어가지 않는다.
 */
export async function importSmsOptoutFile(file: File, userId: string): Promise<OptoutImportResult> {
  const problem = optoutImportFileProblem(file.name, file.size);
  if (problem) throw new SmsOptoutImportError(problem);
  const kind = optoutImportFileKind(file.name);
  if (!kind) throw new SmsOptoutImportError('들여올 수 없는 파일 형식입니다.');

  let rows: string[][];
  try {
    rows = await readOptoutFileRows(await file.arrayBuffer(), kind);
  } catch (err) {
    if (err instanceof SmsOptoutFileError) throw new SmsOptoutImportError(err.message);
    throw err;
  }

  const collected = collectOptoutNumbers(pickOptoutColumnValues(rows));
  if (collected.numbers.length === 0 && collected.invalidCount === 0) {
    throw new SmsOptoutImportError('파일에서 값을 찾지 못했습니다. 번호가 든 시트가 맨 앞에 있는지 확인해 주세요.');
  }
  if (collected.numbers.length > SMS_OPTOUT_IMPORT_MAX_NUMBERS) {
    throw new SmsOptoutImportError(
      `한 번에 ${SMS_OPTOUT_IMPORT_MAX_NUMBERS.toLocaleString('ko-KR')}개까지 들여올 수 있습니다. 파일을 나눠 올려 주세요.`,
    );
  }

  const entries = collected.numbers.map((number) => ({ number }));
  const { added } = await retryOnTxConflict(() =>
    db.transaction((tx) =>
      addSmsOptoutNumbers(tx, entries, { source: 'import', registeredBy: userId }),
    ),
  );
  return {
    added,
    existing: collected.numbers.length - added + collected.duplicateCount,
    invalid: collected.invalidCount,
  };
}

/** 번호로 찾을 수 없는 입력에 보이는 문구 */
export const SMS_OPTOUT_SEARCH_NOT_MOBILE = '휴대폰 번호 전체를 넣어 주세요. 예: 010-1234-5678';

/**
 * 목록 한 쪽 — 등록일 최신순. 돌려주는 것은 가린 번호 · 출처 · 등록일뿐이다.
 *
 * 번호로 찾기는 입력을 해시(blind index)로 바꿔 같은 것을 찾는다 — 평문을 비교하지 않으므로 번호의
 * 일부로는 찾을 수 없다. 휴대폰 번호 모양이 아닌 입력은 빈 결과와 그 이유를 돌려준다.
 */
export async function listSmsOptoutNumbers(input: {
  page: number;
  search?: string | undefined;
}): Promise<SmsOptoutList> {
  const pageSize = SMS_OPTOUT_PAGE_SIZE;
  const page = Math.max(1, Math.floor(input.page));
  const search = input.search?.trim() ?? '';

  let where;
  if (search) {
    const number = normalizeOptoutNumber(search);
    if (number === null) {
      return { rows: [], total: 0, page: 1, pageSize, searchProblem: SMS_OPTOUT_SEARCH_NOT_MOBILE };
    }
    where = eq(smsOptoutNumbers.phoneBlindIndex, blindIndex('mobile', number));
  }

  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(smsOptoutNumbers)
    .where(where);
  const rows = await db
    .select({
      id: smsOptoutNumbers.id,
      phoneMask: smsOptoutNumbers.phoneMask,
      source: smsOptoutNumbers.source,
      registeredAt: smsOptoutNumbers.registeredAt,
    })
    .from(smsOptoutNumbers)
    .where(where)
    .orderBy(desc(smsOptoutNumbers.registeredAt), desc(smsOptoutNumbers.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { rows, total: countRow?.n ?? 0, page, pageSize, searchProblem: null };
}

/**
 * 목록에서 지운다(해제) — 그 번호는 다음 발송부터 다시 대상이다. 지웠으면 true.
 * 우리 목록만 지운다. 솔라피 080 에 남아 있으면 솔라피가 발송 때 계속 거르고, 다음 080 목록
 * 가져오기 때 이 목록에 다시 들어온다.
 */
export async function removeSmsOptoutNumber(id: string): Promise<boolean> {
  const removed = await db
    .delete(smsOptoutNumbers)
    .where(eq(smsOptoutNumbers.id, id))
    .returning({ id: smsOptoutNumbers.id });
  return removed.length > 0;
}
