import { ORPCError } from '@orpc/server';
import { and, eq, sql } from 'drizzle-orm';
import 'server-only';

import { type DbOrTx, db } from '@/db';
import { contactPii, contactTargets, contactUploads, surveys } from '@/db/schema';
import { allocateContactResid } from './contact-resid';
import { assertUploadRowLimit } from './upload-row-limit';
import { parseExcelRows, previewExcel } from './excel-parser';
import { type GroupLevel, isGroupLevel } from '@/lib/contacts/group-levels';
import { carryOverDefaultSort } from '@/lib/contacts/default-sort';
import { carryOverMailOrder } from '@/lib/contacts/mail-email-order';
import { carryOverSmsOrder, seedSmsOrder } from '@/lib/contacts/sms-mobile-order';
import {
  type ExistingContactKeyInfo,
  buildKeyTuple,
  classifyRows,
  countEmptyOverwrites,
} from '@/lib/contacts/match-contacts';
import {
  type SchemeRouting,
  appendNewColumnsToScheme,
  getSchemeRouting,
} from './scheme-helpers';
import { emptyUploadProblem, validateXlsxFile } from '@/lib/contacts/upload-limits';
import {
  type PiiInput,
  buildPiiRows,
  deletePiiPairsBatch,
  insertPiiRows,
  planPiiValue,
  upsertPiiRowsBatch,
  upsertPiiValue,
} from '@/lib/crypto/contact-pii-repo';
import type { PiiFieldType } from '@/lib/crypto/pii-fields';
import { logger } from '@/lib/logger';
import { RESID_DEFAULT_LABEL } from '@/lib/operations/contacts-format';
import { LINK_CLICK_COLUMN_LABEL, SMS_STATUS_COLUMN_LABEL } from '@/lib/operations/filter-shared';
import {
  loadOperationsDataScope,
  readBrowserTestView,
  resolveWriteScopeIsTest,
} from '@/server/data-scope';
import { generateInviteCode } from '@/lib/survey-url';
import type {
  ContactColumnDef,
  ContactColumnScheme,
  ContactUploadMapping,
  ContactUploadMode,
} from '@/shared/contracts/contacts';

import type {
  IngestContactUploadInput,
  IngestContactUploadResult,
  MatchContactUploadInput,
  MatchContactUploadResult,
  ParseExcelPreviewInput,
  ParseExcelPreviewResult,
} from '../domain/contact-upload';
import { normalizeContactColumnScheme } from '@/lib/operations/contacts-format';
import { InternalFailure } from '@/server/internal-failure';
import {
  FIELDWORK_SHARE_ALL,
  type FieldworkShare,
  shareTargetCondition,
} from '@/server/fieldwork-share-scope';
import { resolveGroupCriteria } from '@/lib/contacts/group-levels';
import {
  linkWritableColumns,
  lockOpenAddingLink,
  pickKnownKeys,
} from './link-added-targets';
import { shareTargetsAddedByLink } from '@/server/fieldwork-share-write';

/**
 * 누가 올리는가 — 계정(연구원) 또는 외주 실사 링크 (2026-12-02, `contacts.append`).
 *
 * 외주 링크는 **추가 업로드만** 한다. 교체·병합은 기존 대상을 지우거나 덮는데 그 이전 값이 어디에도 남지
 * 않아 되돌릴 수 없기 때문이다(그 둘은 `contacts.manage`). 그리고 컬럼 설정에 있는 열만 저장하고(열 구조는
 * 연구원 몫), 분류 기준은 기존 설정을 따르고, 중복 검사는 **자기 담당 범위 안에서만** 한다 — 범위 밖과
 * 맞춰 보면 건너뛴 행 수로 남의 명단에 그 대상이 있다는 것이 드러난다. 들어온 대상에는 링크를 남기고(0178)
 * 나눈 링크면 자기 범위에 넣는다(`link-added-targets`).
 */
type ContactUploader =
  | { kind: 'account' }
  | { kind: 'link'; linkId: string; share: FieldworkShare };

const ACCOUNT_UPLOADER: ContactUploader = { kind: 'account' };

/** 외주 링크가 보낸 매핑에서 열 구조를 바꾸는 칸을 걷는다 — 개인정보 지정·분류 기준·라벨은 연구원 몫이다. */
function linkUploadMapping(mapping: ContactUploadMapping): ContactUploadMapping {
  if (mapping.mode !== 'append') {
    throw new ORPCError('FORBIDDEN', {
      message: '외주 업로드는 기존 명단에 추가만 할 수 있습니다.',
    });
  }
  const { groupLevels: _groupLevels, labelOverrides: _labelOverrides, ...rest } = mapping;
  return { ...rest, systemFields: {}, piiMapping: {}, selectedAttrsKeys: [] };
}

/**
 * 한 묶음에 싣는 행 수. contact_targets 7열 × 500행 = 3,500 파라미터로 PG 한도(65,535) 안쪽이고,
 * 묶음이 실패하면 그 묶음만 행 단위로 다시 넣으므로 실패 한 건이 되풀이하는 비용도 작다.
 */
const CONTACT_WRITE_BATCH_ROWS = 500;

/** PII 행을 나눠 넣는 상한 — 6열 × 2,000행 = 12,000 파라미터. */
const PII_INSERT_BATCH_ROWS = 2000;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

interface SurveyModeRow extends Record<string, unknown> {
  test_mode_enabled: boolean;
  contact_columns: unknown;
}

function ensureXlsx(file: File): void {
  const err = validateXlsxFile(file);
  if (err) throw new ORPCError('BAD_REQUEST', { message: err });
}

/**
 * 매핑 모달용 미리보기. 인증은 authed 미들웨어가 담당.
 */
