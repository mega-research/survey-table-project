import Link from 'next/link';

import type { SmsCampaignKind } from '@/shared/contracts/sms';
import type { SmsCampaignDetail } from '@/shared/contracts/sms-io';

/**
 * 회차 상세의 제목 — 단체는 회차 번호, 단건 · 대체는 별도 대역 번호(1000001~ · 2000001~)라 번호 대신
 * 종류를 적는다(메일 회차 목록 · 상세와 같은 처리).
 */
export function smsCampaignHeading(campaign: { kind: SmsCampaignKind; runNumber: number }): string {
  if (campaign.kind === 'fallback') return '문자 대체 발송';
  if (campaign.kind === 'single') return '단건 문자';
  return `문자 ${campaign.runNumber}회차`;
}

interface Props {
  /** 문자 회차 목록의 주소 — 회차 상세는 그 아래 `/<id>` */
  base: string;
  campaign: Pick<SmsCampaignDetail, 'kind' | 'parent' | 'fallbackCampaign'>;
}

/**
 * 다음 순위로 보내기의 사슬을 회차 상세에서 잇는다 — 위로는 원래 회차, 아래로는 이 회차의 대체 회차.
 * 대체 발송과 무관한 회차에는 아무것도 그리지 않는다.
 */
export function SmsFallbackChainNotice({ base, campaign }: Props) {
  const { parent, fallbackCampaign } = campaign;
  const isFallback = campaign.kind === 'fallback';
  if (!isFallback && !fallbackCampaign) return null;

  return (
    <div className="space-y-1 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
      {isFallback ? (
        <p>
          {parent ? `${smsCampaignHeading(parent)}에서 ` : ''}없는 번호로 확정된 사람에게 문자 발송
          순서의 다음 휴대폰 번호로 자동으로 한 통을 더 보낸 회차입니다.{' '}
          {parent ? (
            <Link href={`${base}/${parent.id}`} className="text-blue-600 hover:underline">
              원래 회차 보기
            </Link>
          ) : null}
        </p>
      ) : null}
      {fallbackCampaign ? (
        <p>
          없는 번호로 확정된 {fallbackCampaign.recipientCount.toLocaleString('ko-KR')}명에게 다음 순위
          번호로 한 통을 더 보냈습니다.{' '}
          <Link href={`${base}/${fallbackCampaign.id}`} className="text-blue-600 hover:underline">
            대체 회차 보기
          </Link>
        </p>
      ) : null}
    </div>
  );
}
