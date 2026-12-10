import ExcelJS from 'exceljs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SmsMonthOverview, SmsMonthSummary, SmsUsageCounts } from '@/shared/contracts/sms-io';

/**
 * 문자 비용 엑셀 라우트(PRD §8) — 관문(`requireAuth` = 세션 + active + 내부 계정, 아니면 403)과 달 고르기.
 * 숫자 · 시트 모양은 `server/sms/services/month-workbook.test.ts` 가 본다 — 여기서는 확정 달이 고정 숫자를,
 * 아니면 지금 계산을 그대로 옮기는지(같은 요약을 부르는지)와 개인정보가 없는지만 본다.
 */
const { authState, overview } = vi.hoisted(() => ({
  authState: { user: null as null | { id: string } },
  overview: vi.fn(),
}));

// requireAuth 가 게스트 · 실사 · 비활성 계정을 거르는 판정은 `src/lib/auth.test.ts` 가 본다 — 여기서는 통과 · 거부만 흉내 낸다.
vi.mock('@/lib/auth', () => ({
  requireAuth: vi.fn(async () => {
    if (!authState.user) throw new Error('인증이 필요합니다.');
    return authState.user;
  }),
}));
vi.mock('@/server/sms/services/month-summary', () => ({
  computeSmsMonthSummary: overview,
}));

import { GET } from './route';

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

function summary(over: Partial<SmsMonthSummary> = {}): SmsMonthSummary {
  return {
    monthKey: '2026-11',
    monthStart: new Date('2026-10-31T15:00:00Z'),
    monthEnd: new Date('2026-11-30T15:00:00Z'),
    startLabel: '2026-11-01',
    endLabel: '2026-11-30',
    isCurrent: false,
    teams: [{ teamId: 't1', name: '1팀', archived: false, ...zero, sent: 100, deliveredLms: 100, costKrw: 4_500, averageUnitPriceKrw: 45 }],
    unassigned: { ...zero, surveys: [] },
    total: { ...zero, sent: 100, deliveredLms: 100, costKrw: 4_500, averageUnitPriceKrw: 45 },
    pendingBatches: 0,
    overdueBatches: 0,
    campaigns: [],
    surveys: [
      { surveyId: 's1', surveyTitle: '중소기업 실태조사', teamId: 't1', teamName: '1팀', bulkSent: 100, singleSent: 0, fallbackSent: 0, testSent: 0, failed: 0, chargedFailed: 0, sent: 100, costKrw: 4_500, provisional: false },
    ],
    canConfirm: true,
    confirmBlock: null,
    settlement: null,
    ...over,
  };
}

