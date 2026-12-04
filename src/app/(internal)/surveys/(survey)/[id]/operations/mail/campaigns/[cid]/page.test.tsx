import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 단체 메일 회차 상세 — 「다음 순위로 보내기」를 끈 회차라는 표기.
 *
 * 끈 회차는 반송돼도 대체 발송이 나가지 않는다. 그 사실이 화면 어디에도 없으면 담당자가 나중에
 * 「왜 다음 주소로 안 나갔나」를 알 수 없다. 문자 회차 상세와 같은 글자로 머리에 한 줄 보인다.
 */

const { getCampaignDetailMock } = vi.hoisted(() => ({ getCampaignDetailMock: vi.fn() }));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/server/mail/services/campaigns-read', () => ({
  getCampaignDetail: getCampaignDetailMock,
  listCampaignRecipients: vi.fn(async () => ({ rows: [], total: 0, page: 1 })),
  listCampaignRecipientFacets: vi.fn(async () => ({
    groupValues: [],
    errorReasons: [],
    resultCodes: [],
    hasEmptyGroup: false,
    hasEmptyError: false,
    hasEmptyResult: false,
  })),
}));
vi.mock('@/server/read-models/contacts', () => ({
  getContactColumnScheme: vi.fn(async () => null),
}));
vi.mock('@/server/data-scope', () => ({
  getOperationsDataScope: vi.fn(async () => 'real'),
}));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: vi.fn(async () => false) }));
// 관문은 이 테스트가 보는 것이 아니다(rsc-page-guards · page-survey-access 테스트가 본다).
vi.mock('@/server/page-survey-access', () => ({
  assertSurveyConsolePageAccess: vi.fn(async () => ({ capabilities: new Set(['mail.view']) })),
}));
// 수신자 표 · 버튼은 이 테스트가 보는 것이 아니다 — router 를 쓰는 클라이언트 조각이라 자리만 둔다.
vi.mock('@/features/operations/mail-campaign/campaign-recipients-table', () => ({
  CampaignRecipientsTable: () => null,
}));
vi.mock('@/features/operations/mail-campaign/cancel-campaign-button', () => ({
  CancelCampaignButton: () => null,
}));
vi.mock('@/features/operations/mail-campaign/resync-campaign-button', () => ({
  ResyncCampaignButton: () => null,
}));

import CampaignDetailPage from './page';

function detail(overrides: Record<string, unknown> = {}) {
  return {
    id: 'camp-1',
    surveyId: 'sv-1',
    runNumber: 3,
    kind: 'bulk',
    parentCampaignId: null,
    title: '3차 안내',
    status: 'completed',
    mailTemplateId: null,
    templateName: null,
    subjectSnapshot: '설문 안내',
    bodyHtmlSnapshot: '<p>본문</p>',
    fromLocalSnapshot: 'survey',
    fromNameSnapshot: '조사',
    replyToSnapshot: null,
    attachmentsSnapshot: [],
    filterSnapshot: { clauses: [] },
    fallbackEnabled: true,
    recipientCount: 2,
    queuedCount: 0,
    sentCount: 0,
    deliveredCount: 1,
    openedCount: 0,
    bouncedCount: 1,
    complainedCount: 0,
    failedCount: 0,
    skippedUnsubscribedCount: 0,
    currentUnsubscribedCount: 0,
    startedAt: new Date('2026-11-10T01:00:00Z'),
    completedAt: new Date('2026-11-10T01:05:00Z'),
    createdAt: new Date('2026-11-10T01:00:00Z'),
    createdBy: null,
    ...overrides,
  };
}

async function renderPage() {
  const element = await CampaignDetailPage({
    params: Promise.resolve({ id: 'sv-1', cid: 'camp-1' }),
    searchParams: Promise.resolve({}),
  });
  return render(element);
}

describe('단체 메일 회차 상세 — 다음 순위로 보내기 표기', () => {
  beforeEach(() => {
    getCampaignDetailMock.mockReset();
  });

  it('끈 회차는 머리에 「다음 순위로 보내기 꺼짐」을 글자로 보인다', async () => {
    getCampaignDetailMock.mockResolvedValue(detail({ fallbackEnabled: false }));
    await renderPage();

    expect(screen.getByRole('heading', { name: '3차 안내' })).toBeTruthy();
    expect(screen.getByText(/다음 순위로 보내기 꺼짐/)).toBeTruthy();
  });

  it('켜진 회차(기본)에는 그 표기가 없다 — 지금까지의 화면 그대로다', async () => {
    getCampaignDetailMock.mockResolvedValue(detail({ fallbackEnabled: true }));
    await renderPage();

    expect(screen.getByRole('heading', { name: '3차 안내' })).toBeTruthy();
    expect(screen.queryByText(/다음 순위로 보내기/)).toBeNull();
  });
});
