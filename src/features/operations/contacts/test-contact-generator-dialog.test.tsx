import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TestContactGeneratorDialog } from './test-contact-generator-dialog';

const { generateTestMock } = vi.hoisted(() => ({ generateTestMock: vi.fn() }));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { targets: { generateTest: generateTestMock } } },
}));

const SURVEY_ID = '11111111-1111-4111-8111-111111111111';

function setup() {
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  render(
    <TestContactGeneratorDialog
      surveyId={SURVEY_ID}
      open
      onOpenChange={onOpenChange}
      onCreated={onCreated}
    />,
  );
  return { onOpenChange, onCreated };
}

const emailInput = () => screen.getByRole('textbox', { name: '메일 받을 테스트 주소' });
const mobileInput = () => screen.getByRole('textbox', { name: /받는 휴대폰 번호/ });
const submitButton = () => screen.getByRole('button', { name: '생성' });

beforeEach(() => {
  generateTestMock.mockReset();
  generateTestMock.mockResolvedValue({ createdCount: 1 });
});

describe('테스트 대상자 생성 — 받는 휴대폰 번호', () => {
  it('「받는 휴대폰 번호」 칸이 있고 선택이라는 것과 안 넣으면 어떻게 되는지를 글자로 알린다', () => {
    setup();
    expect(mobileInput()).toHaveAttribute('type', 'tel');
    expect(mobileInput()).not.toBeRequired();
    expect(screen.getByText(/선택/)).toBeInTheDocument();
    expect(mobileInput()).toHaveAccessibleDescription(/비워 두면 .*번호 없음/);
  });

  it('번호를 넣으면 메일 주소와 함께 보낸다', async () => {
    const user = userEvent.setup();
    const { onCreated } = setup();

    await user.type(emailInput(), 'qa@example.com');
    await user.type(mobileInput(), '010-0000-0001');
    await user.click(submitButton());

    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(generateTestMock).toHaveBeenCalledWith({
      surveyId: SURVEY_ID,
      count: 1,
      recipientEmail: 'qa@example.com',
      recipientMobile: '010-0000-0001',
    });
  });

  it('번호를 비워 두면 요청에 번호를 싣지 않는다 — 공백만 넣어도 같다', async () => {
    const user = userEvent.setup();
    const { onCreated } = setup();

    await user.type(emailInput(), 'qa@example.com');
    await user.type(mobileInput(), '   ');
    await user.click(submitButton());

    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(generateTestMock).toHaveBeenCalledOnce();
    const sent = generateTestMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toEqual({ surveyId: SURVEY_ID, count: 1, recipientEmail: 'qa@example.com' });
    expect('recipientMobile' in sent).toBe(false);
  });

  it('휴대폰 번호 모양이 아니면 보내지 않고 그 칸에 초점을 두고 이유를 글자로 알린다', async () => {
    const user = userEvent.setup();
    setup();

    await user.type(emailInput(), 'qa@example.com');
    await user.type(mobileInput(), '02-000-0001');
    await user.click(submitButton());

    expect(generateTestMock).not.toHaveBeenCalled();
    expect(mobileInput()).toHaveFocus();
    expect(mobileInput()).toHaveAttribute('aria-invalid', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('휴대폰 번호를 입력하세요');
    expect(mobileInput().getAttribute('aria-describedby')).toContain(alert.id);
  });

  it('메일 주소와 번호가 둘 다 틀리면 앞 칸(메일 주소)에 초점을 두고 두 오류를 다 보인다', async () => {
    const user = userEvent.setup();
    setup();

    await user.type(mobileInput(), '000-0000-0001');
    await user.click(submitButton());

    expect(generateTestMock).not.toHaveBeenCalled();
    expect(emailInput()).toHaveFocus();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
  });
});
