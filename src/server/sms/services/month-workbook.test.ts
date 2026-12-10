import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import type { SmsMonthSummary, SmsUsageCounts } from '@/shared/contracts/sms-io';

import {
  SMS_SURVEY_SHEET_NAME,
  SMS_TEAM_SHEET_NAME,
  buildSmsMonthWorkbook,
  smsMonthWorkbookFilename,
} from './month-workbook';

/**
 * 문자 비용 엑셀(PRD §8) — 숫자는 화면과 같은 달 요약(`computeSmsMonthSummary`)을 옮길 뿐이다.
 * 확정 달은 확정 표의 고정 숫자(요약이 이미 그것이다), 아니면 지금 계산 + 잠정 표시.
 */

const zero: SmsUsageCounts = {
  sent: 0,
  deliveredRcs: 0,
  deliveredLms: 0,
  failed: 0,
  chargedFailed: 0,
  testSent: 0,
  resultPending: 0,
  costKrw: 0,
  provisionalBatches: 0,
  averageUnitPriceKrw: null,
};

const GENERATED_AT = new Date('2026-12-10T03:00:00Z');

function summary(over: Partial<SmsMonthSummary> = {}): SmsMonthSummary {
  return {
    monthKey: '2026-11',
    monthStart: new Date('2026-10-31T15:00:00Z'),
    monthEnd: new Date('2026-11-30T15:00:00Z'),
    startLabel: '2026-11-01',
    endLabel: '2026-11-30',
    isCurrent: false,
    teams: [
      {
        teamId: 't1',
        name: '1팀',
        archived: false,
        ...zero,
        sent: 4210,
        deliveredRcs: 2560,
        deliveredLms: 1500,
        failed: 150,
        chargedFailed: 3,
        testSent: 20,
        costKrw: 183_900,
        provisionalBatches: 2,
        averageUnitPriceKrw: 44.25,
      },
      { teamId: 't3', name: '3팀', archived: true, ...zero, sent: 880, deliveredLms: 860, failed: 20, costKrw: 39_400, averageUnitPriceKrw: 44.8 },
    ],
    unassigned: {
      ...zero,
      sent: 120,
      deliveredLms: 116,
      failed: 4,
      costKrw: 5_400,
      averageUnitPriceKrw: 45,
      surveys: [{ surveyId: 's9', title: '공공기관 고객만족도', sent: 120 }],
    },
    total: {
      ...zero,
      sent: 5210,
      deliveredRcs: 2560,
      deliveredLms: 2476,
      failed: 174,
      chargedFailed: 3,
      testSent: 20,
      resultPending: 0,
      costKrw: 228_700,
      provisionalBatches: 2,
      averageUnitPriceKrw: 44.4,
    },
    pendingBatches: 3,
    overdueBatches: 1,
    campaigns: [
      {
        campaignId: 'c5',
        surveyId: 's1',
        surveyTitle: '2026 중소기업 실태조사',
        surveyDeleted: false,
        teamName: '1팀',
        kind: 'bulk',
        runNumber: 5,
        isTest: false,
        status: 'completed',
        firstSentAt: new Date('2026-11-29T01:00:00Z'),
        sent: 4000,
        costKrw: 175_000,
        provisional: true,
        provisionalBatches: 2,
      },
      {
        campaignId: 'c7',
        surveyId: 's7',
        surveyTitle: '지난 조사',
        surveyDeleted: true,
        teamName: '3팀',
        kind: 'bulk',
        runNumber: 1,
        isTest: false,
        status: 'completed',
        firstSentAt: new Date('2026-11-10T01:00:00Z'),
        sent: 880,
        costKrw: 39_400,
        provisional: false,
        provisionalBatches: 0,
      },
    ],
    surveys: [
      { surveyId: 's1', surveyTitle: '2026 중소기업 실태조사', teamId: 't1', teamName: '1팀', bulkSent: 4000, singleSent: 10, fallbackSent: 200, testSent: 20, failed: 150, chargedFailed: 3, sent: 4210, costKrw: 183_900, provisional: true },
      { surveyId: 's9', surveyTitle: '공공기관 고객만족도', teamId: null, teamName: null, bulkSent: 120, singleSent: 0, fallbackSent: 0, testSent: 0, failed: 4, chargedFailed: 0, sent: 120, costKrw: 5_400, provisional: false },
      { surveyId: 's7', surveyTitle: '지난 조사', teamId: 't3', teamName: '3팀', bulkSent: 880, singleSent: 0, fallbackSent: 0, testSent: 0, failed: 20, chargedFailed: 0, sent: 880, costKrw: 39_400, provisional: false },
    ],
    canConfirm: false,
    confirmBlock: 'pending_batches',
    settlement: null,
    ...over,
  };
}

