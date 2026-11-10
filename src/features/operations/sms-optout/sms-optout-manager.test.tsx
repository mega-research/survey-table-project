import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SmsOptoutList, SmsOptoutRow } from '@/shared/contracts/sms-io';

const { listMock, importMock, removeMock, toastError, toastSuccess } = vi.hoisted(() => ({
  listMock: vi.fn(),
  importMock: vi.fn(),
  removeMock: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/shared/lib/rpc', () => ({
  orpc: { sms: { optout: { list: { call: listMock } } } },
  client: { sms: { optout: { import: importMock, remove: removeMock } } },
}));
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

import { SmsOptoutManager } from './sms-optout-manager';

const row = (n: number, source: SmsOptoutRow['source'] = 'import'): SmsOptoutRow => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  phoneMask: `010-****-000${n}`,
  source,
  registeredAt: new Date('2026-11-10T01:00:00Z'),
});

const listOf = (rows: SmsOptoutRow[], extra: Partial<SmsOptoutList> = {}): SmsOptoutList => ({
  rows,
  total: rows.length,
  page: 1,
  pageSize: 50,
  searchProblem: null,
  ...extra,
});

function renderManager() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SmsOptoutManager />
    </QueryClientProvider>,
  );
}

/** 첫 목록이 그려질 때까지 기다린다 — 표 뼈대는 읽는 중에도 있다. */
const loaded = () => screen.findByText(/^전체 [\d,]+건$/);

const fileInput = () => screen.getByLabelText('수신거부 엑셀 파일') as HTMLInputElement;

