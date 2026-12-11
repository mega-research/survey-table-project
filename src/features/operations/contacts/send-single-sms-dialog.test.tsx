import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SingleSmsOptionsResult } from '@/shared/contracts/sms-io';

import { SendSingleSmsDialog } from './send-single-sms-dialog';

const { optionsMock, sendMock, refreshMock, toastSuccessMock } = vi.hoisted(() => ({
  optionsMock: vi.fn(),
  sendMock: vi.fn(),
  refreshMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: refreshMock }),
}));

vi.mock('sonner', () => ({ toast: { success: toastSuccessMock, error: vi.fn() } }));

vi.mock('@/shared/lib/rpc', () => ({
  client: { sms: { single: { options: optionsMock, send: sendMock } } },
}));

const TEMPLATE = {
  id: 'tpl-1',
  name: '1차 안내',
  title: '{{업체명}} 설문 안내',
  body: '{{담당자}}님, 메가리서치입니다.',
  buttonLabel: '설문하러 가기',
};

function optionsResult(overrides: Partial<SingleSmsOptionsResult> = {}): SingleSmsOptionsResult {
  return {
    numbers: [
      { columnKey: '가 휴대폰', label: '대표자 휴대폰', phoneMask: '010-****-0003', state: 'dead', selectable: true },
      { columnKey: '나 휴대폰', label: '실무자 휴대폰', phoneMask: '010-****-0009', state: 'opted_out', selectable: false },
      { columnKey: '다 휴대폰', label: '담당자 휴대폰', phoneMask: '010-****-0001', state: 'ok', selectable: true },
    ],
    defaultColumnKey: '다 휴대폰',
    sample: {
      attrs: { 업체명: '가나상사', 담당자: '홍길동' },
      inviteUrl: 'https://survey.example.kr/i/abc1234567',
      resid: 7,
    },
    contactResult: null,
    isTest: false,
    sendMode: { kind: 'simulated' },
    sender: { kind: 'ok', number: '0234471087', teamNumberUnusable: null },
    ...overrides,
  };
}

function renderDialog(props: Partial<Parameters<typeof SendSingleSmsDialog>[0]> = {}) {
  return render(
    <SendSingleSmsDialog
      surveyId="sv-1"
      contactTargetId="ct-1"
      templates={[TEMPLATE]}
      disabledReason={null}
      {...props}
    />,
  );
}

const sendButton = () => screen.getByRole('button', { name: '발송' });
const fallbackBox = () => screen.getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' });
const numberRadio = (name: RegExp) => screen.getByRole('radio', { name });

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '문자 보내기' }));
  await screen.findByRole('group', { name: '받는 번호' });
}

async function openWithTemplate(user: ReturnType<typeof userEvent.setup>) {
  await openDialog(user);
  await user.selectOptions(screen.getByLabelText('템플릿'), 'tpl-1');
}

