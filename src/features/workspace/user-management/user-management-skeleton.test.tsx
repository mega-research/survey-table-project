/**
 * 사용자 관리 뼈대 (화면 사이 이동 로딩 티켓 04).
 *
 * 필터를 바꿔 다시 불러오는 동안은 머리·필터를 두고 표 줄 자리만 뼈대다 — 들어오는 동안의 화면 뼈대와 같은 줄 모양.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { UserManagementSkeleton, UserTableRowsSkeleton } from './user-management-skeleton';

describe('사용자 관리 뼈대', () => {
  it('표 줄 자리 뼈대는 「불러오는 중」 한 번과 줄 일곱', () => {
    const { container } = render(<UserTableRowsSkeleton />);
    expect(screen.getByRole('status')).toHaveTextContent('사용자 목록을 불러오는 중');
    expect(container.querySelectorAll('.border-t')).toHaveLength(7);
  });

  it('화면 뼈대도 같은 줄 일곱을 쓴다', () => {
    const { container } = render(<UserManagementSkeleton />);
    expect(container.querySelectorAll('.border-t.px-5')).toHaveLength(7);
  });
});
