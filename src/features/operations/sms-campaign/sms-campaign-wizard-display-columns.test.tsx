import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { MailDisplayColumn } from '@/lib/contacts/mail-display-columns';
import type { SmsCandidateRow, SmsTemplateRow } from '@/shared/contracts/sms-io';

/**
 * 문자 새 회차 대상 표의 「발송 표 표시」 열 (시안 장면 ②) — 메일 위저드와 같은 표시 열이다.
 * 개인정보 열은 가린 값, 컨택원은 지금 맡겨진 이름.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/surveys/sv-1/operations/sms/campaigns/new',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/features/operations/queries/use-sms-campaigns', () => ({
  useFetchSmsCandidateIds: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCreateSmsCampaign: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePreflightSmsCampaign: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } } },
}));

import { SmsCampaignWizard } from './sms-campaign-wizard';

const template: SmsTemplateRow = {
  id: 'tpl-1',
  name: '1차 안내',
  title: '설문 안내',
  body: '안녕하세요.',
  buttonLabel: '설문하러 가기',
  updatedAt: new Date('2026-12-10T00:00:00Z'),
};

const rows: SmsCandidateRow[] = [
  {
    id: 'ct-1',
    resid: 10231,
    attrs: { 기관명: '한빛정밀' },
    piiMasks: { 담당자: '김*수', 휴대폰: '010-****-2381' },
    assignmentName: '이수진',
    phoneMasked: '010-****-2381',
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
  },
  {
    id: 'ct-2',
    resid: 10234,
    attrs: { 기관명: '동해물산' },
    piiMasks: {},
    assignmentName: null,
    phoneMasked: '010-****-5519',
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
  },
];

const displayColumns: MailDisplayColumn[] = [
  { key: '기관명', label: '기관명', kind: 'attrs', source: 'attrs.기관명' },
  { key: '담당자', label: '담당자', kind: 'pii', source: 'pii.담당자' },
  { key: '휴대폰', label: '휴대폰', kind: 'pii', source: 'pii.휴대폰' },
  { key: 'contact_owner', label: '컨택원', kind: 'owner', source: 'system.contact_owner' },
];

function renderWizard() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SmsCampaignWizard
        surveyId="sv-1"
        templates={[template]}
        initialTemplateId="tpl-1"
        candidates={{ rows, total: 2, page: 1, pageSize: 20, excludedByContactResult: 0 }}
        currentFilter={{ unrespondedOnly: false }}
        initialClauses={[]}
        columnCandidates={[]}
        resultCodeOptions={[]}
        assignmentOptions={[]}
        unresolvedClauseCount={0}
        displayColumns={displayColumns}
        showResid
        sendMode={{ kind: 'simulated' }}
        previewSample={{ attrs: { 기관명: '한빛정밀' }, inviteUrl: 'https://s.example.kr/i/AbCdEfGhIj', resid: 1 }}
        linkPlaceholder="https://s.example.kr/i/0000000000"
      />
    </QueryClientProvider>,
  );
}

/** 대상 표 — 「현재 페이지 전체 선택」 체크박스가 있는 표 */
function candidateTable(): HTMLElement {
  return screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' }).closest('table')!;
}

describe('문자 새 회차 대상 표 — 발송 표 표시 열', () => {
  it('명단 열 · 개인정보 열(가린 값) · 컨택원을 컬럼 설정 순서대로 시스템ID 다음에 그린다', () => {
    renderWizard();
    const table = candidateTable();
    const headerTexts = within(table)
      .getAllByRole('columnheader')
      .map((th) => th.textContent ?? '');
    expect(headerTexts.slice(1, 6)).toEqual(['시스템ID', '기관명', '담당자', '휴대폰', '컨택원']);

    const [, first, second] = within(table).getAllByRole('row');
    const firstCells = within(first!)
      .getAllByRole('cell')
      .map((c) => c.textContent ?? '');
    expect(firstCells.slice(1, 6)).toEqual(['#10231', '한빛정밀', '김*수', '010-****-2381', '이수진']);

    // 가린 값이 없는 칸 · 배정이 없는 컨택원은 대시
    const secondCells = within(second!)
      .getAllByRole('cell')
      .map((c) => c.textContent ?? '');
    expect(secondCells.slice(1, 6)).toEqual(['#10234', '동해물산', '—', '—', '—']);
  });
});
