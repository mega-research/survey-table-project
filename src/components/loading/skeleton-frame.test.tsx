/**
 * 로딩 뼈대 공용 틀 (화면 사이 이동 로딩 — 그릴링 Q3·Q13·Q14).
 *
 * 낭독기에는 「불러오는 중」 한 번, 덩어리는 읽지 않는다. 0.15초 지연·움직임 줄이기는 CSS(`loading-appear`)라
 * 여기서는 그 표식이 붙었는지만 본다.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Skeleton } from '@/components/ui/skeleton';

import { SkeletonFrame } from './skeleton-frame';

describe('SkeletonFrame', () => {
  it('「불러오는 중」을 상태 알림 하나로 내고 덩어리는 낭독에서 뺀다', () => {
    const { container } = render(
      <SkeletonFrame>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-64" />
      </SkeletonFrame>,
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중');
    const blocks = container.querySelectorAll('[data-slot="skeleton"]');
    expect(blocks).toHaveLength(2);
    for (const block of blocks) expect(block.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('기본은 0.15초 지연 등장 표식을 단다', () => {
    const { container } = render(
      <SkeletonFrame label="팀 목록을 불러오는 중">
        <Skeleton />
      </SkeletonFrame>,
    );
    const frame = container.firstElementChild as HTMLElement;
    expect(frame).toHaveClass('loading-appear');
    expect(screen.getByRole('status')).toHaveTextContent('팀 목록을 불러오는 중');
  });

  it('이동 중 뼈대를 이어받는 첫 로딩(immediate)은 지연 없이 바로 보인다 — 0.15초 투명 구간이 끼지 않게', () => {
    const { container } = render(
      <SkeletonFrame appear="immediate">
        <Skeleton />
      </SkeletonFrame>,
    );
    expect(container.firstElementChild).not.toHaveClass('loading-appear');
  });

  it('상태 알림은 바쁜 영역(aria-busy) 안에 있지 않다 — 낭독이 미뤄졌다가 함께 사라지지 않게', () => {
    render(
      <SkeletonFrame>
        <Skeleton />
      </SkeletonFrame>,
    );
    expect(screen.getByRole('status').closest('[aria-busy="true"]')).toBeNull();
    expect(screen.getByRole('status').closest('[aria-hidden="true"]')).toBeNull();
  });
});
