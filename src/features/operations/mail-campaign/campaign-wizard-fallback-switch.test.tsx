import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MailTemplate } from '@/db/schema/mail';
import { CampaignWizard } from '@/features/operations/mail-campaign/campaign-wizard';
import type { CampaignCandidateRow } from '@/shared/contracts/mail-io';

const { preflightMock, createMock } = vi.hoisted(() => ({
  preflightMock: vi.fn(),
  createMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/admin/surveys/sv-1/operations/mail/campaigns/new',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/features/operations/queries/use-campaigns', () => ({
  useFetchCandidateIds: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePreviewPreflight: () => ({ mutateAsync: preflightMock, isPending: false }),
  useCreateCampaign: () => ({ mutateAsync: createMock, isPending: false }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } } },
}));

const row: CampaignCandidateRow = {
  id: 'ct-1',
  resid: 1,
  email: '',
  emailMasked: 'lsj...@meg...',
  groupValue: null,
  attrs: {},
  piiMasks: {},
  assignmentName: null,
  respondedAt: null,
  responseStatus: null,
  progressPct: null,
  latestResultCode: null,
  latestMailStatus: null,
};

const template = { id: 'tpl-1', name: '기본 템플릿', subject: '설문 안내' } as MailTemplate;

function renderWizard() {
  // 머리 필터(HeaderFilterPopover)가 useQuery 를 쓴다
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

/**
 * 제목을 적고 한 명을 골라 발송 확인 대화상자까지 연다.
 *
 * 창 안의 「발송 시작」은 **기다려서** 찾는다. 사전 점검이 transition 안에서 돌아, 창이 뜬 직후 한동안은
 * 그 버튼의 글자가 「발송 중…」이다(isPending 이 아직 참). 바로 찾으면 부하가 걸린 전체 스위트에서
 * 그 틈에 걸려 「발송 시작 버튼이 없다」로 깨진다.
 */
async function openConfirm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('단체 메일 제목'), '1차 안내');
  await user.click(screen.getByRole('checkbox', { name: 'lsj...@meg... 선택' }));
  await user.click(screen.getByRole('button', { name: '발송 시작' }));
  const dialog = await screen.findByRole('dialog');
  const confirm = await within(dialog).findByRole('button', { name: '발송 시작' });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  return { dialog, confirm };
}

describe('CampaignWizard 발송 확인 — 다음 순위로 보내기', () => {
  beforeEach(() => {
    preflightMock.mockReset();
    preflightMock.mockResolvedValue({
      validCount: 1,
      unsubscribedCount: 0,
      excludedByCodeCount: 0,
      emailMissingCount: 0,
      bouncedCount: 0,
      notFoundCount: 0,
    });
    createMock.mockReset();
    createMock.mockResolvedValue({ campaignId: 'camp-1', queuedCount: 1, skippedCount: 0 });
  });

  it('체크박스는 처음부터 켜져 있고, 건드리지 않고 보내면 켜짐으로 요청한다', async () => {
    const user = userEvent.setup();
    renderWizard();
    const { dialog, confirm } = await openConfirm(user);

    expect(
      within(dialog).getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' }),
    ).toBeChecked();
    await user.click(confirm);

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith(
        expect.objectContaining({
          surveyId: 'sv-1',
          mailTemplateId: 'tpl-1',
          title: '1차 안내',
          contactTargetIds: ['ct-1'],
          fallbackEnabled: true,
        }),
      ),
    );
  });

  it('체크를 풀고 보내면 꺼짐으로 요청한다', async () => {
    const user = userEvent.setup();
    renderWizard();
    const { dialog, confirm } = await openConfirm(user);

    await user.click(
      within(dialog).getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' }),
    );
    await user.click(confirm);

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ fallbackEnabled: false })),
    );
  });
});