export async function parseExcelPreview(
  input: ParseExcelPreviewInput,
): Promise<ParseExcelPreviewResult> {
  ensureXlsx(input.file);

  const buffer = Buffer.from(await input.file.arrayBuffer());
  const result = await previewExcel(buffer, {
    sheetName: input.sheetName ?? '',
    headerRow: input.headerRow ?? 1,
    maxRows: 5,
  });

  // 숨겨진 행을 빼면 한도 안에 드는 파일은 통과시킨다 — 뺄지 말지는 다음 단계에서 정하고,
  // 포함을 골라 한도를 넘으면 매칭·적재의 가드가 막는다.
  assertUploadRowLimit(result.totalRows - result.hiddenRows, {
    operation: 'contact_upload_preview',
  });

  return {
    sheetNames: result.sheetNames,
    headers: result.headers,
    rows: result.rows,
    totalRows: result.totalRows,
    visibleRows: result.visibleRows,
    hiddenRows: result.hiddenRows,
    hiddenHeaders: result.hiddenHeaders,
  };
}

/**
 * 엑셀 풀 파싱 + 3모드 적재.
 *
 * - replace(기본, 시나리오 B): 기존 contact_targets 를 모두 DELETE 한 뒤 신규 INSERT.
 *   survey_responses.contact_target_id 는 SET NULL(응답 보존, 매칭만 끊김),
 *   contact_attempts/contact_pii 는 CASCADE(회차·PII 삭제), invite_token 도 함께 사라짐
 *   (발송된 메일 링크 무효화). 클라이언트가 경고 카드로 사용자 confirm 후 호출 — 서버는 가드 없음.
 * - merge: DELETE 없음. mergeKeys 로 기존 컨택과 매칭해 일치 행은 엑셀에 있는 컬럼만
 *   부분 갱신(attrs 얕은 병합 + PII upsert), resid/inviteCode/uploadId/이력은 보존.
 *   불일치 행은 unmatchedPolicy(insert|skip)를 따른다.
 * - append: 전 행 INSERT. mergeKeys 지정 시 기존 명단과 일치하는 행만 duplicatePolicy(insert|skip).
 *
 * 매칭은 ingest 가 자체 재계산한다 (matchPreview 결과를 신뢰하지 않음 — 업로드 사이 DB 가 바뀔 수 있음).
 * PII 라우팅: replace 는 위저드 입력만 따르고, merge/append 는 기존 스킴이 우선한다
 * (resolveEffectiveRouting — PII 평문 유출 차단).
 *
 * 트랜잭션: 단일 트랜잭션. 행을 500개씩 묶어 한 번에 쓰고(SAVEPOINT 하나), 묶음이 실패하면 그 묶음만
 * 행 단위 SAVEPOINT 로 다시 넣어 실패 행을 집계한다. 행마다 SAVEPOINT 를 두던 방식은 서브트랜잭션이
 * 수천 개 쌓여 행 수보다 빠르게 느려졌다(로컬 5,000행 53초). 시스템ID 는 트랜잭션 안에서 한 번
 * 발번해(권고 잠금이 트랜잭션 끝까지 유지) 연속 번호를 붙인다.
 * 컬럼 스킴: replace 또는 기존 스킴이 없으면 전체 재생성, merge/append 는 신규 컬럼만 append.
 */
export async function ingestContactUpload(
  input: IngestContactUploadInput,
): Promise<IngestContactUploadResult> {
  return ingestContactUploadAs(input, ACCOUNT_UPLOADER);
}

/** 외주 실사 링크의 추가 업로드 — 규칙은 `ContactUploader` 주석. */
export async function ingestContactUploadByLink(
  input: IngestContactUploadInput,
  link: { linkId: string; share: FieldworkShare },
): Promise<IngestContactUploadResult> {
  return ingestContactUploadAs(
    { ...input, mapping: linkUploadMapping(input.mapping) },
    { kind: 'link', ...link },
  );
}

