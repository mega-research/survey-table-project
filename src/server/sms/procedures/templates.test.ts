import { createRouterClient, ORPCError } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';
import { assertSurveyCapabilityRpc } from '@/server/rpc-survey-access';

vi.mock('@/server/rpc-survey-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/rpc-survey-access')>()),
  assertSurveyCapabilityRpc: vi.fn(),
}));

vi.mock('../services/templates', async () => {
  const actual =
    await vi.importActual<typeof import('../services/templates')>('../services/templates');
  return {
    ...actual,
    createSmsTemplate: vi.fn(),
    updateSmsTemplate: vi.fn(),
    deleteSmsTemplate: vi.fn(),
  };
});

import * as svc from '../services/templates';
import { templates } from './templates';

const SURVEY = '11111111-1111-4111-8111-111111111111';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';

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

function validInput() {
  return {
    name: '1차 안내',
    title: '설문 참여 안내',
    body: '안녕하세요. 메가리서치입니다.',
    buttonLabel: '설문하러 가기',
  };
}

const saved = { id: TEMPLATE, ...validInput() };

describe('sms.templates procedures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertSurveyCapabilityRpc).mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('create 는 service.createSmsTemplate 에 위임하고 저장본을 돌려준다', async () => {
    vi.mocked(svc.createSmsTemplate).mockResolvedValue(saved);
    const client = createRouterClient({ templates }, { context: ctx('admin-1') });
    const input = { surveyId: SURVEY, input: validInput() };
    await expect(client.templates.create(input)).resolves.toEqual(saved);
    expect(svc.createSmsTemplate).toHaveBeenCalledWith(input);
  });

  it('update 는 service.updateSmsTemplate 에 위임하고 저장본을 돌려준다', async () => {
    vi.mocked(svc.updateSmsTemplate).mockResolvedValue(saved);
    const client = createRouterClient({ templates }, { context: ctx('admin-1') });
    const input = { surveyId: SURVEY, templateId: TEMPLATE, input: validInput() };
    await expect(client.templates.update(input)).resolves.toEqual(saved);
    expect(svc.updateSmsTemplate).toHaveBeenCalledWith(input);
  });

  it('remove 는 service.deleteSmsTemplate 에 위임하고 {ok:true} 를 돌려준다', async () => {
    vi.mocked(svc.deleteSmsTemplate).mockResolvedValue(undefined);
    const client = createRouterClient({ templates }, { context: ctx('admin-1') });
    const input = { surveyId: SURVEY, templateId: TEMPLATE };
    await expect(client.templates.remove(input)).resolves.toEqual({ ok: true });
    expect(svc.deleteSmsTemplate).toHaveBeenCalledWith(input);
  });

  it('저장 검증 실패는 BAD_REQUEST 와 사람이 읽는 문구로 나간다', async () => {
    vi.mocked(svc.createSmsTemplate).mockRejectedValue(
      new svc.SmsTemplateInvalidError([
        { code: 'title_too_long', bytes: 41, limit: 40 },
        { code: 'unsupported_chars', field: 'body', chars: ['😀'] },
      ]),
    );
    const client = createRouterClient({ templates }, { context: ctx('admin-1') });
    await expect(
      client.templates.create({ surveyId: SURVEY, input: validInput() }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message:
        '제목이 40byte 를 넘습니다 (지금 41byte). 본문에 문자로 보낼 수 없는 글자가 있습니다: 😀',
    });
  });

  it('없는 템플릿은 NOT_FOUND', async () => {
    vi.mocked(svc.updateSmsTemplate).mockRejectedValue(new svc.SmsTemplateNotFoundError());
    vi.mocked(svc.deleteSmsTemplate).mockRejectedValue(new svc.SmsTemplateNotFoundError());
    const client = createRouterClient({ templates }, { context: ctx('admin-1') });
    await expect(
      client.templates.update({ surveyId: SURVEY, templateId: TEMPLATE, input: validInput() }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      client.templates.remove({ surveyId: SURVEY, templateId: TEMPLATE }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  describe('권한 — 메일과 같은 칸(mail.send), 내부 계정 전용', () => {
    const calls = (userId: string | null, surveyId: string, userType: 'internal' | 'guest' | 'fieldwork' = 'internal') => {
      const client = createRouterClient({ templates }, { context: ctx(userId, userType) });
      return [
        client.templates.create({ surveyId, input: validInput() }),
        client.templates.update({ surveyId, templateId: TEMPLATE, input: validInput() }),
        client.templates.remove({ surveyId, templateId: TEMPLATE }),
      ];
    };
    const expectNoServiceCall = () => {
      expect(svc.createSmsTemplate).not.toHaveBeenCalled();
      expect(svc.updateSmsTemplate).not.toHaveBeenCalled();
      expect(svc.deleteSmsTemplate).not.toHaveBeenCalled();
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