function settledSummary(): SmsMonthSummary {
  const base = summary();
  return {
    ...base,
    monthKey: '2026-10',
    startLabel: '2026-10-01',
    endLabel: '2026-10-31',
    teams: [{ ...base.teams[0]!, provisionalBatches: 0, costKrw: 131_200, sent: 2950 }],
    unassigned: { ...zero, surveys: [] },
    total: { ...base.total, sent: 2950, costKrw: 131_200, provisionalBatches: 0 },
    pendingBatches: 0,
    overdueBatches: 0,
    campaigns: [],
    surveys: [
      { surveyId: 's1', surveyTitle: '2026 중소기업 실태조사', teamId: 't1', teamName: '1팀', bulkSent: 2700, singleSent: 40, fallbackSent: 200, testSent: 8, failed: 90, chargedFailed: 2, sent: 2940, costKrw: 130_800, provisional: false },
      // 확정 뒤 지운 설문 — 요약이 id 를 비운다
      { surveyId: null, surveyTitle: '지운 조사', teamId: 't1', teamName: '1팀', bulkSent: 10, singleSent: 0, fallbackSent: 0, testSent: 0, failed: 0, chargedFailed: 0, sent: 10, costKrw: 400, provisional: false },
    ],
    canConfirm: false,
    confirmBlock: 'already_confirmed',
    settlement: {
      id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8',
      confirmedAt: new Date('2026-11-04T01:12:00Z'),
      confirmedByEmail: 'admin@example.com',
      isLatestConfirmed: true,
    },
  };
}

/** 시트를 [첫 칸 글자 → 그 줄 값 배열] 로 읽는다(첫 칸이 비지 않은 줄만). */
function rowsByLabel(ws: ExcelJS.Worksheet): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  ws.eachRow((row) => {
    const values = (row.values as unknown[]).slice(1);
    const label = values[0];
    if (typeof label === 'string' && !out.has(label)) out.set(label, values);
  });
  return out;
}

function headerOf(ws: ExcelJS.Worksheet, firstCell: string): unknown[] {
  let header: unknown[] | null = null;
  ws.eachRow((row) => {
    const values = (row.values as unknown[]).slice(1);
    if (header === null && values[0] === firstCell && typeof values[1] === 'string') header = values;
  });
  if (!header) throw new Error(`머리 줄 없음: ${firstCell}`);
  return header;
}

async function roundTrip(wb: ExcelJS.Workbook): Promise<ExcelJS.Workbook> {
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(await wb.xlsx.writeBuffer());
  return loaded;
}

