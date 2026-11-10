import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

import * as svc from '../services/contact-targets';
import { generateTestContacts } from '../services/test-contacts';
import { targets } from './targets';

vi.mock('../services/contact-targets', () => ({
  addContactTarget: vi.fn(),
  updateContactTarget: vi.fn(),
  deleteContactTarget: vi.fn(),
}));

vi.mock('../services/test-contacts', () => ({
  generateTestContacts: vi.fn(),
}));

function authedContext(): ORPCContext {
  return { db: {} as never, supabase: {} as never, user: { id: 'admin-1', email: 'a@b.com' } };
}

describe('contacts.targets procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('add는 입력을 service.addContactTarget에 위임하고 결과를 반환한다', async () => {
    vi.mocked(svc.addContactTarget).mockResolvedValue({ id: 'ct-1', resid: 42 } as never);
    const client = createRouterClient({ targets }, { context: authedContext() });
    const input = { surveyId: 'sv-1', attrs: { name: '홍길동' } };
    const res = await client.targets.add(input);
    expect(svc.addContactTarget).toHaveBeenCalledWith(input, false);
    expect(res).toEqual({ id: 'ct-1', resid: 42 });
  });

  it('update는 service.updateContactTarget에 위임하고 {ok:true}를 반환한다', async () => {
    vi.mocked(svc.updateContactTarget).mockResolvedValue(undefined as never);
    const client = createRouterClient({ targets }, { context: authedContext() });
    const input = { id: 'ct-1', surveyId: 'sv-1', attrs: { name: '수정' } };
    const res = await client.targets.update(input);
    // 편집자는 인증된 context 에서 넘긴다 — 「대상 정보 수정 현황」의 누가.
    expect(svc.updateContactTarget).toHaveBeenCalledWith(input, false, {
      id: 'admin-1',
      email: 'a@b.com',
    });
    expect(res).toEqual({ ok: true });
  });

  it('보기만 하는 게스트는 자기 grant 설문이어도 update 가 FORBIDDEN — 대상 정보를 고치지 않는다', async () => {
    const guest9 = 'c79af8a1-186a-4157-be4c-2bebfbde4a8d';
    const viewOnlySurvey = '253534a5-913a-4891-a019-f9643ccea0a7';
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', `${guest9}:${viewOnlySurvey}`);
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, supabase: {} as never, user: { id: guest9, email: 'g9@b.com' } } },
    );
    await expect(
      client.targets.update({ id: 'ct-1', surveyId: viewOnlySurvey, attrs: { name: '수정' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(svc.updateContactTarget).not.toHaveBeenCalled();
  });

  it('remove는 surveyId/id 입력을 service.deleteContactTarget에 위임하고 {ok:true}를 반환한다', async () => {
    vi.mocked(svc.deleteContactTarget).mockResolvedValue(undefined as never);
    const client = createRouterClient({ targets }, { context: authedContext() });
    const res = await client.targets.remove({ surveyId: 'sv-1', id: 'ct-9' });
    expect(svc.deleteContactTarget).toHaveBeenCalledWith({ surveyId: 'sv-1', id: 'ct-9' }, false);
    expect(res).toEqual({ ok: true });
  });

  it('generateTest는 검증된 입력을 테스트 대상자 생성 service에 위임한다', async () => {
    vi.mocked(generateTestContacts).mockResolvedValue({ createdCount: 3 });
    const client = createRouterClient({ targets }, { context: authedContext() });
    const input = {
      surveyId: '11111111-1111-4111-8111-111111111111',
      count: 3,
      recipientEmail: 'qa@example.com',
    };

    const result = await client.targets.generateTest(input);

    expect(generateTestContacts).toHaveBeenCalledWith(input, false);
    expect(result).toEqual({ createdCount: 3 });
  });

  it('generateTest는 받는 휴대폰 번호를 service 에 그대로 넘기고, 휴대폰 번호 모양이 아니면 service 를 부르지 않는다', async () => {
    vi.mocked(generateTestContacts).mockClear();
    vi.mocked(generateTestContacts).mockResolvedValue({ createdCount: 1 });
    const client = createRouterClient({ targets }, { context: authedContext() });
    const base = {
      surveyId: '11111111-1111-4111-8111-111111111111',
      count: 1,
      recipientEmail: 'qa@example.com',
    };

    await client.targets.generateTest({ ...base, recipientMobile: '010-0000-0001' });
    expect(generateTestContacts).toHaveBeenCalledWith(
      { ...base, recipientMobile: '010-0000-0001' },
      false,
    );

    vi.mocked(generateTestContacts).mockClear();
    await expect(
      client.targets.generateTest({ ...base, recipientMobile: '02-000-0001' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(generateTestContacts).not.toHaveBeenCalled();
  });

  it('인증 없으면 add가 UNAUTHORIZED로 막힌다', async () => {
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, supabase: {} as never, user: null } },
    );
    await expect(client.targets.add({ surveyId: 'sv-1', attrs: {} })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  it('게스트는 grant 설문이면 add 가 위임된다', async () => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:sv-1');
    vi.mocked(svc.addContactTarget).mockResolvedValue({ id: 'ct-1', resid: 42 } as never);
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, supabase: {} as never, user: { id: 'guest-1', email: 'g@b.com' } } },
    );
    const input = { surveyId: 'sv-1', attrs: { name: '홍길동' } };
    const res = await client.targets.add(input);
    expect(svc.addContactTarget).toHaveBeenCalledWith(input, true);
    expect(res).toEqual({ id: 'ct-1', resid: 42 });
  });

  it('게스트가 다른 설문 surveyId 로 add 하면 FORBIDDEN', async () => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:sv-1');
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, supabase: {} as never, user: { id: 'guest-1', email: 'g@b.com' } } },
    );
    await expect(
      client.targets.add({ surveyId: 'sv-other', attrs: { name: '홍길동' } }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(svc.addContactTarget).not.toHaveBeenCalled();
  });

  it('게스트는 grant 설문이어도 remove 가 FORBIDDEN 이다 - authed 유지', async () => {
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
    vi.stubEnv('GUEST_SURVEY_GRANTS', 'guest-1:sv-1');
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, supabase: {} as never, user: { id: 'guest-1', email: 'g@b.com' } } },
    );
    await expect(
      client.targets.remove({ surveyId: 'sv-1', id: 'ct-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
