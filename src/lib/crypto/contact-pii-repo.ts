import { and, eq, inArray, sql } from 'drizzle-orm';

import { type DbTransaction as Tx, db } from '@/db';
import { type NewContactPii, contactPii } from '@/db/schema';
import { logger } from '@/lib/logger';

import { decryptPii, encryptPii } from './aes';
import { blindIndex } from './blind';
import { maskHint } from './mask-hint';
import { type PiiFieldType, type StoredPiiPlain } from './pii-fields';

export interface PiiInput {
  columnKey: string;
  fieldType: PiiFieldType;
  plain: string;
}

/**
 * PII 입력값들을 contact_pii 행으로 변환. 빈 값/정규화 후 빈 값은 자동으로 스킵.
 * cipher 는 원본값, blind_index 는 정규화 값 기준이라 검색 시 대소문자·구분자 차이 흡수.
 */
export function buildPiiRows(
  contactTargetId: string,
  inputs: readonly PiiInput[],
): NewContactPii[] {
  const rows: NewContactPii[] = [];
  for (const input of inputs) {
    const trimmed = input.plain.trim();
    if (!trimmed) continue;
    const blind = blindIndex(input.fieldType, trimmed);
    if (!blind) continue; // 정규화 후 빈 값 (예: 전화번호에 숫자가 없음)
    rows.push({
      contactTargetId,
      fieldType: input.fieldType,
      columnKey: input.columnKey,
      cipher: encryptPii(trimmed),
      blindIndex: blind,
      maskHint: maskHint(input.fieldType, trimmed),
    });
  }
  return rows;
}

/**
 * 기존 컨택 PII 한 칸의 갱신 계획 — upsertPiiValue 와 같은 규칙을 DB 호출 없이 낸다.
 * 빈 값·정규화 후 빈 값이면 `null`(= 그 칸을 지운다), 아니면 upsert 할 행.
 * 업로드 병합처럼 여러 대상을 한 번에 갱신할 때 upsertPiiRowsBatch·deletePiiPairsBatch 와 함께 쓴다.
 */
export function planPiiValue(
  contactTargetId: string,
  columnKey: string,
  fieldType: PiiFieldType,
  plain: string,
): NewContactPii | null {
  const trimmed = plain.trim();
  if (!trimmed) return null;
  const blind = blindIndex(fieldType, trimmed);
  if (!blind) return null;
  return {
    contactTargetId,
    fieldType,
    columnKey,
    cipher: encryptPii(trimmed),
    blindIndex: blind,
    maskHint: maskHint(fieldType, trimmed),
  };
}

/** 한 INSERT 에 싣는 PII 행 수 상한 — 6열 × 2,000행 = 12,000 파라미터로 PG 한도(65,535) 안쪽. */
const PII_BATCH_ROWS = 2000;

/** planPiiValue 가 낸 행을 묶어 upsert. 같은 (대상, 컬럼) 이 한 묶음에 두 번 오면 안 된다. */
export async function upsertPiiRowsBatch(tx: Tx, rows: readonly NewContactPii[]): Promise<void> {
  for (let i = 0; i < rows.length; i += PII_BATCH_ROWS) {
    await tx
      .insert(contactPii)
      .values(rows.slice(i, i + PII_BATCH_ROWS))
      .onConflictDoUpdate({
        target: [contactPii.contactTargetId, contactPii.columnKey],
        set: {
          fieldType: sql`excluded.field_type`,
          cipher: sql`excluded.cipher`,
          blindIndex: sql`excluded.blind_index`,
          maskHint: sql`excluded.mask_hint`,
        },
      });
  }
}

/** (대상, 컬럼) 짝을 묶어 삭제. 배열 바인딩 대신 jsonb 레코드셋으로 넘긴다(길이 1 배열 풀림 함정 회피). */
export async function deletePiiPairsBatch(
  tx: Tx,
  pairs: readonly { contactTargetId: string; columnKey: string }[],
): Promise<void> {
  for (let i = 0; i < pairs.length; i += PII_BATCH_ROWS) {
    const payload = JSON.stringify(
      pairs.slice(i, i + PII_BATCH_ROWS).map((p) => ({ t: p.contactTargetId, c: p.columnKey })),
    );
    await tx.execute(sql`
      DELETE FROM contact_pii cp
      USING jsonb_to_recordset(${payload}::jsonb) AS v(t uuid, c text)
      WHERE cp.contact_target_id = v.t AND cp.column_key = v.c
    `);
  }
}

/**
 * 트랜잭션 내에서 contact_pii batch insert. UNIQUE (target_id, column_key) 충돌은 무시.
 */
