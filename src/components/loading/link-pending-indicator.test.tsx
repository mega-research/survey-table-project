/**
 * 누른 자리 표시 (화면 사이 이동 로딩 — 시안 A안).
 *
 * Next 의 링크 이동 상태를 대역으로 바꿔, 진행 중일 때만 회전 표시가 서고 낭독되지 않는지 본다.
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { linkStatus } = vi.hoisted(() => ({ linkStatus: { pending: false } }));
vi.mock('next/link', () => ({ useLinkStatus: () => linkStatus }));

import { LinkPendingIndicator } from './link-pending-indicator';

beforeEach(() => {
  linkStatus.pending = false;
});

describe('LinkPendingIndicator', () => {
  it('이동 중이 아니면 아무것도 그리지 않는다', () => {
    const { container } = render(<LinkPendingIndicator />);
    expect(container).toBeEmptyDOMElement();
  });

  it('이동 중이면 0.15초 지연 등장 회전 표시를 세우고 낭독에서 뺀다', () => {
    linkStatus.pending = true;
    const { container } = render(<LinkPendingIndicator />);
    const spinner = container.querySelector('[data-slot="spinner"]');
    expect(spinner).not.toBeNull();
    const wrapper = spinner!.closest('[aria-hidden="true"]');
    expect(wrapper).toHaveClass('loading-appear');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('자리 내용(건수)이 있으면 평소엔 그것만, 이동 중엔 표시가 그 자리를 대신한다', () => {
    const { container, rerender } = render(<LinkPendingIndicator idle={<span>18</span>} />);
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(container.querySelector('[data-slot="spinner"]')).toBeNull();

    linkStatus.pending = true;
    rerender(<LinkPendingIndicator idle={<span>18</span>} />);
    expect(container.querySelector('[data-slot="spinner"]')).not.toBeNull();
    // 건수는 표시가 나타나는 때에 같이 비켜난다(빠른 이동에서 깜빡이지 않게) — 낭독용 글자는 남는다.
    expect(screen.getByText('18').parentElement).toHaveClass('loading-disappear');
  });
});
