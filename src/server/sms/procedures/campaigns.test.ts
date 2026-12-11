import { createRouterClient, ORPCError } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';
import { assertSurveyCapabilityRpc } from '@/server/rpc-survey-access';

vi.mock('@/server/rpc-survey-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rpc-survey-access')>()),
  assertSurveyCapabilityRpc: vi.fn(),
}));

vi.mock('../services/campaigns', async () => {
  const actual =
    await vi.importActual<typeof import('../services/campaigns')>('../services/campaigns');
  return {
    ...actual,
    createSmsCampaign: vi.fn(),
    fetchSmsCandidateIds: vi.fn(),
    preflightSmsCampaign: vi.fn(),
    resendSmsCampaign: vi.fn(),
  };
});

import * as svc from '../services/campaigns';
import { campaigns } from './campaigns';

const SURVEY = '11111111-1111-4111-8111-111111111111';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const TARGET = '44444444-4444-4444-8444-444444444444';
const REQUEST = '55555555-5555-4555-8555-555555555555';

function ctx(
  userId: string | null,
  userType: 'internal' | 'guest' | 'fieldwork' = 'internal',
): ORPCContext {
  return {
    db: {} as never,
    user: userId
      ? { id: userId, email: 'a@b.com', name: '담당자', status: 'active', isSuperadmin: false, userType }
      : null,
  };
}

const createInput = (surveyId = SURVEY) => ({
  surveyId,
  smsTemplateId: TEMPLATE,
  contactTargetIds: [TARGET],
  requestId: REQUEST,
});

const preflightInput = (surveyId = SURVEY) => ({
  surveyId,
  smsTemplateId: TEMPLATE,
  contactTargetIds: [TARGET],
});

const CAMPAIGN = '66666666-6666-4666-8666-666666666666';
const resendInput = (surveyId = SURVEY) => ({ surveyId, campaignId: CAMPAIGN, requestId: REQUEST });

const created = { campaignId: 'c-1', recipientCount: 1, excludedCount: 0, simulated: true };

