import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 관리자 「문자 수신거부」 페이지의 진입 가드 — 게스트 아닌 관리자만 연다.
 * 같은 목록을 주는 RPC(`sms.optout.*`, authed)와 판정이 같아야 한다.
 */

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const requireAuth = vi.fn();

vi.mock('next/navigation', () => ({ notFound, redirect }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-request-path': '/admin/sms-optout' }),
}));
vi.mock('@/lib/auth', () => ({ requireAuth }));
vi.mock('@/features/operations/sms-optout/sms-optout-manager', () => ({
  SmsOptoutManager: () => null,
}));
vi.mock('@/features/operations/mail-cost/back-button', () => ({ BackButton: () => null }));

const VIEW_ONLY_GUEST = 'c79af8a1-186a-4157-be4c-2bebfbde4a8d';
const VIEW_ONLY_SURVEY = '253534a5-913a-4891-a019-f9643ccea0a7';

async function renderPage() {
  const mod = await import('./page');
  return mod.default();
}

describe('/admin/sms-optout 진입 가드', () => {
  beforeEach(() => {
    vi.resetModules();
    notFound.mockClear();
    requireAuth.mockReset();
    vi.unstubAllEnvs();
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', '');
  });

  it('관리자는 연다', async () => {
    requireAuth.mockResolvedValue({ id: 'admin-1' });
    await expect(renderPage()).resolves.toBeTruthy();
    expect(notFound).not.toHaveBeenCalled();
  });

  it('관리자 목록에 없는 계정은 없는 페이지다', async () => {
    requireAuth.mockResolvedValue({ id: 'nobody' });
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('게스트는 없는 페이지다 — 관리자 목록이 비어(fail-open) 있어도', async () => {
    vi.stubEnv('ADMIN_USER_IDS', '');
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:11111111-1111-4111-8111-111111111111');
    requireAuth.mockResolvedValue({ id: 'guest-1' });
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('보기 전용 게스트는 없는 페이지다', async () => {
    vi.stubEnv('ADMIN_USER_IDS', `admin-1,${VIEW_ONLY_GUEST}`);
    vi.stubEnv('GUEST_SURVEY_GRANTS', `${VIEW_ONLY_GUEST}:${VIEW_ONLY_SURVEY}`);
    requireAuth.mockResolvedValue({ id: VIEW_ONLY_GUEST });
    await expect(renderPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
