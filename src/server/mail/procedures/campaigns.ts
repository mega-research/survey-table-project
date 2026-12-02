import { ORPCError } from '@orpc/server';
import * as z from 'zod';

import { isExternalActor } from '@/server/data-scope';
import { FIELDWORK_SHARE_ALL, resolveFieldworkShare } from '@/server/fieldwork-share-scope';
import { requireScopedAccount, scoped } from '@/server/orpc';
import { accountAttribution, attributionOf } from '@/server/survey-access';
import { assertScopedSurveyCapabilityRpc } from '@/server/rpc-survey-access';

import {
  CancelCampaignInput,
  CreateCampaignInput,
  CreateCampaignResult,
  FetchCandidateIdsInput,
  FetchCandidateIdsResult,
  PreviewPreflightInput,
  PreviewPreflightResult,
  ResyncCampaignInput,
  ResyncCampaignResult,
  SendSingleCampaignInput,
} from '../domain/mail-campaign';
import * as svc from '../services/campaigns';
import { sendSingleCampaign } from '../services/single-send';

/**
 * 캠페인 서비스의 0행·미존재 거부를 RPC 어휘로 옮긴다 (티켓 15).
 *
 * 두 서비스 모두 WHERE 에 surveyId 를 함께 걸어 **타 설문 캠페인을 지목하면 여기로 온다**.
 * 매핑이 없으면 500 으로 마스킹돼, 정확히 거부된 요청이 화면에는 「내부 오류」로 보인다.
 * 취소는 상태 충돌(발송 시작 후)과 미소속이 같은 0행이라 CONFLICT 로 모은다 — 갈라 말하면
 * 「그 캠페인이 이 설문 것인가」가 응답으로 드러난다.
 */
/**
 * 단건 발송의 사전 거부 — 전부 **이 설문 안에서** 대상을 찾지 못했거나 보낼 수 없는 상태다.
 * 타 설문 컨택·템플릿을 실어 보내면 첫 두 줄로 떨어진다(조회에 surveyId 가 함께 걸려 있다).
 */
const SINGLE_SEND_NOT_FOUND_MESSAGES = new Set([
  '조사 대상을 찾을 수 없습니다.',
  '선택한 메일 템플릿을 찾을 수 없습니다.',
]);

const SINGLE_SEND_CONFLICT_MESSAGES = new Set([
  '수신거부된 조사 대상에게는 메일을 보낼 수 없습니다.',
  '연락금지 결과코드가 기록된 조사 대상입니다.',
  '이메일 정보가 없는 조사 대상입니다.',
]);

const CAMPAIGN_CONFLICT_MESSAGES = new Set([
  '발송 시작 후에는 취소할 수 없습니다.',
  // 선택 컨택이 이 설문·이 파티션에서 전부 조회되지 않았다는 뜻이다 — 화면이 열린 뒤
  // 모드가 바뀐 정상 케이스와 **타 설문 컨택을 실어 보낸 경우**가 같은 0행으로 온다.
  // 갈라 말하면 「그 컨택이 어느 설문 것인가」가 응답으로 드러나므로 한 사유로 모은다.
  '운영 모드가 변경되었습니다. 화면을 새로고침한 뒤 다시 시도하세요.',
]);

function rethrowCampaignRefusal(error: unknown): never {
  if (error instanceof Error && CAMPAIGN_CONFLICT_MESSAGES.has(error.message)) {
    throw new ORPCError('CONFLICT', { message: error.message });
  }
  if (error instanceof Error && error.message === '단체 메일을 찾을 수 없습니다.') {
    throw new ORPCError('NOT_FOUND', { message: error.message });
  }
  if (error instanceof Error && SINGLE_SEND_NOT_FOUND_MESSAGES.has(error.message)) {
    throw new ORPCError('NOT_FOUND', { message: error.message });
  }
  if (error instanceof Error && SINGLE_SEND_CONFLICT_MESSAGES.has(error.message)) {
    throw new ORPCError('CONFLICT', { message: error.message });
  }
  throw error;
}

const create = scoped
  .input(CreateCampaignInput)
  .output(CreateCampaignResult)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    // 인증된 context 에서 1회 파생 — 서비스가 auth 를 재조회하지 않는다.
    // 단체 발송은 계정만 지나는 표면이다(외주 링크에는 단건 발송만 열린다) — 여기 오는 발송자는 전체를 본다.
    return svc
      .createCampaign(
        input,
        accountAttribution(requireScopedAccount(context).id),
        isExternalActor(context.actor),
        { share: FIELDWORK_SHARE_ALL },
      )
      .catch(rethrowCampaignRefusal);
  });

const cancel = scoped
  .input(CancelCampaignInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    await svc.cancelCampaign(input, isExternalActor(context.actor)).catch(rethrowCampaignRefusal);
    return { ok: true as const };
  });

const resync = scoped
  .input(ResyncCampaignInput)
  .output(ResyncCampaignResult)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    return svc.resyncCampaign(input).catch(rethrowCampaignRefusal);
  });

const fetchCandidateIds = scoped
  .input(FetchCandidateIdsInput)
  .output(FetchCandidateIdsResult)
  .handler(async ({ context, input }) => {
    // 발송 마법사 전용 조회(수신 후보 확정) — 발송 흐름의 일부라 mail.view 가 아니라 mail.send 를 따른다.
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    return svc.fetchCandidateIds(input, isExternalActor(context.actor));
  });

const previewPreflight = scoped
  .input(PreviewPreflightInput)
  .output(PreviewPreflightResult)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.send');
    // 정산 예측은 내부 계정만 본다(PRD 결정 10 — 메일 비용 화면과 같은 축). 이 procedure 는 외부 주체도 부른다.
    return svc.previewPreflight(input, { billingForecast: !isExternalActor(context.actor) });
  });

/**
 * 조사 대상 한 명에게 단건 발송 — 메일 탭(`mail.send`)과 **다른 칸**을 요구한다(ADR-0027).
 *
 * 외주 실사 링크는 이 칸(`mail.sendSingle`)만 갖는다. 연구원이 만든 템플릿을 골라 한 사람에게
 * 보내는 것까지이고, 단체 메일·템플릿 작성은 `mail.send` 라 닫혀 있다. 귀속은 주체에서
 * 파생한다 — 링크면 created_by 가 아니라 fieldwork_link_id 에 남는다(0133).
 */
const sendSingle = scoped
  .input(SendSingleCampaignInput)
  .output(CreateCampaignResult)
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'mail.sendSingle');
    return sendSingleCampaign(
      input,
      attributionOf(context.actor),
      isExternalActor(context.actor),
      // 범위 밖 대상은 「조사 대상을 찾을 수 없습니다.」 — 없는 대상과 같은 NOT_FOUND(티켓 05).
      resolveFieldworkShare(context.actor, input.surveyId),
    ).catch(rethrowCampaignRefusal);
  });

export const campaigns = {
  create,
  cancel,
  resync,
  fetchCandidateIds,
  previewPreflight,
  sendSingle,
};
