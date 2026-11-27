import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MailTemplate } from '@/db/schema/mail';
import { CampaignWizard } from '@/features/operations/mail-campaign/campaign-wizard';
import type { BillingForecast, CampaignCandidateRow } from '@/shared/contracts/mail-io';

/**
 * 단체 메일 발송 확인 창 — 정산 예측 블록(PRD §7). 블록은 더해질 뿐이고 발송 버튼 동작은 그대로다.
 */

const h = vi.hoisted(() => ({
  preflight: vi.fn(),
  create: vi.fn(),
  push: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/surveys/sv-1/operations/mail/campaigns/new',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/features/operations/queries/use-campaigns', () => ({
  useFetchCandidateIds: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePreviewPreflight: () => ({ mutateAsync: h.preflight, isPending: false }),
  useCreateCampaign: () => ({ mutateAsync: h.create, isPending: false }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } } },
}));

const row: CampaignCandidateRow = {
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
};

const template = { id: 'tpl-1', name: '기본 템플릿', subject: '설문 안내' } as MailTemplate;

function preflightResult(billingForecast: BillingForecast | null) {
  return {
    validCount: 1,
    unsubscribedCount: 0,
    excludedByCodeCount: 0,
    emailMissingCount: 0,
    bouncedCount: 0,
    notFoundCount: 0,
    billingForecast,
  };
}

function renderWizard() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CampaignWizard
        surveyId="sv-1"
        templates={[template]}
        candidates={{
          rows: [row],
          total: 1,
          page: 1,
          pageSize: 20,
          exclusions: { unsubscribed: 0, negativeCode: 0, emailMissing: 0, bounced: 0 },
        }}
        currentFilter={{ clauses: [], unrespondedOnly: false }}
        initialTemplateId="tpl-1"
        columnCandidates={[]}
        resultCodeOptions={[]}
        assignmentOptions={[]}
        unresolvedClauseCount={0}
        initialClauses={[]}
        sort="resid"
        dir="asc"
        mailColumns={[]}
        showResid
      />
    </QueryClientProvider>,
  );
}

async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('checkbox', { name: 'lsj...@meg... 선택' }));
  await user.type(screen.getByLabelText('단체 메일 제목'), '1차 안내');
  await user.click(screen.getByRole('button', { name: '발송 시작' }));
  return screen.findByRole('dialog');
}

describe('CampaignWizard 발송 확인 창 — 정산 예측', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.create.mockResolvedValue({ campaignId: 'cp-1', queuedCount: 1, skippedCount: 0 });
  });

  it('예측이 오면 「실제 발송」 아래에 블록을 그리고, 발송 버튼은 그대로 회차를 만든다', async () => {
    h.preflight.mockResolvedValue(
      preflightResult({
        remainingIncluded: 8_000,
        team: { name: '5팀', remainingShare: -500 },
        projectedOverage: 0,
        projectedOverageBundles: 0,
        projectedOverageCostKrw: 0,
        shareStatus: 'saved',
      }),
    );
    const user = userEvent.setup();
    renderWizard();
    const dialog = await openConfirm(user);

    expect(within(dialog).getByText('실제 발송:', { exact: false })).toBeInTheDocument();
    expect(within(dialog).getByText('이번 주기 남은 포함 통수')).toBeInTheDocument();
    expect(within(dialog).getByText('500통 넘김')).toBeInTheDocument();

    // 창은 startTransition 안에서 열려, 막 뜬 순간에는 전환이 끝나지 않아 버튼이 「발송 중…」이다 — 돌아올 때까지 기다린다.
    await user.click(await within(dialog).findByRole('button', { name: '발송 시작' }));
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.push).toHaveBeenCalledWith('/admin/surveys/sv-1/operations/mail/campaigns/cp-1');
  });

  it('예측이 null 이면(게스트·예측 실패) 블록 없이 지금 창 그대로이고 발송도 그대로', async () => {
    h.preflight.mockResolvedValue(preflightResult(null));
    const user = userEvent.setup();
    renderWizard();
    const dialog = await openConfirm(user);

    expect(within(dialog).getByText('실제 발송:', { exact: false })).toBeInTheDocument();
    expect(within(dialog).queryByText('이번 주기 남은 포함 통수')).not.toBeInTheDocument();

    // 창은 startTransition 안에서 열려, 막 뜬 순간에는 전환이 끝나지 않아 버튼이 「발송 중…」이다 — 돌아올 때까지 기다린다.
    await user.click(await within(dialog).findByRole('button', { name: '발송 시작' }));
    expect(h.create).toHaveBeenCalledTimes(1);
  });
});
