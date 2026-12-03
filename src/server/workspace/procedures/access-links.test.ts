/**
 * 접속 링크 목록의 관문 (2026-12-03).
 *
 * 목록은 읽기라 `survey.invite`(참여자도 공유 설정 모달에서 카드를 본다)이고, `canManage` 는
 * `survey.manageAccess` 를 가졌는지로 정한다. 평문 비밀번호는 목록에 없고 `revealPassword` 가
 * 그대로 manageAccess 다 — 목록을 넓혀도 외부로 나가는 열쇠를 얻는 사람은 늘지 않는다.
 */
import { ORPCError, createRouterClient } from '@orpc/server';
import { internalActorContext } from '@tests/helpers/rpc-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertSurveyCapabilityRpc } from '@/server/rpc-survey-access';
import { loadSurveyCapabilities } from '@/server/survey-access';
import type { SurveyCapability } from '@/shared/contracts/workspace';

import * as svc from '../services/access-links';
import { accessLinks } from './access-links';

vi.mock('../services/access-links', () => ({
  listAccessLinks: vi.fn(),
  getAccessLinkSurveyBlock: vi.fn(),
  revealAccessLinkPassword: vi.fn(),
}));
vi.mock('@/server/rpc-survey-access', () => ({ assertSurveyCapabilityRpc: vi.fn() }));
vi.mock('@/server/survey-access', () => ({ loadSurveyCapabilities: vi.fn() }));

const ACTOR_ID = '11111111-1111-4111-8111-111111111111';
const SURVEY_ID = '22222222-2222-4222-8222-222222222222';
const LINK_ID = '33333333-3333-4333-8333-333333333333';

const context = internalActorContext({ id: ACTOR_ID, name: '이참여' });
const client = createRouterClient({ accessLinks }, { context });

function capabilities(...caps: SurveyCapability[]) {
  return new Set<SurveyCapability>(caps);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(svc.listAccessLinks).mockResolvedValue([]);
  vi.mocked(svc.getAccessLinkSurveyBlock).mockResolvedValue(null);
});

describe('accessLinks.list', () => {
  it('survey.invite 로 열린다 — manageAccess 가 아니다', async () => {
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(capabilities('survey.view', 'survey.invite'));

    await client.accessLinks.list({ surveyId: SURVEY_ID, kind: 'client' });

    expect(assertSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      SURVEY_ID,
      'survey.invite',
    );
  });

  it('참여자(manageAccess 없음)는 canManage 가 false 다', async () => {
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(capabilities('survey.view', 'survey.invite'));

    const result = await client.accessLinks.list({ surveyId: SURVEY_ID, kind: 'fieldwork' });

    expect(result.canManage).toBe(false);
  });

  it('manageAccess 를 가지면 canManage 가 true 다', async () => {
    vi.mocked(loadSurveyCapabilities).mockResolvedValue(
      capabilities('survey.view', 'survey.invite', 'survey.manageAccess'),
    );

    const result = await client.accessLinks.list({ surveyId: SURVEY_ID, kind: 'fieldwork' });

    expect(result.canManage).toBe(true);
  });

  it('관문이 막으면 서비스에 닿지 않는다', async () => {
    vi.mocked(assertSurveyCapabilityRpc).mockRejectedValueOnce(new ORPCError('NOT_FOUND'));

    await expect(
      client.accessLinks.list({ surveyId: SURVEY_ID, kind: 'client' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(svc.listAccessLinks).not.toHaveBeenCalled();
  });
});

describe('accessLinks.revealPassword', () => {
  it('평문 비밀번호는 여전히 manageAccess 다', async () => {
    vi.mocked(svc.revealAccessLinkPassword).mockResolvedValue('abcd2345');

    await client.accessLinks.revealPassword({ surveyId: SURVEY_ID, linkId: LINK_ID });

    expect(assertSurveyCapabilityRpc).toHaveBeenCalledWith(
      context.user,
      SURVEY_ID,
      'survey.manageAccess',
    );
  });
});
