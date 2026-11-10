/**
 * 문자 수신거부 번호 — 들여오기 · 찾기의 순수 규칙(DB · 암호화 없음).
 *
 * 수신거부 번호는 **번호 단위 · 전사 공통**이다. 대조는 `contact_pii` 와 같은 blind index(숫자만 남긴
 * 휴대폰 번호)로 하므로, 목록에 넣기 전에 표기를 한 모양으로 맞추는 일이 이 모듈의 몫이다.
 * 서버(들여오기 · 찾기)와 화면(파일 검사 · 결과 글자)이 같이 쓴다.
 */
import type { SmsOptoutSource } from '@/shared/contracts/sms';

import { isMobileNumber, normalizePhoneDigits } from './send-number';

/**
 * 값 하나를 수신거부 번호(숫자만 남긴 국내 휴대폰 번호)로. 휴대폰 번호가 아니면 null.
 *
 * 엑셀을 거친 번호는 표기가 흔들린다 — 숫자 칸으로 바뀌어 앞의 0 이 떨어지거나(`1012345678`),
 * 국가번호가 붙어 온다(`+82 10-…`). 둘은 되살려 같은 번호로 본다. 그 밖(일반 전화 · 080 ·
 * 자릿수가 틀린 값)은 번호 아님이다 — 문자는 휴대폰 번호로만 나간다.
 */
export function normalizeOptoutNumber(value: string): string | null {
  let digits = normalizePhoneDigits(value);
  if (!digits) return null;
  // 국가번호 82 + 0 을 뗀 번호(8210…) → 010…
  if (/^821[016789]\d{7,8}$/.test(digits)) digits = `0${digits.slice(2)}`;
  // 앞의 0 이 떨어진 번호(10…) → 010…
  else if (/^1[016789]\d{7,8}$/.test(digits)) digits = `0${digits}`;
  return isMobileNumber(digits) ? digits : null;
}

export interface OptoutNumberCollection {
  /** 넣을 번호 — 숫자만, 겹치지 않게, 처음 나온 순서 */
  numbers: string[];
  /** 같은 번호가 또 나온 횟수 */
  duplicateCount: number;
  /** 값은 있으나 휴대폰 번호가 아닌 칸 수 */
  invalidCount: number;
}

/** 값 목록을 넣을 번호 · 겹친 값 · 번호 아닌 값으로 가른다. 빈 값은 세지 않는다. */
export function collectOptoutNumbers(values: readonly string[]): OptoutNumberCollection {
  const seen = new Set<string>();
  let duplicateCount = 0;
  let invalidCount = 0;
  for (const value of values) {
    if (!value.trim()) continue;
    const number = normalizeOptoutNumber(value);
    if (number === null) {
      invalidCount++;
      continue;
    }
    if (seen.has(number)) duplicateCount++;
    else seen.add(number);
  }
  return { numbers: [...seen], duplicateCount, invalidCount };
}

/**
 * 표(행 × 칸)에서 번호가 든 열의 값들. 열 모양을 묻지 않는다 — 휴대폰 번호가 가장 많은 열을
 * 고르고(같으면 왼쪽), 그 열에서 첫 번호보다 위에 있는 칸(머리 행)은 뺀다. 빈 칸은 싣지 않는다.
 *
 * 휴대폰 번호가 한 칸도 없으면 값이 있는 첫 열을 통째로 돌려준다 — 「번호 아님 N」으로 세어
 * 엉뚱한 파일을 올렸다는 것이 결과에 드러나게 한다.
 */
export function pickOptoutColumnValues(rows: readonly (readonly string[])[]): string[] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  let best = -1;
  let bestCount = 0;
  let firstNonEmpty = -1;
  for (let col = 0; col < width; col++) {
    let count = 0;
    let hasValue = false;
    for (const row of rows) {
      const cell = row[col] ?? '';
      if (!cell.trim()) continue;
      hasValue = true;
      if (normalizeOptoutNumber(cell) !== null) count++;
    }
    if (hasValue && firstNonEmpty < 0) firstNonEmpty = col;
    if (count > bestCount) {
      best = col;
      bestCount = count;
    }
  }

  const column = best >= 0 ? best : firstNonEmpty;
  if (column < 0) return [];
  const cells = rows.map((row) => row[column] ?? '');
  const start = best >= 0 ? cells.findIndex((cell) => normalizeOptoutNumber(cell) !== null) : 0;
  return cells.slice(start).filter((cell) => cell.trim() !== '');
}

