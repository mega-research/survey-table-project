import type { SmsCampaignKind, SmsCampaignStatus } from '@/shared/contracts/sms';
import type {
  SmsMonthCampaignRow,
  SmsMonthConfirmBlock,
  SmsMonthSettlementRef,
  SmsMonthSummary,
  SmsMonthSurveyRow,
  SmsTeamUsageRow,
  SmsUnassignedUsage,
  SmsUsageCounts,
} from '@/shared/contracts/sms-io';

/**
 * 문자 달 정산의 순수 계산 — 한 달(한국 시간 달력 월)의 발송 묶음을 팀별 · 미배정 · 합계 · 회차별 · 설문별로
 * 모은다(ADR-0048, CONTEXT.md 「문자 달 정산」, PRD §4).
 *
 *  - **묶음 단위로 센다.** 입력은 서비스(`services/sms-month-summary`)가 그 달의 과금 대상 묶음만 골라 묶음마다
 *    미리 센 행이다 — 과금 대상 · 잠정 · 과금 미정 판정은 `services/charge-state` 한 곳이 정하고 여기서 다시 하지 않는다.
 *  - **금액** = 확정 묶음은 솔라피 과금 합(`charged_amount`), 잠정 묶음은 「나간 통수 × 회차 예상 단가」를 묶음마다
 *    반올림한 값. 잠정이 든 줄은 「잠정 포함」으로 보인다.
 *  - **평균 단가**는 확정 묶음만으로 센다(잠정 추정이 평균을 흐리지 않게) — 참고 값이다.
 *  - **팀**은 설문의 지금 팀(`links`). 팀 없는 설문은 미배정. 활성 팀은 쓴 것이 없어도 0 줄로 서고, 해산한 팀은
 *    그 달에 쓴 것이 있을 때만 선다.
 *  - **확정 가능** = 달이 끝났고(지금 ≥ 다음 달 1일 0시 KST) 잠정 묶음이 0. 확정한 달은 `summarizeSettledSmsMonth` 가
 *    확정 표의 고정 숫자로 같은 모양을 만든다(지금 팀으로 다시 세지 않는다).
 *
 * client-safe — DB · server-only 의존 없음.
 */

/** 한국 시간은 일광 절약 시간이 없어 +9시간 고정이다. */
const KST_OFFSET_MS = 9 * 60 * 60_000;

const MONTH_KEY_RE = /^(\d{4})-(\d{2})$/;

/** `YYYY-MM` 을 읽는다. 모양이 틀리면 null(화면은 지금 달로 돌아간다). */
export function parseSmsMonthKey(key: string | null | undefined): { year: number; month: number } | null {
  if (!key) return null;
  const m = MONTH_KEY_RE.exec(key);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 9999) return null;
  return { year, month };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function monthKeyFromParts(year: number, month: number): string {
  return `${year}-${pad2(month)}`;
}

/** 그 시각이 든 달(한국 시간)의 열쇠. */
export function smsMonthKeyOf(at: Date): string {
  const kst = new Date(at.getTime() + KST_OFFSET_MS);
  return monthKeyFromParts(kst.getUTCFullYear(), kst.getUTCMonth() + 1);
}

/** 한 달의 경계 — 한국 시간 1일 0시 ≤ t < 다음 달 1일 0시. 열쇠가 틀리면 던진다(호출부가 먼저 거른다). */
export function smsMonthRange(monthKey: string): { start: Date; end: Date } {
  const parts = parseSmsMonthKey(monthKey);
  if (!parts) throw new RangeError(`잘못된 달: ${monthKey}`);
  const start = new Date(Date.UTC(parts.year, parts.month - 1, 1) - KST_OFFSET_MS);
  const end = new Date(Date.UTC(parts.year, parts.month, 1) - KST_OFFSET_MS);
  return { start, end };
}

/** 달의 첫날 · 마지막 날 글자(`2026-12-01` · `2026-12-31`). */
export function smsMonthLabels(monthKey: string): { startLabel: string; endLabel: string } {
  const parts = parseSmsMonthKey(monthKey);
  if (!parts) throw new RangeError(`잘못된 달: ${monthKey}`);
  const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
  return {
    startLabel: `${monthKey}-01`,
    endLabel: `${monthKey}-${pad2(lastDay)}`,
  };
}

