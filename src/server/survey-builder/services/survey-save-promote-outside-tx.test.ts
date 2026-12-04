import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 설문 저장의 R2 promote(tmp → 영구 prefix copy)는 트랜잭션을 열기 **전에** 끝난다.
 *
 * 안에서 하면 파일 수 × R2 왕복 동안 풀러 연결과 설문 행 잠금을 쥔 채 기다린다. 그래서 트랜잭션이
 * 열리는 순간 멈추게 해 두고, promote 가 그 전에 이미 불렸는지를 본다 — 안에서 부르던 옛 순서라면
 * 콜백이 돌지 않으므로 promote 기록이 비어 빨개진다.
 */

const events: string[] = [];
const TX_OPENED = new Error('tx opened');
const findSurveyOutsideTx = vi.fn<() => Promise<Record<string, unknown> | undefined>>(
  async () => undefined,
);

vi.mock('@/db', () => ({
  db: {
    transaction: vi.fn(async () => {
      events.push('tx');
      throw TX_OPENED;
    }),
    query: { surveys: { findFirst: () => findSurveyOutsideTx() } },
  },
}));

vi.mock('@/server/survey-access', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertSurveyCapability: vi.fn(),
}));
vi.mock('./surveys', () => ({ resolveNewSurveyOwnership: vi.fn() }));
vi.mock('@/server/storage-lifecycle/key-extract', () => ({
  extractR2KeysFromJsonbValue: vi.fn(() => []),
}));
vi.mock('@/server/storage-lifecycle/save-diff-collector', () => ({
  collectSaveDiffAndRevival: vi.fn(),
  collectFieldLimitedSaveDiff: vi.fn(),
}));
vi.mock('@/lib/survey/survey-image-promote', () => ({
  promoteSurveyImages: vi.fn(async (v: unknown) => {
    events.push('images');
    return v;
  }),
  promoteSurveyResponseHeader: vi.fn(async (v: unknown) => {
    events.push('header');
    return v ?? null;
  }),
}));
vi.mock('@/lib/survey/notice-attachment-promote', () => ({
  promoteNoticeAttachments: vi.fn(async (v: unknown) => {
    events.push('attachments');
    return v;
  }),
}));

import { promoteSurveyImages } from '@/lib/survey/survey-image-promote';
import { assertSurveyCapability, SurveyAccessError } from '@/server/survey-access';

import { saveSurveyDiff, saveSurveyWithDetails } from './survey-save';

const SURVEY_ID = '11111111-2222-4333-8444-555555555555';
const QUESTION = { id: '22222222-2222-4333-8444-555555555555', groupId: null } as never;
const SETTINGS = {
  isPublic: true,
  allowMultipleResponses: false,
  showProgressBar: true,
  shuffleQuestions: false,
  requireLogin: false,
  thankYouMessage: '감사합니다',
  responseHeader: { logo: { imageUrl: 'https://cdn.test/tmp/survey/logo.webp' } },
};

beforeEach(() => {
  vi.clearAllMocks();
  events.length = 0;
  findSurveyOutsideTx.mockResolvedValue(undefined);
});

describe('saveSurveyDiff — promote 는 트랜잭션 앞', () => {
  it('헤더·질문 이미지·첨부를 옮긴 뒤에 트랜잭션을 연다', async () => {
    await expect(
      saveSurveyDiff({
        surveyId: SURVEY_ID,
        metadata: { title: '설문', settings: SETTINGS },
        questionChanges: { deleted: [], upserted: [QUESTION] },
      } as never),
    ).rejects.toBe(TX_OPENED);

    expect(events).toEqual(['header', 'images', 'attachments', 'tx']);
    expect(promoteSurveyImages).toHaveBeenCalledWith([QUESTION]);
  });

  it('메타·질문 변경이 없으면 R2 를 부르지 않는다', async () => {
    await expect(
      saveSurveyDiff({
        surveyId: SURVEY_ID,
        questionChanges: { deleted: [], upserted: [] },
      } as never),
    ).rejects.toBe(TX_OPENED);

    expect(events).toEqual(['tx']);
  });
});

describe('saveSurveyWithDetails — promote 는 트랜잭션 앞', () => {
  it('헤더·질문 이미지·첨부를 옮긴 뒤에 트랜잭션을 연다', async () => {
    await expect(
      saveSurveyWithDetails({ id: 'u-1', isSuperadmin: false, userType: 'internal' }, {
        id: SURVEY_ID,
        title: '설문',
        questions: [QUESTION],
        groups: [],
        settings: SETTINGS,
      } as never),
    ).rejects.toBe(TX_OPENED);

    expect(events).toEqual(['header', 'images', 'attachments', 'tx']);
  });

  it('질문이 없으면 질문 promote 를 건너뛴다', async () => {
    await expect(
      saveSurveyWithDetails({ id: 'u-1', isSuperadmin: false, userType: 'internal' }, {
        id: SURVEY_ID,
        title: '설문',
        questions: [],
        groups: [],
        settings: SETTINGS,
      } as never),
    ).rejects.toBe(TX_OPENED);

    expect(events).toEqual(['header', 'tx']);
  });
});

describe('saveSurveyWithDetails — 기존 설문의 거부는 복사보다 먼저', () => {
  const actor = { id: 'u-1', isSuperadmin: false, userType: 'internal' } as const;
  const payload = () =>
    ({
      id: SURVEY_ID,
      title: '설문',
      questions: [QUESTION],
      groups: [],
      settings: SETTINGS,
    }) as never;

  it('편집 권한이 없으면 forbidden 으로 끝나고 R2 를 부르지 않는다', async () => {
    findSurveyOutsideTx.mockResolvedValue({ id: SURVEY_ID, deletedAt: null });
    vi.mocked(assertSurveyCapability).mockRejectedValueOnce(new SurveyAccessError('forbidden'));

    await expect(saveSurveyWithDetails(actor, payload())).rejects.toMatchObject({
      reason: 'forbidden',
    });
    expect(events).toEqual([]);
  });

  it('삭제된 설문이면 not_found 로 끝나고 R2 를 부르지 않는다', async () => {
    findSurveyOutsideTx.mockResolvedValue({ id: SURVEY_ID, deletedAt: new Date() });

    await expect(saveSurveyWithDetails(actor, payload())).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(events).toEqual([]);
    expect(assertSurveyCapability).not.toHaveBeenCalled();
  });

  it('편집할 수 있으면 미리 묻고 나서 복사하고, 그다음 트랜잭션을 연다', async () => {
    findSurveyOutsideTx.mockResolvedValue({ id: SURVEY_ID, deletedAt: null });
    vi.mocked(assertSurveyCapability).mockImplementationOnce(async () => {
      events.push('gate');
    });

    await expect(saveSurveyWithDetails(actor, payload())).rejects.toBe(TX_OPENED);
    expect(events).toEqual(['gate', 'header', 'images', 'attachments', 'tx']);
    expect(assertSurveyCapability).toHaveBeenCalledWith(actor, SURVEY_ID, 'survey.edit');
  });
});
