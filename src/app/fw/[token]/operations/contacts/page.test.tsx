import { describe, expect, it, vi } from 'vitest';

/**
 * 외주 실사 링크의 조사 대상 목록 — 「+ 조사 대상 추가」가 지금 목록 주소(필터 · 쪽)를 실어 가, 저장하고
 * 돌아오면 같은 목록으로 온다(내부 목록과 같다, 2026-12-03 아키텍처 리뷰 D8).
 */

const access = vi.hoisted(() => ({ assert: vi.fn() }));
vi.mock('@/server/page-fieldwork-link-access', () => ({
  assertFieldworkLinkPageAccess: access.assert,
}));
vi.mock('@/server/data-scope', () => ({ getOperationsDataScope: vi.fn(async () => ({})) }));
vi.mock('@/server/read-models/contacts-list-page', () => ({
  loadContactsListPage: vi.fn(async () => ({})),
}));
vi.mock('@/server/fieldwork-share-scope', () => ({
  resolveFieldworkShare: () => ({ kind: 'all' }),
  fieldworkListShowsContactOwner: () => true,
}));

import FieldworkLinkContactsPage from './page';

describe('외주 링크 조사 대상 목록 페이지', () => {
  it('지금 목록 주소를 목록 화면에 넘긴다 — 한 명 추가 뒤 같은 필터 · 쪽으로 돌아온다', async () => {
    access.assert.mockResolvedValue({
      actor: { kind: 'link' },
      surveyId: 'survey-1',
      capabilities: new Set(['contacts.view', 'contacts.append']),
    });

    const element = await FieldworkLinkContactsPage({
      params: Promise.resolve({ token: 'tok' }),
      searchParams: Promise.resolve({ q: '홍길동', page: '2' }),
    });

    expect((element.props as { listQuery?: string }).listQuery).toBe(
      new URLSearchParams({ q: '홍길동', page: '2' }).toString(),
    );
  });
});
