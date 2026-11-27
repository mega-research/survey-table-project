import ExcelJS from 'exceljs';
import 'server-only';

import { autoFitRawColumns, clampRawWidth, estimateTextWidth, styleHeaderRows } from '@/lib/analytics/raw-workbook';
import type { CycleSummary, SettledSurveyRow } from '@/shared/contracts/mail-io';

import { FORWARDED_LEDGER_TITLE, RECEIVED_LEDGER_TITLE, UNASSIGNED_TEAM_NAME } from './billing-cycle-summary';
import { kstYmdHm } from './billing-cycles';

/**
 * 메일 비용 정산 엑셀 (PRD §8) — 품의에 붙이는 파일.
 *
 * **숫자를 따로 계산하지 않는다.** 화면과 같은 주기 요약(`computeCycleBreakdown` 의 한 주기)을 그대로 옮긴다 —
 * 확정 주기는 굳힌 스냅샷, 미확정은 지금 설정으로 다시 계산한 값이다. 설문별 통수만 미확정 주기에서 회차 줄을
 * 설문 × 회차 종류로 접는다(확정이 굳히는 설문 줄과 같은 접기 — 회차 표의 통수를 더할 뿐이다).
 */

export const TEAM_SHEET_NAME = '팀별 정산';
export const SURVEY_SHEET_NAME = '설문별 통수';

const COUNT_FMT = '#,##0';
const KRW_FMT = '#,##0"원"';

/** 화면 정산 표의 열 — 「몫 대비」 한 칸은 숫자 두 칸(남음·넘김)으로 편다. */
const TEAM_COLUMNS = ['팀', '몫', '보낸 통수', '몫 대비 남음', '몫 대비 넘김', '부담 금액', '비고'] as const;
const SENT_COL = 3;
const COST_COL = 6;

const SURVEY_COLUMNS = ['팀', '설문', '단체', '단건', '대체', '합'] as const;

export function settlementWorkbookFilename(cycle: CycleSummary): string {
  // 화면의 주기 표기(한국 시간 시작 ~ 끝 1분 전)의 날짜 부분
  return `메일비용정산_${cycle.startLabel.slice(0, 10)}_${cycle.endLabel.slice(0, 10)}.xlsx`;
}

export function buildSettlementWorkbook(cycle: CycleSummary, opts: { generatedAt: Date }): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  addTeamSheet(workbook, cycle, opts.generatedAt);
  addSurveySheet(workbook, cycle);
  return workbook;
}

function confirmationLabel(cycle: CycleSummary): string {
  const s = cycle.settlement;
  if (!s) return '미확정 — 지금 설정으로 계산';
  const who = s.confirmedByEmail ? `${s.confirmedByEmail} · ` : '';
  return `확정 — ${who}${kstYmdHm(s.confirmedAt)} (한국 시간)`;
}

function shareLabel(cycle: CycleSummary): string {
  switch (cycle.shareStatus) {
    case 'saved':
      return '요금제 기간에 저장한 몫';
    case 'provisional-equal':
      return '몫을 저장하지 않아 활성 팀 균등으로 임시 계산 — 확정할 수 없다';
    case 'no-teams':
      return '팀이 없어 모든 발송을 미배정으로 셈';
  }
}

function setCount(cell: ExcelJS.Cell, value: number): void {
  cell.value = value;
  cell.numFmt = COUNT_FMT;
}

function setKrw(cell: ExcelJS.Cell, value: number): void {
  cell.value = value;
  cell.numFmt = KRW_FMT;
}

function addTeamSheet(workbook: ExcelJS.Workbook, cycle: CycleSummary, generatedAt: Date): void {
  const ws = workbook.addWorksheet(TEAM_SHEET_NAME);
  const colCount = TEAM_COLUMNS.length;

  const meta: Array<[string, string]> = [
    ['주기', `${cycle.startLabel} ~ ${cycle.endLabel} (한국 시간)`],
    ['요금제', cycle.planLabel],
    [
      '요금',
      `월 기본료 ${cycle.monthlyFeeKrw.toLocaleString('ko-KR')}원 · 포함 ${cycle.includedEmails.toLocaleString('ko-KR')}통 · 초과 1,000통당 ${cycle.overagePer1kKrw.toLocaleString('ko-KR')}원`,
    ],
    ['확정', confirmationLabel(cycle)],
    ['몫', shareLabel(cycle)],
    ['만든 시각', `${kstYmdHm(generatedAt)} (한국 시간)`],
  ];
  for (const [label, value] of meta) {
    const row = ws.addRow([label, value]);
    row.getCell(1).font = { bold: true };
    ws.mergeCells(row.number, 2, row.number, colCount);
  }
  ws.addRow([]);

  const header = ws.addRow([...TEAM_COLUMNS]);
  const headerRowNumber = header.number;

  for (const t of cycle.teams) {
    const row = ws.addRow([t.name]);
    setCount(row.getCell(2), t.share);
    setCount(row.getCell(SENT_COL), t.sent);
    // 화면의 「몫 대비」 한 칸(n통 남음 / n통 넘김)을 숫자 두 칸으로 편다
    setCount(row.getCell(4), t.overShare > 0 ? 0 : t.share - t.sent);
    setCount(row.getCell(5), t.overShare);
    setKrw(row.getCell(COST_COL), t.costKrw);
    if (t.archived) row.getCell(7).value = '보관됨';
  }

  const { unassigned } = cycle;
  const unassignedRow = ws.addRow([UNASSIGNED_TEAM_NAME]);
  setCount(unassignedRow.getCell(SENT_COL), unassigned.sent);
  setKrw(unassignedRow.getCell(COST_COL), cycle.commonOverageCostKrw);
  const charge =
    cycle.commonOverageCostKrw > 0 ? '공통비 — 몫을 넘긴 팀이 없어 아무 팀에도 매기지 못한 초과 비용' : '청구 없음';
  unassignedRow.getCell(7).value =
    `${charge} · 받은 메일 ${unassigned.receivedCount.toLocaleString('ko-KR')} · 회신 전달 ${unassigned.forwardedCount.toLocaleString('ko-KR')} 포함`;

  ws.addRow([]);
  const totals: Array<[string, number, 'count' | 'krw']> = [
    ['총 통수', cycle.totalBillable, 'count'],
    ['포함 통수', cycle.includedEmails, 'count'],
    ['초과 통수', cycle.overageCount, 'count'],
    ['초과 묶음(1,000통)', cycle.overageBundles, 'count'],
    ['초과 비용', cycle.overageCostKrw, 'krw'],
    ['기본료(공통비)', cycle.monthlyFeeKrw, 'krw'],
    ['기간 합계', cycle.totalCostKrw, 'krw'],
  ];
  for (const [label, value, kind] of totals) {
    const row = ws.addRow([label]);
    row.getCell(1).font = { bold: true };
    if (kind === 'count') setCount(row.getCell(SENT_COL), value);
    else setKrw(row.getCell(COST_COL), value);
  }
  ws.getRow(ws.rowCount).font = { bold: true };

  styleHeaderRows(ws, [headerRowNumber], colCount);
  autoFitRawColumns(ws, colCount);
  // 합친 메타 값 칸은 B열에 값이 있어 자동 맞춤이 B열을 넓힌다 — B열은 표에서 다시 잰다.
  let widest = 0;
  for (let r = headerRowNumber; r <= ws.rowCount; r++) {
    widest = Math.max(widest, estimateTextWidth(ws.getRow(r).getCell(2).value));
  }
  ws.getColumn(2).width = clampRawWidth(widest);
}

