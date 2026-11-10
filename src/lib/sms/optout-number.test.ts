import { describe, expect, it } from 'vitest';

import {
  SMS_OPTOUT_IMPORT_MAX_BYTES,
  SMS_OPTOUT_SOURCE_LABEL,
  collectOptoutNumbers,
  formatOptoutImportResult,
  normalizeOptoutNumber,
  optoutImportFileProblem,
  pickOptoutColumnValues,
  splitOptoutTextRows,
} from './optout-number';

describe('normalizeOptoutNumber — 수신거부 번호는 숫자만 남긴 휴대폰 번호다', () => {
  it('하이픈 · 공백 · 괄호를 걷고 숫자만 남긴다', () => {
    expect(normalizeOptoutNumber('010-0000-0001')).toBe('01000000001');
    expect(normalizeOptoutNumber(' 010 0000 0002 ')).toBe('01000000002');
    expect(normalizeOptoutNumber('010.0000.0003')).toBe('01000000003');
  });

  it('엑셀이 숫자로 바꿔 앞의 0 이 떨어진 번호를 되살린다', () => {
    expect(normalizeOptoutNumber('1000000004')).toBe('01000000004');
    expect(normalizeOptoutNumber('110000005')).toBe('0110000005');
  });

  it('국가번호 82 가 붙은 번호를 국내 모양으로 바꾼다', () => {
    expect(normalizeOptoutNumber('+82 10-0000-0006')).toBe('01000000006');
    expect(normalizeOptoutNumber('821000000007')).toBe('01000000007');
  });

  it('휴대폰 번호가 아니면 null — 일반 전화 · 080 · 자릿수가 틀린 값 · 글자', () => {
    expect(normalizeOptoutNumber('02-000-0000')).toBeNull();
    expect(normalizeOptoutNumber('080-500-4233')).toBeNull();
    expect(normalizeOptoutNumber('010-0000-000')).toBeNull();
    expect(normalizeOptoutNumber('010-0000-00011')).toBeNull();
    expect(normalizeOptoutNumber('수신거부번호')).toBeNull();
    expect(normalizeOptoutNumber('')).toBeNull();
  });
});

describe('collectOptoutNumbers — 값 목록을 넣을 번호 · 겹친 값 · 번호 아닌 값으로 가른다', () => {
  it('같은 번호는 표기가 달라도 한 번만 넣고 나머지는 겹친 값으로 센다', () => {
    const result = collectOptoutNumbers([
      '010-0000-0001',
      '01000000001',
      '1000000001',
      '010-0000-0002',
    ]);
    expect(result.numbers).toEqual(['01000000001', '01000000002']);
    expect(result.duplicateCount).toBe(2);
    expect(result.invalidCount).toBe(0);
  });

  it('번호가 아닌 값은 따로 세고 빈 값은 세지 않는다', () => {
    const result = collectOptoutNumbers(['010-0000-0001', '02-000-0000', '없음', '', '   ']);
    expect(result.numbers).toEqual(['01000000001']);
    expect(result.invalidCount).toBe(2);
    expect(result.duplicateCount).toBe(0);
  });
});

describe('pickOptoutColumnValues — 표에서 번호가 든 열을 찾는다', () => {
  it('휴대폰 번호가 가장 많은 열을 고르고 그 위의 머리 행은 뺀다', () => {
    const rows = [
      ['순번', '수신거부번호', '등록일'],
      ['1', '010-0000-0001', '2026-01-02'],
      ['2', '010-0000-0002', '2026-01-03'],
      ['3', '02-000-0000', '2026-01-04'],
      ['4', '', '2026-01-05'],
    ];
    expect(pickOptoutColumnValues(rows)).toEqual(['010-0000-0001', '010-0000-0002', '02-000-0000']);
  });

  it('머리 행이 없는 한 열짜리 목록도 그대로 읽는다', () => {
    expect(pickOptoutColumnValues([['01000000001'], ['01000000002']])).toEqual([
      '01000000001',
      '01000000002',
    ]);
  });

  it('번호 열이 둘이면 번호가 더 많은 쪽, 같으면 왼쪽 열이다', () => {
    const rows = [
      ['발신번호', '수신번호'],
      ['010-0000-0009', '010-0000-0001'],
      ['', '010-0000-0002'],
    ];
    expect(pickOptoutColumnValues(rows)).toEqual(['010-0000-0001', '010-0000-0002']);
    expect(
      pickOptoutColumnValues([
        ['010-0000-0001', '010-0000-0003'],
        ['010-0000-0002', '010-0000-0004'],
      ]),
    ).toEqual(['010-0000-0001', '010-0000-0002']);
  });

  it('휴대폰 번호가 하나도 없으면 값이 있는 첫 열을 통째로 돌려준다 — 번호 아님으로 세게', () => {
    expect(pickOptoutColumnValues([['전화'], ['02-000-0000'], ['031-000-0000']])).toEqual([
      '전화',
      '02-000-0000',
      '031-000-0000',
    ]);
    expect(pickOptoutColumnValues([])).toEqual([]);
    expect(pickOptoutColumnValues([['', ''], ['']])).toEqual([]);
  });
});

describe('splitOptoutTextRows — csv · txt 를 행과 칸으로 나눈다', () => {
  it('줄마다 쉼표 · 탭 · 세미콜론으로 칸을 나누고 따옴표를 걷는다', () => {
    expect(splitOptoutTextRows('번호,등록일\r\n"010-0000-0001",2026-01-02\n010-0000-0002\t메모\n')).toEqual([
      ['번호', '등록일'],
      ['010-0000-0001', '2026-01-02'],
      ['010-0000-0002', '메모'],
    ]);
  });

  it('빈 줄은 버리고 파일 머리의 BOM 을 걷는다', () => {
    expect(splitOptoutTextRows('﻿010-0000-0001\n\n\n010-0000-0002')).toEqual([
      ['010-0000-0001'],
      ['010-0000-0002'],
    ]);
  });
});

describe('optoutImportFileProblem — 들여올 수 있는 파일인가', () => {
  it('xlsx · csv · txt 만 받는다', () => {
    expect(optoutImportFileProblem('거부목록.xlsx', 10)).toBeNull();
    expect(optoutImportFileProblem('거부목록.CSV', 10)).toBeNull();
    expect(optoutImportFileProblem('거부목록.txt', 10)).toBeNull();
    expect(optoutImportFileProblem('거부목록.xls', 10)).toMatch(/xlsx/);
    expect(optoutImportFileProblem('거부목록.hwp', 10)).toMatch(/xlsx/);
  });

  it('빈 파일과 너무 큰 파일을 거부한다', () => {
    expect(optoutImportFileProblem('a.xlsx', 0)).toMatch(/비어/);
    expect(optoutImportFileProblem('a.xlsx', SMS_OPTOUT_IMPORT_MAX_BYTES + 1)).toMatch(/너무 큽니다/);
  });
});

describe('화면 글자', () => {
  it('들여오기 결과는 「새로 N · 이미 있음 N · 번호 아님 N」이다', () => {
    expect(formatOptoutImportResult({ added: 1200, existing: 3, invalid: 0 })).toBe(
      '새로 1,200 · 이미 있음 3 · 번호 아님 0',
    );
  });

  it('출처 셋에 글자가 있다', () => {
    expect(SMS_OPTOUT_SOURCE_LABEL).toEqual({
      import: '엑셀 들여오기',
      solapi_080: '솔라피 080',
      send_result: '발송 결과',
    });
  });
});