/** 잠정 묶음의 추정 금액 — 나간 통수 × 회차 예상 단가, 묶음마다 반올림. 예상 단가를 모르면 0원(잠정 표시는 남는다). */
export function estimateProvisionalBatchCostKrw(sent: number, estimatedUnitPriceKrw: number | null): number {
  if (estimatedUnitPriceKrw === null || !Number.isFinite(estimatedUnitPriceKrw)) return 0;
  return Math.round(sent * estimatedUnitPriceKrw);
}

/** 서비스가 묶음마다 미리 센 행 — 그 달의 **과금 대상** 묶음만(가짜 회차 · 나간 문자 없는 묶음은 오지 않는다). */
export interface SmsMonthBatchInput {
  batchId: string;
  campaignId: string;
  surveyId: string;
  surveyTitle: string;
  surveyDeleted: boolean;
  kind: SmsCampaignKind;
  runNumber: number;
  isTest: boolean;
  campaignStatus: SmsCampaignStatus;
  /** 묶음을 보낸 시각 — 이 시각의 달에 든다 */
  sentAt: Date;
  /** 실제로 나간 통수(`sent_at` 있는 수신자) */
  sent: number;
  deliveredRcs: number;
  deliveredLms: number;
  failed: number;
  /** 실패 중 환급 없는 것(3054) */
  chargedFailed: number;
  /** `charge-state` 의 판정 — 과금 대상만 오므로 excluded 는 없다 */
  chargeState: 'charged' | 'provisional' | 'overdue';
  /** 솔라피 과금 합. 잠정이면 null */
  chargedAmount: number | null;
  /** 회차 예상 단가(예상 비용 ÷ 수신자 수, 대체 회차는 부모 회차의 것). 모르면 null */
  estimatedUnitPriceKrw: number | null;
}

export interface SmsMonthTeamInput {
  id: string;
  name: string;
  archivedAt: Date | null;
}

export interface SmsMonthTeamLinkInput {
  surveyId: string;
  teamId: string;
}

export interface SummarizeSmsMonthInput {
  monthKey: string;
  now: Date;
  /** 정산 표의 순서대로(해산 포함) — `billing-team-source` 의 `withLinkedTeams` 결과 */
  teams: readonly SmsMonthTeamInput[];
  links: readonly SmsMonthTeamLinkInput[];
  batches: readonly SmsMonthBatchInput[];
}

/** 줄 하나를 모으는 그릇 — 평균 단가의 재료(확정 묶음의 통수 · 금액)를 함께 든다. */
interface Acc {
  sent: number;
  deliveredRcs: number;
  deliveredLms: number;
  failed: number;
  chargedFailed: number;
  testSent: number;
  costKrw: number;
  provisionalBatches: number;
  chargedSent: number;
  chargedCostKrw: number;
}

function emptyAcc(): Acc {
  return {
    sent: 0,
    deliveredRcs: 0,
    deliveredLms: 0,
    failed: 0,
    chargedFailed: 0,
    testSent: 0,
    costKrw: 0,
    provisionalBatches: 0,
    chargedSent: 0,
    chargedCostKrw: 0,
  };
}

function batchCostKrw(b: SmsMonthBatchInput): number {
  return b.chargedAmount !== null && b.chargeState === 'charged'
    ? b.chargedAmount
    : estimateProvisionalBatchCostKrw(b.sent, b.estimatedUnitPriceKrw);
}

function addBatch(acc: Acc, b: SmsMonthBatchInput, cost: number): void {
  acc.sent += b.sent;
  acc.deliveredRcs += b.deliveredRcs;
  acc.deliveredLms += b.deliveredLms;
  acc.failed += b.failed;
  acc.chargedFailed += b.chargedFailed;
  if (b.isTest) acc.testSent += b.sent;
  acc.costKrw += cost;
  if (b.chargeState === 'charged') {
    acc.chargedSent += b.sent;
    acc.chargedCostKrw += cost;
  } else {
    acc.provisionalBatches += 1;
  }
}

function addAcc(into: Acc, from: Acc): void {
  for (const key of Object.keys(into) as (keyof Acc)[]) into[key] += from[key];
}

