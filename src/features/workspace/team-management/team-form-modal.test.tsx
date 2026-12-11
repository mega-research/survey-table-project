/**
 * 팀 설정 창의 「문자 발신번호」 칸 (시안 `pencil/팀별발신번호_와이어플로우.pen` ③) — 팀 번호 등록 · 수정 · 지우기.
 *
 * 칸이 비면 대표 발신번호로 나간다. 저장은 바뀐 것만 보낸다 — 이름은 `workspace.teams.rename`, 번호는
 * `sms.senders.setTeam`. 번호가 솔라피 대조로 거부되면 칸 아래 문구를 보이고 창을 닫지 않는다.
 * 새 팀 만들기 창에는 이 칸이 없다.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SmsSendersOverview } from '@/shared/contracts/sms-io';

import { TeamFormModal } from './team-form-modal';

const { rename, create, setTeam, useSmsSendersOverview } = vi.hoisted(() => ({
  rename: vi.fn(),
  create: vi.fn(),
  setTeam: vi.fn(),
  useSmsSendersOverview: vi.fn(),
}));

vi.mock('./queries/use-teams', () => ({
  useCreateTeam: () => ({ mutateAsync: create, isPending: false }),
  useRenameTeam: () => ({ mutateAsync: rename, isPending: false }),
}));
vi.mock('./queries/use-sms-senders', () => ({
  useSmsSendersOverview,
  useSetTeamSmsSender: () => ({ mutateAsync: setTeam, isPending: false }),
}));

const TEAM = { id: '22222222-2222-4222-8222-222222222222', name: '연구1본부 - 1팀' };
const NOW = new Date('2026-12-11T03:00:00Z');

function overview(teams: SmsSendersOverview['teams']): SmsSendersOverview {
  return {
    defaultSender: { number: '0234471087', status: 'active', expiresAt: null },
    teams,
    lookupFailed: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useSmsSendersOverview.mockReturnValue({ data: overview([]), isLoading: false });
  rename.mockResolvedValue({ ok: true });
  setTeam.mockResolvedValue({ ok: true });
});

describe('팀 설정 창 — 문자 발신번호', () => {
  it('번호가 없는 팀은 빈 칸 — 비우면 대표 발신번호로 보낸다는 안내', () => {
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    const input = screen.getByLabelText('문자 발신번호');
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('placeholder', '비우면 대표 발신번호(02-3447-1087)로 보냅니다');
  });

  it('번호를 넣고 저장하면 팀 번호만 저장한다 — 이름이 그대로면 이름 바꾸기는 부르지 않는다', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<TeamFormModal team={TEAM} onClose={onClose} now={NOW} />);
    await user.type(screen.getByLabelText('문자 발신번호'), '02-3447-2210');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(setTeam).toHaveBeenCalledWith({ teamId: TEAM.id, number: '02-3447-2210' });
    expect(rename).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('등록된 번호가 채워져 열리고, 지우고 저장하면 번호를 지운다(null)', async () => {
    useSmsSendersOverview.mockReturnValue({
      data: overview([{ teamId: TEAM.id, number: '0234472210', status: 'active', expiresAt: null }]),
      isLoading: false,
    });
    const user = userEvent.setup();
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    const input = screen.getByLabelText('문자 발신번호');
    expect(input).toHaveValue('02-3447-2210');
    await user.clear(input);
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(setTeam).toHaveBeenCalledWith({ teamId: TEAM.id, number: null });
  });

  it('이름만 바꾸면 번호는 보내지 않는다', async () => {
    const user = userEvent.setup();
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    const name = screen.getByLabelText('팀 이름');
    await user.clear(name);
    await user.type(name, '연구1본부 - 2팀');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(rename).toHaveBeenCalledWith({ teamId: TEAM.id, name: '연구1본부 - 2팀' });
    expect(setTeam).not.toHaveBeenCalled();
  });

  it('번호가 거부되면 칸 아래 문구 · 창은 열린 채 · 입력은 그대로', async () => {
    setTeam.mockRejectedValue(new Error('솔라피에서 쓸 수 없는 번호입니다(만료).'));
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<TeamFormModal team={TEAM} onClose={onClose} now={NOW} />);
    const input = screen.getByLabelText('문자 발신번호');
    await user.type(input, '02-3447-2260');
    await user.click(screen.getByRole('button', { name: '저장' }));

    expect(await screen.findByText('솔라피에서 쓸 수 없는 번호입니다(만료).')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveValue('02-3447-2260');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('등록된 번호가 30일 안에 만료되면 칸 아래 노란 안내', () => {
    useSmsSendersOverview.mockReturnValue({
      data: overview([
        { teamId: TEAM.id, number: '0234472250', status: 'active', expiresAt: '2026-12-29T15:00:00.000Z' },
      ]),
      isLoading: false,
    });
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    expect(screen.getByText(/2026\. 12\. 30\. 만료 — 19일 남았습니다/)).toBeInTheDocument();
  });

  it('발신번호 현황을 받기 전에는 칸이 잠겨 있다 — 빈 칸을 「번호 없음」으로 읽지 않게', () => {
    useSmsSendersOverview.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    expect(screen.getByLabelText('문자 발신번호')).toBeDisabled();
  });

  it('현황을 불러오지 못하면 칸을 잠그고 「다시 불러오기」 — 이름만 바꾸는 저장은 된다', async () => {
    const refetch = vi.fn();
    useSmsSendersOverview.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    const user = userEvent.setup();
    render(<TeamFormModal team={TEAM} onClose={vi.fn()} now={NOW} />);
    expect(screen.getByLabelText('문자 발신번호')).toBeDisabled();
    expect(screen.getByText('발신번호 현황을 불러오지 못했습니다.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(refetch).toHaveBeenCalled();

    const name = screen.getByLabelText('팀 이름');
    await user.clear(name);
    await user.type(name, '연구1본부 - 2팀');
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(rename).toHaveBeenCalledWith({ teamId: TEAM.id, name: '연구1본부 - 2팀' });
    expect(setTeam).not.toHaveBeenCalled();
  });

  it('새 팀 만들기 창에는 발신번호 칸이 없다', () => {
    render(<TeamFormModal onClose={vi.fn()} now={NOW} />);
    expect(screen.queryByLabelText('문자 발신번호')).not.toBeInTheDocument();
  });
});
