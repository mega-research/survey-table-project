import {
  type CreateSmsCampaignInput,
  type CreateSmsCampaignResult,
  type FetchSmsCandidateIdsInput,
  type FetchSmsCandidateIdsResult,
  type PreflightSmsCampaignInput,
  type PreflightSmsCampaignResult,
  type ResendSmsCampaignInput,
  createSmsCampaignInputSchema,
  createSmsCampaignResultSchema,
  fetchSmsCandidateIdsInputSchema,
  fetchSmsCandidateIdsResultSchema,
  preflightSmsCampaignInputSchema,
  preflightSmsCampaignResultSchema,
  resendSmsCampaignInputSchema,
} from '@/shared/contracts/sms-io';

// 입력 · 결과 모양은 계약(@/shared/contracts/sms-io) 소관 — 여기서 다시 내보낸다.
export {
  createSmsCampaignInputSchema,
  createSmsCampaignResultSchema,
  fetchSmsCandidateIdsInputSchema,
  fetchSmsCandidateIdsResultSchema,
  preflightSmsCampaignInputSchema,
  preflightSmsCampaignResultSchema,
  resendSmsCampaignInputSchema,
};
export type {
  CreateSmsCampaignInput,
  CreateSmsCampaignResult,
  FetchSmsCandidateIdsInput,
  FetchSmsCandidateIdsResult,
  PreflightSmsCampaignInput,
  PreflightSmsCampaignResult,
  ResendSmsCampaignInput,
};

/** 발송 잡이 받는 이벤트 — `sms/campaign.queued` · `sms/campaign.dispatched` 가 같은 모양이다. */
export interface SmsCampaignBatchEventData {
  campaignId: string;
  surveyId: string;
  /** 보낼 발송 묶음 — 대체 회차는 묶음이 여럿이라 회차 id 만으로는 모자라다 */
  batchId: string;
}

export const SMS_CAMPAIGN_QUEUED_EVENT = 'sms/campaign.queued';
export const SMS_CAMPAIGN_DISPATCHED_EVENT = 'sms/campaign.dispatched';
