import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  PreflightSmsCampaignResult,
  SmsCandidateRow,
  SmsSendCheck,
  SmsTemplateRow,
} from '@/shared/contracts/sms-io';

const { fetchIdsMock, createMock, preflightMock, pushMock } = vi.hoisted(() => ({
  fetchIdsMock: vi.fn(),
  createMock: vi.fn(),
  preflightMock: vi.fn(),
  pushMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/surveys/sv-1/operations/sms/campaigns/new',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/features/operations/queries/use-sms-campaigns', () => ({
  useFetchSmsCandidateIds: () => ({ mutateAsync: fetchIdsMock, isPending: false }),
  useCreateSmsCampaign: () => ({ mutateAsync: createMock, isPending: false }),
  usePreflightSmsCampaign: () => ({ mutateAsync: preflightMock, isPending: false }),
}));

vi.mock('@/shared/lib/rpc', () => ({
  client: { contacts: { attrValues: { list: vi.fn() } } },
}));

import { SmsCampaignWizard, type SmsWizardSendMode } from './sms-campaign-wizard';

const rows: SmsCandidateRow[] = [
  {
    id: 'ct-1',
    resid: 1,
    attrs: { 업체명: '가나상사' },
    phoneMasked: '010-00...',
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
  },
  {
    id: 'ct-2',
    resid: 2,
    attrs: { 업체명: '다라상사' },
    phoneMasked: '',
    respondedAt: null,
    responseStatus: null,
    progressPct: null,
    latestResultCode: null,
  },
];

const template: SmsTemplateRow = {
  id: 'tpl-1',
  name: '1차 안내',
  title: '{{업체명}} 설문 안내',
  body: '안녕하세요. <b>메가리서치</b>입니다.',
  buttonLabel: '설문하러 가기',
  updatedAt: new Date('2026-11-10T00:00:00Z'),
};

const noExclusions = {
  contact_refused: 0,
  negative_code: 0,
  missing: 0,
  not_mobile: 0,
  opted_out: 0,
  dead: 0,
  too_long: 0,
};

/** 사전 점검 결과 — 고른 대상이 전부 나가는 것이 기본이다. */
const preflightResult = (
  sendCount: number,
  excluded: Partial<typeof noExclusions> = {},
) => {
  const counts = { ...noExclusions, ...excluded };
  const excludedTotal = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    selectedCount: sendCount + excludedTotal,
    sendCount,
    excluded: counts,
    isTest: false,
    send: simulatedSend as SmsSendCheck,
    sender: { kind: 'ok' as const, number: '0234471087', teamNumberUnusable: null },
  };
};

const simulatedSend: SmsSendCheck = {
  kind: 'simulated',
  blockReason: null,
  blockMessage: null,
  quote: null,
};

/** 실제로 나갈 발송의 계산 — 3명 × 45원, 잔액 5만원, 남은 한도 700건 */
const quote = (over: Partial<NonNullable<SmsSendCheck['quote']>> = {}) => ({
  recipientCount: 3,
  unitPrice: 45,
  estimatedCost: 135,
  balance: 50_000,
  quotaRemaining: 700,
  quotaLimit: 1000,
  ...over,
});

const realSend = (over: Partial<SmsSendCheck> = {}): SmsSendCheck => ({
  kind: 'real',
  blockReason: null,
  blockMessage: null,
  quote: quote(),
  ...over,
});

function wizardElement(
  sendMode: SmsWizardSendMode = { kind: 'simulated' },
  opts: { excludedByContactResult?: number; unrespondedOnly?: boolean; queryClient?: QueryClient } = {},
) {
  return (
    <QueryClientProvider client={opts.queryClient ?? new QueryClient()}>
      <SmsCampaignWizard
        surveyId="sv-1"
        templates={[template]}
        initialTemplateId="tpl-1"
        candidates={{
          rows,
          total: 2,
          page: 1,
          pageSize: 20,
          excludedByContactResult: opts.excludedByContactResult ?? 0,
        }}
        currentFilter={{ unrespondedOnly: opts.unrespondedOnly ?? true }}
        initialClauses={[]}
        columnCandidates={[]}
        resultCodeOptions={[]}
        assignmentOptions={[]}
        unresolvedClauseCount={0}
        displayColumns={[{ key: '업체명', label: '업체명', kind: 'attrs', source: 'attrs.업체명' }]}
        showResid
        sendMode={sendMode}
        previewSample={{ attrs: { 업체명: '가나상사' }, inviteUrl: 'https://s.example.kr/i/AbCdEfGhIj', resid: 1 }}
        linkPlaceholder="https://s.example.kr/i/0000000000"
      />
    </QueryClientProvider>
  );
}

function renderWizard(
  sendMode: SmsWizardSendMode = { kind: 'simulated' },
  opts: { excludedByContactResult?: number } = {},
) {
  return render(wizardElement(sendMode, opts));
}

/**
 * 바닥 줄의 「발송 시작」 — 확인 창을 연다. 창 안에도 같은 이름의 버튼이 있지만 창은 문서 끝에 붙으므로
 * 문서 순서의 첫 번째가 바닥 줄 것이다.
 */
const sendButton = () => screen.getAllByRole('button', { name: '발송 시작' })[0]!;
/**
 * 확인 창의 「발송 시작」 — 사전 점검이 끝나 **켜질 때까지 기다려** 돌려준다. 창이 뜬 직후에는 꺼져 있어,
 * 바로 누르면 아무 일도 일어나지 않고 뒤의 「회차를 만들었다」 단언이 부하 아래에서 시간 초과로 깨진다.
 */
async function readyConfirm(dialog: HTMLElement) {
  const confirm = await within(dialog).findByRole('button', { name: '발송 시작' });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  return confirm;
}
const selectFirst = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('checkbox', { name: '시스템ID 1 선택' }));