async function ingestContactUploadAs(
  input: IngestContactUploadInput,
  uploader: ContactUploader,
): Promise<IngestContactUploadResult> {
  const { surveyId, file, mapping } = input;
  const mode: ContactUploadMode = mapping.mode ?? 'replace';
  const link = uploader.kind === 'link' ? uploader : null;
  const share = link ? link.share : FIELDWORK_SHARE_ALL;

  // 클라이언트 상태를 신뢰하지 않는다. 테스트 모드에서는 실제 대상자 업로드가
  // 위험하므로, 파일을 읽기 전에 현재 DB 모드로 먼저 fail-closed 한다.
  // 외주 링크는 언제나 실데이터라(외부 주체) 묻지 않는다 — 세션 계정이 없어 이 조회가 던진다.
  if (!link && (await loadOperationsDataScope(surveyId)) === 'test') {
    throw new ORPCError('CONFLICT', { message: '테스트 모드에서는 실제 조사대상자를 업로드할 수 없습니다.' });
  }

  ensureXlsx(file);

  const buffer = Buffer.from(await file.arrayBuffer());
  const parsed = await parseExcelRows(buffer, {
    sheetName: mapping.sheetName,
    headerRow: mapping.headerRow,
    skipHiddenRows: mapping.skipHiddenRows === true,
    skipHiddenColumns: mapping.skipHiddenColumns === true,
  });
  const { skippedHiddenRows, skippedHiddenColumns } = parsed;
  // 외주 업로드는 잠금 아래 스킴으로 열을 고른 뒤 다시 정한다(아래 트랜잭션 첫머리).
  let allRows = parsed.rows;

  assertUploadRowLimit(allRows.length, { operation: 'contact_upload_ingest', surveyId });
  // 0행은 트랜잭션에 들어가기 전에 거부한다 — replace 는 기존 조사 대상을 먼저 지우므로,
  // 넣을 행이 없으면 명단만 사라진다(전 행이 필터로 숨겨진 파일이 그 경로다).
  const emptyProblem = emptyUploadProblem(allRows.length, skippedHiddenRows);
  if (emptyProblem) throw new ORPCError('BAD_REQUEST', { message: emptyProblem });

  const firstRow = allRows[0];
  let headerKeys = firstRow !== undefined ? Object.keys(firstRow) : [];
  // 분류 기준은 선택사항 — 미지정 시 모든 행의 group_value = NULL.
  // 레벨 배정(groupLevels)의 대분류(1) 헤더가 group_value 소스 — systemFields.group
  // (마법사가 동기화해 보내는 레거시 인덱스)보다 우선한다.
  // 후보만 여기서 정하고, 확정은 tx 안에서 유효 PII 라우팅(piiKeySet) 계산 후 —
  // PII 컬럼 값이 group_value 에 평문 저장되는 경로 차단 (UI 가드 우회 방어 포함).
  const level1Key = Object.entries(mapping.groupLevels ?? {}).find(([, l]) => l === 1)?.[0] ?? null;
  let groupKeyCandidate =
    (level1Key != null && headerKeys.includes(level1Key) ? level1Key : null) ??
    (mapping.systemFields.group != null ? (headerKeys[mapping.systemFields.group] ?? null) : null);
  let groupKey: string | null = null;

  let uploadedRows = 0;
  let mergedRows = 0;
  let errorRows = 0;
  const skippedBreakdown = { policy: 0, fileDuplicates: 0, multiMatches: 0, emptyKeys: 0 };
  // 외주 업로드에서 컬럼 설정에 있는 열을 골라낸 뒤 값이 하나도 남지 않은 행 — 건너뛴 행으로 센다.
  let blankAfterPick = 0;

  // 이 브라우저의 보기 선택 — 다른 사람이 테스트 모드를 켜 둔 동안에도 실데이터를 보는 브라우저는 올릴 수 있다.
  const browserTestView = await readBrowserTestView(surveyId);
  const result = await db.transaction(async (tx) => {
    // 설문 행 잠금 — 모드 전환·동시 업로드와 직렬화. 스킴도 같은 쿼리로 확보.
    const scopeRows = await tx.execute<SurveyModeRow>(sql`
      SELECT test_mode_enabled, contact_columns
      FROM surveys
      WHERE id = ${surveyId}::uuid
      FOR UPDATE
    `);
    const survey = scopeRows[0];
    if (!survey) throw new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' });
    if (resolveWriteScopeIsTest(survey.test_mode_enabled, link !== null, browserTestView)) {
      throw new ORPCError('CONFLICT', { message: '테스트 모드에서는 실제 조사대상자를 업로드할 수 없습니다.' });
    }
    const existingScheme = normalizeContactColumnScheme(survey.contact_columns ?? null);

    if (link) {
      // 잠금 순서: 설문 행(위 FOR UPDATE) → 링크. 닫힌 링크는 없는 설문과 같은 답이다.
      await lockOpenAddingLink(tx, surveyId, link.linkId);
      // 컬럼 설정에 있는 열만 — 외주는 열을 새로 만들지 못한다.
      const writable = linkWritableColumns(existingScheme);
      const known = new Set([...writable.attrKeys, ...writable.piiKeys]);
      headerKeys = headerKeys.filter((k) => known.has(k));
      if (headerKeys.length === 0) {
        throw new ORPCError('BAD_REQUEST', {
          message: '명단의 열과 이름이 같은 열이 없습니다. 엑셀 머리줄을 조사 대상 목록의 열 이름과 맞춰 주세요.',
        });
      }
      const picked = allRows.map((row) => pickKnownKeys(row, known));
      allRows = picked.filter((row) => Object.values(row).some((v) => v !== ''));
      blankAfterPick = picked.length - allRows.length;
      // 분류 기준은 기존 설정의 대분류 열을 따른다 — 매핑으로 바꾸지 못한다.
      const level1 = resolveGroupCriteria(existingScheme).find((c) => c.level === 1)?.key ?? null;
      groupKeyCandidate = level1 != null && headerKeys.includes(level1) ? level1 : null;
    }

    // 유효 PII 라우팅: replace 는 위저드 입력만, merge/append 는 기존 스킴 우선
    const schemeRouting =
      mode === 'replace'
        ? { piiByKey: {}, knownAttrKeys: new Set<string>() }
        : getSchemeRouting(existingScheme);
    const { piiEntries, piiKeySet } = resolveEffectiveRouting(schemeRouting, mapping, headerKeys);
    // groupKey 확정 — 유효 PII 컬럼은 분류 기준이 될 수 없다 (평문 노출 차단)
    groupKey =
      groupKeyCandidate != null && !piiKeySet.has(groupKeyCandidate) ? groupKeyCandidate : null;

    if (mode === 'replace') {
      // 시나리오 B: 기존 컨택 통째 DELETE.
      // FK 동작: survey_responses 는 SET NULL (응답 보존), contact_attempts/contact_pii 는 CASCADE.
      // 외주 담당 범위(fieldwork_link_shares)도 CASCADE 로 풀린다 — 「나눈 적 있음」은 링크 칸이라 남아
      // 나눈 링크는 다시 나눌 때까지 0명을 본다(티켓 09). 위 설문 행 FOR UPDATE 가 나누기 적용·링크
      // 종료(둘 다 설문 행 FOR SHARE 가 첫 잠금)와 이 DELETE 를 직렬화한다.
      await tx
        .delete(contactTargets)
        .where(and(eq(contactTargets.surveyId, surveyId), eq(contactTargets.isTest, false)));
    }

    const [upload] = await tx
      .insert(contactUploads)
      .values({
        surveyId,
        filename: file.name,
        uploadedRows: 0,
        mergedRows: 0,
        errorRows: 0,
        skippedRows: 0,
        mode,
        mapping,
        fieldworkLinkId: link?.linkId ?? null,
      })
      .returning({ id: contactUploads.id });
    if (!upload) throw new InternalFailure('contact_uploads INSERT 실패');
    const uploadId = upload.id;

    /** 분류 기준 값 — 빈 셀('')만 NULL. '0' 등 falsy 문자열 라벨은 보존 (|| 사용 금지). */
    function groupValueOf(row: Record<string, string>): string | null {
      const rawGroup = groupKey ? row[groupKey] : undefined;
      return rawGroup != null && rawGroup !== '' ? rawGroup : null;
    }

    /** attrs 에서 PII 키 제외 — PII 는 contact_pii 사이드 테이블에만 저장 */
    function attrsWithoutPii(row: Record<string, string>): Record<string, string> {
      const cleanAttrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(row)) {
        if (!piiKeySet.has(k)) cleanAttrs[k] = v;
      }
      return cleanAttrs;
    }

    // 시스템ID 는 첫 신규 행을 넣을 때 한 번 발번한다. next_contact_resid 가 잡는 권고 잠금은
    // 트랜잭션 끝까지 유지되므로, 그 뒤 연속 번호는 다른 발번(수동 추가 등)과 겹치지 않는다.
    // 실패한 행은 번호를 소비하지 않는다 — 행마다 MAX+1 을 묻던 이전 방식과 같은 결과다.
    let nextResid: number | null = null;

    /** 행 묶음을 신규 컨택으로 INSERT (SAVEPOINT 내부에서 호출). 번호는 startResid 부터 연속. */
    async function insertContactChunk(
      sp: typeof tx,
      rows: readonly Record<string, string>[],
      startResid: number,
    ): Promise<void> {
      const inserted = await sp
        .insert(contactTargets)
        .values(
          rows.map((row, i) => ({
            surveyId,
            resid: startResid + i,
            isTest: false,
            groupValue: groupValueOf(row),
            attrs: attrsWithoutPii(row),
            uploadId,
            inviteCode: generateInviteCode(),
            addedByLinkId: link?.linkId ?? null,
          })),
        )
        .returning({ id: contactTargets.id, resid: contactTargets.resid });
      if (inserted.length !== rows.length) throw new InternalFailure('contact_targets INSERT 실패');

      // PII 추출 + 암호화 저장 (buildPiiRows 가 빈 값/정규화 후 빈 값 자동 스킵).
      // RETURNING 순서에 기대지 않고 발번한 시스템ID 로 행을 짝짓는다.
      if (piiEntries.length > 0) {
        const idByResid = new Map(inserted.map((t) => [t.resid, t.id]));
        const piiRows = rows.flatMap((row, i) => {
          const targetId = idByResid.get(startResid + i);
          if (!targetId) throw new InternalFailure('contact_targets INSERT 결과 대조 실패');
          const piiInputs: PiiInput[] = piiEntries.map((e) => ({
            columnKey: e.columnKey,
            fieldType: e.fieldType,
            plain: row[e.columnKey] ?? '',
          }));
          return buildPiiRows(targetId, piiInputs);
        });
        for (const part of chunk(piiRows, PII_INSERT_BATCH_ROWS)) {
          await insertPiiRows(sp, part);
        }
      }
    }

    /**
     * 신규 행 적재 — 묶음 단위로 넣고, 묶음이 실패하면 그 묶음만 행 단위로 다시 넣어 실패 행을 센다.
     * logLabel 은 행 실패 로그 문구(기존 문구 유지).
     */
    async function insertContactRows(
      items: readonly { rowIndex: number; row: Record<string, string> }[],
      logLabel: string,
    ): Promise<void> {
      if (items.length === 0) return;
      let resid: number = nextResid ?? (await allocateContactResid(tx, surveyId, false));
      try {
        for (const batch of chunk(items, CONTACT_WRITE_BATCH_ROWS)) {
          const start = resid;
          try {
            await tx.transaction(async (sp) =>
              insertContactChunk(
                sp,
                batch.map((b) => b.row),
                start,
              ),
            );
            resid = start + batch.length;
            uploadedRows += batch.length;
            continue;
          } catch (e) {
            // attrs/PII 값 로그 금지 — 식별자와 err 만
            logger.warn(
              { surveyId, uploadId, firstRowIndex: batch[0]?.rowIndex, size: batch.length, err: e },
              '[ingestContactUpload] 묶음 INSERT 실패 — 행 단위로 다시 넣는다',
            );
          }
          for (const { rowIndex, row } of batch) {
            const single = resid;
            try {
              await tx.transaction(async (sp) => insertContactChunk(sp, [row], single));
              resid = single + 1;
              uploadedRows += 1;
            } catch (e) {
              errorRows += 1;
              logger.error({ surveyId, uploadId, rowIndex, err: e }, logLabel);
            }
          }
        }
      } finally {
        nextResid = resid;
      }
    }

    /** 키 일치 행을 부분 갱신 (SAVEPOINT 내부에서 호출) */
    async function mergeContactRow(
      sp: typeof tx,
      row: Record<string, string>,
      targetId: string,
      existingAttrs: Record<string, string>,
    ): Promise<void> {
      const cleanAttrs = attrsWithoutPii(row);
      // 분류 기준 컬럼이 파일에 없으면 groupValue 는 건드리지 않는다.
      const groupPatch = groupKey != null ? { groupValue: groupValueOf(row) } : {};

      await sp
        .update(contactTargets)
        .set({
          attrs: { ...existingAttrs, ...cleanAttrs },
          ...groupPatch,
          updatedAt: new Date(),
        })
        .where(eq(contactTargets.id, targetId));

      // PII 는 컬럼 단위 upsert — 빈 값이면 기존 행 삭제 (스펙: 빈 셀도 덮어씀)
      for (const e of piiEntries) {
        await upsertPiiValue(sp, targetId, e.columnKey, e.fieldType, row[e.columnKey] ?? '');
      }
    }

    /**
     * 키 일치 행 묶음을 한 번에 부분 갱신 (SAVEPOINT 내부에서 호출) — mergeContactRow 와 같은 결과.
     * attrs 는 기존 값에 얕게 병합한 전체를 쓰고, PII 는 칸마다 upsert 또는 삭제를 묶어서 보낸다.
     */
    async function mergeContactChunk(
      sp: typeof tx,
      items: readonly { row: Record<string, string>; targetId: string }[],
      existingAttrsById: Map<string, Record<string, string>>,
    ): Promise<void> {
      const payload = JSON.stringify(
        items.map(({ row, targetId }) => ({
          id: targetId,
          attrs: { ...(existingAttrsById.get(targetId) ?? {}), ...attrsWithoutPii(row) },
          group_value: groupValueOf(row),
        })),
      );
      // 분류 기준 컬럼이 파일에 없으면 group_value 는 건드리지 않는다(행 단위와 같은 규칙).
      const updated = await sp.execute<{ id: string }>(sql`
        UPDATE contact_targets AS t
        SET attrs = v.attrs,
            group_value = ${groupKey != null ? sql`v.group_value` : sql`t.group_value`},
            updated_at = now()
        FROM jsonb_to_recordset(${payload}::jsonb) AS v(id uuid, attrs jsonb, group_value text)
        WHERE t.id = v.id
        RETURNING t.id
      `);
      if (updated.length !== items.length) throw new InternalFailure('contact_targets 병합 UPDATE 실패');

      if (piiEntries.length > 0) {
        const upserts = [];
        const deletes: { contactTargetId: string; columnKey: string }[] = [];
        for (const { row, targetId } of items) {
          for (const e of piiEntries) {
            const planned = planPiiValue(targetId, e.columnKey, e.fieldType, row[e.columnKey] ?? '');
            if (planned) upserts.push(planned);
            else deletes.push({ contactTargetId: targetId, columnKey: e.columnKey });
          }
        }
        await upsertPiiRowsBatch(sp, upserts);
        await deletePiiPairsBatch(sp, deletes);
      }
    }

    if (mode === 'merge') {
      const mergeKeys = mapping.mergeKeys ?? [];
      validateMergeKeys(mergeKeys, headerKeys, piiKeySet);
      const unmatchedPolicy = mapping.unmatchedPolicy ?? 'skip';

      const { existing, existingAttrsById } = await loadExistingContactsTx(tx, surveyId, share);
      const classified = classifyRows(allRows, mergeKeys, existing);
      skippedBreakdown.fileDuplicates = classified.fileDuplicates.length;
      skippedBreakdown.multiMatches = classified.multiMatches.length;
      skippedBreakdown.emptyKeys = classified.emptyKeys.length;

      const matchedItems = classified.matched.flatMap(({ rowIndex, targetId }) => {
        const row = allRows[rowIndex];
        return row ? [{ rowIndex, row, targetId }] : [];
      });
      for (const batch of chunk(matchedItems, CONTACT_WRITE_BATCH_ROWS)) {
        try {
          await tx.transaction(async (sp) => mergeContactChunk(sp, batch, existingAttrsById));
          mergedRows += batch.length;
          continue;
        } catch (e) {
          logger.warn(
            { surveyId, uploadId, firstRowIndex: batch[0]?.rowIndex, size: batch.length, err: e },
            '[ingestContactUpload] 묶음 병합 실패 — 행 단위로 다시 갱신한다',
          );
        }
        for (const { rowIndex, row, targetId } of batch) {
          try {
            await tx.transaction(async (sp) => {
              await mergeContactRow(sp, row, targetId, existingAttrsById.get(targetId) ?? {});
            });
            mergedRows += 1;
          } catch (e) {
            errorRows += 1;
            // attrs/PII 값 로그 금지 — 식별자와 err 만 (err serializer 가 쿼리 params 차단)
            logger.error(
              { surveyId, uploadId, rowIndex, err: e },
              '[ingestContactUpload] merge row 실패',
            );
          }
        }
      }

      const unmatchedItems: { rowIndex: number; row: Record<string, string> }[] = [];
      for (const rowIndex of classified.unmatched) {
        const row = allRows[rowIndex];
        if (!row) continue;
        if (unmatchedPolicy === 'skip') {
          skippedBreakdown.policy += 1;
          continue;
        }
        unmatchedItems.push({ rowIndex, row });
      }
      await insertContactRows(unmatchedItems, '[ingestContactUpload] insert row 실패');
    } else {
      // replace / append 공통: 전 행 INSERT. append+중복검사는 중복 행만 policy 적용.
      const duplicateRowIndexes = new Set<number>();
      if (mode === 'append' && (mapping.mergeKeys?.length ?? 0) > 0) {
        const mergeKeys = mapping.mergeKeys ?? [];
        validateMergeKeys(mergeKeys, headerKeys, piiKeySet);
        // 외주는 자기 담당 범위 안에서만 맞춰 본다 — 범위 밖과 맞추면 건너뛴 수로 남의 명단이 드러난다.
        const { existing } = await loadExistingContactsTx(tx, surveyId, share);
        // append 의 중복 판정은 "기존 명단과의 일치" 만 기준으로 한다 (파일 내 중복 행끼리의
        // 판정은 classifyRows 의 fileDuplicates 우선순위를 따르면 안 됨 — 파일 내 같은 키가
        // 여러 행이어도 기존 명단에 있으면 각 행이 duplicatePolicy 를 따라야 한다).
        const existingTuples = new Set(
          existing
            .map((e) => buildKeyTuple(e.attrs, mergeKeys))
            .filter((t): t is string => t != null),
        );
        allRows.forEach((row, rowIndex) => {
          const tuple = buildKeyTuple(row, mergeKeys);
          if (tuple != null && existingTuples.has(tuple)) {
            duplicateRowIndexes.add(rowIndex);
          }
        });
      }
      const duplicatePolicy = mapping.duplicatePolicy ?? 'skip';

      const insertItems: { rowIndex: number; row: Record<string, string> }[] = [];
      for (const [rowIndex, row] of allRows.entries()) {
        if (duplicateRowIndexes.has(rowIndex) && duplicatePolicy === 'skip') {
          skippedBreakdown.policy += 1;
          continue;
        }
        insertItems.push({ rowIndex, row });
      }
      await insertContactRows(insertItems, '[ingestContactUpload] row 실패');
    }

    const skippedRows =
      skippedBreakdown.policy +
      skippedBreakdown.fileDuplicates +
      skippedBreakdown.multiMatches +
      skippedBreakdown.emptyKeys +
      blankAfterPick;

    // 나눈 링크가 올린 대상은 자기 범위에 — 안 넣으면 올린 업체가 자기 대상을 못 본다.
    if (link) await shareTargetsAddedByLink(tx, link.share, { uploadId });

    await tx
      .update(contactUploads)
      .set({ uploadedRows, mergedRows, errorRows, skippedRows })
      .where(eq(contactUploads.id, upload.id));

    // 스킴 갱신: replace 는 전체 재생성, merge/append 는 신규 컬럼만 append
    // 교체로 다시 만든 스킴에도 발송 주소 순서 · 문자 발송 순서는 이어 붙인다 — 재업로드 한 번에
    // 순서가 열 이름순으로 돌아가면 다음 단체 메일 · 문자가 엉뚱한 주소 · 번호로 나간다.
    // 목록 기본 정렬 열도 같은 이유로 이어 붙인다(같은 이름의 일반 열이 남아 있을 때만).
    // 이어받은 문자 순위가 없고 휴대폰 열이 둘 이상이면 표시 순서대로 미리 채운다(seedSmsOrder).
    const scheme =
      mode === 'replace' || existingScheme == null
        ? carryOverDefaultSort(
            seedSmsOrder(
              carryOverSmsOrder(
                carryOverMailOrder(
                  autoGenerateColumnScheme(headerKeys, mapping, piiKeySet),
                  existingScheme,
                ),
                existingScheme,
              ),
            ),
            existingScheme,
          )
        : appendNewColumnsToScheme(existingScheme, headerKeys, mapping);
    // 외주 업로드는 컬럼 설정을 바꾸지 않는다 — 있는 열에만 썼다.
    if (!link) {
      await tx.update(surveys).set({ contactColumns: scheme }).where(eq(surveys.id, surveyId));
    }

    return {
      uploadId: upload.id,
      uploadedRows,
      mergedRows,
      errorRows,
      skippedRows,
      skippedBreakdown,
      hiddenRowsExcluded: skippedHiddenRows,
      hiddenColumnsExcluded: skippedHiddenColumns,
    };
  });

  return result;
}

