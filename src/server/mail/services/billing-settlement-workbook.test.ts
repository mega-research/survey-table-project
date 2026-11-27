import type ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import type { CampaignCycleRow, CycleSummary } from '@/shared/contracts/mail-io';

import {
  buildSettlementWorkbook,
  settlementWorkbookFilename,
  SURVEY_SHEET_NAME,
  TEAM_SHEET_NAME,
} from './billing-settlement-workbook';

const campaign = (over: Partial<CampaignCycleRow> & Pick<CampaignCycleRow, 'campaignId' | 'surveyId'>): CampaignCycleRow => ({
  surveyTitle: '설문',
  teamName: null,
  runNumber: 1,
  kind: 'bulk',
  title: '1차 안내',
  status: 'completed',
  startedAt: new Date('2026-11-25T00:00:00Z'),
  completedAt: null,
  billableCount: 0,
  isTest: false,
  archivedAt: null,
  ...over,
});

// 총 52,015 = 1팀 40,000 + 3팀 9,000 + 미배정 3,015(설문 3,000 + 받은 메일 10 + 회신 전달 5)
const live: CycleSummary = {
  cycleKey: '2026-11-21T00:00:00.000Z',
  startedAt: new Date('2026-11-21T00:00:00Z'),
  endsAt: new Date('2026-12-21T00:00:00Z'),
  startLabel: '2026-11-21 09:00',
  endLabel: '2026-12-21 08:59',
  planLabel: 'Pro 50K',
  billingDayOfMonth: 21,
  includedEmails: 50_000,
  overagePer1kKrw: 1_300,
  isCurrent: false,
  totalBillable: 52_015,
  overageCount: 2_015,
  overageBundles: 3,
  overageCostKrw: 3_900,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 31_900,
  teams: [
    { teamId: 't1', name: '1팀', archived: false, share: 25_000, sent: 40_000, overShare: 15_000, costKrw: 3_900 },
    { teamId: 't3', name: '3팀', archived: true, share: 25_000, sent: 9_000, overShare: 0, costKrw: 0 },
  ],
  unassigned: {
    sent: 3_015,
    receivedCount: 10,
    forwardedCount: 5,
    surveys: [{ surveyId: 's9', title: '팀 없는 설문', count: 3_000 }],
  },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: true,
  confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
  settlementFingerprint: 'fp-test',
  campaigns: [
    campaign({ campaignId: 'c1', surveyId: 's1', surveyTitle: '형사사법포털', teamName: '1팀', billableCount: 39_000 }),
    campaign({ campaignId: 'c2', surveyId: 's1', surveyTitle: '형사사법포털', teamName: '1팀', kind: 'single', billableCount: 900 }),
    campaign({ campaignId: 'c3', surveyId: 's1', surveyTitle: '형사사법포털', teamName: '1팀', kind: 'fallback', billableCount: 100 }),
    campaign({ campaignId: 'c4', surveyId: 's3', surveyTitle: '교직원 조사', teamName: '3팀', billableCount: 9_000 }),
    campaign({ campaignId: 'c5', surveyId: 's9', surveyTitle: '팀 없는 설문', billableCount: 3_000 }),
    // 이 주기에 0통인 회차(취소 등)는 설문 줄을 만들지 않는다
    campaign({ campaignId: 'c6', surveyId: 's8', surveyTitle: '취소만 한 설문', status: 'cancelled', billableCount: 0 }),
  ],
};

const confirmed: CycleSummary = {
  ...live,
  canConfirm: false,
  campaigns: [],
  settlement: {
    id: '7231b5bc-c40e-4605-92cc-b4ded7afeff8',
    confirmedAt: new Date('2026-12-22T03:00:00Z'),
    confirmedByEmail: 'staff@example.com',
    isLatestConfirmed: true,
    surveys: [
      { surveyId: 's1', title: '형사사법포털(확정 때 제목)', teamName: '1팀', bulkCount: 39_000, singleCount: 900, fallbackCount: 100 },
      { surveyId: 's3', title: '교직원 조사', teamName: '3팀', bulkCount: 9_000, singleCount: 0, fallbackCount: 0 },
      { surveyId: null, title: '지운 설문', teamName: null, bulkCount: 3_000, singleCount: 0, fallbackCount: 0 },
    ],
  },
};

const GENERATED_AT = new Date('2026-12-25T01:30:00Z');

function sheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const ws = wb.getWorksheet(name);
  if (!ws) throw new Error(`시트 ${name} 이 없다`);
  return ws;
}

/** A열이 label 인 행 — 레이아웃의 행 번호에 기대지 않는다. */
function rowOf(ws: ExcelJS.Worksheet, label: string): ExcelJS.Row {
  for (let r = 1; r <= ws.rowCount; r++) {
    if (ws.getRow(r).getCell(1).value === label) return ws.getRow(r);
  }
  throw new Error(`${ws.name} 에 「${label}」 행이 없다`);
}