describe('SmsCampaignWizard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    preflightMock.mockResolvedValue(preflightResult(1));
  });

  it('대상 표는 가린 번호만 보이고, 번호가 없는 대상은 「번호 없음」으로 알린다', () => {
    renderWizard();
    expect(screen.getByText('010-00...')).toBeTruthy();
    expect(screen.getByText('번호 없음')).toBeTruthy();
    expect(screen.getByText('가나상사', { selector: 'td' })).toBeTruthy();
  });

  it('미리보기는 확인 창에 평문으로 그린다 — 본문의 태그를 요소로 만들지 않는다', async () => {
    const user = userEvent.setup();
    renderWizard();
    // 화면에는 미리보기가 없다 — 시안대로 확인 창에서 숫자와 함께 본다(2026-12-07 사용자).
    expect(screen.queryByRole('region', { name: '미리보기' })).toBeNull();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const preview = within(dialog).getByRole('region', { name: '미리보기' });
    expect(within(preview).getByText(/<b>메가리서치<\/b>/)).toBeTruthy();
    expect(preview.querySelector('b')).toBeNull();
  });

  it('고르기 전에는 발송을 시작할 수 없다', () => {
    renderWizard();
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('가짜로 나갈 발송은 확인 창에서 「가짜 발송 — 실제로 나가지 않습니다」를 보인다', async () => {
    const user = userEvent.setup();
    renderWizard({ kind: 'simulated' });
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('가짜 발송 — 실제로 나가지 않습니다')).toBeTruthy();
    expect(within(dialog).getByText(/번호 끝자리로 결과를 정합니다/)).toBeTruthy();
  });

  it('실제 발송이면 확인 창에 가짜 발송 안내가 없다', async () => {
    const user = userEvent.setup();
    renderWizard({ kind: 'real' });
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/가짜 발송/)).toBeNull();
  });

  it('발송이 막힌 화면은 이유를 글자로 보이고 발송을 시작할 수 없다', async () => {
    const user = userEvent.setup();
    renderWizard({ kind: 'blocked', message: '문자 발송이 설정되지 않았습니다' });
    expect(screen.getByRole('alert').textContent).toContain('문자 발송이 설정되지 않았습니다');
    await selectFirst(user);
    expect((sendButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('발송하면 고른 대상 · 템플릿 · 조건 · 요청 식별자를 보내고 회차 상세로 간다', async () => {
    const user = userEvent.setup();
    createMock.mockResolvedValue({ campaignId: 'c-1', recipientCount: 1, excludedCount: 0, simulated: true });
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    await user.click(await readyConfirm(dialog));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      smsTemplateId: 'tpl-1',
      contactTargetIds: ['ct-1'],
      filterSnapshot: { unrespondedOnly: true },
      // 다음 순위로 보내기 — 건드리지 않으면 켜진 채로 간다
      fallbackEnabled: true,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await waitFor(() =>
      expect(pushMock).toHaveBeenCalledWith('/surveys/sv-1/operations/sms/campaigns/c-1'),
    );
  });

  it('확인 창의 「1순위 실패 시 다음 순위로 보내기」는 기본 켜짐이고, 끄면 꺼진 값으로 회차를 만든다', async () => {
    const user = userEvent.setup();
    createMock.mockResolvedValue({ campaignId: 'c-1', recipientCount: 1, excludedCount: 0, simulated: true });
    renderWizard();
    await selectFirst(user);
    // 메일 단체 발송처럼 스위치는 화면이 아니라 확인 창 안에 있다
    expect(screen.queryByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' })).toBeNull();
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const fallback = within(dialog).getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' });
    expect(fallback.getAttribute('aria-checked')).toBe('true');
    expect(within(dialog).getByText(/없는 번호로 확정되면/)).toBeTruthy();

    await user.click(fallback);
    expect(fallback.getAttribute('aria-checked')).toBe('false');
    await user.click(await readyConfirm(dialog));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock.mock.calls[0]![0]).toMatchObject({ fallbackEnabled: false });
  });

  it('창을 닫았다 다시 열어도 확인 창에서 고른 「다음 순위로 보내기」 값이 그대로다 — 메일과 같다', async () => {
    const user = userEvent.setup();
    renderWizard();
    await selectFirst(user);
    const fallbackIn = (dialog: HTMLElement) =>
      within(dialog).getByRole('checkbox', { name: '1순위 실패 시 다음 순위로 보내기' });
    await user.click(sendButton());
    const first = await screen.findByRole('dialog');
    await user.click(fallbackIn(first));
    expect(fallbackIn(first).getAttribute('aria-checked')).toBe('false');
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(sendButton());
    const second = await screen.findByRole('dialog');
    expect(fallbackIn(second).getAttribute('aria-checked')).toBe('false');
  });

  it('발송이 실패해 다시 눌러도 같은 요청 식별자가 간다 — 회차가 둘 생기지 않는다', async () => {
    const user = userEvent.setup();
    createMock
      .mockRejectedValueOnce(new Error('네트워크 오류'))
      .mockResolvedValueOnce({ campaignId: 'c-1', recipientCount: 1, excludedCount: 0, simulated: true });
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = await readyConfirm(dialog);

    await user.click(confirm);
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    // 실패해도 창과 선택이 그대로 남는다
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    await user.click(confirm);
    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));

    const [first, second] = createMock.mock.calls.map((call) => call[0].requestId);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
  });

  it('발송 요청이 가는 동안에는 확인 버튼이 꺼져 연타가 한 번만 간다', async () => {
    const user = userEvent.setup();
    let resolveCreate: (value: unknown) => void = () => {};
    createMock.mockReturnValue(new Promise((resolve) => (resolveCreate = resolve)));
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = await readyConfirm(dialog);

    await user.click(confirm);
    const pending = await within(dialog).findByRole('button', { name: '발송 중…' });
    expect((pending as HTMLButtonElement).disabled).toBe(true);
    await user.click(pending);
    expect(createMock).toHaveBeenCalledTimes(1);
    resolveCreate({ campaignId: 'c-1', recipientCount: 1, excludedCount: 0, simulated: true });
    await waitFor(() => expect(pushMock).toHaveBeenCalled());
  });

  it('「필터 결과 전체 선택」은 지금 조건으로 대상 id 를 받아 고른다', async () => {
    const user = userEvent.setup();
    fetchIdsMock.mockResolvedValue({ ids: ['ct-1', 'ct-2', 'ct-3'], total: 3 });
    renderWizard();
    await user.click(screen.getByRole('button', { name: /필터 결과 전체 선택/ }));
    await waitFor(() =>
      expect(fetchIdsMock).toHaveBeenCalledWith({ surveyId: 'sv-1', filter: { unrespondedOnly: true } }),
    );
    // 고른 인원은 대상 표 머리와 아래 발송 줄 두 곳에 보인다
    expect(await screen.findAllByText('3명', { selector: 'span.font-semibold' })).toHaveLength(2);
  });

  it('조건을 바꾼 뒤 늦게 온 「전체 선택」 응답은 버린다 — 앞 조건의 대상으로 선택이 바뀌지 않는다', async () => {
    const user = userEvent.setup();
    let resolveIds: (value: unknown) => void = () => {};
    fetchIdsMock.mockReturnValue(new Promise((resolve) => (resolveIds = resolve)));
    const queryClient = new QueryClient();
    const view = render(wizardElement({ kind: 'simulated' }, { queryClient }));

    // 조건 A(미응답만)로 전체 선택을 요청한 채, 조건이 B 로 바뀌고(주소가 바뀌면 같은 화면이 새 조건을
    // 받는다) 담당자가 B 의 대상을 고른다.
    await user.click(screen.getByRole('button', { name: /필터 결과 전체 선택/ }));
    await waitFor(() => expect(fetchIdsMock).toHaveBeenCalledTimes(1));
    view.rerender(wizardElement({ kind: 'simulated' }, { queryClient, unrespondedOnly: false }));
    await selectFirst(user);

    // A 의 응답이 이제야 온다
    resolveIds({ ids: ['ct-a1', 'ct-a2', 'ct-a3'], total: 3 });
    await waitFor(() => expect((sendButton() as HTMLButtonElement).disabled).toBe(false));

    await user.click(sendButton());
    await screen.findByRole('dialog');
    await waitFor(() => expect(preflightMock).toHaveBeenCalledTimes(1));
    expect(preflightMock.mock.calls[0]![0]).toMatchObject({ contactTargetIds: ['ct-1'] });
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 사전 점검 — 발송 확인 창의 제외 건수
  // ───────────────────────────────────────────────────────────────────────────

  it('확인 창을 열면 고른 대상 · 템플릿으로 사전 점검을 하고 실제 발송 인원과 이유별 제외 건수를 보인다', async () => {
    const user = userEvent.setup();
    preflightMock.mockResolvedValue(
      preflightResult(5, { missing: 2, not_mobile: 1, too_long: 3, contact_refused: 1 }),
    );
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');

    expect(preflightMock).toHaveBeenCalledWith({
      surveyId: 'sv-1',
      smsTemplateId: 'tpl-1',
      contactTargetIds: ['ct-1'],
    });
    expect(await within(dialog).findByText('5명')).toBeTruthy();
    expect(within(dialog).getByText('7명')).toBeTruthy();
    const reasons = within(dialog).getByRole('list', { name: '제외 이유' });
    expect(within(reasons).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '컨택 결과 수신거부1명',
      '번호 없음2명',
      '휴대폰 번호 아님1명',
      '길이 초과3명',
    ]);
    expect(within(dialog).getByText(/제목 40byte 또는 본문 2,000byte/)).toBeTruthy();
  });

  it('빠지는 대상이 없으면 제외는 「없음」이고 이유 목록이 없다', async () => {
    const user = userEvent.setup();
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('없음')).toBeTruthy();
    expect(within(dialog).queryByRole('list', { name: '제외 이유' })).toBeNull();
  });

  it('사전 점검이 끝나기 전에는 발송을 시작할 수 없다', async () => {
    const user = userEvent.setup();
    let resolvePreflight: (value: unknown) => void = () => {};
    preflightMock.mockReturnValue(new Promise((resolve) => (resolvePreflight = resolve)));
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: '발송 시작' });

    expect(within(dialog).getByText('보낼 수 있는 대상을 확인하는 중…')).toBeTruthy();
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(confirm);
    expect(createMock).not.toHaveBeenCalled();

    resolvePreflight(preflightResult(1));
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  });

  it('보낼 수 있는 대상이 한 명도 없으면 글자로 알리고 발송을 시작할 수 없다', async () => {
    const user = userEvent.setup();
    preflightMock.mockResolvedValue(preflightResult(0, { missing: 1 }));
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('보낼 수 있는 대상이 없습니다.')).toBeTruthy();
    expect(
      (within(dialog).getByRole('button', { name: '발송 시작' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('사전 점검이 실패하면 이유를 보이고 「다시 확인」으로 다시 받는다 — 그동안 발송은 막힌다', async () => {
    const user = userEvent.setup();
    preflightMock
      .mockRejectedValueOnce(new Error('운영 모드가 변경되었습니다.'))
      .mockResolvedValueOnce(preflightResult(1));
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: '발송 시작' });

    expect((await within(dialog).findByRole('alert')).textContent).toContain('운영 모드가 변경되었습니다.');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await user.click(within(dialog).getByRole('button', { name: '다시 확인' }));
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    expect(preflightMock).toHaveBeenCalledTimes(2);
  });

  it('창을 닫은 뒤 늦게 온 사전 점검 결과는 버린다 — 다시 열면 새로 받은 숫자만 보인다', async () => {
    const user = userEvent.setup();
    let resolveFirst: (value: unknown) => void = () => {};
    preflightMock
      .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(preflightResult(1));
    renderWizard();
    await selectFirst(user);
    await user.click(sendButton());
    let dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await user.click(sendButton());
    dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('1명')).toBeTruthy();
    // 앞 요청이 이제야 돌아온다 — 숫자가 바뀌지 않는다
    resolveFirst(preflightResult(99));
    await waitFor(() => expect(preflightMock).toHaveBeenCalledTimes(2));
    expect(within(dialog).queryByText('99명')).toBeNull();
    expect(within(dialog).getByText('1명')).toBeTruthy();
  });

  // ───────────────────────────────────────────────────────────────────────────
  // 발송 확인 창의 네 경우 — 정상 · 한도 초과 · 잔액 부족 · 야간
  // ───────────────────────────────────────────────────────────────────────────

  async function openConfirmWith(
    send: SmsSendCheck,
    over: { isTest?: boolean; sender?: PreflightSmsCampaignResult['sender'] } = {},
  ) {
    const user = userEvent.setup();
    preflightMock.mockResolvedValue({
      ...preflightResult(3),
      send,
      isTest: over.isTest ?? false,
      ...(over.sender ? { sender: over.sender } : {}),
    });
    renderWizard({ kind: send.kind === 'simulated' ? 'simulated' : 'real' });
    await selectFirst(user);
    await user.click(sendButton());
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('3명');
    return { user, dialog, confirm: within(dialog).getByRole('button', { name: '발송 시작' }) };
  }

  it('정상 — 예상 비용 · 솔라피 잔액 · 오늘 남은 한도를 보이고 발송할 수 있다', async () => {
    const { dialog, confirm } = await openConfirmWith(realSend());

    const funds = within(dialog).getByRole('group', { name: '비용과 한도' });
    expect(funds.textContent).toContain('예상 비용135원');
    expect(funds.textContent).toContain('3명 × 45원');
    expect(funds.textContent).toContain('솔라피 잔액50,000원');
    expect(funds.textContent).toContain('오늘 남은 한도700건');
    expect(within(dialog).queryByRole('alert')).toBeNull();
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it('발신 — 사전 점검 맨 위에 「발신: 번호」 한 줄, 출처(팀 / 대표)는 적지 않는다', async () => {
    const { dialog } = await openConfirmWith(realSend());
    expect(within(dialog).getByText('발신: 02-3447-1087')).toBeInTheDocument();
    expect(within(dialog).queryByText(/대표 발신번호/)).toBeNull();
  });

  it('발신 — 팀 번호를 솔라피에서 쓸 수 없어 대표로 넘어가면 노란 안내, 발송은 막지 않는다', async () => {
    const { dialog, confirm } = await openConfirmWith(realSend(), {
      sender: {
        kind: 'ok',
        number: '0234471087',
        teamNumberUnusable: { teamName: '연구3본부 - 6팀', teamNumber: '0234472260' },
      },
    });
    expect(
      within(dialog).getByText(
        '연구3본부 - 6팀 번호(02-3447-2260)를 솔라피에서 쓸 수 없어 대표 발신번호로 보냅니다. 슈퍼어드민에게 알려 주세요.',
      ),
    ).toBeInTheDocument();
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it('발신 — 쓸 번호가 없으면 막힘 상자와 힌트, 발송을 시작할 수 없다', async () => {
    const { dialog, confirm } = await openConfirmWith(realSend(), {
      sender: { kind: 'blocked', reason: 'no_sender' },
    });
    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('발신번호가 정해지지 않았습니다');
    expect(alert.textContent).toContain('슈퍼어드민에게 팀 발신번호나 대표 발신번호를 등록해 달라고 하세요.');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it('한도 초과 — 「오늘은 N건까지」를 보이고 발송을 시작할 수 없다', async () => {
    const { dialog, confirm } = await openConfirmWith(
      realSend({
        kind: 'blocked',
        blockReason: 'quota_exceeded',
        blockMessage: '오늘은 2건까지 보낼 수 있습니다',
        quote: quote({ quotaRemaining: 2 }),
      }),
    );

    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('오늘은 2건까지 보낼 수 있습니다');
    expect(alert.textContent).toContain('자동으로 나눠 보내지 않습니다');
    // 막혀도 숫자는 보인다.
    expect(within(dialog).getByRole('group', { name: '비용과 한도' }).textContent).toContain(
      '오늘 남은 한도2건',
    );
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it('잔액 부족 — 「N원이 더 필요합니다」를 보이고 발송을 시작할 수 없다', async () => {
    const { dialog, confirm } = await openConfirmWith(
      realSend({
        kind: 'blocked',
        blockReason: 'insufficient_balance',
        blockMessage: '35원이 더 필요합니다',
        quote: quote({ balance: 100 }),
      }),
    );

    const alert = within(dialog).getByRole('alert');
    expect(alert.textContent).toContain('35원이 더 필요합니다');
    expect(alert.textContent).toContain('자동으로 충전하지 않습니다');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it('야간 — 「아침에 보내세요」를 보이고 발송을 시작할 수 없다. 비용 · 한도는 묻지 않아 없다', async () => {
    const { dialog, confirm } = await openConfirmWith(
      realSend({
        kind: 'blocked',
        blockReason: 'night',
        blockMessage: '밤 9시부터 아침 8시까지는 문자를 보내지 않습니다. 아침에 보내세요',
        quote: null,
      }),
    );

    expect(within(dialog).getByRole('alert').textContent).toContain('아침에 보내세요');
    expect(within(dialog).queryByRole('group', { name: '비용과 한도' })).toBeNull();
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it('한도 · 잔액을 조회하지 못하면 「솔라피에 연결하지 못했습니다」로 막고, 「다시 확인」으로 다시 본다', async () => {
    const { user, dialog, confirm } = await openConfirmWith(
      realSend({
        kind: 'blocked',
        blockReason: 'gateway_unavailable',
        blockMessage: '솔라피에 연결하지 못했습니다',
        quote: null,
      }),
    );
    expect(within(dialog).getByRole('alert').textContent).toContain('솔라피에 연결하지 못했습니다');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    preflightMock.mockResolvedValue({ ...preflightResult(3), send: realSend() });
    await user.click(within(dialog).getByRole('button', { name: '다시 확인' }));

    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    expect(preflightMock).toHaveBeenCalledTimes(2);
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('테스트 회차가 실제로 나가면 「실제로 발송되며 요금이 나갑니다」를 보인다', async () => {
    const { dialog } = await openConfirmWith(realSend(), { isTest: true });
    expect(within(dialog).getByText(/테스트 회차 — 실제로 발송되며 요금이 나갑니다/)).toBeTruthy();
    expect(within(dialog).queryByText(/가짜 발송/)).toBeNull();
  });

  it('실 파티션의 실제 발송에는 테스트 회차 안내가 없다', async () => {
    const { dialog } = await openConfirmWith(realSend());
    expect(within(dialog).queryByText(/요금이 나갑니다/)).toBeNull();
  });

  it('가짜 발송의 확인 창에는 비용 · 잔액 · 한도가 없고 요금 안내도 없다', async () => {
    const { dialog, confirm } = await openConfirmWith(simulatedSend, { isTest: true });
    expect(within(dialog).getByText('가짜 발송 — 실제로 나가지 않습니다')).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: '비용과 한도' })).toBeNull();
    expect(within(dialog).queryByText(/요금이 나갑니다/)).toBeNull();
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it('보관기한이 지나 화면째 막힌 설문에는 테스트 모드 안내를 붙이지 않는다', () => {
    renderWizard({
      kind: 'blocked',
      message: '개인정보 보관기한이 지나 문자를 보낼 수 없습니다',
      canTryInTestMode: false,
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('개인정보 보관기한이 지나 문자를 보낼 수 없습니다');
    expect(alert.textContent).not.toContain('테스트 모드');
  });

  it('컨택 결과로 목록에서 빠진 인원이 있으면 대상 표 위에 알린다', () => {
    renderWizard({ kind: 'simulated' }, { excludedByContactResult: 4 });
    expect(screen.getByText(/부정적 컨택 결과인 4명은 아래 목록에서 이미 제외되었습니다/)).toBeTruthy();
  });

  it('컨택 결과로 빠진 인원이 없으면 그 안내가 없다', () => {
    renderWizard();
    expect(screen.queryByText(/아래 목록에서 이미 제외되었습니다/)).toBeNull();
  });
});