/**
 * 매핑 + 헤더키 → 컬럼 스킴 순수 변환. ingestContactUpload 전용 module-private 헬퍼.
 */
/**
 * 마법사가 보낸 레벨 배정 정리 — 유효 PII 컬럼(piiKeySet: 위저드 매핑 + 기존 스킴 잠금
 * 포함) 제외, 유효 레벨(1..4)만, 레벨당 헤더 1개. (UI 가드 우회 API 호출 방어)
 */
function sanitizeGroupLevels(
  groupLevels: Record<string, number> | undefined,
  piiKeySet: ReadonlySet<string>,
): Map<string, GroupLevel> {
  const byLevel = new Map<GroupLevel, string>();
  for (const [key, level] of Object.entries(groupLevels ?? {})) {
    if (piiKeySet.has(key)) continue;
    if (!isGroupLevel(level)) continue;
    if (!byLevel.has(level)) byLevel.set(level, key);
  }
  const byKey = new Map<string, GroupLevel>();
  for (const [level, key] of byLevel.entries()) byKey.set(key, level);
  return byKey;
}

function autoGenerateColumnScheme(
  headerKeys: string[],
  mapping: ContactUploadMapping,
  piiKeySet: ReadonlySet<string>,
): ContactColumnScheme {
  const columns: ContactColumnDef[] = [];
  let order = 1;

  // 시스템 컬럼 (resid 항상 1번, 표시 필수)
  columns.push({
    key: 'resid',
    label: RESID_DEFAULT_LABEL,
    source: 'system.resid',
    order: order++,
  });

  // 모든 헤더 키를 컬럼으로 등록.
  // - piiMapping 에 매핑된 헤더 → source 'pii.<key>' + piiType 명시 → contact_pii 테이블 조인 후 표시
  // - 그 외 → source 'attrs.<key>' → contact_targets.attrs JSONB 에서 표시
  // 사용자가 매핑 모달에서 토글한 키만 hidden:false, 나머지는 hidden:true.
  const selected = new Set(mapping.selectedAttrsKeys);
  const piiMapping = mapping.piiMapping ?? {};
  const labelOverrides = mapping.labelOverrides ?? {};
  const groupLevels = sanitizeGroupLevels(mapping.groupLevels, piiKeySet);

  for (const key of headerKeys) {
    const piiType = piiMapping[key];
    const label = labelOverrides[key] ?? key;
    if (piiType) {
      columns.push({
        key,
        label,
        source: `pii.${key}`,
        order: order++,
        hidden: !selected.has(key),
        piiType,
      });
    } else {
      const level = groupLevels.get(key);
      columns.push({
        key,
        label,
        source: `attrs.${key}`,
        order: order++,
        hidden: !selected.has(key),
        ...(level != null ? { groupLevel: level } : {}),
      });
    }
  }

  // 운영 컬럼 (read 만, 본 슬라이스)
  columns.push({
    key: 'contact_result',
    label: '컨택결과',
    source: 'system.contact_result',
    order: order++,
  });
  columns.push({ key: 'email_count', label: '메일', source: 'system.email_count', order: order++ });
  columns.push({
    key: 'link_click',
    label: LINK_CLICK_COLUMN_LABEL,
    source: 'system.link_click',
    order: order++,
  });
  // 「문자」(최근 문자 상태) — 새로 만드는 기본 스킴에는 보이는 상태로 넣는다. 기존 설문의 스킴은 읽을 때 숨긴
  // 상태로 끼운다(`withSmsStatusColumn`, PRD 「이 PRD 가 정한 것」 8).
  columns.push({
    key: 'sms_status',
    label: SMS_STATUS_COLUMN_LABEL,
    source: 'system.sms_status',
    order: order++,
  });
  columns.push({ key: 'web', label: 'web', source: 'system.web', order: order++ });
  columns.push({
    key: 'contact_owner',
    label: '컨택원',
    source: 'system.contact_owner',
    order: order++,
  });

  return { version: 1, headerRow: mapping.headerRow, columns };
}

