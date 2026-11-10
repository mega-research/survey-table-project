import { createRouterClient } from '@orpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ORPCContext } from '@/server/context';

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
const OTHER_SURVEY = '22222222-2222-4222-8222-222222222222';
const TEMPLATE = '33333333-3333-4333-8333-333333333333';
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
    vi.stubEnv('ADMIN_USER_IDS', 'admin-1');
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

  describe('권한 — 문자는 게스트에게 열지 않는다', () => {
    const calls = (userId: string | null, surveyId: string) => {
      const client = createRouterClient({ templates }, { context: ctx(userId) });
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

    it('자기 설문의 게스트도 FORBIDDEN', async () => {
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
