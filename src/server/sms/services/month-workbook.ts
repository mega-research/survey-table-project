import ExcelJS from 'exceljs';
import 'server-only';

import { autoFitRawColumns, clampRawWidth, estimateTextWidth, styleHeaderRows } from '@/lib/analytics/raw-workbook';
import { formatKstDateTimeForExport } from '@/lib/date-formatters';
import type { SmsMonthSummary, SmsMonthSurveyRow, SmsUsageCounts } from '@/shared/contracts/sms-io';

/**
 * 문자 비용 엑셀(PRD §8) — 달 하나의 팀별 사용량 · 설문별 통수. 품의에 붙이는 파일이다.
 *
 * **숫자를 따로 계산하지 않는다.** 화면과 같은 달 요약(`computeSmsMonthSummary`)을 그대로 옮긴다 — 확정한 달은
 * 확정 표의 고정 숫자, 아니면 지금 계산(잠정 묶음은 「잠정」 표시). 「그중 과금 실패」(스팸 3054 — 솔라피가
 * 환급하지 않는다)는 화면에 없고 이 파일의 설문별 시트에만 있다(Q16).
 *
 * 지운 설문은 이름 뒤에 「(지운 설문)」 — 확정 달은 요약이 id 를 비워 알리고(확정 뒤 지움), 지금 계산 달은 회차 줄의
 * `surveyDeleted` 로 안다. 개인정보는 싣지 않는다(달 · 팀 · 설문 이름 · 통수 · 금액뿐, 확정한 사람 이메일만 머리에).
 */

export const SMS_TEAM_SHEET_NAME = '팀별 사용량';
export const SMS_SURVEY_SHEET_NAME = '설문별 통수';

const UNASSIGNED = '미배정';
const COUNT_FMT = '#,##0';
const KRW_FMT = '#,##0"원"';
const AVG_FMT = '#,##0.0#"원"';

const TEAM_COLUMNS = [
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
] as const;

const SURVEY_COLUMNS = [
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
] as const;

export function smsMonthWorkbookFilename(summary: SmsMonthSummary): string {
  return `문자비용정산_${summary.monthKey}.xlsx`;
}

export function buildSmsMonthWorkbook(summary: SmsMonthSummary, opts: { generatedAt: Date }): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  addTeamSheet(workbook, summary, opts.generatedAt);
  addSurveySheet(workbook, summary);
  return workbook;
}

function monthTitle(monthKey: string): string {
  const [year, month] = monthKey.split('-');
  return `${year}년 ${Number(month)}월`;
}

function confirmationLabel(summary: SmsMonthSummary): string {
  const s = summary.settlement;
  if (!s) return '미확정 — 지금 팀 설정으로 계산';
  const who = s.confirmedByEmail ? `${s.confirmedByEmail} · ` : '';
  return `확정 — ${who}${formatKstDateTimeForExport(s.confirmedAt)} (한국 시간)`;
}

function setCount(cell: ExcelJS.Cell, value: number): void {
  cell.value = value;
  cell.numFmt = COUNT_FMT;
}

function setKrw(cell: ExcelJS.Cell, value: number): void {
  cell.value = value;
  cell.numFmt = KRW_FMT;
}

/** 팀별 · 미배정 · 합계 줄의 숫자 칸 — 화면 표와 같은 순서에 「결과 대기」를 더한다. */
function writeUsage(row: ExcelJS.Row, u: SmsUsageCounts): void {
  setCount(row.getCell(2), u.sent);
  setCount(row.getCell(3), u.deliveredRcs);
  setCount(row.getCell(4), u.deliveredLms);
  setCount(row.getCell(5), u.failed);
  setCount(row.getCell(6), u.testSent);
  setCount(row.getCell(7), u.resultPending);
  setKrw(row.getCell(8), u.costKrw);
  if (u.averageUnitPriceKrw !== null) {
    row.getCell(9).value = u.averageUnitPriceKrw;
    row.getCell(9).numFmt = AVG_FMT;
  }
}

function provisionalNote(batches: number): string | null {
  return batches > 0 ? `잠정 ${batches.toLocaleString('ko-KR')}묶음 포함` : null;
}