export async function insertPiiRows(tx: Tx, rows: readonly NewContactPii[]): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .insert(contactPii)
    .values([...rows])
    .onConflictDoNothing();
}

/**
 * 여러 contact 의 mask_hint 만 일괄 조회. cipher 는 가져오지 않아 비용 낮음.
 * 반환: targetId → columnKey → { fieldType, maskHint }
 */
export async function getMaskHintsForTargets(
  targetIds: readonly string[],
): Promise<Map<string, Record<string, { fieldType: PiiFieldType; maskHint: string | null }>>> {
  const result = new Map<
    string,
    Record<string, { fieldType: PiiFieldType; maskHint: string | null }>
  >();
  if (targetIds.length === 0) return result;

  const rows = await db
    .select({
      contactTargetId: contactPii.contactTargetId,
      fieldType: contactPii.fieldType,
      columnKey: contactPii.columnKey,
      maskHint: contactPii.maskHint,
    })
    .from(contactPii)
    .where(inArray(contactPii.contactTargetId, [...targetIds]));

  for (const r of rows) {
    const existing = result.get(r.contactTargetId) ?? {};
    existing[r.columnKey] = {
      fieldType: r.fieldType as PiiFieldType,
      maskHint: r.maskHint,
    };
    result.set(r.contactTargetId, existing);
  }
  return result;
}

/**
 * 발송 표(메일 · 문자의 대상 표 · 회차 상세 표)에 얹을 개인정보 열의 가린 값 — 조사 대상 목록과 같은
 * mask_hint 이고 평문 복호화는 없다. 고른 열(`keys`)이 없으면 조회하지 않는다.
 * 반환: targetId → (columnKey → 가린 값). 고른 열 밖 · 힌트가 없는 칸은 뺀다.
 */
export async function getPiiMasksForTargets(
  targetIds: readonly string[],
  keys: readonly string[] | undefined,
): Promise<Map<string, Record<string, string>>> {
  const result = new Map<string, Record<string, string>>();
  if (!keys || keys.length === 0 || targetIds.length === 0) return result;
  const wanted = new Set(keys);
  const hints = await getMaskHintsForTargets(targetIds);
  for (const [id, byKey] of hints) {
    const masks: Record<string, string> = {};
    for (const [key, hint] of Object.entries(byKey)) {
      if (wanted.has(key) && hint.maskHint) masks[key] = hint.maskHint;
    }
    result.set(id, masks);
  }
  return result;
}

/**
 * 여러 contact 의 지정 columnKey PII 만 일괄 복호화 — 응답 내역·조사 대상 목록 표시용.
 * 페이지 단위 targetIds 로만 호출할 것 (복호화 비용). 복호화 실패 항목은 결과에서 제외
 * (목록은 '—'·마스킹 힌트 폴백 — 상세 페이지의 failed readonly 처리와 달리 편집 경로가 아니므로 안전)하고,
 * 화면이 조용히 폴백하므로 호출당 경고 로그 한 줄을 남긴다(값 없이 건수와 첫 칸의 id·열 이름만).
 * 반환: targetId → columnKey → 평문
 */
export async function decryptPiiForTargets(
  targetIds: readonly string[],
  columnKeys: readonly string[],
): Promise<Map<string, Record<string, string>>> {
  const result = new Map<string, Record<string, string>>();
  if (targetIds.length === 0 || columnKeys.length === 0) return result;

  const rows = await db
    .select({
      contactTargetId: contactPii.contactTargetId,
      columnKey: contactPii.columnKey,
      cipher: contactPii.cipher,
    })
    .from(contactPii)
    .where(
      and(
        inArray(contactPii.contactTargetId, [...targetIds]),
        inArray(contactPii.columnKey, [...columnKeys]),
      ),
    );

  let failedCount = 0;
  let firstFailed: { contactTargetId: string; columnKey: string } | null = null;
  for (const r of rows) {
    let plain: string;
    try {
      plain = decryptPii(r.cipher);
    } catch {
      failedCount += 1;
      firstFailed ??= { contactTargetId: r.contactTargetId, columnKey: r.columnKey };
      continue;
    }
    const existing = result.get(r.contactTargetId) ?? {};
    existing[r.columnKey] = plain;
    result.set(r.contactTargetId, existing);
  }
  if (firstFailed) {
    logger.warn({ failedCount, ...firstFailed }, 'contact pii list decrypt failed');
  }
  return result;
}

export interface DecryptedPii {
  fieldType: PiiFieldType;
  /** 복호화 성공 시 평문, 실패 시 빈 문자열 (UI 가 failed 플래그를 보고 처리해야 함). */
  plain: string;
  /** 복호화 실패 여부 — true 면 UI 는 readonly 표시 + 저장 시 skip. cipher 덮어쓰기 방지. */
  failed: boolean;
}

