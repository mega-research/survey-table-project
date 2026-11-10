import 'server-only';

import ExcelJS from 'exceljs';

import { type OptoutImportFileKind, splitOptoutTextRows } from '@/lib/sms/optout-number';

/**
 * 수신거부 번호 들여오기 파일을 표(행 × 칸 글자)로 읽는다. 어느 열이 번호인지는 묻지 않는다 —
 * 고르는 일은 순수 규칙(`lib/sms/optout-number` `pickOptoutColumnValues`)의 몫이다.
 *
 * 엑셀은 값이 있는 첫 시트만 읽는다. 칸 글자는 사람이 보는 값이다 — 숫자 칸은 그 숫자의 글자,
 * 수식 칸은 계산 결과, 서식이 섞인 칸은 이어 붙인 글자.
 *
 * 읽은 값은 번호 평문이다. 이 모듈은 아무것도 로그에 남기지 않고, 읽지 못한 파일의 오류에도
 * 파일 내용을 싣지 않는다.
 */

/** 파일을 읽지 못했다 — 담당자에게 그대로 보이는 문구를 담는다. */
export class SmsOptoutFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmsOptoutFileError';
  }
}

export const SMS_OPTOUT_FILE_UNREADABLE =
  '파일을 읽을 수 없습니다. 파일이 손상됐거나 xlsx 형식이 아닐 수 있습니다. 엑셀에서 열어 「다른 이름으로 저장」(.xlsx)한 뒤 다시 올려 주세요.';

function cellText(cell: ExcelJS.Cell): string {
  try {
    return (cell.text ?? '').trim();
  } catch {
    // 값 모양이 깨진 칸(exceljs 의 text 접근자가 던진다)은 빈 칸으로 본다
    return '';
  }
}

async function readXlsxRows(buffer: ArrayBuffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new SmsOptoutFileError(SMS_OPTOUT_FILE_UNREADABLE);
  }
  for (const sheet of workbook.worksheets) {
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        cells[colNumber - 1] = cellText(cell);
      });
      // 빈 자리(sparse)를 빈 글자로 채운다
      rows.push(Array.from(cells, (cell) => cell ?? ''));
    });
    if (rows.some((row) => row.some((cell) => cell !== ''))) return rows;
  }
  return [];
}

/** 파일 내용을 행 × 칸 글자로. 값이 하나도 없으면 빈 배열. */
export async function readOptoutFileRows(
  buffer: ArrayBuffer,
  kind: OptoutImportFileKind,
): Promise<string[][]> {
  if (kind === 'xlsx') return readXlsxRows(buffer);
  // 번호는 숫자 · 기호뿐이라 인코딩(EUC-KR 로 저장된 csv)이 달라도 읽힌다 — 깨지는 것은 머리 글자뿐이다.
  return splitOptoutTextRows(new TextDecoder('utf-8').decode(buffer));
}
