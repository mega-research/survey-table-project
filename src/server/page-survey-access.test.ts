import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * RSC 페이지 관문 어댑터 (티켓 09·10).
 *
 * 페이지 표면은 거부 사유를 가르지 않는다 — 전부 notFound() 접기. 콘솔 페이지 관문
 * (assertSurveyConsolePageAccess)은 구 assertGuestSurveyPageAccess 의 게스트 판정에
 * 내부 계정 capability 판정을 더한 대체재라, 그 가드의 테스트를 여기가 승계한다.
 */

const { notFound, redirect, requireAuth } = vi.hoisted(() => ({
  notFound: vi.fn((): never => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  requireAuth: vi.fn(),
}));

vi.mock('next/navigation', () => ({ notFound, redirect }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-request-path': '/surveys/s1/operations/contacts' }),
}));
vi.mock('@/lib/auth', () => ({ requireAuth }));
// 판정 조회만 대역으로 바꾼다 — 거부 사유(denialReasonFor)와 오류 모양은 코어 그대로다.
vi.mock('./survey-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./survey-access')>();
  return { ...actual, loadSurveyCapabilities: vi.fn() };
});

import { SurveyAccessError, loadSurveyCapabilities } from './survey-access';
import {
  assertSurveyCapabilityPage,
  assertSurveyConsolePageAccess,
} from './page-survey-access';

const SURVEY_ID = '11111111-2222-4333-8444-555555555555';
const internalViewer = {
  id: 'admin-1',
  isSuperadmin: false,
  userType: 'internal' as const,
};

describe('assertSurveyCapabilityPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('관문을 통과하면 그대로 지나간다', async () => {
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(
      new Set(['survey.view', 'operations.view'] as const),
    );
    await expect(
      assertSurveyCapabilityPage(internalViewer, SURVEY_ID, 'operations.view'),
    ).resolves.toBeUndefined();
    expect(notFound).not.toHaveBeenCalled();
  });

  it('없는 설문은 notFound 로 접는다', async () => {
    vi.mocked(loadSurveyCapabilities).mockRejectedValueOnce(new SurveyAccessError('not_found'));
    await expect(
      assertSurveyCapabilityPage(internalViewer, SURVEY_ID, 'contacts.view'),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['볼 수 없는 설문(not_found)', new Set<never>()],
    ['보이지만 그 작업 권한이 없는 설문(forbidden)', new Set(['survey.view'] as const)],
  ])('%s도 사유 불문 notFound 로 접는다', async (_label, capabilities) => {
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(capabilities);
    await expect(
      assertSurveyCapabilityPage(internalViewer, SURVEY_ID, 'contacts.view'),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('판정 이외의 예외는 그대로 던진다 — DB 장애를 404 로 접지 않는다', async () => {
    vi.mocked(loadSurveyCapabilities).mockRejectedValueOnce(new Error('connection lost'));
    await expect(
      assertSurveyCapabilityPage(internalViewer, SURVEY_ID, 'survey.view'),
    ).rejects.toThrow('connection lost');
    expect(notFound).not.toHaveBeenCalled();
  });
});

describe('assertSurveyConsolePageAccess — 게스트 허용 콘솔 페이지 관문 (티켓 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('판정 결과를 viewer 와 **함께** 돌려준다 — 화면이 같은 조회를 다시 하지 않는다', async () => {
    // 콘솔 화면은 관문을 지난 뒤 헤더·탭·액션을 그 집합으로 그린다(티켓 02·06). 여기서
    // 집합을 안 주면 화면이 loadSurveyCapabilities 를 따로 불러 판정 조회가 하나 더 는다.
    requireAuth.mockResolvedValue(internalViewer);
    const capabilities = new Set(['responses.view', 'survey.view'] as const);
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(capabilities);
    await expect(assertSurveyConsolePageAccess(SURVEY_ID, 'responses.view')).resolves.toEqual({
      user: internalViewer,
      capabilities,
    });
    expect(loadSurveyCapabilities).toHaveBeenCalledWith(internalViewer, SURVEY_ID);
  });

  it('요구 capability 가 없으면 notFound 로 접힌다', async () => {
    requireAuth.mockResolvedValue(internalViewer);
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(new Set(['survey.view'] as const));
    await expect(assertSurveyConsolePageAccess(SURVEY_ID, 'contacts.view')).rejects.toThrow(
      'NEXT_NOT_FOUND',
    );
  });

  it('없는 설문·볼 수 없는 설문도 notFound 로 접힌다 — 타 팀 설문 존재 은닉', async () => {
    requireAuth.mockResolvedValue(internalViewer);
    vi.mocked(loadSurveyCapabilities).mockRejectedValueOnce(new SurveyAccessError('not_found'));
    await expect(
      assertSurveyConsolePageAccess(SURVEY_ID, 'contacts.view'),
    ).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('DB 장애는 notFound 로 접지 않는다 — 조용한 404 는 장애를 권한 문제로 오독하게 한다', async () => {
    requireAuth.mockResolvedValue(internalViewer);
    vi.mocked(loadSurveyCapabilities).mockRejectedValueOnce(new Error('connection lost'));
    await expect(assertSurveyConsolePageAccess(SURVEY_ID, 'contacts.view')).rejects.toThrow(
      'connection lost',
    );
    expect(notFound).not.toHaveBeenCalled();
  });

  // 티켓 21 이 이 가드의 env grant 게스트 분기를 걷었다 — 게스트는 내부 구역에 아예
  // 들어오지 못하고(레이아웃 유형 게이트) 자기 화면은 /guest 다.
  it('세션이 없으면 capability 판정까지 가지 않고 원래 경로를 실어 로그인으로 보낸다', async () => {
    requireAuth.mockRejectedValue(new Error('인증이 필요합니다.'));
    await expect(assertSurveyConsolePageAccess(SURVEY_ID, 'contacts.view')).rejects.toThrow(
      `NEXT_REDIRECT /login?redirect=${encodeURIComponent('/surveys/s1/operations/contacts')}`,
    );
    expect(loadSurveyCapabilities).not.toHaveBeenCalled();
  });
});
