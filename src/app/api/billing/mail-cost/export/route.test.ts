import ExcelJS from 'exceljs';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CycleSummary } from '@/shared/contracts/mail-io';

/**
 * 정산 엑셀 라우트 — 관문(`requireAuth` = 세션 + active + 내부 계정, 아니면 404)과 주기 고르기.
 * 숫자 자체는 `billing-settlement-workbook.test.ts` 와 실DB `mail-team-billing-export.realdb.test.ts` 가 본다.
 */
const { authState, summary } = vi.hoisted(() => ({
  authState: { user: null as null | { id: string } },
  summary: vi.fn(),
}));

// requireAuth 가 게스트·실사·비활성 계정을 거르는 판정은 `src/lib/auth` 쪽 테스트가 본다 — 여기서는 통과·거부만 흉내 낸다.
vi.mock('@/lib/auth', () => ({
  requireAuth: vi.fn(async () => {
    if (!authState.user) throw new Error('인증이 필요합니다.');
    return authState.user;
  }),
}));
vi.mock('@/server/mail/services/billing-cycle-summary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/mail/services/billing-cycle-summary')>()),
  computeCycleSummary: summary,
}));

import { GET } from './route';

const cycle: CycleSummary = {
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
  totalBillable: 51_000,
  overageCount: 1_000,
  overageBundles: 1,
  overageCostKrw: 1_300,
  commonOverageCostKrw: 0,
  monthlyFeeKrw: 28_000,
  totalCostKrw: 29_300,
  teams: [{ teamId: 't1', name: '1팀', archived: false, share: 50_000, sent: 51_000, overShare: 1_000, costKrw: 1_300 }],
  unassigned: { sent: 0, receivedCount: 0, forwardedCount: 0, surveys: [] },
  shareStatus: 'saved',
  settlement: null,
  canConfirm: true,
  confirmRecommendedAfter: new Date('2026-12-22T00:00:00Z'),
  settlementFingerprint: 'fp-test',
  campaigns: [],
};

function get(query: string) {
  return GET(new NextRequest(`http://localhost/api/billing/mail-cost/export${query}`));
}

describe('GET /api/billing/mail-cost/export', () => {
  beforeEach(() => {
    authState.user = null;
    summary.mockReset();
    summary.mockImplementation(async (key: string) => (key === cycle.cycleKey ? cycle : null));
  });

  it('내부 계정이 아니면(로그인 안 함·게스트·실사·비활성) 404 — 집계를 부르지 않는다', async () => {
    const res = await get(`?cycle=${cycle.cycleKey}`);
    expect(res.status).toBe(404);
    expect(summary).not.toHaveBeenCalled();
  });

  it('모르는 주기·주기 없는 요청은 404', async () => {
    authState.user = { id: 'admin-1' };
    expect((await get('?cycle=2099-01-01T00:00:00.000Z')).status).toBe(404);
    expect((await get('')).status).toBe(404);
  });

  it('내부 계정은 그 주기의 엑셀을 받는다 — 파일명·no-store·두 시트', async () => {
    authState.user = { id: 'admin-1' };
    const res = await get(`?cycle=${encodeURIComponent(cycle.cycleKey)}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const disposition = res.headers.get('Content-Disposition') ?? '';
    expect(decodeURIComponent(disposition)).toBe('attachment; filename="메일비용정산_2026-11-21_2026-12-21.xlsx"');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(wb.worksheets.map((w) => w.name)).toEqual(['팀별 정산', '설문별 통수']);
  });
});