const SAMPLE_LIMIT = 50;

/**
 * 위저드 piiMapping 과 기존 스킴 라우팅을 병합한 유효 PII 라우팅.
 * 기존 스킴에 등록된 키는 스킴이 우선 (그릴링 결정 — attrs 평문 유출 차단).
 * 위저드 piiMapping 은 스킴에 없는 신규 컬럼에만 적용된다.
 */
function resolveEffectiveRouting(
  schemeRouting: SchemeRouting,
  mapping: ContactUploadMapping,
  headerKeys: string[],
): { piiEntries: Array<{ columnKey: string; fieldType: PiiFieldType }>; piiKeySet: Set<string> } {
  const piiEntries: Array<{ columnKey: string; fieldType: PiiFieldType }> = [];
  const wizardPii = mapping.piiMapping ?? {};
  for (const key of headerKeys) {
    const schemePii = schemeRouting.piiByKey[key];
    if (schemePii) {
      piiEntries.push({ columnKey: key, fieldType: schemePii });
    } else if (schemeRouting.knownAttrKeys.has(key)) {
      // 기존 attrs 컬럼 — 위저드가 PII 로 지정해도 무시 (스킴 우선)
    } else if (wizardPii[key]) {
      piiEntries.push({ columnKey: key, fieldType: wizardPii[key] });
    }
  }
  return { piiEntries, piiKeySet: new Set(piiEntries.map((e) => e.columnKey)) };
}