describe('SendSingleSmsDialog — 단건 문자 발송 창', () => {
  beforeEach(() => {
    optionsMock.mockReset();
    optionsMock.mockResolvedValue(optionsResult());
    sendMock.mockReset();
    sendMock.mockResolvedValue({ campaignId: 'camp-1', simulated: true });
    refreshMock.mockReset();
    toastSuccessMock.mockReset();
  });

  it('번호 선택지는 열 이름과 가린 번호이고, 번호 판정이 고른 열이 미리 골라져 있다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);

    expect(optionsMock).toHaveBeenCalledWith({ surveyId: 'sv-1', contactTargetId: 'ct-1' });
    const group = screen.getByRole('group', { name: '받는 번호' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(numberRadio(/담당자 휴대폰 010-\*\*\*\*-0001/)).toBeChecked();
    expect(numberRadio(/대표자 휴대폰 010-\*\*\*\*-0003/)).not.toBeChecked();
    // 미리 골라진 줄에는 왜 그 번호인지 글자가 있다
    expect(within(group).getByText('문자 발송 순서에 따라 고른 번호')).toBeInTheDocument();
  });

  it('수신거부 번호는 고를 수 없고 이유가 글자로 보인다 — 없는 번호는 고를 수 있다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);

    const optedOut = numberRadio(/실무자 휴대폰 010-\*\*\*\*-0009/);
    expect(optedOut).toBeDisabled();
    expect(optedOut).toHaveAccessibleName(expect.stringContaining('수신거부 번호'));

    const dead = numberRadio(/대표자 휴대폰 010-\*\*\*\*-0003/);
    expect(dead).toBeEnabled();
    expect(dead).toHaveAccessibleName(expect.stringContaining('없는 번호'));
    await user.click(dead);
    expect(dead).toBeChecked();
    expect(
      screen.getByText(/이 설문에서 없는 번호로 확정된 번호입니다/),
    ).toBeInTheDocument();
  });

  it('발송 요청이 가는 동안에는 창이 닫히지 않는다 — 늦게 온 응답이 다시 연 창을 지우지 못하게', async () => {
    let resolveSend: (value: unknown) => void = () => {};
    sendMock.mockReturnValue(new Promise((resolve) => (resolveSend = resolve)));
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    await user.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    // 요청 중에 Esc — 창과 고른 것이 그대로 남는다(닫혔다 다시 열려 새 요청 식별자가 생기지 않는다)
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect((screen.getByLabelText('템플릿') as HTMLSelectElement).value).toBe('tpl-1');

    resolveSend({ campaignId: 'camp-1', simulated: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it('컨택 결과가 수신거부인 대상이면 경고 한 줄을 보이되 발송은 막지 않는다', async () => {
    optionsMock.mockResolvedValue(optionsResult({ contactResult: 'contact_refused' }));
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(screen.getByText(/이 대상은 컨택 결과가 수신거부입니다/)).toBeInTheDocument();
    expect(sendButton()).toBeEnabled();
    await user.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
  });

  it('부정적 컨택 결과를 받은 대상이면 그 이유로 경고한다', async () => {
    optionsMock.mockResolvedValue(optionsResult({ contactResult: 'negative_code' }));
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);

    expect(screen.getByText(/이 대상은 부정적 컨택 결과를 받았습니다/)).toBeInTheDocument();
  });

  it('컨택 결과로 빠지는 대상이 아니면 그 경고가 없다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);

    expect(screen.queryByText(/단체 문자에서는 빠지는 대상/)).toBeNull();
  });

  it('건드리지 않고 보내면 미리 고른 열 · 켜진 「다음 순위로 보내기」로 요청한다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(fallbackBox()).toBeChecked();
    await user.click(sendButton());

    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    expect(sendMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      contactTargetId: 'ct-1',
      smsTemplateId: 'tpl-1',
      columnKey: '다 휴대폰',
      fallbackEnabled: true,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(toastSuccessMock).toHaveBeenCalled();
    // 창이 닫힌다
    await waitFor(() => expect(screen.queryByRole('group', { name: '받는 번호' })).not.toBeInTheDocument());
  });

  it('다른 열로 바꾸고 체크박스를 끄면 그대로 요청에 실린다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    await user.click(numberRadio(/대표자 휴대폰/));
    await user.click(fallbackBox());
    await user.click(sendButton());

    await waitFor(() =>
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({ columnKey: '가 휴대폰', fallbackEnabled: false }),
      ),
    );
  });

  it('미리 고를 번호가 없으면 담당자가 번호를 고르기 전에는 보낼 수 없다', async () => {
    optionsMock.mockResolvedValue(
      optionsResult({
        numbers: [
          { columnKey: '가 휴대폰', label: '대표자 휴대폰', phoneMask: '010-****-0003', state: 'dead', selectable: true },
        ],
        defaultColumnKey: null,
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(sendButton()).toBeDisabled();
    expect(screen.getByText('받는 번호를 고르세요.')).toBeInTheDocument();
    await user.click(numberRadio(/대표자 휴대폰/));
    expect(sendButton()).toBeEnabled();
  });

  it('고를 수 있는 번호가 하나도 없으면 이유를 글자로 알리고 발송이 꺼져 있다', async () => {
    optionsMock.mockResolvedValue(
      optionsResult({
        numbers: [
          { columnKey: '가 휴대폰', label: '대표자 휴대폰', phoneMask: '010-****-0009', state: 'opted_out', selectable: false },
        ],
        defaultColumnKey: null,
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(screen.getByRole('alert')).toHaveTextContent('보낼 수 있는 휴대폰 번호가 없습니다');
    expect(sendButton()).toBeDisabled();
  });

  it('템플릿을 고르기 전에는 보낼 수 없고, 고르면 이 대상의 명단 값으로 바꾼 미리보기가 보인다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);

    expect(sendButton()).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('템플릿'), 'tpl-1');
    expect(sendButton()).toBeEnabled();
    expect(screen.getByTestId('sms-preview-title')).toHaveTextContent('가나상사 설문 안내');
    const body = screen.getByTestId('sms-preview-body');
    expect(body).toHaveTextContent('홍길동님, 메가리서치입니다.');
    expect(body).toHaveTextContent('설문하러 가기 https://survey.example.kr/i/abc1234567');
    expect(screen.getByText(/이 조사 대상\(resid #7\)의 명단 값으로 바꿔 보였습니다/)).toBeInTheDocument();
  });

  it('가짜로 나갈 발송은 「가짜 발송 — 실제로 나가지 않습니다」를 보인다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);
    expect(screen.getByText('가짜 발송 — 실제로 나가지 않습니다')).toBeInTheDocument();
  });

  it('연결된 뒤의 테스트 대상은 제목을 쓴 그대로 보이고(머리 [TEST] 없음) 「실제로 발송되며 요금이 나갑니다」를 보인다', async () => {
    optionsMock.mockResolvedValue(optionsResult({ isTest: true, sendMode: { kind: 'real' } }));
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(screen.getByTestId('sms-preview-title')).toHaveTextContent(/^가나상사 설문 안내$/);
    expect(screen.getByTestId('sms-preview-title')).not.toHaveTextContent('[TEST]');
    expect(screen.getByText(/실제로 발송되며 요금이 나갑니다/)).toBeInTheDocument();
    expect(screen.queryByText('가짜 발송 — 실제로 나가지 않습니다')).not.toBeInTheDocument();
  });

  it('발송이 막힌 화면은 이유를 글자로 보이고 보낼 수 없다', async () => {
    optionsMock.mockResolvedValue(
      optionsResult({ sendMode: { kind: 'blocked', message: '문자 발송이 설정되지 않았습니다' } }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    expect(screen.getByRole('alert')).toHaveTextContent('문자 발송이 설정되지 않았습니다');
    expect(sendButton()).toBeDisabled();
  });

  it('템플릿 아래 「발신: 번호」 한 줄 — 출처는 적지 않는다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openDialog(user);
    expect(screen.getByText('발신: 02-3447-1087')).toBeInTheDocument();
  });

  it('팀 번호를 못 써 대표로 넘어가면 노란 안내, 보낼 수는 있다', async () => {
    optionsMock.mockResolvedValue(
      optionsResult({
        sender: {
          kind: 'ok',
          number: '0234471087',
          teamNumberUnusable: { teamName: '연구3본부 - 6팀', teamNumber: '0234472260' },
        },
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);
    expect(screen.getByText(/연구3본부 - 6팀 번호\(02-3447-2260\)를 솔라피에서 쓸 수 없어/)).toBeInTheDocument();
    expect(sendButton()).toBeEnabled();
  });

  it('쓸 발신번호가 없으면 이유를 글자로 보이고 보낼 수 없다', async () => {
    optionsMock.mockResolvedValue(optionsResult({ sender: { kind: 'blocked', reason: 'no_sender' } }));
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);
    expect(screen.getByRole('alert')).toHaveTextContent('발신번호가 정해지지 않았습니다 — 지금은 보낼 수 없습니다.');
    expect(sendButton()).toBeDisabled();
  });

  it('발송 요청이 가는 동안에는 버튼이 꺼져 연타가 한 번만 간다', async () => {
    let resolveSend: (value: { campaignId: string; simulated: boolean }) => void = () => {};
    sendMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    await user.click(sendButton());
    const pending = await screen.findByRole('button', { name: /발송 중/ });
    expect(pending).toBeDisabled();
    await user.click(pending);
    expect(sendMock).toHaveBeenCalledTimes(1);

    resolveSend({ campaignId: 'camp-1', simulated: true });
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
  });

  it('발송이 실패하면 이유를 보이고 창과 선택이 남는다 — 다시 눌러도 같은 요청 식별자가 간다', async () => {
    sendMock.mockRejectedValueOnce(new Error('문자 수신거부 번호로는 보낼 수 없습니다.'));
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);
    await user.click(numberRadio(/대표자 휴대폰/));

    await user.click(sendButton());
    expect(await screen.findByText('문자 수신거부 번호로는 보낼 수 없습니다.')).toBeInTheDocument();
    expect(numberRadio(/대표자 휴대폰/)).toBeChecked();
    expect(screen.getByLabelText('템플릿')).toHaveValue('tpl-1');
    expect(refreshMock).not.toHaveBeenCalled();

    // 실패 문구가 뜬 직후에는 버튼이 아직 「발송 중...」일 수 있다(전이가 끝나기 전) — 켜질 때까지 기다린다.
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await user.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]![0].requestId).toBe(sendMock.mock.calls[0]![0].requestId);
  });

  it('닫았다 다시 열면 선택지를 새로 읽고 요청 식별자도 새로 만든다', async () => {
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);
    await user.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('group', { name: '받는 번호' })).not.toBeInTheDocument());

    await openWithTemplate(user);
    expect(optionsMock).toHaveBeenCalledTimes(2);
    await user.click(sendButton());
    await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(2));
    expect(sendMock.mock.calls[1]![0].requestId).not.toBe(sendMock.mock.calls[0]![0].requestId);
  });

  it('선택지를 읽지 못하면 이유를 보이고 보낼 수 없다', async () => {
    optionsMock.mockRejectedValue(new Error('조사 대상을 찾을 수 없습니다.'));
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole('button', { name: '문자 보내기' }));

    expect(await screen.findByText('조사 대상을 찾을 수 없습니다.')).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
  });

  it('보낼 수 없는 대상은 버튼 대신 이유만 보인다', () => {
    renderDialog({ disabledReason: '휴대폰 번호 정보가 없습니다' });
    expect(screen.queryByRole('button', { name: '문자 보내기' })).not.toBeInTheDocument();
    expect(screen.getByText('휴대폰 번호 정보가 없습니다')).toBeInTheDocument();
  });

  it('본문의 태그를 요소로 만들지 않는다 — 문자는 평문이다', async () => {
    optionsMock.mockResolvedValue(
      optionsResult({
        sample: {
          attrs: { 업체명: '<b>가나</b>', 담당자: '<img src=x onerror=alert(1)>' },
          inviteUrl: 'https://survey.example.kr/i/abc1234567',
          resid: 7,
        },
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    await openWithTemplate(user);

    const body = screen.getByTestId('sms-preview-body');
    expect(body.querySelector('img')).toBeNull();
    expect(screen.getByTestId('sms-preview-title').querySelector('b')).toBeNull();
    expect(body).toHaveTextContent('<img src=x onerror=alert(1)>');
  });
});
