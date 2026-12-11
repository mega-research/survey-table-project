import { Card } from '@/components/ui/card';
import { formatSenderNumber } from '@/lib/sms/sender-number';

/**
 * 회차 상세 「보낸 문구」 카드 — 발송 시점에 고정된 값들(보낸 번호 · 제목 · 본문 · 버튼 이름).
 * 보낸 번호는 회차에 적힌 번호이고 팀 번호인지 대표 발신번호인지는 적지 않는다(D19). 가짜 발송 회차는
 * 번호를 적지 않아 「—」. 응답자가 「이 번호가 뭐냐」고 물을 때 담당자가 여기서 찾는다.
 */
export function SmsSentTextCard({
  senderNumber,
  title,
  body,
  buttonLabel,
}: {
  senderNumber: string;
  title: string;
  body: string;
  buttonLabel: string;
}) {
  return (
    <Card className="p-6">
      <h2 className="text-base font-semibold text-slate-900">보낸 문구</h2>
      <p className="mt-1 text-xs text-slate-500">
        발송 시점의 템플릿 글자입니다. 명단 값 치환 · 개인 링크 줄 · 수신거부 문구는 수신자마다 붙어
        나갔습니다.
      </p>
      <dl className="mt-4 space-y-3 text-sm">
        <div>
          <dt className="text-xs text-slate-500">보낸 번호</dt>
          <dd className="mt-0.5 text-slate-900 tabular-nums">
            {senderNumber ? formatSenderNumber(senderNumber) : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">제목</dt>
          <dd className="mt-0.5 text-slate-900">{title || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">본문</dt>
          <dd className="mt-0.5 break-words whitespace-pre-wrap text-slate-900">{body || '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">버튼 이름</dt>
          <dd className="mt-0.5 text-slate-900">{buttonLabel}</dd>
        </div>
      </dl>
    </Card>
  );
}