/** merge/append 공통: 매칭 키 검증. 반환값 없이 throw 만 한다. */
function validateMergeKeys(
  mergeKeys: string[],
  headerKeys: string[],
  piiKeySet: Set<string>,
): void {
  if (mergeKeys.length === 0) throw new ORPCError('BAD_REQUEST', { message: '매칭 키를 1개 이상 선택해주세요.' });
  for (const key of mergeKeys) {
    if (!headerKeys.includes(key)) {
      throw new ORPCError('BAD_REQUEST', { message: `매칭 키 '${key}' 가 엑셀 헤더에 없습니다.` });
    }
    if (piiKeySet.has(key)) {
      throw new ORPCError('BAD_REQUEST', { message: `개인정보 컬럼 '${key}' 은 매칭 키로 사용할 수 없습니다.` });
    }
  }
}

/** 기존 실컨택 (id + attrs) 로드 — 트랜잭션/전역 db 겸용 */
async function loadExistingContactsTx(
  dbc: DbOrTx,
  surveyId: string,
  share: FieldworkShare,
): Promise<{
  existing: ExistingContactKeyInfo[];
  existingAttrsById: Map<string, Record<string, string>>;
}> {
  // 담당 범위는 맞춰 볼 기존 명단의 경계다 — 계정은 `all` 이라 조건이 붙지 않는다.
  const targets = await dbc
    .select({ id: contactTargets.id, attrs: contactTargets.attrs })
    .from(contactTargets)
    .where(
      and(
        eq(contactTargets.surveyId, surveyId),
        eq(contactTargets.isTest, false),
        shareTargetCondition(share),
      ),
    );
  const existing: ExistingContactKeyInfo[] = targets.map((t) => ({
    targetId: t.id,
    attrs: t.attrs ?? {},
  }));
  return { existing, existingAttrsById: new Map(existing.map((e) => [e.targetId, e.attrs])) };
}

