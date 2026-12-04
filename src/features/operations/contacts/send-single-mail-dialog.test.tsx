import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SendSingleMailDialog } from './send-single-mail-dialog';

const { sampleMock, sendSingleMock } = vi.hoisted(() => ({
  sampleMock: vi.fn(),
  sendSingleMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: {
    mail: {
      preview: { sample: sampleMock, contactSample: sampleMock },
      campaigns: { sendSingle: sendSingleMock },
    },
  },
}));

const TEMPLATE = {
  id: 'tpl-1',
  name: '안내 메일',
  subject: '설문 안내',
  bodyHtml: '<p>본문</p>',
  fromName: '조사팀',
};

async function openWithTemplate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '메일 보내기' }));
  await user.selectOptions(await screen.findByLabelText('템플릿'), 'tpl-1');
  // 수신자 정보를 읽어 와야 발송 버튼이 풀린다
  await waitFor(() => expect(screen.getByRole('button', { name: '발송' })).toBeEnabled());
}

const switchBox = () => screen.getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' });

describe('SendSingleMailDialog — 다음 순위로 보내기', () => {
  beforeEach(() => {
    sampleMock.mockReset();
    sampleMock.mockResolvedValue({
      attrs: {},
      inviteUrl: 'https://example.com/i/abc',
      email: 'a@example.com',
      resid: 1,
    });
    sendSingleMock.mockReset();
    sendSingleMock.mockResolvedValue({ campaignId: 'camp-1', queuedCount: 1, skippedCount: 0 });
  });

  function renderDialog() {
    return render(
      <SendSingleMailDialog
        surveyId="sv-1"
        contactTargetId="ct-1"
        templates={[TEMPLATE]}
        disabledReason={null}
      />,
    );
  }

  it('체크박스는 처음부터 켜져 있고, 건드리지 않고 보내면 켜짐으로 요청한다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(switchBox()).toBeChecked();
    await user.click(screen.getByRole('button', { name: '발송' }));

    await waitFor(() =>
      expect(sendSingleMock).toHaveBeenCalledWith({
        surveyId: 'sv-1',
        contactTargetId: 'ct-1',
        mailTemplateId: 'tpl-1',
        fallbackEnabled: true,
      }),
    );
  });

  it('체크를 풀고 보내면 꺼짐으로 요청한다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    await user.click(switchBox());
    expect(switchBox()).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: '발송' }));

    await waitFor(() =>
      expect(sendSingleMock).toHaveBeenCalledWith(
        expect.objectContaining({ fallbackEnabled: false }),
      ),
    );
  });

  it('창을 닫았다 다시 열면 다시 켜져 있다 — 한 번 끈 것이 다음 발송에 남지 않는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);
    await user.click(switchBox());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openWithTemplate(user);

    expect(switchBox()).toBeChecked();
  });
});
