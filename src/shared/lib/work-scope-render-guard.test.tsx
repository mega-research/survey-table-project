/**
 * 범위 쿠키로 그린 화면의 신선도 확인 (staging 성능 11/30 · Codex 리뷰).
 *
 * 팀 전환이 서버 화면을 새로 그리지 않게 되면서, `/analytics` 처럼 범위 쿠키로 서버에서 그린 화면은 뒤로 가기로
 * 되살아날 때 그린 값과 지금 쿠키를 스스로 맞춘다.
 */
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WORK_SCOPE_COOKIE } from '@/shared/contracts/workspace';

import { WorkScopeRenderGuard } from './work-scope-render-guard';

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));

const TEAM_A = '11111111-1111-4111-8111-111111111111';
const TEAM_B = '22222222-2222-4222-8222-222222222222';

function setScopeCookie(value: string | null) {
  document.cookie =
    value === null
      ? `${WORK_SCOPE_COOKIE}=; path=/; max-age=0`
      : `${WORK_SCOPE_COOKIE}=${encodeURIComponent(value)}; path=/`;
}

beforeEach(() => {
  refresh.mockReset();
});

afterEach(() => {
  setScopeCookie(null);
});

describe('WorkScopeRenderGuard', () => {
  it('그린 뒤 팀을 바꿨으면(쿠키가 다르면) 서버 화면을 다시 받는다', () => {
    setScopeCookie(TEAM_B);
    render(<WorkScopeRenderGuard renderedWith={TEAM_A} />);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('그린 범위 그대로면 아무것도 하지 않는다', () => {
    setScopeCookie(TEAM_A);
    render(<WorkScopeRenderGuard renderedWith={TEAM_A} />);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('쿠키가 없던 채로 그렸고 지금도 없으면 같은 것으로 본다 — 서버의 빈 값 \'\' 도 없음이다', () => {
    setScopeCookie(null);
    render(<WorkScopeRenderGuard renderedWith={null} />);
    render(<WorkScopeRenderGuard renderedWith="" />);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('같은 쿠키 값으로는 한 번만 새로 받는다 — 서버가 값을 달리 읽어도 새로고침을 되풀이하지 않는다', () => {
    setScopeCookie(TEAM_B);
    const view = render(<WorkScopeRenderGuard renderedWith={TEAM_A} />);
    // 새로 받은 화면이 여전히 다른 값으로 그려졌다고 치자.
    view.rerender(<WorkScopeRenderGuard renderedWith={'system'} />);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