function addTeamSheet(workbook: ExcelJS.Workbook, summary: SmsMonthSummary, generatedAt: Date): void {
  const ws = workbook.addWorksheet(SMS_TEAM_SHEET_NAME);
  const colCount = TEAM_COLUMNS.length;

  const meta: Array<[string, string]> = [
    ['달', `${monthTitle(summary.monthKey)} (${summary.startLabel} ~ ${summary.endLabel}, 한국 시간)`],
    ['확정', confirmationLabel(summary)],
  ];
  if (!summary.settlement && summary.pendingBatches > 0) {
    const overdue = summary.overdueBatches > 0 ? ` · 그중 과금 미정 ${summary.overdueBatches.toLocaleString('ko-KR')}건` : '';
    meta.push([
      '잠정',
      `솔라피 과금이 아직 정해지지 않은 발송 묶음 ${summary.pendingBatches.toLocaleString('ko-KR')}건${overdue} — 그 금액은 「나간 통수 × 회차 예상 단가」 추정`,
    ]);
  }
  meta.push(
    ['금액', '솔라피가 실제로 차감한 금액의 합 · 평균 단가는 과금이 정해진 발송만으로 계산'],
    ['만든 시각', `${formatKstDateTimeForExport(generatedAt)} (한국 시간)`],
  );
  for (const [label, value] of meta) {
    const row = ws.addRow([label, value]);
    row.getCell(1).font = { bold: true };
    ws.mergeCells(row.number, 2, row.number, colCount);
  }
  ws.addRow([]);

  const header = ws.addRow([...TEAM_COLUMNS]);
  const headerRowNumber = header.number;

  for (const t of summary.teams) {
    const row = ws.addRow([t.name]);
    writeUsage(row, t);
    const notes = [t.archived ? '해산' : null, provisionalNote(t.provisionalBatches)].filter(Boolean);
    if (notes.length > 0) row.getCell(10).value = notes.join(' · ');
  }

  // 확정한 달은 쓴 것이 있는 줄만 고정했다 — 미배정도 보낸 것이 없으면 줄을 세우지 않는다(화면과 같다)
  const { unassigned } = summary;
  if (!summary.settlement || unassigned.sent > 0) {
    const row = ws.addRow([UNASSIGNED]);
    writeUsage(row, unassigned);
    row.getCell(10).value = ['팀 없는 설문 — 어느 팀에도 청구하지 않음', provisionalNote(unassigned.provisionalBatches)]
      .filter(Boolean)
      .join(' · ');
  }

  const totalRow = ws.addRow(['합계']);
  writeUsage(totalRow, summary.total);
  if (!summary.settlement && summary.pendingBatches > 0) {
    const overdue = summary.overdueBatches > 0 ? ` · 과금 미정 ${summary.overdueBatches.toLocaleString('ko-KR')}` : '';
    totalRow.getCell(10).value = `잠정 ${summary.pendingBatches.toLocaleString('ko-KR')}묶음${overdue}`;
  }
  totalRow.font = { bold: true };

  styleHeaderRows(ws, [headerRowNumber], colCount);
  autoFitRawColumns(ws, colCount);
  // 합친 메타 값 칸은 B열에 값이 있어 자동 맞춤이 B열을 넓힌다 — B열은 표에서 다시 잰다.
  let widest = 0;
  for (let r = headerRowNumber; r <= ws.rowCount; r++) {
    widest = Math.max(widest, estimateTextWidth(ws.getRow(r).getCell(2).value));
  }
  ws.getColumn(2).width = clampRawWidth(widest);
}

/** 지운 설문인가 — 확정 달은 id 가 비어 있고, 지금 계산 달은 회차 줄이 알린다. */
function deletedSurveyIds(summary: SmsMonthSummary): ReadonlySet<string> {
  return new Set(summary.campaigns.filter((c) => c.surveyDeleted).map((c) => c.surveyId));
}

function addSurveySheet(workbook: ExcelJS.Workbook, summary: SmsMonthSummary): void {
  const ws = workbook.addWorksheet(SMS_SURVEY_SHEET_NAME);
  const colCount = SURVEY_COLUMNS.length;
  ws.addRow([...SURVEY_COLUMNS]);

  const deleted = deletedSurveyIds(summary);
  const isDeleted = (s: SmsMonthSurveyRow) => s.surveyId === null || deleted.has(s.surveyId);

  // 팀 순서는 팀별 시트 순서, 미배정은 맨 끝. 팀 안에서는 통수가 많은 설문부터(요약이 이미 그 순서).
  const teamOrder = new Map(summary.teams.map((t, i) => [t.teamId, i]));
  const orderOf = (teamId: string | null) =>
    teamId === null ? Number.MAX_SAFE_INTEGER : (teamOrder.get(teamId) ?? Number.MAX_SAFE_INTEGER - 1);
  const rows = [...summary.surveys].sort(
    (a, b) =>
      orderOf(a.teamId) - orderOf(b.teamId) || b.sent - a.sent || a.surveyTitle.localeCompare(b.surveyTitle, 'ko'),
  );

  const sums = { bulk: 0, single: 0, fallback: 0, test: 0, failed: 0, chargedFailed: 0, sent: 0, cost: 0 };
  for (const s of rows) {
    const title = isDeleted(s) ? `${s.surveyTitle} (지운 설문)` : s.surveyTitle;
    const row = ws.addRow([title, s.teamName ?? UNASSIGNED]);
    setCount(row.getCell(3), s.bulkSent);
    setCount(row.getCell(4), s.singleSent);
    setCount(row.getCell(5), s.fallbackSent);
    setCount(row.getCell(6), s.testSent);
    setCount(row.getCell(7), s.failed);
    setCount(row.getCell(8), s.chargedFailed);
    setCount(row.getCell(9), s.sent);
    setKrw(row.getCell(10), s.costKrw);
    if (s.provisional) row.getCell(11).value = '잠정';
    sums.bulk += s.bulkSent;
    sums.single += s.singleSent;
    sums.fallback += s.fallbackSent;
    sums.test += s.testSent;
    sums.failed += s.failed;
    sums.chargedFailed += s.chargedFailed;
    sums.sent += s.sent;
    sums.cost += s.costKrw;
  }

  const sumRow = ws.addRow(['합계']);
  setCount(sumRow.getCell(3), sums.bulk);
  setCount(sumRow.getCell(4), sums.single);
  setCount(sumRow.getCell(5), sums.fallback);
  setCount(sumRow.getCell(6), sums.test);
  setCount(sumRow.getCell(7), sums.failed);
  setCount(sumRow.getCell(8), sums.chargedFailed);
  setCount(sumRow.getCell(9), sums.sent);
  setKrw(sumRow.getCell(10), sums.cost);
  sumRow.font = { bold: true };

  styleHeaderRows(ws, [1], colCount);
  autoFitRawColumns(ws, colCount);
}