/** 헤더 행(A열 = headerLabel) 아래에서 빈 행 전까지의 데이터 행. */
function tableRows(ws: ExcelJS.Worksheet, headerLabel: string): ExcelJS.Row[] {
  const header = rowOf(ws, headerLabel);
  const out: ExcelJS.Row[] = [];
  for (let r = header.number + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    if (row.getCell(1).value === null || row.getCell(1).value === undefined) break;
    out.push(row);
  }
  return out;
}

function headerIndex(ws: ExcelJS.Worksheet, headerLabel: string, column: string): number {
  const header = rowOf(ws, headerLabel);
  for (let c = 1; c <= header.cellCount; c++) {
    if (header.getCell(c).value === column) return c;
  }
  throw new Error(`「${column}」 열이 없다`);
}

const num = (row: ExcelJS.Row, col: number): number => {
  const v = row.getCell(col).value;
  if (typeof v !== 'number') throw new Error(`${row.number}행 ${col}열이 숫자가 아니다: ${String(v)}`);
  return v;
};

describe('정산 엑셀 — 팀별 정산 시트', () => {
  it('주기(한국 시간)·요금제·미확정 표기를 머리에 싣는다', () => {
    const ws = sheet(buildSettlementWorkbook(live, { generatedAt: GENERATED_AT }), TEAM_SHEET_NAME);
    expect(rowOf(ws, '주기').getCell(2).value).toBe('2026-11-21 09:00 ~ 2026-12-21 08:59 (한국 시간)');
    expect(rowOf(ws, '요금제').getCell(2).value).toBe('Pro 50K');
    expect(rowOf(ws, '확정').getCell(2).value).toBe('미확정 — 지금 설정으로 계산');
    expect(rowOf(ws, '만든 시각').getCell(2).value).toBe('2026-12-25 10:30 (한국 시간)');
  });

  it('확정 주기는 확정자와 확정 시각(한국 시간)을 싣는다', () => {
    const ws = sheet(buildSettlementWorkbook(confirmed, { generatedAt: GENERATED_AT }), TEAM_SHEET_NAME);
    expect(rowOf(ws, '확정').getCell(2).value).toBe('확정 — staff@example.com · 2026-12-22 12:00 (한국 시간)');
  });

  it('몫을 저장하지 않은 주기는 균등 임시 계산임을 적는다', () => {
    const ws = sheet(
      buildSettlementWorkbook({ ...live, shareStatus: 'provisional-equal', canConfirm: false }, { generatedAt: GENERATED_AT }),
      TEAM_SHEET_NAME,
    );
    expect(String(rowOf(ws, '몫').getCell(2).value)).toContain('균등');
  });

  it('팀 줄은 화면 정산 표 그대로 — 숫자는 숫자 칸, 금액은 원 서식', () => {
    const ws = sheet(buildSettlementWorkbook(live, { generatedAt: GENERATED_AT }), TEAM_SHEET_NAME);
    const rows = tableRows(ws, '팀');
    expect(rows.map((r) => r.getCell(1).value)).toEqual(['1팀', '3팀', '미배정']);
    const share = headerIndex(ws, '팀', '몫');
    const sent = headerIndex(ws, '팀', '보낸 통수');
    const left = headerIndex(ws, '팀', '몫 대비 남음');
    const over = headerIndex(ws, '팀', '몫 대비 넘김');
    const cost = headerIndex(ws, '팀', '부담 금액');
    const note = headerIndex(ws, '팀', '비고');

    const [one, three, unassigned] = rows as [ExcelJS.Row, ExcelJS.Row, ExcelJS.Row];
    expect([num(one, share), num(one, sent), num(one, left), num(one, over), num(one, cost)]).toEqual([25_000, 40_000, 0, 15_000, 3_900]);
    expect([num(three, left), num(three, over), num(three, cost)]).toEqual([16_000, 0, 0]);
    expect(three.getCell(note).value).toBe('보관됨');
    expect(one.getCell(cost).numFmt).toContain('원');
    expect(one.getCell(sent).numFmt).toBe('#,##0');

    expect(num(unassigned, sent)).toBe(3_015);
    expect(unassigned.getCell(share).value ?? null).toBeNull();
    expect(String(unassigned.getCell(note).value)).toContain('청구 없음');
    expect(String(unassigned.getCell(note).value)).toContain('받은 메일 10 · 회신 전달 5 포함');
  });

  it('합계 줄은 정산 표 합계 그대로이고, 팀 줄의 합과 맞는다', () => {
    const ws = sheet(buildSettlementWorkbook(live, { generatedAt: GENERATED_AT }), TEAM_SHEET_NAME);
    const sent = headerIndex(ws, '팀', '보낸 통수');
    const cost = headerIndex(ws, '팀', '부담 금액');
    const rows = tableRows(ws, '팀');
    expect(rows.reduce((s, r) => s + num(r, sent), 0)).toBe(live.totalBillable);
    expect(rows.reduce((s, r) => s + num(r, cost), 0)).toBe(live.overageCostKrw);

    expect(num(rowOf(ws, '총 통수'), sent)).toBe(52_015);
    expect(num(rowOf(ws, '포함 통수'), sent)).toBe(50_000);
    expect(num(rowOf(ws, '초과 통수'), sent)).toBe(2_015);
    expect(num(rowOf(ws, '초과 묶음(1,000통)'), sent)).toBe(3);
    expect(num(rowOf(ws, '초과 비용'), cost)).toBe(3_900);
    expect(num(rowOf(ws, '기본료(공통비)'), cost)).toBe(28_000);
    expect(num(rowOf(ws, '기간 합계'), cost)).toBe(31_900);
    expect(rowOf(ws, '기간 합계').getCell(cost).numFmt).toContain('원');
  });

  it('몫을 넘긴 팀이 없어 남은 초과 비용은 미배정 줄에 공통비로 싣는다', () => {
    const common: CycleSummary = {
      ...live,
      teams: live.teams.map((t) => ({ ...t, overShare: 0, costKrw: 0 })),
      commonOverageCostKrw: 3_900,
    };
    const ws = sheet(buildSettlementWorkbook(common, { generatedAt: GENERATED_AT }), TEAM_SHEET_NAME);
    const cost = headerIndex(ws, '팀', '부담 금액');
    const note = headerIndex(ws, '팀', '비고');
    const unassigned = rowOf(ws, '미배정');
    expect(num(unassigned, cost)).toBe(3_900);
    expect(String(unassigned.getCell(note).value)).toContain('공통비');
    expect(tableRows(ws, '팀').reduce((s, r) => s + num(r, cost), 0)).toBe(common.overageCostKrw);
  });
});