describe('sms.campaigns procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertSurveyCapabilityRpc).mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('create 는 service.createSmsCampaign 에 입력과 만든 사람을 넘기고 결과를 돌려준다', async () => {
    vi.mocked(svc.createSmsCampaign).mockResolvedValue(created);
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.create(createInput())).resolves.toEqual(created);
    expect(svc.createSmsCampaign).toHaveBeenCalledWith(createInput(), 'admin-1');
  });

  it('fetchCandidateIds 는 service.fetchSmsCandidateIds 에 위임한다', async () => {
    vi.mocked(svc.fetchSmsCandidateIds).mockResolvedValue({ ids: [TARGET], total: 1 });
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    const input = { surveyId: SURVEY, filter: { unrespondedOnly: true } };
    await expect(client.campaigns.fetchCandidateIds(input)).resolves.toEqual({
      ids: [TARGET],
      total: 1,
    });
    expect(svc.fetchSmsCandidateIds).toHaveBeenCalledWith(input);
  });

  it('preflight 는 service.preflightSmsCampaign 에 위임하고 이유별 제외 건수를 돌려준다', async () => {
    const result = {
      selectedCount: 3,
      sendCount: 1,
      excluded: {
        contact_refused: 0,
        negative_code: 0,
        missing: 1,
        not_mobile: 0,
        opted_out: 0,
        dead: 0,
        too_long: 1,
      },
      isTest: false,
      send: { kind: 'simulated' as const, blockReason: null, blockMessage: null, quote: null },
      sender: { kind: 'ok' as const, number: '0234471087', teamNumberUnusable: null },
    };
    vi.mocked(svc.preflightSmsCampaign).mockResolvedValue(result);
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.preflight(preflightInput())).resolves.toEqual(result);
    expect(svc.preflightSmsCampaign).toHaveBeenCalledWith(preflightInput());
  });

  it('preflight 의 입력 문제(없는 템플릿 · 바뀐 운영 모드)는 BAD_REQUEST 로 문구와 함께 나간다', async () => {
    vi.mocked(svc.preflightSmsCampaign).mockRejectedValue(
      new svc.SmsCampaignInputError('선택한 문자 템플릿을 찾을 수 없습니다.'),
    );
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.preflight(preflightInput())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '선택한 문자 템플릿을 찾을 수 없습니다.',
    });
  });

  it('요청 식별자가 없으면 회차를 만들지 않는다 — 연타를 막을 열쇠가 없다', async () => {
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    const { requestId: _drop, ...withoutRequest } = createInput();
    await expect(client.campaigns.create(withoutRequest as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(svc.createSmsCampaign).not.toHaveBeenCalled();
  });

  it('발송이 막히면 FORBIDDEN 과 「문자 발송이 설정되지 않았습니다」로 나간다', async () => {
    vi.mocked(svc.createSmsCampaign).mockRejectedValue(new svc.SmsSendBlockedError('not_configured'));
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.create(createInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '문자 발송이 설정되지 않았습니다',
      data: { reason: 'not_configured' },
    });
  });

  it.each([
    ['night', '밤 9시부터 아침 8시까지는 문자를 보내지 않습니다. 아침에 보내세요'],
    ['quota_exceeded', '오늘은 300건까지 보낼 수 있습니다'],
    ['insufficient_balance', '1,500원이 더 필요합니다'],
    ['gateway_unavailable', '솔라피에 연결하지 못했습니다'],
    ['retention_expired', '개인정보 보관기한이 지나 문자를 보낼 수 없습니다'],
  ] as const)('막힌 이유 %s 는 FORBIDDEN 과 그 문구로 나간다', async (reason, message) => {
    vi.mocked(svc.createSmsCampaign).mockRejectedValue(new svc.SmsSendBlockedError(reason, message));
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.create(createInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message,
      data: { reason },
    });
  });

  it('resend 는 service.resendSmsCampaign 에 입력과 만든 사람을 넘기고 새 회차를 돌려준다', async () => {
    vi.mocked(svc.resendSmsCampaign).mockResolvedValue(created);
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    await expect(client.campaigns.resend(resendInput())).resolves.toEqual(created);
    expect(svc.resendSmsCampaign).toHaveBeenCalledWith(resendInput(), 'admin-1');
  });

  it('resend 가 막히거나(야간 · 한도 · 잔액) 다시 보낼 수 없는 회차면 문구와 함께 거부된다', async () => {
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    vi.mocked(svc.resendSmsCampaign).mockRejectedValueOnce(
      new svc.SmsSendBlockedError('quota_exceeded', '오늘은 2건까지 보낼 수 있습니다'),
    );
    await expect(client.campaigns.resend(resendInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '오늘은 2건까지 보낼 수 있습니다',
    });
    vi.mocked(svc.resendSmsCampaign).mockRejectedValueOnce(
      new svc.SmsCampaignInputError('다시 보낼 수 있는 문자 회차가 아닙니다.'),
    );
    await expect(client.campaigns.resend(resendInput())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
  });

  it('resend 도 요청 식별자가 없으면 거부한다', async () => {
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    const { requestId: _drop, ...withoutRequest } = resendInput();
    await expect(client.campaigns.resend(withoutRequest as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(svc.resendSmsCampaign).not.toHaveBeenCalled();
  });

  it('입력 문제는 BAD_REQUEST, 큐에 올리지 못한 것은 SERVICE_UNAVAILABLE 로 문구와 함께 나간다', async () => {
    const client = createRouterClient({ campaigns }, { context: ctx('admin-1') });
    vi.mocked(svc.createSmsCampaign).mockRejectedValueOnce(
      new svc.SmsCampaignInputError('선택한 문자 템플릿을 찾을 수 없습니다.'),
    );
    await expect(client.campaigns.create(createInput())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '선택한 문자 템플릿을 찾을 수 없습니다.',
    });
    vi.mocked(svc.createSmsCampaign).mockRejectedValueOnce(new svc.SmsCampaignQueueError());
    await expect(client.campaigns.create(createInput())).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
  });

  describe('권한 — 메일과 같은 칸(mail.send), 내부 계정 전용', () => {
    const calls = (userId: string | null, surveyId: string, userType: 'internal' | 'guest' | 'fieldwork' = 'internal') => {
      const client = createRouterClient({ campaigns }, { context: ctx(userId, userType) });
      return [
        client.campaigns.create(createInput(surveyId)),
        client.campaigns.fetchCandidateIds({ surveyId, filter: {} }),
        client.campaigns.preflight(preflightInput(surveyId)),
        client.campaigns.resend(resendInput(surveyId)),
      ];
    };
    const expectNoServiceCall = () => {
      expect(svc.createSmsCampaign).not.toHaveBeenCalled();
      expect(svc.fetchSmsCandidateIds).not.toHaveBeenCalled();
      expect(svc.preflightSmsCampaign).not.toHaveBeenCalled();
      expect(svc.resendSmsCampaign).not.toHaveBeenCalled();
    };

    it('로그인하지 않으면 UNAUTHORIZED', async () => {
      for (const call of calls(null, SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      }
      expectNoServiceCall();
    });

    it('내부 계정이 아니면(게스트 · 실사 계정) FORBIDDEN — 내부 계정 전용 베이스(authed)가 막는다', async () => {
      for (const userType of ['guest', 'fieldwork'] as const) {
        for (const call of calls('ext-1', SURVEY, userType)) {
          await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
        }
      }
      expectNoServiceCall();
    });

    it('모든 표면이 그 설문의 mail.send 를 묻는다 — 문자는 메일 발송 권한을 함께 쓴다', async () => {
      const results = calls('admin-1', SURVEY);
      await Promise.allSettled(results);
      expect(
        vi.mocked(assertSurveyCapabilityRpc).mock.calls.map(([, surveyId, capability]) => [surveyId, capability]),
      ).toEqual(results.map(() => [SURVEY, 'mail.send']));
    });

    it('관문이 거부하면(다른 팀 설문 · 권한 없음) 서비스에 닿지 않는다', async () => {
      vi.mocked(assertSurveyCapabilityRpc).mockRejectedValue(
        new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' }),
      );
      for (const call of calls('admin-1', SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      expectNoServiceCall();
    });
  });
});