/** 기존 실컨택 (id + attrs) + PII 존재 여부 로드 (matchPreview 전용, 전역 db 사용) */
async function loadExistingContacts(
  surveyId: string,
  share: FieldworkShare,
): Promise<{
  existing: ExistingContactKeyInfo[];
  existingAttrsById: Map<string, Record<string, string>>;
  piiPresenceById: Map<string, Set<string>>;
}> {
  const { existing, existingAttrsById } = await loadExistingContactsTx(db, surveyId, share);

  const piiRows = await db
    .select({ contactTargetId: contactPii.contactTargetId, columnKey: contactPii.columnKey })
    .from(contactPii)
    .innerJoin(contactTargets, eq(contactPii.contactTargetId, contactTargets.id))
    .where(
      and(
        eq(contactTargets.surveyId, surveyId),
        eq(contactTargets.isTest, false),
        shareTargetCondition(share),
      ),
    );

  const piiPresenceById = new Map<string, Set<string>>();
  for (const r of piiRows) {
    const set = piiPresenceById.get(r.contactTargetId) ?? new Set<string>();
    set.add(r.columnKey);
    piiPresenceById.set(r.contactTargetId, set);
  }
  return { existing, existingAttrsById, piiPresenceById };
}

/**
 * 병합/중복검사 dry-run 매칭 미리보기. DB 쓰기 없음.
 * stateless — 적재 시 ingest 가 동일 계산을 재수행하므로 참고용 요약이다.
 */
