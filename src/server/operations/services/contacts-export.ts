import 'server-only';

import ExcelJS from 'exceljs';
import { and, inArray } from 'drizzle-orm';

import { db } from '@/db';
import { logger } from '@/lib/logger';
import { contactPii } from '@/db/schema';
import { decryptPii } from '@/lib/crypto/aes';
import { resolveSmsMobileOrder } from '@/lib/contacts/sms-mobile-order';

import {
  formatExportCell,
  resolveExportColumns,
  type ContactExportRowData,
  type DownloadCandidateOptions,
  type ExportColumn,
} from '@/lib/operations/contacts-export-format';
import type { OperationsDataScope } from '@/server/data-scope';
import { type FieldworkShare, withoutShareColumn } from '@/server/fieldwork-share-scope';
import {
  getContactColumnScheme,
  listContactsForExport,
  MAX_CONTACT_EXPORT_ROWS,
} from '@/server/read-models/contacts';

/** inArray 파라미터 폭주 방지용 청크 크기 */
const PII_QUERY_CHUNK = 5000;

/**
 * 선택된 PII 컬럼들을 대상 전체에 대해 일괄 복호화.
 * 반환: contactTargetId → (columnKey → 평문). 복호화 실패 항목은 빈 문자열.
 */
export async function decryptPiiForExport(
  targetIds: string[],
  columnKeys: string[],
): Promise<Map<string, Record<string, string>>> {
  const result = new Map<string, Record<string, string>>();
  if (targetIds.length === 0 || columnKeys.length === 0) return result;

  let failedCount = 0;
  for (let i = 0; i < targetIds.length; i += PII_QUERY_CHUNK) {
    const chunk = targetIds.slice(i, i + PII_QUERY_CHUNK);
    const rows = await db
      .select({
        contactTargetId: contactPii.contactTargetId,
        columnKey: contactPii.columnKey,
        cipher: contactPii.cipher,
      })
      .from(contactPii)
      .where(
        and(
          inArray(contactPii.contactTargetId, chunk),
          inArray(contactPii.columnKey, columnKeys),
        ),
      );

    for (const row of rows) {
      let plain = '';
      try {
        plain = decryptPii(row.cipher);
      } catch {
        // 키 로테이션 등으로 복호화 실패 — 행 전체를 죽이지 않고 빈 값 처리
        plain = '';
        failedCount += 1;
      }
      const entry = result.get(row.contactTargetId) ?? {};
      entry[row.columnKey] = plain;
      result.set(row.contactTargetId, entry);
    }
  }
  if (failedCount > 0) {
    // cipher/평문/대상 id 는 로그 금지 — 건수만 남긴다 (키 로테이션 사고 탐지용)
    logger.error({ failedCount }, 'decryptPiiForExport: 복호화 실패');
  }
  return result;
}

/** 선택 컬럼 라벨 헤더(볼드) + 포맷된 데이터 행으로 단일 시트 워크북 생성 */
export function buildContactsExportWorkbook(
  columns: ExportColumn[],
  rows: ContactExportRowData[],
  inviteBaseUrl: string,
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  const ws = workbook.addWorksheet('조사 대상');

  const header = ws.addRow(columns.map((c) => c.label));
  header.font = { bold: true };

  for (const row of rows) {
    ws.addRow(columns.map((c) => formatExportCell(c.source, row, inviteBaseUrl)));
  }
  return workbook;
}

/** 다운로드 한 번의 결과 — 파일이거나, 사용자가 고칠 수 있는 거부(400) 하나. */
export type ContactsExportFile =
  | { kind: 'file'; buffer: ArrayBuffer; filename: string; columnCount: number; rowCount: number }
  | { kind: 'rejected'; message: string };

/**
 * 조사 대상 명단 엑셀 — 내부 콘솔(`/api/surveys/[id]/contacts/export`)과 외주 실사 링크 콘솔
 * (`/fw/<token>/operations/contacts/export`)이 함께 쓰는 본문 (2026-12-03).
 *
 * 두 주소가 갈리는 것은 **관문과 주체**뿐이고, 무엇을 받는가는 여기 넘기는 세 값이 정한다 —
 * 파티션(`scope`, 외부 주체는 언제나 real), 담당 범위(`share`, 나눈 외주 링크는 자기 대상만),
 * 열 후보(`candidateOptions`, 외주는 메일 열·숨긴 열 없음). 열 후보는 화면 다이얼로그가 넘긴 것과
 * 같은 규칙으로 서버가 다시 거른다 — 주소의 `cols` 로 화면에 없는 열을 받아 가지 못한다.
 */
export async function buildContactsExportFile(args: {
  surveyId: string;
  scope: OperationsDataScope;
  share: FieldworkShare;
  requestedColumns: string[];
  candidateOptions: DownloadCandidateOptions;
}): Promise<ContactsExportFile> {
  const { surveyId, scope, share, requestedColumns, candidateOptions } = args;
  const scheme = withoutShareColumn(await getContactColumnScheme(surveyId, scope), share);
  if (!scheme) {
    return { kind: 'rejected', message: '컬럼 스킴이 없습니다. 명단을 먼저 업로드하세요.' };
  }

  const columns = resolveExportColumns(requestedColumns, scheme, candidateOptions);
  if (columns.length === 0) return { kind: 'rejected', message: '선택된 컬럼이 없습니다.' };

  // 「문자」 열은 고른 경우에만 식을 돌린다 — 후보 번호 칸은 그 파티션 스킴의 문자 발송 순서다.
  const sourceRows = await listContactsForExport(
    surveyId,
    scope,
    share,
    columns.some((c) => c.source === 'system.sms_status')
      ? { smsStatus: { order: resolveSmsMobileOrder(scheme) } }
      : {},
  );
  if (sourceRows.length > MAX_CONTACT_EXPORT_ROWS) {
    return {
      kind: 'rejected',
      message: `다운로드 상한(${MAX_CONTACT_EXPORT_ROWS.toLocaleString('ko-KR')}건)을 초과했습니다.`,
    };
  }

  // 선택된 PII 컬럼만 일괄 복호화
  const piiColumnKeys = columns
    .filter((c) => c.source.startsWith('pii.'))
    .map((c) => c.source.slice('pii.'.length));
  const piiMap = await decryptPiiForExport(
    sourceRows.map((r) => r.id),
    piiColumnKeys,
  );

  const inviteBaseUrl = (process.env['NEXT_PUBLIC_APP_URL'] ?? '').replace(/\/+$/, '');
  const rows = sourceRows.map((r) => ({
    resid: r.resid,
    attrs: r.attrs,
    piiPlain: piiMap.get(r.id) ?? {},
    latestResultCode: r.latestResultCode,
    latestAttemptNo: r.latestAttemptNo,
    latestMailStatus: r.latestMailStatus,
    linkClick: r.linkClick,
    latestSmsStatus: r.latestSmsStatus ?? null,
    progressPct: r.progressPct,
    responseStatus: r.responseStatus,
    inviteCode: r.inviteCode,
  }));

  const workbook = buildContactsExportWorkbook(columns, rows, inviteBaseUrl);
  const buffer = await workbook.xlsx.writeBuffer();
  // Content-Disposition 은 ByteString 만 허용 — 한글은 퍼센트 인코딩 (기존 export 라우트 관행)
  const dateSlice = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return {
    kind: 'file',
    buffer: buffer as ArrayBuffer,
    filename: `${encodeURIComponent('조사대상')}_${dateSlice}.xlsx`,
    columnCount: columns.length,
    rowCount: sourceRows.length,
  };
}
