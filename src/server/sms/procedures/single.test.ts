import { createRouterClient, ORPCError } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';
import { assertSurveyCapabilityRpc } from '@/server/rpc-survey-access';

vi.mock('@/server/rpc-survey-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rpc-survey-access')>()),
  assertSurveyCapabilityRpc: vi.fn(),
}));

vi.mock('../services/single-send', async () => {
  const actual =
    await vi.importActual<typeof import('../services/single-send')>('../services/single-send');
  return {
    ...actual,
    getSingleSmsOptions: vi.fn(),
    sendSingleSms: vi.fn(),
  };
});

import { SmsCampaignInputError, SmsCampaignQueueError, SmsSendBlockedError } from '../services/campaigns';
import * as svc from '../services/single-send';
import { single } from './single';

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

const optionsInput = (surveyId = SURVEY) => ({ surveyId, contactTargetId: TARGET });

const sendInput = (surveyId = SURVEY) => ({
  surveyId,
  contactTargetId: TARGET,
  smsTemplateId: TEMPLATE,
  columnKey: '휴대폰',
  requestId: REQUEST,
});

const optionsResult = {
  numbers: [
    {
      columnKey: '휴대폰',
      label: '대표자 휴대폰',
      phoneMask: '010-****-0001',
      state: 'ok' as const,
      selectable: true,
    },
  ],
  defaultColumnKey: '휴대폰',
  contactResult: null,
  sample: { attrs: { 업체명: '가나상사' }, inviteUrl: 'https://survey.example.kr/i/abc', resid: 1 },
  isTest: false,
  sendMode: { kind: 'simulated' as const },
  sender: { kind: 'ok' as const, number: '0234471087', teamNumberUnusable: null },
};

describe('sms.single procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertSurveyCapabilityRpc).mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('options 는 service.getSingleSmsOptions 에 위임하고 열 이름 · 가린 번호 선택지를 돌려준다', async () => {
    vi.mocked(svc.getSingleSmsOptions).mockResolvedValue(optionsResult);
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    await expect(client.single.options(optionsInput())).resolves.toEqual(optionsResult);
    expect(svc.getSingleSmsOptions).toHaveBeenCalledWith(optionsInput());
  });

  it('options 결과에 계약 밖 필드(번호 평문 등)가 실려도 경계를 건너지 않는다', async () => {
    vi.mocked(svc.getSingleSmsOptions).mockResolvedValue({
      ...optionsResult,
      numbers: [{ ...optionsResult.numbers[0]!, number: '01000170001' } as never],
    });
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    const result = await client.single.options(optionsInput());
    expect(JSON.stringify(result)).not.toContain('01000170001');
  });

  it('send 는 service.sendSingleSms 에 입력과 보낸 사람을 넘기고 결과를 돌려준다', async () => {
    const sent = { campaignId: 'c-1', simulated: true };
    vi.mocked(svc.sendSingleSms).mockResolvedValue(sent);
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    await expect(client.single.send({ ...sendInput(), fallbackEnabled: false })).resolves.toEqual(sent);
    expect(svc.sendSingleSms).toHaveBeenCalledWith({ ...sendInput(), fallbackEnabled: false }, 'admin-1');
  });

  it('요청 식별자나 번호 열이 없으면 보내지 않는다', async () => {
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    const { requestId: _r, ...withoutRequest } = sendInput();
    await expect(client.single.send(withoutRequest as never)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    await expect(client.single.send({ ...sendInput(), columnKey: '' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(svc.sendSingleSms).not.toHaveBeenCalled();
  });

  it('발송이 막히면 단체 발송과 같은 FORBIDDEN · 같은 문구로 나간다', async () => {
    vi.mocked(svc.sendSingleSms).mockRejectedValue(new SmsSendBlockedError('not_configured'));
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    await expect(client.single.send(sendInput())).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: '문자 발송이 설정되지 않았습니다',
      data: { reason: 'not_configured' },
    });
  });

  it('입력 문제(수신거부 번호 · 길이 초과 등)는 BAD_REQUEST, 큐에 올리지 못한 것은 SERVICE_UNAVAILABLE', async () => {
    const client = createRouterClient({ single }, { context: ctx('admin-1') });
    vi.mocked(svc.sendSingleSms).mockRejectedValueOnce(
      new SmsCampaignInputError('문자 수신거부 번호로는 보낼 수 없습니다.'),
    );
    await expect(client.single.send(sendInput())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '문자 수신거부 번호로는 보낼 수 없습니다.',
    });
    vi.mocked(svc.sendSingleSms).mockRejectedValueOnce(new SmsCampaignQueueError());
    await expect(client.single.send(sendInput())).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
    });
    vi.mocked(svc.getSingleSmsOptions).mockRejectedValueOnce(
      new SmsCampaignInputError('조사 대상을 찾을 수 없습니다.'),
    );
    await expect(client.single.options(optionsInput())).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: '조사 대상을 찾을 수 없습니다.',
    });
  });

  describe('권한 — 메일과 같은 칸(mail.send), 내부 계정 전용', () => {
    const calls = (userId: string | null, surveyId: string, userType: 'internal' | 'guest' | 'fieldwork' = 'internal') => {
      const client = createRouterClient({ single }, { context: ctx(userId, userType) });
      return [client.single.options(optionsInput(surveyId)), client.single.send(sendInput(surveyId))];
    };
    const expectNoServiceCall = () => {
      expect(svc.getSingleSmsOptions).not.toHaveBeenCalled();
      expect(svc.sendSingleSms).not.toHaveBeenCalled();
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
