import { SMS_LATEST_STATUS_LABEL } from '@/lib/operations/filter-shared';
import { SMS_FAILURE_CATEGORY_LABEL } from '@/lib/sms/result-classification';
import type {
  SmsCampaignStatus,
  SmsDeliveryChannel,
  SmsFailureCategory,
  SmsLatestStatus,
  SmsRecipientStatus,
} from '@/shared/contracts/sms';

/** 화면 글자와 배지 색 — 문자 회차 목록 · 상세가 같이 쓴다. 색만으로 뜻을 가르지 않는다(글자가 늘 있다). */
export interface StatusMeta {
  label: string;
  tone: string;
}

export const SMS_CAMPAIGN_STATUS_META: Record<SmsCampaignStatus, StatusMeta> = {
  queued: { label: '대기', tone: 'bg-amber-100 text-amber-700' },
  sending: { label: '발송 중', tone: 'bg-blue-100 text-blue-700' },
  completed: { label: '완료', tone: 'bg-emerald-100 text-emerald-700' },
  rejected: { label: '접수 실패', tone: 'bg-rose-100 text-rose-700' },
  cancelled: { label: '취소됨', tone: 'bg-slate-100 text-slate-700' },
};

const RECIPIENT_STATUS_META: Record<SmsRecipientStatus, StatusMeta> = {
  queued: { label: '대기', tone: 'bg-amber-100 text-amber-700' },
  sending: { label: '발송 중', tone: 'bg-blue-100 text-blue-700' },
  // 접수됐으나 결과가 아직 없다 — 담당자에게는 여전히 「발송 중」이다(최대 사흘).
  sent: { label: '발송 중', tone: 'bg-blue-100 text-blue-700' },
  delivered: { label: '받음', tone: 'bg-emerald-100 text-emerald-700' },
  failed: { label: '실패', tone: 'bg-rose-100 text-rose-700' },
  skipped_unsubscribed: { label: '건너뜀', tone: 'bg-slate-100 text-slate-600' },
};

export function smsRecipientStatusMeta(status: SmsRecipientStatus): StatusMeta {
  return RECIPIENT_STATUS_META[status];
}

/**
 * 최근 문자 상태의 글자와 배지 색(CONTEXT.md 「최근 문자 상태」) — 문자 위저드의 「최근 문자」 칸과 조사 대상 목록의
 * 「문자」 칸이 이 표 하나를 쓴다. 글자의 정본은 lib 의 `SMS_LATEST_STATUS_LABEL`(엑셀 · 선택지도 그것을 쓴다)이고,
 * 수신자 상태에서 오는 넷의 색은 위 수신자 표의 색 그대로다 — 글자도 수신자 표와 같다(같은 결과를 두 화면이
 * 다르게 부르지 않게, `sms-status.test`). 거르기 선택지는 lib 의 `SMS_STATUS_FILTER_OPTIONS`.
 */
export const SMS_LATEST_STATUS_META: Record<SmsLatestStatus, StatusMeta> = {
  none: { label: SMS_LATEST_STATUS_LABEL.none, tone: 'bg-slate-100 text-slate-600' },
  pending: { label: SMS_LATEST_STATUS_LABEL.pending, tone: RECIPIENT_STATUS_META.sending.tone },
  delivered: { label: SMS_LATEST_STATUS_LABEL.delivered, tone: RECIPIENT_STATUS_META.delivered.tone },
  failed: { label: SMS_LATEST_STATUS_LABEL.failed, tone: RECIPIENT_STATUS_META.failed.tone },
  skipped: {
    label: SMS_LATEST_STATUS_LABEL.skipped,
    tone: RECIPIENT_STATUS_META.skipped_unsubscribed.tone,
  },
  optout: { label: SMS_LATEST_STATUS_LABEL.optout, tone: 'bg-slate-200 text-slate-700' },
};

const DELIVERY_CHANNEL_SHORT: Record<SmsDeliveryChannel, string> = { rcs: 'RCS', lms: 'LMS' };

/** 받은 방식 짧은 글자 — 「최근 문자」 칸의 배지 옆(받음일 때만). */
export function smsDeliveryChannelShort(channel: SmsDeliveryChannel): string {
  return DELIVERY_CHANNEL_SHORT[channel];
}

const DELIVERY_CHANNEL_LABEL: Record<SmsDeliveryChannel, string> = {
  rcs: 'RCS 로 받음',
  lms: 'LMS 로 받음',
};

/**
 * 수신자 한 줄의 「자세히」 칸 — 받음이면 받은 방식, 실패면 이유, 건너뜀이면 건너뛴 이유.
 * 글자가 없으면 빈 글자(표가 대시로 그린다).
 */
export function smsRecipientDetailText(recipient: {
  status: SmsRecipientStatus;
  failureCategory: SmsFailureCategory | null;
  deliveryChannel: SmsDeliveryChannel | null;
  errorReason: string | null;
  /** 솔라피 상태코드 원본 — 「우리 쪽 문제」일 때만 덧붙인다 */
  statusCode?: string | null;
}): string {
  if (recipient.status === 'delivered') {
    return recipient.deliveryChannel ? DELIVERY_CHANNEL_LABEL[recipient.deliveryChannel] : '';
  }
  if (recipient.status === 'failed') {
    const category = recipient.failureCategory
      ? SMS_FAILURE_CATEGORY_LABEL[recipient.failureCategory]
      : '';
    // 「우리 쪽 문제」는 발신번호 · 잔액 · 형식 등 원인이 여럿이라, 무엇을 고칠지 찾을 수 있게 코드를 보인다.
    // 다른 이유(없는 번호 · 시간초과 · 수신거부 · 결과 미확인)는 글자만으로 뜻이 닫힌다.
    const code =
      recipient.failureCategory === 'platform' && recipient.statusCode
        ? `코드 ${recipient.statusCode}`
        : '';
    return [category, recipient.errorReason, code].filter(Boolean).join(' — ');
  }
  if (recipient.status === 'skipped_unsubscribed') return recipient.errorReason ?? '';
  return '';
}

/**
 * 회차의 비용 글자 — 목록 · 상세가 같이 쓴다.
 *  - 가짜 회차 · 접수 실패한 회차는 비용이 없다(대시).
 *  - 확정됐으면 서비스가 과금한 금액.
 *  - 확정 전이면 예상 비용(발송 직전 인원 × 단가)에 「잠정」을 붙인다 — 색이 아니라 글자로.
 */
export function smsCampaignCostText(campaign: {
  status: SmsCampaignStatus;
  simulated: boolean;
  estimatedCost: number | null;
  actualCost: number | null;
  costConfirmedAt: Date | null;
}): { text: string; provisional: boolean } {
  const won = (n: number) => `${n.toLocaleString('ko-KR')}원`;
  if (campaign.simulated || campaign.status === 'rejected')
    return { text: '—', provisional: false };
  if (campaign.costConfirmedAt && campaign.actualCost !== null) {
    return { text: won(campaign.actualCost), provisional: false };
  }
  if (campaign.estimatedCost !== null)
    return { text: won(campaign.estimatedCost), provisional: true };
  return { text: '—', provisional: false };
}

/** 아직 결과를 기다리는 회차인가 — 화면이 「새로 고침」을 보인다. */
export function isSmsCampaignInFlight(status: SmsCampaignStatus): boolean {
  return status === 'queued' || status === 'sending';
}