function toUsage(acc: Acc): SmsUsageCounts {
  return {
    sent: acc.sent,
    deliveredRcs: acc.deliveredRcs,
    deliveredLms: acc.deliveredLms,
    failed: acc.failed,
    chargedFailed: acc.chargedFailed,
    testSent: acc.testSent,
    resultPending: Math.max(0, acc.sent - acc.deliveredRcs - acc.deliveredLms - acc.failed),
    costKrw: acc.costKrw,
    provisionalBatches: acc.provisionalBatches,
    averageUnitPriceKrw: acc.chargedSent > 0 ? acc.chargedCostKrw / acc.chargedSent : null,
  };
}

export function summarizeSmsMonth(input: SummarizeSmsMonthInput): SmsMonthSummary {
  const { monthKey, now } = input;
  const { start, end } = smsMonthRange(monthKey);
  const { startLabel, endLabel } = smsMonthLabels(monthKey);

  const teamById = new Map(input.teams.map((t) => [t.id, t]));
  const teamOfSurvey = new Map<string, SmsMonthTeamInput>();
  for (const link of input.links) {
    const team = teamById.get(link.teamId);
    if (team) teamOfSurvey.set(link.surveyId, team);
  }

  const teamAcc = new Map<string, Acc>();
  const unassignedAcc = emptyAcc();
  const unassignedSurveys = new Map<string, { surveyId: string; title: string; sent: number }>();
  const campaignRows = new Map<string, SmsMonthCampaignRow>();
  const surveyRows = new Map<string, SmsMonthSurveyRow>();
  let pendingBatches = 0;
  let overdueBatches = 0;

  for (const b of input.batches) {
    const cost = batchCostKrw(b);
    const team = teamOfSurvey.get(b.surveyId) ?? null;
    const provisional = b.chargeState !== 'charged';
    if (provisional) pendingBatches += 1;
    if (b.chargeState === 'overdue') overdueBatches += 1;

    if (team) {
      const acc = teamAcc.get(team.id) ?? emptyAcc();
      addBatch(acc, b, cost);
      teamAcc.set(team.id, acc);
    } else {
      addBatch(unassignedAcc, b, cost);
      const s = unassignedSurveys.get(b.surveyId) ?? { surveyId: b.surveyId, title: b.surveyTitle, sent: 0 };
      s.sent += b.sent;
      unassignedSurveys.set(b.surveyId, s);
    }

    const c = campaignRows.get(b.campaignId);
    if (c) {
      if (b.sentAt < c.firstSentAt) c.firstSentAt = b.sentAt;
      c.sent += b.sent;
      c.costKrw += cost;
      if (provisional) {
        c.provisional = true;
        c.provisionalBatches += 1;
      }
    } else {
      campaignRows.set(b.campaignId, {
        campaignId: b.campaignId,
        surveyId: b.surveyId,
        surveyTitle: b.surveyTitle,
        surveyDeleted: b.surveyDeleted,
        teamName: team?.name ?? null,
        kind: b.kind,
        runNumber: b.runNumber,
        isTest: b.isTest,
        status: b.campaignStatus,
        firstSentAt: b.sentAt,
        sent: b.sent,
        costKrw: cost,
        provisional,
        provisionalBatches: provisional ? 1 : 0,
      });
    }

    const s = surveyRows.get(b.surveyId) ?? {
      surveyId: b.surveyId,
      surveyTitle: b.surveyTitle,
      teamId: team?.id ?? null,
      teamName: team?.name ?? null,
      bulkSent: 0,
      singleSent: 0,
      fallbackSent: 0,
      testSent: 0,
      failed: 0,
      chargedFailed: 0,
      sent: 0,
      costKrw: 0,
      provisional: false,
    };
    if (b.kind === 'bulk') s.bulkSent += b.sent;
    else if (b.kind === 'single') s.singleSent += b.sent;
    else s.fallbackSent += b.sent;
    if (b.isTest) s.testSent += b.sent;
    s.failed += b.failed;
    s.chargedFailed += b.chargedFailed;
    s.sent += b.sent;
    s.costKrw += cost;
    if (provisional) s.provisional = true;
    surveyRows.set(b.surveyId, s);
  }

  const teams: SmsTeamUsageRow[] = [];
  const totalAcc = emptyAcc();
  for (const t of input.teams) {
    const acc = teamAcc.get(t.id);
    // 해산한 팀은 그 달에 쓴 것이 있을 때만 줄이 선다 — 빈 해산 팀이 표를 채우지 않게.
    if (t.archivedAt !== null && !acc) continue;
    const a = acc ?? emptyAcc();
    addAcc(totalAcc, a);
    teams.push({ teamId: t.id, name: t.name, archived: t.archivedAt !== null, ...toUsage(a) });
  }
  addAcc(totalAcc, unassignedAcc);

  const unassigned: SmsUnassignedUsage = {
    ...toUsage(unassignedAcc),
    surveys: [...unassignedSurveys.values()].sort((a, b) => b.sent - a.sent || a.title.localeCompare(b.title, 'ko')),
  };

  const ended = now.getTime() >= end.getTime();
  const isCurrent = now.getTime() >= start.getTime() && !ended;
  const confirmBlock: SmsMonthConfirmBlock | null = !ended
    ? 'month_not_ended'
    : pendingBatches > 0
      ? 'pending_batches'
      : null;

  return {
    monthKey,
    monthStart: start,
    monthEnd: end,
    startLabel,
    endLabel,
    isCurrent,
    teams,
    unassigned,
    total: toUsage(totalAcc),
    pendingBatches,
    overdueBatches,
    campaigns: [...campaignRows.values()].sort(
      (a, b) => b.firstSentAt.getTime() - a.firstSentAt.getTime() || a.campaignId.localeCompare(b.campaignId),
    ),
    surveys: [...surveyRows.values()].sort(
      (a, b) => b.sent - a.sent || a.surveyTitle.localeCompare(b.surveyTitle, 'ko'),
    ),
    canConfirm: confirmBlock === null,
    confirmBlock,
    settlement: null,
  };
}

