import { useState } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MetaFields, type MetaFieldValues } from './meta-fields';

const checkReplyTo = vi.fn();

vi.mock('@/shared/lib/rpc', () => ({
  client: { mail: { templates: { checkReplyTo: (input: unknown) => checkReplyTo(input) } } },
}));

const BASE: MetaFieldValues = {
  name: '안내',
  subject: '제목',
  fromLocal: 'hyb17',
  fromName: '메가리서치',
  replyTo: '',
};

function Harness({ initialReplyTo = '' }: { initialReplyTo?: string }) {
  const [values, setValues] = useState<MetaFieldValues>({ ...BASE, replyTo: initialReplyTo });
  return <MetaFields surveyId="sv-1" values={values} onChange={setValues} fromDomain="send.example.co.kr" />;
}

function renderHarness(initialReplyTo = '') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness initialReplyTo={initialReplyTo} />
    </QueryClientProvider>,
  );
}

const replyToInput = () => screen.getByLabelText('답장 받을 메일');
const notice = () => screen.getByRole('status');

beforeEach(() => {
  checkReplyTo.mockReset();
});

describe('답장 받을 메일 — 직원 계정이 아니면 확인 알림', () => {
  it('입력하는 동안에는 묻지 않고, 칸을 벗어나면 확인해 등록되지 않은 주소에 알림을 띄운다 — 칸은 막지 않는다', async () => {
    checkReplyTo.mockResolvedValue({ status: 'unregistered' });
    const user = userEvent.setup();
    renderHarness();

    await user.type(replyToInput(), 'silveriorn@megaresearch.co.kr');
    expect(checkReplyTo).not.toHaveBeenCalled();

    await user.tab();
    await waitFor(() => expect(notice()).toHaveTextContent('시스템에 등록된 직원 계정의 메일이 아닙니다'));
    expect(checkReplyTo).toHaveBeenCalledWith({ surveyId: 'sv-1', address: 'silveriorn@megaresearch.co.kr' });
    expect(replyToInput()).not.toHaveAttribute('aria-invalid');
    expect(replyToInput().getAttribute('aria-describedby')).toContain(notice().id);
  });

  it('등록된 활성 직원 계정이면 알림이 없다', async () => {
    checkReplyTo.mockResolvedValue({ status: 'registered' });
    renderHarness('silveriron@megaresearch.co.kr');

    await waitFor(() => expect(checkReplyTo).toHaveBeenCalled());
    expect(notice()).toBeEmptyDOMElement();
    expect(replyToInput().getAttribute('aria-describedby')).not.toContain(notice().id);
  });

  it('처음 열 때 이미 적혀 있던 주소도 확인한다 — 퇴사 등 비활성 계정은 따로 알린다', async () => {
    checkReplyTo.mockResolvedValue({ status: 'inactive' });
    renderHarness('left@megaresearch.co.kr');

    await waitFor(() => expect(notice()).toHaveTextContent('활성 상태가 아닌'));
  });

  it('알림이 뜬 뒤 칸을 고치기 시작하면 알림을 내린다', async () => {
    checkReplyTo.mockResolvedValue({ status: 'unregistered' });
    const user = userEvent.setup();
    renderHarness('silveriorn@megaresearch.co.kr');
    await waitFor(() => expect(notice()).not.toBeEmptyDOMElement());

    await user.type(replyToInput(), 'x');
    expect(notice()).toBeEmptyDOMElement();
  });

  it('비었거나 주소 모양이 아니면 묻지 않는다', async () => {
    const user = userEvent.setup();
    renderHarness();

    await user.click(replyToInput());
    await user.tab();
    await user.type(replyToInput(), 'not-an-email');
    await user.tab();

    expect(checkReplyTo).not.toHaveBeenCalled();
    expect(notice()).toBeEmptyDOMElement();
  });
});
