import { createRouterClient, ORPCError } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

import {
  assertScopedSurveyCapabilityRpc,
  assertSurveyCapabilityRpc,
} from '@/server/rpc-survey-access';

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

vi.mock('@/server/rpc-survey-access', () => ({
  assertScopedSurveyCapabilityRpc: vi.fn(),
  assertSurveyCapabilityRpc: vi.fn(),
}));

function authedContext(): ORPCContext {
  return { db: {} as never, user: { id: 'admin-1', email: 'a@b.com', name: '관리자', status: 'active', isSuperadmin: false , userType: 'internal'} };
}

describe('contacts.targets procedures', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('add는 입력을 service.addContactTarget에 위임하고 결과를 반환한다', async () => {
    vi.mocked(svc.addContactTarget).mockResolvedValue({ id: 'ct-1', resid: 42 } as never);
    const context = authedContext();
    const client = createRouterClient({ targets }, { context });
    const input = { surveyId: 'sv-1', attrs: { name: '홍길동' } };
    const res = await client.targets.add(input);
    // 대상 추가는 명단 관리와 가른 칸이다 — 외주 링크도 갖는다(2026-12-02).
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      'sv-1',
      'contacts.append',
    );
    // 계정 주체는 넣은 링크가 없다.
    expect(svc.addContactTarget).toHaveBeenCalledWith(input, false, { kind: 'all' }, null);
    expect(res).toEqual({ id: 'ct-1', resid: 42 });
  });

  it('update는 service.updateContactTarget에 위임하고 {ok:true}를 반환한다', async () => {
    vi.mocked(svc.updateContactTarget).mockResolvedValue(undefined as never);
    const context = authedContext();
    const client = createRouterClient({ targets }, { context });
    const input = { id: 'ct-1', surveyId: 'sv-1', attrs: { name: '수정' } };
    const res = await client.targets.update(input);
    // 한 명의 정보 수정은 명단 관리와 가른 칸이다 — 외주 링크도 갖는다(2026-12-02).
    expect(assertScopedSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      'sv-1',
      'contacts.editInfo',
    );
    // 편집자는 인증된 context 에서 넘긴다 — 「대상 정보 수정 현황」의 누가.
    expect(svc.updateContactTarget).toHaveBeenCalledWith(
      input,
      false,
      { id: 'admin-1', email: 'a@b.com' },
      { kind: 'all' },
    );
    expect(res).toEqual({ ok: true });
  });

  it('remove는 surveyId/id 입력을 service.deleteContactTarget에 위임하고 {ok:true}를 반환한다', async () => {
    vi.mocked(svc.deleteContactTarget).mockResolvedValue(undefined as never);
    const context = authedContext();
    const client = createRouterClient({ targets }, { context });
    const res = await client.targets.remove({ surveyId: 'sv-1', id: 'ct-9' });
    expect(assertSurveyCapabilityRpc).toHaveBeenCalledWith(context.user, 'sv-1', 'contacts.manage');
    expect(svc.deleteContactTarget).toHaveBeenCalledWith({ surveyId: 'sv-1', id: 'ct-9' }, false);
    expect(res).toEqual({ ok: true });
  });

  it('generateTest는 검증된 입력을 테스트 대상자 생성 service에 위임한다', async () => {
    vi.mocked(generateTestContacts).mockResolvedValue({ createdCount: 3 });
    const context = authedContext();
    const client = createRouterClient({ targets }, { context });
    const input = {
      surveyId: '11111111-1111-4111-8111-111111111111',
      count: 3,
      recipientEmail: 'qa@example.com',
    };

    const result = await client.targets.generateTest(input);

    expect(assertSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      input.surveyId,
      'contacts.manage',
    );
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

  it('타 팀 설문 id 로 add 하면 NOT_FOUND — 서비스에 닿지 않는다', async () => {
    vi.mocked(assertScopedSurveyCapabilityRpc).mockRejectedValueOnce(
      new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' }),
    );
    const client = createRouterClient({ targets }, { context: authedContext() });
    await expect(
      client.targets.add({ surveyId: 'sv-1', attrs: { name: '홍길동' } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(svc.addContactTarget).not.toHaveBeenCalled();
  });

  it('타 팀 설문 id 로 remove 하면 NOT_FOUND — 서비스에 닿지 않는다', async () => {
    vi.mocked(assertSurveyCapabilityRpc).mockRejectedValueOnce(
      new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' }),
    );
    const client = createRouterClient({ targets }, { context: authedContext() });
    await expect(client.targets.remove({ surveyId: 'sv-1', id: 'ct-9' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(svc.deleteContactTarget).not.toHaveBeenCalled();
  });

  it('인증 없으면 add가 UNAUTHORIZED로 막힌다', async () => {
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, user: null } },
    );
    await expect(client.targets.add({ surveyId: 'sv-1', attrs: {} })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });

  // 관문(mock)이 통과시킨 뒤에도 파티션 플래그는 계정 유형에서 나온다(티켓 21).
  it('게스트 계정이면 실데이터 파티션 플래그가 서비스로 전달된다', async () => {
    vi.mocked(svc.addContactTarget).mockResolvedValue({ id: 'ct-1', resid: 42 } as never);
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, user: { id: 'guest-1', email: 'g@b.com', name: '게스트', status: 'active', isSuperadmin: false, userType: 'guest' } } },
    );
    const input = { surveyId: 'sv-1', attrs: { name: '홍길동' } };
    const res = await client.targets.add(input);
    expect(svc.addContactTarget).toHaveBeenCalledWith(input, true, { kind: 'all' }, null);
    expect(res).toEqual({ id: 'ct-1', resid: 42 });
  });

  it('게스트 계정은 remove 가 FORBIDDEN 이다 - authed 유지', async () => {
    const client = createRouterClient(
      { targets },
      { context: { db: {} as never, user: { id: 'guest-1', email: 'g@b.com', name: '게스트', status: 'active', isSuperadmin: false, userType: 'guest' } } },
    );
    await expect(
      client.targets.remove({ surveyId: 'sv-1', id: 'ct-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