interface SurveySheetRow {
  teamName: string | null;
  title: string;
  bulk: number;
  single: number;
  fallback: number;
}

/** 확정 주기는 굳힌 설문 줄, 미확정은 회차 줄을 설문 × 종류로 접는다(그 주기에 센 통수가 있는 설문만). */
function surveyRowsOf(cycle: CycleSummary): SurveySheetRow[] {
  if (cycle.settlement) {
    return cycle.settlement.surveys.map((s: SettledSurveyRow) => ({
      teamName: s.teamName,
      title: s.surveyId === null ? `${s.title} (삭제된 설문)` : s.title,
      bulk: s.bulkCount,
      single: s.singleCount,
      fallback: s.fallbackCount,
    }));
  }
  const bySurvey = new Map<string, SurveySheetRow>();
  for (const c of cycle.campaigns) {
    if (c.billableCount <= 0) continue;
    const row = bySurvey.get(c.surveyId) ?? { teamName: c.teamName, title: c.surveyTitle, bulk: 0, single: 0, fallback: 0 };
    if (c.kind === 'single') row.single += c.billableCount;
    else if (c.kind === 'fallback') row.fallback += c.billableCount;
    else row.bulk += c.billableCount;
    bySurvey.set(c.surveyId, row);
  }
  return [...bySurvey.values()];
}

function addSurveySheet(workbook: ExcelJS.Workbook, cycle: CycleSummary): void {
  const ws = workbook.addWorksheet(SURVEY_SHEET_NAME);
  const colCount = SURVEY_COLUMNS.length;
  ws.addRow([...SURVEY_COLUMNS]);

  // 팀 순서는 정산 표 순서, 미배정은 맨 끝. 팀 안에서는 통수가 많은 설문부터.
  const teamOrder = new Map(cycle.teams.map((t, i) => [t.name, i]));
  const orderOf = (teamName: string | null) =>
    teamName === null ? Number.MAX_SAFE_INTEGER : (teamOrder.get(teamName) ?? Number.MAX_SAFE_INTEGER - 1);
  const total = (r: SurveySheetRow) => r.bulk + r.single + r.fallback;
  const rows = surveyRowsOf(cycle).sort(
    (a, b) => orderOf(a.teamName) - orderOf(b.teamName) || total(b) - total(a) || a.title.localeCompare(b.title),
  );

  // 받은 메일·회신 전달은 한 통씩 나가는 메일이라 단건 칸(확정 스냅샷의 장부 줄과 같은 자리)
  const ledger: SurveySheetRow[] = [
    { teamName: null, title: RECEIVED_LEDGER_TITLE, bulk: 0, single: cycle.unassigned.receivedCount, fallback: 0 },
    { teamName: null, title: FORWARDED_LEDGER_TITLE, bulk: 0, single: cycle.unassigned.forwardedCount, fallback: 0 },
  ];

  const sums = { bulk: 0, single: 0, fallback: 0 };
  for (const r of [...rows, ...ledger]) {
    const row = ws.addRow([r.teamName ?? UNASSIGNED_TEAM_NAME, r.title]);
    setCount(row.getCell(3), r.bulk);
    setCount(row.getCell(4), r.single);
    setCount(row.getCell(5), r.fallback);
    setCount(row.getCell(6), total(r));
    sums.bulk += r.bulk;
    sums.single += r.single;
    sums.fallback += r.fallback;
  }
  const sumRow = ws.addRow(['합계']);
  setCount(sumRow.getCell(3), sums.bulk);
  setCount(sumRow.getCell(4), sums.single);
  setCount(sumRow.getCell(5), sums.fallback);
  setCount(sumRow.getCell(6), sums.bulk + sums.single + sums.fallback);
  sumRow.font = { bold: true };

  styleHeaderRows(ws, [1], colCount);
  autoFitRawColumns(ws, colCount);
}
