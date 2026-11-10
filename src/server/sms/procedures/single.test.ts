import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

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
const OTHER_SURVEY = '22222222-2222-4222-8222-222222222222';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
const TARGET = '44444444-4444-4444-8444-444444444444';
const REQUEST = '55555555-5555-4555-8555-555555555555';
// 보기만 하는 게스트 grant (guest-grants 의 VIEW_ONLY_GUEST_GRANTS) — guest9
const VIEW_ONLY_GUEST = 'c79af8a1-186a-4157-be4c-2bebfbde4a8d';
const VIEW_ONLY_SURVEY = '253534a5-913a-4891-a019-f9643ccea0a7';

function ctx(userId: string | null): ORPCContext {
  return {
    db: {} as never,
    supabase: {} as never,
    user: userId ? { id: userId, email: 'a@b.com' } : null,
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
};

describe('sms.single procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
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

  describe('권한 — 문자는 게스트에게 열지 않는다', () => {
    const calls = (userId: string | null, surveyId: string) => {
      const client = createRouterClient({ single }, { context: ctx(userId) });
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

    it('자기 설문의 게스트도 FORBIDDEN — 번호 선택지 읽기까지', async () => {
      vi.stubEnv('GUEST_SURVEY_GRANTS', `guest-1:${SURVEY}`);
      for (const call of calls('guest-1', SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expectNoServiceCall();
    });

    it('보기 전용 게스트는 FORBIDDEN', async () => {
      vi.stubEnv('GUEST_SURVEY_GRANTS', `${VIEW_ONLY_GUEST}:${VIEW_ONLY_SURVEY}`);
      for (const call of calls(VIEW_ONLY_GUEST, VIEW_ONLY_SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expectNoServiceCall();
    });

    it('다른 설문의 게스트는 FORBIDDEN', async () => {
      vi.stubEnv('GUEST_SURVEY_GRANTS', `guest-1:${OTHER_SURVEY}`);
      for (const call of calls('guest-1', SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expectNoServiceCall();
    });

    it('관리자 목록에 없는 계정은 FORBIDDEN', async () => {
      for (const call of calls('nobody', SURVEY)) {
        await expect(call).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
      expectNoServiceCall();
    });
  });
});
