'use client';

import { AlertTriangle } from 'lucide-react';

import { formatSenderNumber } from '@/lib/sms/sender-number';
import type { SmsSenderCheck } from '@/shared/contracts/sms-io';

/** 쓸 발신번호가 없을 때의 사유 · 힌트 — 단체 확인 창의 막힘 상자와 단건 창의 막힘 줄이 같이 쓴다. */
export const SMS_NO_SENDER_REASON = '발신번호가 정해지지 않았습니다';
export const SMS_NO_SENDER_HINT = '슈퍼어드민에게 팀 발신번호나 대표 발신번호를 등록해 달라고 하세요.';

/**
 * 이번 문자가 나가는 번호 — 단체 발송 확인 창과 단건 문자 창이 함께 쓴다(시안
 * `pencil/팀별발신번호_와이어플로우.pen` ⑤). 메일 단건 창의 「수신: …」 줄과 같은 무게의 회색 한 줄이고,
 * 팀 번호인지 대표 발신번호인지는 적지 않는다(D19). 있던 팀 번호를 솔라피에서 쓸 수 없어 대표로 넘어갈 때만
 * 노란 안내를 붙인다 — 정상 흐름(번호 증설 전에는 늘 대표)에는 경고색을 쓰지 않는다. 막힘은 부르는 쪽이
 * 그 창의 막힘 모양으로 그린다.
 */
export function SmsSenderLine({ sender }: { sender: SmsSenderCheck }) {
  if (sender.kind !== 'ok') return null;
  const unusable = sender.teamNumberUnusable;
  return (
    <div className="space-y-2">
      <p className="text-xs text-gray-500">발신: {formatSenderNumber(sender.number)}</p>
      {unusable ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            {unusable.teamName} 번호({formatSenderNumber(unusable.teamNumber)})를 솔라피에서 쓸 수 없어 대표
            발신번호로 보냅니다. 슈퍼어드민에게 알려 주세요.
          </span>
        </div>
      ) : null}
    </div>
  );
}
