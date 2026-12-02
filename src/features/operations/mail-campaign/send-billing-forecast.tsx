import type { BillingForecast } from '@/shared/contracts/mail-io';

const count = (n: number): string => `${n.toLocaleString('ko-KR')}통`;

/**
 * 단체 메일 발송 확인 창의 정산 예측 — 「실제 발송」 아래 회색 블록 세 줄(PRD §7).
 *
 * 숫자는 서버가 메일 비용 화면과 같은 집계·정산 규칙으로 낸 것을 그대로 그린다(화면은 계산하지 않는다).
 * 보여 주기만 하고 발송을 막지 않는다. 관리자에게만 값이 오고, 게스트·예측 실패면 이 블록을 그리지 않는다.
 */
export function SendBillingForecast({ forecast }: { forecast: BillingForecast }) {
  const { team } = forecast;
  const overShare = team !== null && team.remainingShare < 0;
  const hasOverage = forecast.projectedOverage > 0;

  return (
    <div className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
      <h3 className="sr-only">이번 주기 메일 비용 예측</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>이번 주기 남은 포함 통수</dt>
        <dd className="text-right tabular-nums text-slate-800">{count(forecast.remainingIncluded)}</dd>
        {team ? (
          <>
            <dt>{team.name} 남은 몫</dt>
            <dd className={`text-right tabular-nums ${overShare ? 'text-amber-700' : 'text-slate-800'}`}>
              {overShare ? `${count(-team.remainingShare)} 넘김` : count(team.remainingShare)}
            </dd>
          </>
        ) : null}
        <dt>이번 발송 뒤 예상 초과</dt>
        <dd className={`text-right tabular-nums ${hasOverage ? 'text-amber-700' : 'text-slate-800'}`}>
          {hasOverage
            ? `${count(forecast.projectedOverage)} · ${forecast.projectedOverageBundles.toLocaleString('ko-KR')}묶음 · ${forecast.projectedOverageCostKrw.toLocaleString('ko-KR')}원`
            : '없음'}
        </dd>
      </dl>
      {team === null ? (
        <p className="mt-1 text-slate-500">
          이 설문은 팀이 정해지지 않아 미배정으로 셉니다 — 설문의 팀은 재배치 센터에서 정합니다
        </p>
      ) : null}
      {forecast.shareStatus === 'provisional-equal' ? (
        <p className="mt-1 text-slate-500">몫 미정 — 균등으로 계산 중</p>
      ) : null}
    </div>
  );
}
