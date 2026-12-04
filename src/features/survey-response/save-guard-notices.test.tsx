import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SaveStatusBand, SubmitRetryBox } from './save-guard-notices';

describe('SaveStatusBand — 위쪽 띠', () => {
  it('평소에는 비어 있는 알림 칸만 둔다 — 칸이 처음부터 있어야 스크린리더가 나중 글을 놓치지 않는다', () => {
    const { container } = render(<SaveStatusBand state="hidden" locale="ko" />);
    const region = container.querySelector('[aria-live="assertive"]');
    expect(region).not.toBeNull();
    expect(region?.textContent).toBe('');
  });

  it('연결 끊김은 노란 띠 문구', () => {
    render(<SaveStatusBand state="offline" locale="ko" />);
    expect(
      screen.getByText('연결이 끊겼습니다. 답은 이 화면에 그대로 있고, 연결되면 저장됩니다.'),
    ).toBeInTheDocument();
  });

  it('저장 불가는 빨간 띠, 문의처 없이 짧게', () => {
    render(<SaveStatusBand state="unsavable" locale="ko" />);
    expect(screen.getByText('서버 오류로 지금은 응답을 저장할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/문의/)).toBeNull();
  });

  it('설문 언어로 나온다', () => {
    render(<SaveStatusBand state="offline" locale="vi" />);
    expect(screen.getByText(/Mất kết nối/)).toBeInTheDocument();
  });
});

describe('SubmitRetryBox — 제출 자리 상자', () => {
  const noop = () => {};

  // 남은 초는 초 단위 시계로 센다 — 시각을 초 경계에 두어야 「10초」가 흔들리지 않는다.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('카운트다운은 상자 안에서 1초마다 줄어든다', () => {
    render(
      <SubmitRetryBox
        state={{ kind: 'retrying', nextAttemptAt: Date.now() + 3_000, sending: false }}
        locale="ko"
        variant="desktop"
        onRetryNow={noop}
      />,
    );
    expect(screen.getByText('3초 뒤 다시 보냅니다.')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText('2초 뒤 다시 보냅니다.')).toBeInTheDocument();
  });

  it('평소에는 비어 있는 알림 칸만 둔다', () => {
    const { container } = render(
      <SubmitRetryBox state={{ kind: 'hidden' }} locale="ko" variant="mobile" onRetryNow={noop} />,
    );
    expect(container.querySelector('[aria-live="assertive"]')?.textContent).toBe('');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('다시 보내는 중: 제목·설명·카운트다운, 카운트다운은 알림 칸 밖이라 매초 읽히지 않는다', () => {
    const { container } = render(
      <SubmitRetryBox
        state={{ kind: 'retrying', nextAttemptAt: Date.now() + 10_000, sending: false }}
        locale="ko"
        variant="mobile"
        onRetryNow={noop}
      />,
    );
    const region = container.querySelector('[aria-live="assertive"]');
    expect(region?.textContent).toContain('제출이 아직 안 됐습니다');
    expect(region?.textContent).toContain('연결되면 자동으로 다시 보냅니다. 창을 닫지 마세요.');
    const countdown = screen.getByText('10초 뒤 다시 보냅니다.');
    expect(region?.contains(countdown)).toBe(false);
  });

  it('보내는 중에는 카운트다운 대신 「다시 보내는 중」, 버튼은 눌리지 않는다', () => {
    render(
      <SubmitRetryBox
        state={{ kind: 'retrying', nextAttemptAt: null, sending: true }}
        locale="ko"
        variant="desktop"
        onRetryNow={noop}
      />,
    );
    expect(screen.getByText('다시 보내는 중입니다…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '지금 다시 보내기' })).toBeDisabled();
  });

  it('숨김에서 보임으로 바뀌어도 알림 칸은 같은 노드다 — 새로 생긴 칸의 글은 스크린리더가 놓칠 수 있다', () => {
    const { container, rerender } = render(
      <SubmitRetryBox state={{ kind: 'hidden' }} locale="ko" variant="mobile" onRetryNow={noop} />,
    );
    const before = container.querySelector('[aria-live="assertive"]');
    rerender(
      <SubmitRetryBox
        state={{ kind: 'retrying', nextAttemptAt: Date.now() + 2_000, sending: false }}
        locale="ko"
        variant="mobile"
        onRetryNow={noop}
      />,
    );
    const after = container.querySelector('[aria-live="assertive"]');
    expect(after).toBe(before);
    expect(after?.textContent).toContain('제출이 아직 안 됐습니다');
  });

  it('지금 다시 보내기를 누르면 부른다', () => {
    const onRetryNow = vi.fn();
    render(
      <SubmitRetryBox
        state={{ kind: 'stopped', sending: false }}
        locale="ko"
        variant="mobile"
        onRetryNow={onRetryNow}
      />,
    );
    expect(screen.getByText('자동으로 다시 보내지 못했습니다')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '지금 다시 보내기' }));
    expect(onRetryNow).toHaveBeenCalledTimes(1);
  });

  it('저장 불가: 버튼 없이 문의 이메일', () => {
    render(
      <SubmitRetryBox
        state={{ kind: 'unsavable', contactEmail: 'help@example.com' }}
        locale="ko"
        variant="mobile"
        onRetryNow={noop}
      />,
    );
    expect(screen.getByText('응답을 저장할 수 없는 상태입니다')).toBeInTheDocument();
    expect(screen.getByText('help@example.com')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('저장 불가인데 문의 이메일이 없으면 이메일 줄을 그리지 않는다', () => {
    render(
      <SubmitRetryBox
        state={{ kind: 'unsavable', contactEmail: null }}
        locale="ko"
        variant="mobile"
        onRetryNow={noop}
      />,
    );
    expect(screen.queryByText('문의 이메일')).toBeNull();
  });
});