function overviewOf(s: SmsMonthSummary): SmsMonthOverview {
  return {
    months: [{ monthKey: s.monthKey, startLabel: s.startLabel, endLabel: s.endLabel, isCurrent: s.isCurrent, totalCostKrw: s.total.costKrw, provisional: false }],
    summary: s,
    hasAnySms: true,
  };
}

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/billing/sms-cost/export${query}`));
}

async function load(res: Response): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return wb;
}

/** 시트의 첫 칸이 label 인 첫 줄의 값들. */
function rowOf(ws: ExcelJS.Worksheet, label: string): unknown[] | undefined {
  let found: unknown[] | undefined;
  ws.eachRow((row) => {
    const values = (row.values as unknown[]).slice(1);
    if (!found && values[0] === label) found = values;
  });
  return found;
}

describe('GET /api/billing/sms-cost/export', () => {
  beforeEach(() => {
    authState.user = null;
    overview.mockReset();
    // 요약은 모르는 달을 지금 달로 바꿔 돌려준다(화면의 달 고르기 규칙) — 라우트가 그것을 404 로 접어야 한다
    overview.mockImplementation(async ({ month }: { month?: string | null }) =>
      overviewOf(summary(month === '2026-10' ? settledOver() : {})),
    );
  });

  function settledOver(): Partial<SmsMonthSummary> {
    return {
      monthKey: '2026-10',
      startLabel: '2026-10-01',
      endLabel: '2026-10-31',
      teams: [{ teamId: 't1', name: '1팀', archived: false, ...zero, sent: 2950, deliveredLms: 2950, costKrw: 131_200, averageUnitPriceKrw: 44.5 }],
      total: { ...zero, sent: 2950, deliveredLms: 2950, costKrw: 131_200, averageUnitPriceKrw: 44.5 },
      surveys: [
        { surveyId: null, surveyTitle: '지운 조사', teamId: 't1', teamName: '1팀', bulkSent: 2950, singleSent: 0, fallbackSent: 0, testSent: 0, failed: 0, chargedFailed: 0, sent: 2950, costKrw: 131_200, provisional: false },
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

  it('내부 계정이 아니면(로그인 안 함 · 게스트 · 외부 주체 · 비활성) 403 — 집계를 부르지 않는다', async () => {
    const res = await get('?month=2026-11');
    expect(res.status).toBe(403);
    expect(overview).not.toHaveBeenCalled();
  });

  it('달 모양이 틀리거나 없거나 문자를 보낸 달 목록에 없는 달이면 404', async () => {
    authState.user = { id: 'admin-1' };
    expect((await get('')).status).toBe(404);
    expect((await get('?month=2026-13')).status).toBe(404);
    expect((await get('?month=nope')).status).toBe(404);
    // 요약이 지금 달로 바꿔 돌려준 경우 — 다른 달의 파일을 내려 주지 않는다
    expect((await get('?month=2025-01')).status).toBe(404);
  });

  it('내부 계정은 그 달의 엑셀을 받는다 — 파일명 · no-store · 두 시트, 잠정 달은 지금 계산', async () => {
    authState.user = { id: 'admin-1' };
    const res = await get('?month=2026-11');
    expect(res.status).toBe(200);
    expect(overview).toHaveBeenCalledWith({ month: '2026-11' });
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(decodeURIComponent(res.headers.get('Content-Disposition') ?? '')).toBe(
      'attachment; filename="문자비용정산_2026-11.xlsx"',
    );

    const wb = await load(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['팀별 사용량', '설문별 통수']);
    expect(String(rowOf(wb.getWorksheet('팀별 사용량')!, '확정')?.[1])).toContain('미확정');
  });

  it('잠정 묶음이 남은 달은 잠정 안내 줄과 설문 줄의 「잠정」 표시가 있다', async () => {
    authState.user = { id: 'admin-1' };
    overview.mockResolvedValueOnce(
      overviewOf(
        summary({
          pendingBatches: 2,
          overdueBatches: 0,
          canConfirm: false,
          confirmBlock: 'pending_batches',
          surveys: [{ ...summary().surveys[0]!, provisional: true }],
        }),
      ),
    );
    const wb = await load(await get('?month=2026-11'));
    expect(String(rowOf(wb.getWorksheet('팀별 사용량')!, '잠정')?.[1])).toContain('2건');
    expect(rowOf(wb.getWorksheet('설문별 통수')!, '중소기업 실태조사')?.[10]).toBe('잠정');
  });

  it('확정한 달은 확정 표의 고정 숫자 · 확정 기록을 옮기고, 지운 설문은 「지운 설문」으로 적는다', async () => {
    authState.user = { id: 'admin-1' };
    const wb = await load(await get('?month=2026-10'));
    const team = wb.getWorksheet('팀별 사용량')!;
    expect(String(rowOf(team, '확정')?.[1])).toContain('admin@example.com');
    expect(rowOf(team, '1팀')?.[1]).toBe(2950);
    expect(rowOf(team, '합계')?.[7]).toBe(131_200);
    expect(rowOf(wb.getWorksheet('설문별 통수')!, '지운 조사 (지운 설문)')?.[9]).toBe(131_200);
  });

  it('개인정보가 없다 — 두 시트의 머리 줄은 정해진 열뿐이다', async () => {
    authState.user = { id: 'admin-1' };
    const wb = await load(await get('?month=2026-11'));
    const headers = wb.worksheets.flatMap((ws) => {
      const out: string[] = [];
      ws.eachRow((row) => {
        const v = (row.values as unknown[]).slice(1);
        if (v[0] === '팀' || v[0] === '설문') out.push(...v.filter((x): x is string => typeof x === 'string'));
      });
      return out;
    });
    for (const h of headers) expect(h).not.toMatch(/휴대폰|전화|번호|이메일|이름|주소/);
  });
});