/**
 * 단일 contact 의 PII 전체 복호화. 권한 확인 후에만 호출.
 * 반환: columnKey → DecryptedPii. failed=true 인 항목은 UI 가 readonly 처리해서
 * 사용자가 의도치 않게 새 cipher 로 덮어쓰지 않도록 해야 함.
 */
export async function decryptForTarget(targetId: string): Promise<Record<string, DecryptedPii>> {
  const rows = await db
    .select({
      fieldType: contactPii.fieldType,
      columnKey: contactPii.columnKey,
      cipher: contactPii.cipher,
    })
    .from(contactPii)
    .where(eq(contactPii.contactTargetId, targetId));

  const result: Record<string, DecryptedPii> = {};
  for (const r of rows) {
    let plain = '';
    let failed = false;
    try {
      plain = decryptPii(r.cipher);
    } catch {
      failed = true;
    }
    result[r.columnKey] = {
      fieldType: r.fieldType as PiiFieldType,
      plain,
      failed,
    };
  }
  return result;
}

/**
 * upsertPiiValue 가 이 입력으로 실제로 저장할 평문 — `null` 이면 그 칸의 행을 지운다
 * (빈 값 · 정규화 후 빈 값, 예: 숫자 없는 전화번호). 저장 규칙과 변경 판정이 같은 답을 보게 한 곳에 둔다.
 */
export function piiPlainToStore(fieldType: PiiFieldType, plain: string): string | null {
  return prepareStoredPii(fieldType, plain)?.plain ?? null;
}

/** 저장할 평문과 그 blind index — 둘 중 하나라도 비면 `null`(그 칸의 행을 지운다). */
function prepareStoredPii(
  fieldType: PiiFieldType,
  plain: string,
): { plain: string; blind: string } | null {
  const trimmed = plain.trim();
  if (!trimmed) return null;
  const blind = blindIndex(fieldType, trimmed);
  if (!blind) return null;
  return { plain: trimmed, blind };
}

/**
 * 한 대상의 지정 열 지금 저장값을 트랜잭션 안에서 복호화한다 — 저장 전 변경 판정용.
 * 결과는 호출측 메모리에서만 쓰고 어디에도 쓰지 않는다. 행이 없는 열은 맵에 없고,
 * 복호화에 실패한 열은 `{ failed: true }`.
 */
export async function readStoredPiiPlain(
  tx: Tx,
  contactTargetId: string,
  columnKeys: readonly string[],
): Promise<Map<string, StoredPiiPlain>> {
  const result = new Map<string, StoredPiiPlain>();
  if (columnKeys.length === 0) return result;
  const rows = await tx
    .select({ columnKey: contactPii.columnKey, cipher: contactPii.cipher })
    .from(contactPii)
    .where(
      and(
        eq(contactPii.contactTargetId, contactTargetId),
        inArray(contactPii.columnKey, [...new Set(columnKeys)]),
      ),
    );
  for (const r of rows) {
    try {
      result.set(r.columnKey, { plain: decryptPii(r.cipher) });
    } catch {
      result.set(r.columnKey, { failed: true });
    }
  }
  return result;
}

/**
 * 단건 PII 값 UPSERT (트랜잭션 내).
 * - 빈 값/정규화 후 빈 값 → 기존 행 DELETE
 * - 값 있음 → INSERT or UPDATE (UNIQUE target_id, column_key)
 * cipher/blind_index/mask_hint 모두 새 값으로 재계산.
 */
export async function upsertPiiValue(
  tx: Tx,
  contactTargetId: string,
  columnKey: string,
  fieldType: PiiFieldType,
  plain: string,
): Promise<void> {
  const stored = prepareStoredPii(fieldType, plain);
  if (stored === null) {
    await tx
      .delete(contactPii)
      .where(
        and(eq(contactPii.contactTargetId, contactTargetId), eq(contactPii.columnKey, columnKey)),
      );
    return;
  }

  const { plain: storedPlain, blind } = stored;
  const cipher = encryptPii(storedPlain);
  const hint = maskHint(fieldType, storedPlain);

  await tx
    .insert(contactPii)
    .values({
      contactTargetId,
      fieldType,
      columnKey,
      cipher,
      blindIndex: blind,
      maskHint: hint,
    })
    .onConflictDoUpdate({
      target: [contactPii.contactTargetId, contactPii.columnKey],
      set: {
        fieldType,
        cipher,
        blindIndex: blind,
        maskHint: hint,
      },
    });
}