/** csv · txt 글자를 행과 칸으로. 줄마다 쉼표 · 탭 · 세미콜론으로 나누고 칸을 감싼 따옴표를 걷는다. */
export function splitOptoutTextRows(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    if (!line.trim()) continue;
    rows.push(line.split(/[,;\t]/).map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim()));
  }
  return rows;
}

/** 들여오기 파일 크기 상한 — 서버리스 함수의 요청 본문 한도(4.5MB) 아래로 둔다. 번호 20만 개 csv 가 3MB 남짓이다. */
export const SMS_OPTOUT_IMPORT_MAX_BYTES = 4 * 1024 * 1024;
/** 한 번에 들여오는 번호 수 상한 */
export const SMS_OPTOUT_IMPORT_MAX_NUMBERS = 200_000;
/** 화면의 파일 고르기 창이 받는 확장자 */
export const SMS_OPTOUT_IMPORT_ACCEPT = '.xlsx,.csv,.txt';

export type OptoutImportFileKind = 'xlsx' | 'text';

/** 파일 이름으로 읽는 방식을 정한다. 받지 않는 형식이면 null. */
export function optoutImportFileKind(fileName: string): OptoutImportFileKind | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) return 'text';
  return null;
}

/** 들여올 수 없는 파일이면 그 이유, 아니면 null. 화면(고른 직후)과 서버가 같은 문구를 쓴다. */
export function optoutImportFileProblem(fileName: string, size: number): string | null {
  if (optoutImportFileKind(fileName) === null) {
    return '엑셀 .xlsx 또는 .csv · .txt 파일만 들여올 수 있습니다. 옛 엑셀(.xls)은 .xlsx 로 다시 저장해 주세요.';
  }
  if (size <= 0) return '파일이 비어 있습니다.';
  if (size > SMS_OPTOUT_IMPORT_MAX_BYTES) {
    return `파일이 너무 큽니다. 최대 ${Math.round(SMS_OPTOUT_IMPORT_MAX_BYTES / 1024 / 1024)}MB 까지 들여올 수 있습니다.`;
  }
  return null;
}

export interface OptoutImportResult {
  /** 새로 들어간 번호 */
  added: number;
  /** 이미 목록에 있던 번호(파일 안에서 겹친 값 포함) */
  existing: number;
  /** 휴대폰 번호가 아닌 값 */
  invalid: number;
}

const count = (n: number) => n.toLocaleString('ko-KR');

/** 들여오기 결과 한 줄 — 「새로 N · 이미 있음 N · 번호 아님 N」 */
export function formatOptoutImportResult(result: OptoutImportResult): string {
  return `새로 ${count(result.added)} · 이미 있음 ${count(result.existing)} · 번호 아님 ${count(result.invalid)}`;
}

/** 출처 글자 */
export const SMS_OPTOUT_SOURCE_LABEL: Record<SmsOptoutSource, string> = {
  import: '엑셀 들여오기',
  solapi_080: '솔라피 080',
  send_result: '발송 결과',
};

/**
 * 지우기 전에 보이는 안내 — 우리 목록에서 지워도 솔라피 쪽 차단은 남는다. 솔라피 080 목록은 날마다
 * 다시 가져오므로 거기 남은 번호는 이 목록에도 되돌아온다.
 */
export const SMS_OPTOUT_REMOVE_NOTICE =
  '여기서 지워도 솔라피 080 에 남아 있으면 솔라피가 계속 거릅니다. 그런 번호는 다음 날 080 목록을 가져올 때 이 목록에도 다시 들어옵니다.';

/** 메일 수신거부와 섞지 않는다는 안내 */
export const SMS_OPTOUT_CHANNEL_NOTICE =
  '번호 단위 · 전사 공통입니다 — 여기 있는 번호는 모든 설문의 문자 발송에서 빠집니다. 메일 수신거부와는 따로라서, 메일을 수신거부한 대상에게도 문자는 가고 문자를 수신거부한 번호의 대상에게도 메일은 갑니다.';