/** 확정 표의 팀별 줄(미배정 = teamId null). */
export interface SmsSettledTeamInput {
  teamId: string | null;
  teamName: string;
  sent: number;
  deliveredRcs: number;
  deliveredLms: number;
  failed: number;
  testSent: number;
  costKrw: number;
}

/** 확정 표의 설문별 줄. surveyId null = 확정 뒤 지운 설문, teamId null = 미배정. */
export interface SmsSettledSurveyInput {
  /** 확정 표 줄 id — 지운 설문의 미배정 목록 열쇠 */
  rowId: string;
  surveyId: string | null;
  surveyTitle: string;
  teamId: string | null;
  teamName: string | null;
  bulkCount: number;
  singleCount: number;
  fallbackCount: number;
  testCount: number;
  failedCount: number;
  chargedFailedCount: number;
  costKrw: number;
}

export interface SummarizeSettledSmsMonthInput {
  monthKey: string;
  settlement: SmsMonthSettlementRef;
  teams: readonly SmsSettledTeamInput[];
  surveys: readonly SmsSettledSurveyInput[];
  /** 지금 팀 표(순서 · 해산 표시만 본다) — `withLinkedTeams` 결과 */
  currentTeams: readonly SmsMonthTeamInput[];
}

function settledUsage(
  row: Omit<SmsSettledTeamInput, 'teamId' | 'teamName'>,
  chargedFailed: number,
): SmsUsageCounts {
  return {
    sent: row.sent,
    deliveredRcs: row.deliveredRcs,
    deliveredLms: row.deliveredLms,
    failed: row.failed,
    chargedFailed,
    testSent: row.testSent,
    resultPending: Math.max(0, row.sent - row.deliveredRcs - row.deliveredLms - row.failed),
    costKrw: row.costKrw,
    provisionalBatches: 0,
    // 확정할 때 잠정 묶음이 0 이었으므로 금액 전부가 과금 확정분이다
    averageUnitPriceKrw: row.sent > 0 ? row.costKrw / row.sent : null,
  };
}

/**
 * 확정한 달의 요약 — 확정 표의 고정 숫자만으로 만든다(지금의 팀 · 설문 · 발송 기록은 보지 않는다). 지금 팀 표는
 * 줄 순서와 「해산」 표시에만 쓴다. 회차 표 대신 설문별 줄(`surveys`)을 그린다(`campaigns` 는 비어 있다).
 */
