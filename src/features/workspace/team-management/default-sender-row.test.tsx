/**
 * 팀 관리 「메가리서치」 카드의 대표 발신번호 줄과 수정 창 (시안 `pencil/팀별발신번호_와이어플로우.pen` ① · ②).
 *
 * 번호는 하이픈을 넣어 보이고, 솔라피 상태(등록 · 만료 임박 · 만료)를 글자로 말한다. 「수정」은 입력칸 하나 —
 * 저장이 거부되면 칸 아래 서버 문구를 보이고 칸을 그 문구와 잇는다(aria-invalid · aria-describedby).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SmsSendersOverview } from '@/shared/contracts/sms-io';

import { DefaultSenderRow } from './default-sender-row';

const { useSmsSendersOverview, setDefault } = vi.hoisted(() => ({
  useSmsSendersOverview: vi.fn(),
  setDefault: vi.fn(),
}));

vi.mock('./queries/use-sms-senders', () => ({
  useSmsSendersOverview,
  useSetDefaultSmsSender: () => ({ mutateAsync: setDefault, isPending: false }),
}));

const NOW = new Date('2026-12-11T03:00:00Z');

function overview(over: Partial<SmsSendersOverview> = {}): SmsSendersOverview {
  return {
    defaultSender: { number: '0234471087', status: 'active', expiresAt: '2028-12-06T15:00:00.000Z' },
    teams: [],
    lookupFailed: false,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSmsSendersOverview.mockReturnValue({ data: overview(), isLoading: false, error: null });
});

describe('DefaultSenderRow — 대표 발신번호 줄', () => {
  it('번호를 하이픈으로 · 솔라피 등록 · 만료일을 보인다', () => {
    render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('대표 발신번호')).toBeInTheDocument();
    expect(screen.getByText('02-3447-1087')).toBeInTheDocument();
    expect(screen.getByText('솔라피 등록')).toBeInTheDocument();
    expect(screen.getByText('2028. 12. 07. 만료')).toBeInTheDocument();
  });

  it('30일 안에 만료되면 「만료 N일 전」, 솔라피에서 쓸 수 없으면 「솔라피에서 만료」', () => {
    useSmsSendersOverview.mockReturnValue({
      data: overview({ defaultSender: { number: '0234471087', status: 'active', expiresAt: '2026-12-29T15:00:00.000Z' } }),
      isLoading: false,
      error: null,
    });
    const { rerender } = render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('만료 19일 전')).toBeInTheDocument();

    useSmsSendersOverview.mockReturnValue({
      data: overview({ defaultSender: { number: '0234471087', status: 'inactive', expiresAt: null } }),
      isLoading: false,
      error: null,
    });
    rerender(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('솔라피에서 만료')).toBeInTheDocument();
    expect(screen.queryByText('솔라피 등록')).not.toBeInTheDocument();
  });

  it('솔라피 목록을 받지 못하면 번호만 — 상태 표시를 생략한다', () => {
    useSmsSendersOverview.mockReturnValue({
      data: overview({ lookupFailed: true, defaultSender: { number: '0234471087', status: 'unknown', expiresAt: null } }),
      isLoading: false,
      error: null,
    });
    render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('02-3447-1087')).toBeInTheDocument();
    expect(screen.queryByText('솔라피 등록')).not.toBeInTheDocument();
    expect(screen.queryByText('솔라피에서 만료')).not.toBeInTheDocument();
  });

  it('현황을 불러오지 못하면 「등록되지 않았습니다」가 아니라 실패와 「다시 불러오기」 — 등록 · 수정 창은 열 수 없다', async () => {
    const refetch = vi.fn();
    useSmsSendersOverview.mockReturnValue({ data: undefined, isLoading: false, isError: true, error: new Error('x'), refetch });
    const user = userEvent.setup();
    render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('발신번호 현황을 불러오지 못했습니다')).toBeInTheDocument();
    expect(screen.queryByText(/등록되지 않았습니다/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '등록' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '수정' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('저장 뒤 다시 읽기가 실패하면(캐시에 옛 값이 남아도) 옛 번호를 현재 값으로 보이지 않고 실패를 보인다', () => {
    useSmsSendersOverview.mockReturnValue({ data: overview(), isLoading: false, isError: true, error: new Error('x'), refetch: vi.fn() });
    render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText('발신번호 현황을 불러오지 못했습니다')).toBeInTheDocument();
    expect(screen.queryByText('02-3447-1087')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '수정' })).not.toBeInTheDocument();
  });

  it('대표 발신번호가 없으면 그 사실과 「등록」 버튼', () => {
    useSmsSendersOverview.mockReturnValue({ data: overview({ defaultSender: null }), isLoading: false, error: null });
    render(<DefaultSenderRow now={NOW} />);
    expect(screen.getByText(/등록되지 않았습니다/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '등록' })).toBeInTheDocument();
  });
});

describe('대표 발신번호 수정 창', () => {
  it('「수정」 → 지금 번호가 채워진 입력칸 → 저장하면 입력 그대로 보내고 창을 닫는다', async () => {
    setDefault.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    render(<DefaultSenderRow now={NOW} />);

    await user.click(screen.getByRole('button', { name: '수정' }));
    const input = screen.getByLabelText('번호');
    expect(input).toHaveValue('02-3447-1087');
    await user.clear(input);
    await user.type(input, '02-3447-2000');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(setDefault).toHaveBeenCalledWith({ number: '02-3447-2000' });
    expect(screen.queryByLabelText('번호')).not.toBeInTheDocument();
  });

  it('저장이 거부되면 서버 문구를 칸 아래에 보이고, 칸을 그 문구와 이어 초점을 돌려준다 — 창은 열린 채', async () => {
    setDefault.mockRejectedValue(new Error('솔라피에 등록되지 않은 번호입니다. 솔라피 콘솔에서 먼저 등록하세요.'));
    const user = userEvent.setup();
    render(<DefaultSenderRow now={NOW} />);

    await user.click(screen.getByRole('button', { name: '수정' }));
    const input = screen.getByLabelText('번호');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    await user.clear(input);
    await user.type(input, '0200009999');
    await user.click(screen.getByRole('button', { name: '저장' }));

    const message = await screen.findByText('솔라피에 등록되지 않은 번호입니다. 솔라피 콘솔에서 먼저 등록하세요.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', expect.stringContaining(message.id));
    expect(input).toHaveFocus();
    expect(input).toHaveValue('0200009999');
  });
});