describe('SmsOptoutManager — 관리자 「문자 수신거부」 화면', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMock.mockResolvedValue(listOf([row(1), row(2, 'solapi_080'), row(3, 'send_result')]));
  });

  it('목록은 가린 번호 · 출처 · 등록일을 글자로 보인다', async () => {
    renderManager();
    await loaded();
    const table = screen.getByRole('table');
    const lines = within(table).getAllByRole('row').slice(1);
    expect(lines).toHaveLength(3);
    expect(within(lines[0]!).getByText('010-****-0001')).toBeInTheDocument();
    expect(within(lines[0]!).getByText('엑셀 들여오기')).toBeInTheDocument();
    expect(within(lines[1]!).getByText('솔라피 080')).toBeInTheDocument();
    expect(within(lines[2]!).getByText('발송 결과')).toBeInTheDocument();
    expect(screen.getByText('전체 3건')).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith({ page: 1 });
  });

  it('전사 공통이고 메일 수신거부와 따로라는 것을 알린다', async () => {
    renderManager();
    await loaded();
    expect(screen.getByText(/모든 설문의 문자 발송에서 빠집니다/)).toBeInTheDocument();
    expect(screen.getByText(/메일을 수신거부한 대상에게도 문자는 가고/)).toBeInTheDocument();
  });

  it('번호로 찾기는 입력을 그대로 서버에 넘긴다 — 찾는 번호를 주소에 싣지 않는다', async () => {
    const user = userEvent.setup();
    const before = window.location.href;
    renderManager();
    await loaded();

    listMock.mockResolvedValue(listOf([row(1)]));
    await user.type(screen.getByLabelText('번호로 찾기'), '010-0000-0001');
    await user.click(screen.getByRole('button', { name: '찾기' }));

    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith({ page: 1, search: '010-0000-0001' }),
    );
    expect(await screen.findByText('찾은 번호 1건')).toBeInTheDocument();
    expect(window.location.href).toBe(before);

    // 「전체 보기」로 찾기를 풀면 전체 목록으로 돌아온다
    await user.click(screen.getByRole('button', { name: '전체 보기' }));
    expect(await screen.findByText('전체 3건')).toBeInTheDocument();
    expect(screen.getByLabelText('번호로 찾기')).toHaveValue('');
    expect(screen.queryByRole('button', { name: '전체 보기' })).toBeNull();
  });

  it('번호 모양이 아닌 입력은 그 이유를, 목록에 없는 번호는 없다는 것을 글자로 알린다', async () => {
    const user = userEvent.setup();
    renderManager();
    await loaded();

    listMock.mockResolvedValue(
      listOf([], { searchProblem: '휴대폰 번호 전체를 넣어 주세요. 예: 010-1234-5678' }),
    );
    await user.type(screen.getByLabelText('번호로 찾기'), '0001{Enter}');
    expect(await screen.findByText(/휴대폰 번호 전체를 넣어 주세요/)).toBeInTheDocument();

    listMock.mockResolvedValue(listOf([]));
    await user.clear(screen.getByLabelText('번호로 찾기'));
    await user.type(screen.getByLabelText('번호로 찾기'), '010-0000-0009{Enter}');
    expect(await screen.findByText('목록에 없는 번호입니다.')).toBeInTheDocument();
  });

  it('엑셀을 들여오면 결과가 「새로 N · 이미 있음 N · 번호 아님 N」으로 보이고 목록을 다시 읽는다', async () => {
    const user = userEvent.setup();
    importMock.mockResolvedValue({ added: 1200, existing: 3, invalid: 2 });
    renderManager();
    await loaded();
    const callsBefore = listMock.mock.calls.length;

    const file = new File(['x'], '문자박사_수신거부.xlsx');
    await user.upload(fileInput(), file);

    await waitFor(() => expect(importMock).toHaveBeenCalledWith({ file }));
    const result = await screen.findByRole('status');
    expect(result).toHaveTextContent('새로 1,200 · 이미 있음 3 · 번호 아님 2');
    expect(result).toHaveTextContent('문자박사_수신거부.xlsx');
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('받지 않는 형식의 파일은 서버에 보내지 않고 이유를 알린다', async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderManager();
    await loaded();
    await user.upload(fileInput(), new File(['x'], '수신거부.xls'));
    expect(importMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/xlsx/));
  });

  it('들여오기가 실패하면 서버 문구를 보이고 같은 파일을 다시 고를 수 있다', async () => {
    const user = userEvent.setup();
    importMock.mockRejectedValueOnce(new Error('파일을 읽을 수 없습니다.'));
    renderManager();
    await loaded();

    const file = new File(['x'], '수신거부.xlsx');
    await user.upload(fileInput(), file);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('파일을 읽을 수 없습니다.'));
    expect(screen.queryByRole('status')).toBeNull();
    expect(fileInput().value).toBe('');

    importMock.mockResolvedValue({ added: 1, existing: 0, invalid: 0 });
    await user.upload(fileInput(), file);
    await waitFor(() => expect(importMock).toHaveBeenCalledTimes(2));
  });

  it('지우기 전에 다음 발송부터 대상이 된다는 것과 솔라피 080 안내를 보이고, 확인하면 지운다', async () => {
    const user = userEvent.setup();
    removeMock.mockResolvedValue({ removed: true });
    renderManager();
    await loaded();

    await user.click(screen.getByRole('button', { name: '010-****-0002 목록에서 지우기' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('010-****-0002');
    expect(dialog).toHaveTextContent('다음 발송부터 다시 문자 대상');
    expect(dialog).toHaveTextContent('여기서 지워도 솔라피 080 에 남아 있으면 솔라피가 계속 거릅니다.');
    expect(dialog).toHaveTextContent('이 목록에도 다시 들어옵니다');
    expect(removeMock).not.toHaveBeenCalled();

    listMock.mockResolvedValue(listOf([row(1), row(3, 'send_result')]));
    await user.click(within(dialog).getByRole('button', { name: '목록에서 지우기' }));
    await waitFor(() =>
      expect(removeMock).toHaveBeenCalledWith({ id: '00000000-0000-4000-8000-000000000002' }),
    );
    await waitFor(() => expect(screen.queryByText('010-****-0002')).toBeNull());
    expect(toastSuccess).toHaveBeenCalled();
  });

  it('지우는 요청이 가는 동안에는 확인 버튼이 꺼져 연타가 한 번만 간다', async () => {
    const user = userEvent.setup();
    let finish: (value: { removed: boolean }) => void = () => {};
    removeMock.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderManager();
    await loaded();

    await user.click(screen.getByRole('button', { name: '010-****-0001 목록에서 지우기' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '목록에서 지우기' });
    await user.click(confirm);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '지우는 중…' })).toBeDisabled());
    await user.click(within(dialog).getByRole('button', { name: '지우는 중…' }));
    expect(removeMock).toHaveBeenCalledTimes(1);
    finish({ removed: true });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('목록을 읽지 못하면 그 사실을 알리고 다시 읽기 버튼을 둔다', async () => {
    listMock.mockRejectedValue(new Error('boom'));
    renderManager();
    expect(await screen.findByText('목록을 불러오지 못했습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 읽기' })).toBeInTheDocument();
  });

  it('쪽이 여럿이면 다음 쪽을 서버에서 읽는다', async () => {
    const user = userEvent.setup();
    listMock.mockResolvedValue(listOf([row(1)], { total: 120 }));
    renderManager();
    await loaded();
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith({ page: 2 }));
  });
});
