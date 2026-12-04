import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 「문자 수신거부」 페이지의 진입 가드 — 내부 계정이면 누구나 연다(2026-12-04 사용자 결정).
 * 같은 목록을 주는 RPC(`sms.optout.*`, authed)와 판정이 같아야 한다 — 둘 다 「세션 + active + internal」이다.
 */

const requireAdminPage = vi.fn();

vi.mock('@/lib/auth/require-admin-page', () => ({ requireAdminPage }));
vi.mock('@/features/operations/sms-optout/sms-optout-manager', () => ({
  SmsOptoutManager: () => null,
}));
vi.mock('@/features/operations/mail-cost/back-button', () => ({ BackButton: () => null }));

async function renderPage() {
  const mod = await import('./page');
  return mod.default();
}

describe('/sms-optout 진입 가드', () => {
  beforeEach(() => {
    vi.resetModules();
    requireAdminPage.mockReset();
  });

  it('내부 계정은 연다 — 슈퍼어드민이 아니어도', async () => {
    requireAdminPage.mockResolvedValue({ id: 'staff-1', isSuperadmin: false, userType: 'internal' });
    await expect(renderPage()).resolves.toBeTruthy();
    expect(requireAdminPage).toHaveBeenCalledTimes(1);
  });

  it('관리 화면 가드가 막으면(비내부 계정 · 세션 없음) 그리지 않는다', async () => {
    requireAdminPage.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