export async function matchContactUpload(
  input: MatchContactUploadInput,
): Promise<MatchContactUploadResult> {
  return matchContactUploadAs(input, ACCOUNT_UPLOADER);
}

/** 외주 실사 링크의 중복 검사 미리보기 — 추가 모드만, 자기 담당 범위 안에서만 맞춰 본다. */
export async function matchContactUploadByLink(
  input: MatchContactUploadInput,
  link: { linkId: string; share: FieldworkShare },
): Promise<MatchContactUploadResult> {
  return matchContactUploadAs(
    { ...input, mapping: linkUploadMapping(input.mapping) },
    { kind: 'link', ...link },
  );
}

async function matchContactUploadAs(
  input: MatchContactUploadInput,
  uploader: ContactUploader,
): Promise<MatchContactUploadResult> {
  const { surveyId, file, mapping } = input;
  const link = uploader.kind === 'link' ? uploader : null;
  const share = link ? link.share : FIELDWORK_SHARE_ALL;

  if (!link && (await loadOperationsDataScope(surveyId)) === 'test') {
    throw new ORPCError('CONFLICT', { message: '테스트 모드에서는 실제 조사대상자를 업로드할 수 없습니다.' });
  }
  if (mapping.mode !== 'merge' && mapping.mode !== 'append') {
    throw new ORPCError('BAD_REQUEST', { message: '매칭 미리보기는 병합 또는 추가 모드에서만 사용할 수 있습니다.' });
  }
  ensureXlsx(file);

  const buffer = Buffer.from(await file.arrayBuffer());
  const { rows: allRows, rowNumbers } = await parseExcelRows(buffer, {
    sheetName: mapping.sheetName,
    headerRow: mapping.headerRow,
    skipHiddenRows: mapping.skipHiddenRows === true,
    skipHiddenColumns: mapping.skipHiddenColumns === true,
  });
  assertUploadRowLimit(allRows.length, { operation: 'contact_upload_match', surveyId });

  const firstRow = allRows[0];
  let headerKeys = firstRow !== undefined ? Object.keys(firstRow) : [];

  const [surveyRow] = await db
    .select({ contactColumns: surveys.contactColumns })
    .from(surveys)
    .where(eq(surveys.id, surveyId));
  if (link) {
    // 적재와 같은 규칙 — 컬럼 설정에 있는 열만 본다(매칭 키도 그 안에서만).
    const writable = linkWritableColumns(
      normalizeContactColumnScheme(surveyRow?.contactColumns ?? null),
    );
    const known = new Set([...writable.attrKeys, ...writable.piiKeys]);
    headerKeys = headerKeys.filter((k) => known.has(k));
  }
  const schemeRouting = getSchemeRouting(surveyRow?.contactColumns ?? null);
  const { piiKeySet } = resolveEffectiveRouting(schemeRouting, mapping, headerKeys);

  const mergeKeys = mapping.mergeKeys ?? [];
  validateMergeKeys(mergeKeys, headerKeys, piiKeySet);

  const { existing, existingAttrsById, piiPresenceById } = await loadExistingContacts(surveyId, share);
  const classified = classifyRows(allRows, mergeKeys, existing);

  const toSamples = (indices: number[]) =>
    indices.slice(0, SAMPLE_LIMIT).map((rowIndex) => ({
      // 빈 행·숨겨진 행을 건너뛰어 읽으므로 인덱스가 아니라 파서가 준 행 번호를 쓴다.
      excelRow: rowNumbers[rowIndex] ?? mapping.headerRow + 1 + rowIndex,
      keyValues: Object.fromEntries(mergeKeys.map((k) => [k, allRows[rowIndex]?.[k] ?? ''])),
    }));

  return {
    matched: classified.matched.length,
    unmatched: classified.unmatched.length,
    fileDuplicates: classified.fileDuplicates.length,
    multiMatches: classified.multiMatches.length,
    emptyKeys: classified.emptyKeys.length,
    unmatchedSamples: toSamples(classified.unmatched),
    fileDuplicateSamples: toSamples(classified.fileDuplicates),
    multiMatchSamples: toSamples(classified.multiMatches),
    emptyKeySamples: toSamples(classified.emptyKeys),
    emptyOverwrites: countEmptyOverwrites(
      allRows,
      classified.matched,
      headerKeys,
      existingAttrsById,
      piiPresenceById,
      piiKeySet,
    ),
  };
}