export function summarizeSettledSmsMonth(input: SummarizeSettledSmsMonthInput): SmsMonthSummary {
  const { monthKey } = input;
  const { start, end } = smsMonthRange(monthKey);
  const { startLabel, endLabel } = smsMonthLabels(monthKey);

  const orderOf = new Map(input.currentTeams.map((t, i) => [t.id, i]));
  const archivedOf = new Map(input.currentTeams.map((t) => [t.id, t.archivedAt !== null]));

  const chargedFailedByTeam = new Map<string | null, number>();
  for (const s of input.surveys) {
    chargedFailedByTeam.set(s.teamId, (chargedFailedByTeam.get(s.teamId) ?? 0) + s.chargedFailedCount);
  }

  const zeroRow = { sent: 0, deliveredRcs: 0, deliveredLms: 0, failed: 0, testSent: 0, costKrw: 0 };
  const teams: SmsTeamUsageRow[] = input.teams
    .filter((t): t is SmsSettledTeamInput & { teamId: string } => t.teamId !== null)
    .sort(
      (a, b) =>
        (orderOf.get(a.teamId) ?? Number.MAX_SAFE_INTEGER) - (orderOf.get(b.teamId) ?? Number.MAX_SAFE_INTEGER) ||
        a.teamName.localeCompare(b.teamName, 'ko'),
    )
    .map((t) => ({
      teamId: t.teamId,
      name: t.teamName,
      archived: archivedOf.get(t.teamId) ?? false,
      ...settledUsage(t, chargedFailedByTeam.get(t.teamId) ?? 0),
    }));

  const unassignedRow = input.teams.find((t) => t.teamId === null) ?? zeroRow;
  const surveyRows: SmsMonthSurveyRow[] = input.surveys
    .map((s) => ({
      surveyId: s.surveyId,
      surveyTitle: s.surveyTitle,
      teamId: s.teamId,
      teamName: s.teamId === null ? null : s.teamName,
      bulkSent: s.bulkCount,
      singleSent: s.singleCount,
      fallbackSent: s.fallbackCount,
      testSent: s.testCount,
      failed: s.failedCount,
      chargedFailed: s.chargedFailedCount,
      sent: s.bulkCount + s.singleCount + s.fallbackCount,
      costKrw: s.costKrw,
      provisional: false,
    }))
    .sort((a, b) => b.sent - a.sent || a.surveyTitle.localeCompare(b.surveyTitle, 'ko'));

  const unassigned: SmsUnassignedUsage = {
    ...settledUsage(unassignedRow, chargedFailedByTeam.get(null) ?? 0),
    surveys: input.surveys
      .filter((s) => s.teamId === null && s.bulkCount + s.singleCount + s.fallbackCount > 0)
      .map((s) => ({
        surveyId: s.surveyId ?? s.rowId,
        title: s.surveyTitle,
        sent: s.bulkCount + s.singleCount + s.fallbackCount,
      }))
      .sort((a, b) => b.sent - a.sent || a.title.localeCompare(b.title, 'ko')),
  };

  const totalRow = [...input.teams].reduce(
    (acc, t) => ({
      sent: acc.sent + t.sent,
      deliveredRcs: acc.deliveredRcs + t.deliveredRcs,
      deliveredLms: acc.deliveredLms + t.deliveredLms,
      failed: acc.failed + t.failed,
      testSent: acc.testSent + t.testSent,
      costKrw: acc.costKrw + t.costKrw,
    }),
    zeroRow,
  );
  const totalChargedFailed = input.surveys.reduce((sum, s) => sum + s.chargedFailedCount, 0);

  return {
    monthKey,
    monthStart: start,
    monthEnd: end,
    startLabel,
    endLabel,
    isCurrent: false,
    teams,
    unassigned,
    total: settledUsage(totalRow, totalChargedFailed),
    pendingBatches: 0,
    overdueBatches: 0,
    campaigns: [],
    surveys: surveyRows,
    canConfirm: false,
    confirmBlock: 'already_confirmed',
    settlement: input.settlement,
  };
}