describe('문자 비용 엑셀 — 워크북', () => {
  it('시트는 「팀별 사용량」 · 「설문별 통수」 두 개이고 파일 이름은 달로 짓는다', async () => {
    const wb = await roundTrip(buildSmsMonthWorkbook(summary(), { generatedAt: GENERATED_AT }));
    expect(wb.worksheets.map((w) => w.name)).toEqual([SMS_TEAM_SHEET_NAME, SMS_SURVEY_SHEET_NAME]);
    expect(SMS_TEAM_SHEET_NAME).toBe('팀별 사용량');
    expect(SMS_SURVEY_SHEET_NAME).toBe('설문별 통수');
    expect(smsMonthWorkbookFilename(summary())).toBe('문자비용정산_2026-11.xlsx');
  });

  it('팀별 사용량 — 화면 표의 열 + 결과 대기, 해산 · 잠정 표시, 미배정 · 합계 줄, 미확정 · 잠정 안내', async () => {
    const wb = await roundTrip(buildSmsMonthWorkbook(summary(), { generatedAt: GENERATED_AT }));
    const ws = wb.getWorksheet(SMS_TEAM_SHEET_NAME)!;
    expect(headerOf(ws, '팀')).toEqual([
      '팀',
      '보낸 통수',
      '받음 RCS',
      '받음 LMS',
      '실패',
      '그중 테스트',
      '결과 대기',
      '실제 비용',
      '평균 단가',
      '비고',
    ]);
    const rows = rowsByLabel(ws);
    expect(rows.get('달')?.[1]).toBe('2026년 11월 (2026-11-01 ~ 2026-11-30, 한국 시간)');
    expect(String(rows.get('확정')?.[1])).toContain('미확정');
    expect(String(rows.get('잠정')?.[1])).toContain('3');
    expect(String(rows.get('잠정')?.[1])).toContain('과금 미정 1');

    expect(rows.get('1팀')?.slice(0, 9)).toEqual([
      '1팀',
      4210,
      2560,
      1500,
      150,
      20,
      // 결과 대기 = 보냄 − (받음 RCS + 받음 LMS + 실패)
      0,
      183_900,
      44.25,
    ]);
    expect(String(rows.get('1팀')?.[9])).toContain('잠정 2묶음');
    expect(rows.get('3팀')?.[9]).toBe('해산');
    expect(rows.get('미배정')?.slice(0, 2)).toEqual(['미배정', 120]);
    expect(rows.get('합계')?.slice(0, 8)).toEqual(['합계', 5210, 2560, 2476, 174, 20, 0, 228_700]);
    expect(String(rows.get('합계')?.[9])).toContain('잠정 3묶음');
  });

  it('결과 대기가 있으면 줄마다 그 칸에 통수가 들어간다', async () => {
    const s = summary();
    s.teams[1] = { ...s.teams[1]!, resultPending: 7 };
    s.total = { ...s.total, resultPending: 7 };
    const wb = await roundTrip(buildSmsMonthWorkbook(s, { generatedAt: GENERATED_AT }));
    const rows = rowsByLabel(wb.getWorksheet(SMS_TEAM_SHEET_NAME)!);
    expect(rows.get('3팀')?.[6]).toBe(7);
    expect(rows.get('합계')?.[6]).toBe(7);
  });

  it('설문별 통수 — 종류 · 테스트 · 실패 · 그중 과금 실패 · 합 · 금액 · 잠정 여부, 지운 설문은 「지운 설문」, 합계 줄', async () => {
    const wb = await roundTrip(buildSmsMonthWorkbook(summary(), { generatedAt: GENERATED_AT }));
    const ws = wb.getWorksheet(SMS_SURVEY_SHEET_NAME)!;
    expect(headerOf(ws, '설문')).toEqual([
      '설문',
      '팀',
      '단체',
      '단건',
      '대체',
      '테스트',
      '실패',
      '그중 과금 실패',
      '합',
      '금액',
      '잠정 여부',
    ]);
    const rows = rowsByLabel(ws);
    expect(rows.get('2026 중소기업 실태조사')).toEqual([
      '2026 중소기업 실태조사',
      '1팀',
      4000,
      10,
      200,
      20,
      150,
      3,
      4210,
      183_900,
      '잠정',
    ]);
    // 지운 설문(회차 표가 지운 설문이라 알린다) — 이름 뒤에 표기
    expect(rows.get('지난 조사 (지운 설문)')?.slice(0, 2)).toEqual(['지난 조사 (지운 설문)', '3팀']);
    expect(rows.has('지난 조사')).toBe(false);
    expect(rows.get('공공기관 고객만족도')?.[1]).toBe('미배정');
    expect(rows.get('공공기관 고객만족도')?.[10] ?? null).toBeNull();
    expect(rows.get('합계')?.slice(0, 10)).toEqual(['합계', undefined, 5000, 10, 200, 20, 174, 3, 5210, 228_700]);
  });

  it('확정한 달은 확정 기록(누가 · 언제)을 적고 확정 표의 고정 숫자를 옮기며, 지운 설문(id 없음)을 표기한다', async () => {
    const wb = await roundTrip(buildSmsMonthWorkbook(settledSummary(), { generatedAt: GENERATED_AT }));
    const team = rowsByLabel(wb.getWorksheet(SMS_TEAM_SHEET_NAME)!);
    expect(String(team.get('확정')?.[1])).toBe('확정 — admin@example.com · 2026. 11. 04. 10:12 (한국 시간)');
    expect(team.has('잠정')).toBe(false);
    expect(team.get('1팀')?.[1]).toBe(2950);
    expect(team.get('합계')?.[7]).toBe(131_200);
    // 확정 달은 쓴 것이 없는 미배정 줄을 세우지 않는다(화면과 같다)
    expect(team.has('미배정')).toBe(false);

    const survey = rowsByLabel(wb.getWorksheet(SMS_SURVEY_SHEET_NAME)!);
    expect(survey.get('2026 중소기업 실태조사')?.slice(2, 10)).toEqual([2700, 40, 200, 8, 90, 2, 2940, 130_800]);
    expect(survey.get('지운 조사 (지운 설문)')?.[8]).toBe(10);
  });

  it('개인정보가 없다 — 글자 칸은 달 · 팀 · 설문 이름 · 안내뿐, 전화번호 모양이 없다', async () => {
    const wb = await roundTrip(buildSmsMonthWorkbook(summary(), { generatedAt: GENERATED_AT }));
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          const v = cell.value;
          if (typeof v === 'string') {
            expect(v).not.toMatch(/01[016789]-?\d{3,4}-?\d{4}/);
            expect(v).not.toMatch(/@(?!example\.com)/);
          }
        });
      });
    }
  });
});
