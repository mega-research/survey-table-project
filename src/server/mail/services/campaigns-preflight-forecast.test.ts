import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 단체 메일 preflight 의 정산 예측(PRD §7) — 켜면 싣고, 끄면 재료를 읽지도 않고, 실패해도 preflight 는 성공한다.
 * 수신자 판정·정산 재료는 모킹하고 예측 계산(`forecastSend`)은 진짜를 쓴다.
 */

vi.mock('@/db', () => ({ db: {} }));
vi.mock('@/server/data-scope', () => ({
  loadOperationsDataScope: vi.fn(async () => ({ isTest: false })),
  lockWriteScope: vi.fn(),
}));
vi.mock('@/server/read-models/send-address', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/read-models/send-address')>()),
  loadBouncedAddresses: vi.fn(async () => new Set<string>()),
}));
vi.mock('./campaigns-read', () => ({
  preflightRecipients: vi.fn(async () => ({
    validIds: ['a', 'b', 'c'],
    unsubscribedIds: [],
    excludedByCodeIds: [],
    emailMissingIds: [],
    bouncedIds: [],
    notFoundIds: [],
  })),
}));
vi.mock('./send-forecast', () => ({ loadSendForecastBasis: vi.fn() }));

import { previewPreflight } from './campaigns';
import { loadSendForecastBasis } from './send-forecast';

const SURVEY_ID = '11111111-1111-4111-8111-111111111111';
const input = { surveyId: SURVEY_ID, selectedContactIds: [] };

describe('previewPreflight — 정산 예측', () => {
  beforeEach(() => vi.clearAllMocks());

  it('켜면 지금 주기 재료에 이번 발송 validCount 를 더한 예측을 싣는다', async () => {
    vi.mocked(loadSendForecastBasis).mockResolvedValue({
      plan: { includedEmails: 10, overagePer1kKrw: 1_300, monthlyFeeKrw: 28_000 },
      teams: [{ teamId: 't1', name: '1팀', sortOrder: 0, share: 5, sent: 4 }],
      unassignedSent: 5,
      surveyTeam: { teamId: 't1', name: '1팀' },
      shareStatus: 'saved',
    });
    const res = await previewPreflight(input, { billingForecast: true });
    expect(res.validCount).toBe(3);
    expect(loadSendForecastBasis).toHaveBeenCalledWith({ surveyId: SURVEY_ID });
    expect(res.billingForecast).toEqual({
      remainingIncluded: 1,
      team: { name: '1팀', remainingShare: 1 },
      projectedOverage: 2, // 9 + 3 − 10
      projectedOverageBundles: 1,
      projectedOverageCostKrw: 1_300,
      shareStatus: 'saved',
    });
  });

  it('끄면(게스트) 정산 재료를 읽지 않고 null', async () => {
    const res = await previewPreflight(input, { billingForecast: false });
    expect(loadSendForecastBasis).not.toHaveBeenCalled();
    expect(res.billingForecast).toBeNull();
    expect(res.validCount).toBe(3);
  });

  it('예측 재료 읽기가 던져도 preflight 는 성공하고 예측만 null', async () => {
    vi.mocked(loadSendForecastBasis).mockRejectedValue(new Error('집계 실패'));
    const res = await previewPreflight(input, { billingForecast: true });
    expect(res.billingForecast).toBeNull();
    expect(res.validCount).toBe(3);
  });

  it('팀 없는 설문은 team 이 null', async () => {
    vi.mocked(loadSendForecastBasis).mockResolvedValue({
      plan: { includedEmails: 100, overagePer1kKrw: 1_300, monthlyFeeKrw: 28_000 },
      teams: [],
      unassignedSent: 0,
      surveyTeam: null,
      shareStatus: 'no-teams',
    });
    const res = await previewPreflight(input, { billingForecast: true });
    expect(res.billingForecast?.team).toBeNull();
    expect(res.billingForecast?.shareStatus).toBe('no-teams');
  });
});