describe('정산 엑셀 — 설문별 통수 시트', () => {
  it('미확정 주기는 회차를 설문 × 종류로 접고, 받은 메일·회신 전달 줄을 더한다', () => {
    const ws = sheet(buildSettlementWorkbook(live, { generatedAt: GENERATED_AT }), SURVEY_SHEET_NAME);
    const rows = tableRows(ws, '팀');
    const values = rows.map((r) => [1, 2, 3, 4, 5, 6].map((c) => r.getCell(c).value));
    expect(values).toEqual([
      ['1팀', '형사사법포털', 39_000, 900, 100, 40_000],
      ['3팀', '교직원 조사', 9_000, 0, 0, 9_000],
      ['미배정', '팀 없는 설문', 3_000, 0, 0, 3_000],
      ['미배정', '받은 메일', 0, 10, 0, 10],
      ['미배정', '회신 전달', 0, 5, 0, 5],
      ['합계', null, 51_000, 915, 100, 52_015],
    ]);
  });

  it('확정 주기는 굳힌 설문 줄을 읽는다 — 회차는 보지 않는다', () => {
    const ws = sheet(
      // 확정 주기에 회차가 섞여 들어와도 무시해야 한다(집계는 확정 주기에 campaigns 를 비운다)
      buildSettlementWorkbook({ ...confirmed, campaigns: live.campaigns }, { generatedAt: GENERATED_AT }),
      SURVEY_SHEET_NAME,
    );
    const rows = tableRows(ws, '팀');
    expect(rows.map((r) => [r.getCell(1).value, r.getCell(2).value, r.getCell(6).value])).toEqual([
      ['1팀', '형사사법포털(확정 때 제목)', 40_000],
      ['3팀', '교직원 조사', 9_000],
      ['미배정', '지운 설문 (삭제된 설문)', 3_000],
      ['미배정', '받은 메일', 10],
      ['미배정', '회신 전달', 5],
      ['합계', null, 52_015],
    ]);
  });

  it('두 시트의 합이 정산 표의 총 통수와 같다', () => {
    for (const cycle of [live, confirmed]) {
      const wb = buildSettlementWorkbook(cycle, { generatedAt: GENERATED_AT });
      const survey = sheet(wb, SURVEY_SHEET_NAME);
      const team = sheet(wb, TEAM_SHEET_NAME);
      const surveyTotal = num(rowOf(survey, '합계'), 6);
      const sentCol = headerIndex(team, '팀', '보낸 통수');
      expect(surveyTotal).toBe(cycle.totalBillable);
      expect(num(rowOf(team, '총 통수'), sentCol)).toBe(surveyTotal);
    }
  });
});

describe('정산 엑셀 파일명', () => {
  it('메일비용정산_<시작일>_<끝일>.xlsx — 한국 시간 날짜', () => {
    expect(settlementWorkbookFilename(live)).toBe('메일비용정산_2026-11-21_2026-12-21.xlsx');
  });
});
