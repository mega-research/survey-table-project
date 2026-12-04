import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { CampaignWizard } from '@/features/operations/mail-campaign/campaign-wizard';
import type { MailTemplate } from '@/db/schema/mail';
import type { MailDisplayColumn } from '@/lib/contacts/mail-display-columns';
import type { CampaignCandidateRow } from '@/shared/contracts/mail-io';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/surveys/sv-1/operations/mail/campaigns/new',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/features/operations/queries/use-contacts', () => {
  const idle = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useFetchCandidateIds: idle,
    usePreviewPreflight: idle,
    useCreateCampaign: idle,
  };
});

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    contacts: {
      attrValues: {
        list: vi.fn(async () => ({ values: ['A', 'B'], truncated: false, hasEmpty: false })),
      },
    },
  },
}));

function candidate(overrides: Partial<CampaignCandidateRow>): CampaignCandidateRow {
  return {
    id: 'ct-1',
    resid: 1,
    email: '',
    emailMasked: 'lsj...@meg...',
    attrs: {},
    piiMasks: {},
    assignmentName: null,
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
    latestMailStatus: null,
    linkClick: null,
    ...overrides,
  };
}

const template = { id: 'tpl-1', name: '기본 템플릿', subject: '설문 안내' } as MailTemplate;

function renderWizard(
  rows: CampaignCandidateRow[],
  mailColumns: MailDisplayColumn[],
  showResid = true,
  unresolvedClauseCount = 0,
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CampaignWizard
        surveyId="sv-1"
        templates={[template]}
        candidates={{
          rows,
          total: rows.length,
          page: 1,
          pageSize: 20,
          exclusions: { unsubscribed: 0, negativeCode: 0, emailMissing: 0, bounced: 0 },
        }}
        currentFilter={{ clauses: [], unrespondedOnly: false }}
        initialTemplateId="tpl-1"
        columnCandidates={[]}
        resultCodeOptions={[{ code: '01', label: '01.응답 완료', status: 'positive' }] as never}
        assignmentOptions={[{ id: '11111111-1111-4111-8111-111111111111', name: '10차', order: 1 }]}
        unresolvedClauseCount={unresolvedClauseCount}
        initialClauses={[]}
        sort="resid"
        dir="asc"
        mailColumns={mailColumns}
        showResid={showResid}
      />
    </QueryClientProvider>,
  );
}

/**
 * 단체 메일 위저드 미리보기 표의 깔때기 — 고정 열 넷과 메일 표시 열(명단 · 개인정보 · 컨택원)이 조사 대상 목록과
 * 같은 선택지를 보이는가. 조사 대상 열 대조 표(`contacts/contacts-columns-ui-matrix.test.tsx`)의 위저드 짝.
 */
const MAIL_LABELS = ['열람', '전달 완료', '발송됨', '전송중', '대기', '수신거부', '반송', '신고', '실패', '— (없음)'];

const EXPECTED: Record<string, { checkboxes: string[] } | { text: true }> = {
  전시회명: { checkboxes: ['A', 'B'] },
  담당자: { text: true },
  컨택원: { checkboxes: ['10차', '— (없음)'] },
  응답: { checkboxes: ['응답 완료', '진행 중', '이탈', '자격 미달', '쿼터마감', '불량', '미응답'] },
  '수신 상황': { checkboxes: MAIL_LABELS },
  '링크 클릭': { checkboxes: ['있음', '없음', '— (발송 이력 없음)'] },
  '최근 결과코드': { checkboxes: ['01.응답 완료', '— (없음)'] },
};

describe('CampaignWizard 미리보기 깔때기 — 열마다 선택지', () => {
  it.each(Object.entries(EXPECTED))('%s', async (label, expected) => {
    const user = userEvent.setup();
    renderWizard(
      [candidate({ id: 'ct-1' })],
      [
        { key: '전시회', label: '전시회명', kind: 'attrs', source: 'attrs.전시회' },
        { key: '담당자', label: '담당자', kind: 'pii', source: 'pii.담당자' },
        { key: 'contact_owner', label: '컨택원', kind: 'owner', source: 'system.contact_owner' },
      ],
    );
    await user.click(screen.getByRole('button', { name: `${label} 필터` }));
    const panel = (await screen.findByText(`${label} 필터`, { selector: 'div' })).parentElement!;
    if ('text' in expected) {
      expect(within(panel).getByRole('textbox')).toBeInTheDocument();
      return;
    }
    await waitFor(() =>
      expect(
        within(panel)
          .getAllByRole('checkbox')
          .map((c) => c.getAttribute('aria-label')),
      ).toEqual(expected.checkboxes),
    );
  });
});
