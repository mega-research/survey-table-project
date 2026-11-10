import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SmsCampaignResendButton } from './sms-campaign-resend-button';

const { resendMock, pushMock, toastError } = vi.hoisted(() => ({
  resendMock: vi.fn(),
  pushMock: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('sonner', () => ({ toast: { error: toastError, message: vi.fn() } }));

vi.mock('@/features/operations/queries/use-sms-campaigns', () => ({
  useResendSmsCampaign: () => ({ mutateAsync: resendMock, isPending: false }),
}));

function renderButton() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SmsCampaignResendButton surveyId="sv-1" campaignId="c-1" recipientCount={3} />
    </QueryClientProvider>,
  );
}

const openButton = () => screen.getByRole('button', { name: '같은 대상으로 다시 보내기' });

describe('SmsCampaignResendButton — 같은 대상으로 다시 보내기', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('누르면 바로 보내지 않고 확인 창에서 대상 수를 보인다', async () => {
    const user = userEvent.setup();
    renderButton();
    await user.click(openButton());
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('대상 3명');
    expect(resendMock).not.toHaveBeenCalled();
  });

  it('확인하면 그 회차와 요청 식별자를 보내고 새 회차 상세로 간다', async () => {
    const user = userEvent.setup();
    resendMock.mockResolvedValue({
      campaignId: 'c-2',
      recipientCount: 3,
      excludedCount: 0,
      simulated: false,
    });
    renderButton();
    await user.click(openButton());
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '다시 보내기' }));

    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith('/admin/surveys/sv-1/operations/sms/campaigns/c-2'),
    );
    expect(resendMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      campaignId: 'c-1',
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('막히면(야간 · 한도 · 잔액) 그 문구를 보이고, 다시 눌러도 같은 요청 식별자가 간다', async () => {
    const user = userEvent.setup();
    resendMock.mockRejectedValueOnce(new Error('오늘은 2건까지 보낼 수 있습니다'));
    resendMock.mockResolvedValueOnce({
      campaignId: 'c-2',
      recipientCount: 3,
      excludedCount: 0,
      simulated: false,
    });
    renderButton();
    await user.click(openButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: '다시 보내기' });

    await user.click(confirm);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('오늘은 2건까지 보낼 수 있습니다'));
    expect(pushMock).not.toHaveBeenCalled();

    await user.click(confirm);
    await waitFor(() => expect(pushMock).toHaveBeenCalled());
    expect(resendMock.mock.calls[0]![0].requestId).toBe(resendMock.mock.calls[1]![0].requestId);
  });

  it('요청이 가는 동안에는 확인 버튼이 꺼져 연타가 한 번만 간다', async () => {
    const user = userEvent.setup();
    let resolve: (value: unknown) => void = () => {};
    resendMock.mockReturnValue(new Promise((r) => (resolve = r)));
    renderButton();
    await user.click(openButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: '다시 보내기' });

    await user.click(confirm);
    await waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: '보내는 중…' }) as HTMLButtonElement).disabled,
      ).toBe(true),
    );
    await user.click(within(dialog).getByRole('button', { name: '보내는 중…' }));
    expect(resendMock).toHaveBeenCalledTimes(1);
    resolve({ campaignId: 'c-2', recipientCount: 3, excludedCount: 0, simulated: false });
    await waitFor(() => expect(pushMock).toHaveBeenCalled());
  });
});
