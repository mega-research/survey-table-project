import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MailDisplayColumn } from '@/lib/contacts/mail-display-columns';
import type { SmsCandidateRow, SmsTemplateRow } from '@/shared/contracts/sms-io';

/**
 * 문자 새 회차 대상 표의 「최근 문자」 열과 머리글 조건 (시안 장면 ② · 결정 S1 · S3).
 * - 칸: 최근 문자 상태 배지, 받음이면 받은 방식(RCS · LMS). 보낸 적 없으면 대시.
 * - 머리글: 「최근 문자」·「컨택원」 깔때기 — 메일 위저드 머리글 필터와 같은 주소 문법(hcol/hm/hv).
 */

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/surveys/sv-1/operations/sms/campaigns/new',
  useSearchParams: () => new URLSearchParams('templateId=tpl-1'),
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

function row(
  id: string,
  resid: number,
  latest: Pick<SmsCandidateRow, 'latestSmsStatus' | 'latestSmsChannel'>,
): SmsCandidateRow {
  return {
    id,
    resid,
    attrs: {},
    piiMasks: {},
    assignmentName: null,
    phoneMasked: '010-****-0000',
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
    ...latest,
  };
}

const rows: SmsCandidateRow[] = [
  row('ct-1', 1, { latestSmsStatus: 'delivered', latestSmsChannel: 'rcs' }),
  row('ct-2', 2, { latestSmsStatus: 'failed', latestSmsChannel: null }),
  row('ct-3', 3, { latestSmsStatus: 'optout', latestSmsChannel: null }),
  row('ct-4', 4, { latestSmsStatus: 'none', latestSmsChannel: null }),
  row('ct-5', 5, { latestSmsStatus: 'pending', latestSmsChannel: null }),
];

const displayColumns: MailDisplayColumn[] = [
  { key: 'contact_owner', label: '컨택원', kind: 'owner', source: 'system.contact_owner' },
];

function renderWizard() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SmsCampaignWizard
        surveyId="sv-1"
        templates={[template]}
        initialTemplateId="tpl-1"
        candidates={{ rows, total: rows.length, page: 1, pageSize: 20, excludedByContactResult: 0 }}
        currentFilter={{}}
        initialClauses={[]}
        columnCandidates={[]}
        resultCodeOptions={[]}
        assignmentOptions={[{ id: 'as-1', name: '이수진', order: 1 }]}
        unresolvedClauseCount={0}
        displayColumns={displayColumns}
        showResid
        sendMode={{ kind: 'simulated' }}
        previewSample={null}
        linkPlaceholder="https://s.example.kr/i/0000000000"
      />
    </QueryClientProvider>,
  );
}

function candidateTable(): HTMLElement {
  return screen.getByRole('checkbox', { name: '현재 페이지 전체 선택' }).closest('table')!;
}

/** router.push 마지막 호출의 쿼리 */
function pushedParams(): URLSearchParams {
  const last = pushMock.mock.calls.at(-1);
  if (!last) throw new Error('router.push 미호출');
  return new URLSearchParams(String(last[0]).split('?')[1] ?? '');
}

beforeEach(() => {
  pushMock.mockReset();
});

describe('문자 새 회차 대상 표 — 「최근 문자」 열', () => {
  it('「응답 상태」와 「최근 결과코드」 사이에 「최근 문자」 열이 선다', () => {
    renderWizard();
    const headers = within(candidateTable())
      .getAllByRole('columnheader')
      .map((th) => th.textContent ?? '');
    expect(headers.slice(-3)).toEqual(['응답 상태', '최근 문자', '최근 결과코드']);
  });

  it('칸은 최근 문자 상태 글자 — 받음이면 받은 방식을 붙이고, 보낸 적 없으면 대시', () => {
    renderWizard();
    const [, ...bodyRows] = within(candidateTable()).getAllByRole('row');
    const latestCells = bodyRows.map((r) => {
      const cells = within(r).getAllByRole('cell');
      return cells.at(-2)!.textContent;
    });
    expect(latestCells).toEqual(['받음RCS', '실패', '수신거부', '—', '발송 중']);
  });
});

describe('문자 새 회차 대상 표 — 머리글 조건', () => {
  it('「최근 문자」 깔때기는 값 여섯을 보이고, 고른 값을 메일 머리글과 같은 주소 문법으로 건다', async () => {
    const user = userEvent.setup();
    renderWizard();

    await user.click(screen.getByRole('button', { name: '최근 문자 필터' }));
    const options = ['보낸 적 없음', '발송 중', '받음', '실패', '건너뜀', '수신거부'];
    for (const label of options) {
      expect(screen.getByRole('checkbox', { name: label })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('checkbox', { name: '수신거부' }));
    await user.click(screen.getByRole('checkbox', { name: '실패' }));
    await user.click(screen.getByRole('button', { name: '적용' }));

    const p = pushedParams();
    expect(p.getAll('hcol')).toEqual(['system.sms_status']);
    expect(p.getAll('hm')).toEqual(['in']);
    // 선택지 순서대로 — 실패 다음 수신거부
    expect(p.getAll('hv')).toEqual(['failed\u001foptout']);
    expect(p.get('templateId')).toBe('tpl-1');
  });

  it('「컨택원」 열에도 깔때기가 서고, 이 설문의 컨택원과 배정 없음을 고를 수 있다', async () => {
    const user = userEvent.setup();
    renderWizard();

    await user.click(screen.getByRole('button', { name: '컨택원 필터' }));
    expect(screen.getByRole('checkbox', { name: '이수진' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '— (없음)' })).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: '이수진' }));
    await user.click(screen.getByRole('button', { name: '적용' }));

    const p = pushedParams();
    expect(p.getAll('hcol')).toEqual(['system.contact_owner']);
    expect(p.getAll('hv')).toEqual(['as-1']);
  });

  it('넘치는 대상 표는 키보드로 스크롤할 수 있는 이름 붙은 영역이다', () => {
    renderWizard();
    const region = screen.getByRole('region', { name: '대상 목록 표' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toContainElement(candidateTable());
  });
});
