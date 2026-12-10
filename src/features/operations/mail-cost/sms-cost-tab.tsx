import { Download, Info } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { SMS_CAMPAIGN_STATUS_META } from '@/features/operations/sms-campaign/sms-status';
import { cn } from '@/lib/utils';
import type {
  SmsMonthCampaignRow,
  SmsMonthOverview,
  SmsMonthSummary,
  SmsUnitPriceLine,
  SmsUsageCounts,
} from '@/shared/contracts/sms-io';
import { internalOperationsPaths } from '@/utils/operations-paths';

import { formatInt, formatKrw } from './_format';
import { BillingNotice } from './billing-notice';
import { CycleSelector } from './cycle-selector';
import { SmsSettlementActions } from './sms-settlement-actions';

interface Props {
  overview: SmsMonthOverview;
  unitPrice: SmsUnitPriceLine;
  /** 정산 확정 · 취소를 할 수 있는가 — 슈퍼어드민. 아니면 숫자만 보인다 */
  canManage: boolean;
}

const TH = 'px-3 py-2.5';
const NUM = 'px-3 py-2.5 text-right tabular-nums';

/**
 * 발송 비용 정산의 「문자」 탭 — 한국 시간 달력 월 하나의 팀별 사용량(ADR-0048, 시안 장면 ⑤ · ⑥ · ⑦).
 *
 * 금액은 솔라피가 묶음마다 차감한 금액의 합이고, 과금이 아직 정해지지 않은 묶음은 「잠정」으로 표시한다.
 * 숫자 · 가능 여부는 서버(`computeSmsMonthSummary`)가 정하고 여기서는 그리기만 한다. 확정할 수 없는 달은 꺼진 버튼 옆에
 * 이유 글자를, 확정한 달(`summary.settlement`)은 확정 배지와 「확정 때 고정된 숫자」 설문별 통수 표를 보인다.
 * 확정 · 취소는 슈퍼어드민만(`SmsSettlementActions`). 머리의 「엑셀」은 보기 권한과 같아 내부 직원 누구나 —
 * `/api/billing/sms-cost/export?month=`(같은 달 요약을 옮긴 xlsx).
 */
export function SmsCostTab({ overview, unitPrice, canManage }: Props) {
  const { months, summary, hasAnySms } = overview;
  return (
    <div className="space-y-6">
      <UnitPriceNotice line={unitPrice} />

      {!hasAnySms ? (
        <Card className="border-dashed">
          <div className="px-6 py-16 text-center">
            <p className="text-sm text-gray-500">
              아직 보낸 문자가 없습니다. 첫 문자를 보내면 이 페이지에 달별 사용량이 표시됩니다.
            </p>
          </div>
        </Card>
      ) : (
        <>
          <CycleSelector
            param="month"
            value={summary.monthKey}
            options={months.map((m) => ({
              cycleKey: m.monthKey,
              startLabel: m.startLabel,
              endLabel: m.endLabel,
              isCurrent: m.isCurrent,
              totalCostKrw: m.totalCostKrw,
            }))}
          />
          <SmsMonthCard summary={summary} canManage={canManage} />
        </>
      )}
    </div>
  );
}

/** 지금 솔라피 단가 한 줄 — 보여 주기만 한다. 조회하지 못해도 나머지는 그린다. */
function UnitPriceNotice({ line }: { line: SmsUnitPriceLine }) {
  let head: ReactNode;
  if (line.kind === 'ok') {
    head = (
      <>
        지금 솔라피 단가 <span className="font-medium">LMS {formatKrw(line.lms)}</span>
        {line.rcsLms !== null && (
          <>
            {' '}
            · <span className="font-medium">RCS LMS {formatKrw(line.rcsLms)}</span>
          </>
        )}{' '}
        — 솔라피가 최근 3개월 평균 발송량으로 정합니다(1만 건 미만 45원, 1만 건 이상 40원).
      </>
    );
  } else if (line.kind === 'not_connected') {
    head = '솔라피 연결 전이라 지금 단가를 불러오지 않았습니다.';
  } else {
    head = '지금 단가를 불러오지 못했습니다.';
  }
  return (
    <aside className="flex gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-4 py-3 text-sm text-blue-900">
      <Info aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-blue-500" />
      <p className="leading-relaxed">
        {head} 아래 금액은 단가로 계산하지 않고 솔라피가 실제로 차감한 금액의 합입니다.
      </p>
    </aside>
  );
}

function monthTitle(monthKey: string): string {
  const [year, month] = monthKey.split('-');
  return `${year}년 ${Number(month)}월`;
}

/** 달 상태 — 진행 중 · 끝남 · 확정(확정한 사람 이메일 · 시각). 메일 주기 배지와 같은 모양. */
function MonthStatusBadge({ summary }: { summary: SmsMonthSummary }) {
  if (summary.settlement) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
        확정
        {summary.settlement.confirmedByEmail && (
          <span className="font-normal">· {summary.settlement.confirmedByEmail}</span>
        )}
        <span className="font-normal tabular-nums">
          · <LocalDateTime value={summary.settlement.confirmedAt} format="month-day-time" />
        </span>
      </span>
    );
  }
  if (summary.isCurrent) {
    return <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">진행 중</span>;
  }
  return <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">끝남</span>;
}

/** 확정 버튼이 꺼진 이유 — 툴팁이 아니라 보이는 글자로 둔다. */
function confirmBlockText(summary: SmsMonthSummary): string {
  if (summary.confirmBlock === 'month_not_ended') return '진행 중인 달은 확정할 수 없습니다 — 달이 끝난 뒤 확정합니다';
  if (summary.confirmBlock === 'pending_batches') {
    return `과금이 정해지지 않은 묶음 ${formatInt(summary.pendingBatches)}건이 남아 확정할 수 없습니다`;
  }
  return '이미 확정한 달입니다';
}

/**
 * 머리 오른쪽 — 슈퍼어드민에게만. 확정할 수 있거나 확정한 달은 확정 · 취소 단추(`SmsSettlementActions`), 확정할 수 없는
 * 달은 꺼진 단추와 이유 글자(툴팁이 아니라 보이는 글자).
 */
function MonthActions({ summary, reasonId }: { summary: SmsMonthSummary; reasonId: string }) {
  if (summary.canConfirm || summary.settlement) {
    return <SmsSettlementActions summary={summary} monthTitle={monthTitle(summary.monthKey)} />;
  }
  return (
    <>
      <span id={reasonId} className="text-xs text-gray-500">
        {confirmBlockText(summary)}
      </span>
      <Button size="sm" disabled aria-describedby={reasonId}>
        정산 확정
      </Button>
    </>
  );
}

function SmsMonthCard({ summary, canManage }: { summary: SmsMonthSummary; canManage: boolean }) {
  const idBase = `sms-month-${summary.monthKey.replace(/[^0-9]/g, '')}`;
  const reasonId = `${idBase}-confirm-reason`;
  return (
    <Card className="overflow-hidden">
      <header className="border-b border-gray-100 bg-gray-50/60 px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h3 className="text-base font-semibold text-gray-900">{monthTitle(summary.monthKey)}</h3>
            <MonthStatusBadge summary={summary} />
            <span className="text-sm text-gray-500 tabular-nums">
              {summary.startLabel} ~ {summary.endLabel}
            </span>
          </div>
          <div data-month-actions className="flex flex-wrap items-center justify-end gap-2">
            {/* 파일은 Route Handler 가 내려 준다 — 숫자는 이 화면과 같은 달 요약(확정 달은 고정 숫자). 내려받기라 링크로 둔다.
                보기 권한과 같아 슈퍼어드민이 아니어도 보인다 */}
            <a
              href={`/api/billing/sms-cost/export?month=${encodeURIComponent(summary.monthKey)}`}
              download
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <Download aria-hidden className="mr-1 h-3 w-3" />
              엑셀
            </a>
            {canManage && <MonthActions summary={summary} reasonId={reasonId} />}
          </div>
        </div>
      </header>

      <MonthNotices summary={summary} />

      <TeamUsageTable summary={summary} captionId={`${idBase}-teams`} />

      {summary.settlement ? (
        <SettledSurveyTable summary={summary} captionId={`${idBase}-surveys`} />
      ) : (
        <CampaignTable summary={summary} captionId={`${idBase}-campaigns`} />
      )}
    </Card>
  );
}

function campaignLabel(c: Pick<SmsMonthCampaignRow, 'kind' | 'runNumber'>): string {
  if (c.kind === 'single') return '단건';
  if (c.kind === 'fallback') return '대체 회차';
  return `${c.runNumber}회차`;
}

/** 확정을 막는 것 · 숫자를 읽기 전에 알아야 할 것 — 잠정(끝난 달) · 과금 미정 · 미배정 설문 발송. */
function MonthNotices({ summary }: { summary: SmsMonthSummary }) {
  const notices: ReactNode[] = [];
  const pendingCampaigns = summary.campaigns.filter((c) => c.provisionalBatches > 0);

  // 진행 중인 달의 잠정은 정상이다(보통 발송 뒤 3일 안에 정해진다) — 「잠정 포함」 표시만 두고 알림은 끝난 달에만.
  if (!summary.isCurrent && summary.pendingBatches > 0) {
    notices.push(
      <BillingNotice key="pending">
        <p className="font-medium">
          솔라피 과금이 아직 정해지지 않은 발송 묶음 {formatInt(summary.pendingBatches)}건이 있어 정산을 확정할 수
          없습니다.
        </p>
        <p className="text-amber-800">
          보통 발송 뒤 3일 안에 정해집니다 —{' '}
          {pendingCampaigns.map((c, i) => (
            <span key={c.campaignId}>
              {i > 0 && ', '}
              {c.surveyTitle} {campaignLabel(c)}
              {c.teamName ? `(${c.teamName})` : ''}{' '}
              <span className="tabular-nums">{formatInt(c.provisionalBatches)}건</span>
            </span>
          ))}
          . 정해지면 이 알림이 사라지고 확정할 수 있습니다.
        </p>
      </BillingNotice>,
    );
  }

  if (summary.overdueBatches > 0) {
    notices.push(
      <BillingNotice key="overdue">
        <p className="font-medium">
          과금 미정 {formatInt(summary.overdueBatches)}건 — 발송 뒤 14일이 지나도 솔라피가 과금을 주지 않았습니다.
        </p>
        <p className="text-amber-800">
          화면에서 고칠 수 없습니다. 개발 담당자에게 알려 주세요(원인을 보고 채운 뒤 확정할 수 있게 됩니다).
        </p>
      </BillingNotice>,
    );
  }

  const { surveys } = summary.unassigned;
  if (surveys.length > 0) {
    notices.push(
      <BillingNotice key="unassigned">
        <p className="font-medium">팀이 정해지지 않은 설문 {formatInt(surveys.length)}개가 보냈습니다.</p>
        <p className="text-amber-800">
          미배정 발송은 합계에 들지만 어느 팀 줄에도 들지 않습니다 —{' '}
          {surveys.map((s, i) => (
            <span key={s.surveyId}>
              {i > 0 && ', '}
              {s.title} <span className="tabular-nums">{formatInt(s.sent)}통</span>
            </span>
          ))}
          .{' '}
          {summary.settlement
            ? '확정한 달이라 설문의 팀을 바꿔도 이 숫자는 그대로입니다 — 다시 계산하려면 확정을 취소하세요.'
            : '설문의 팀은 재배치 센터에서 정합니다.'}
        </p>
      </BillingNotice>,
    );
  }

  if (notices.length === 0) return null;
  return <div className="space-y-2 border-b border-gray-100 px-5 py-4">{notices}</div>;
}

function ProvisionalMark({ children = '잠정 포함' }: { children?: ReactNode }) {
  return <span className="ml-1.5 text-xs font-medium text-amber-700">{children}</span>;
}

function averageText(n: number | null): string {
  return n === null ? '—' : `${n.toFixed(1)}원`;
}

/** 팀별 · 미배정 줄의 숫자 칸 — 같은 순서로 그린다. */
function UsageCells({ row, strong = false }: { row: SmsUsageCounts; strong?: boolean }) {
  const empty = row.sent === 0;
  return (
    <>
      <td className={cn(NUM, strong ? 'font-medium text-gray-900' : 'text-gray-900')}>{formatInt(row.sent)}</td>
      <td className={cn(NUM, 'text-gray-700')}>{formatInt(row.deliveredRcs)}</td>
      <td className={cn(NUM, 'text-gray-700')}>{formatInt(row.deliveredLms)}</td>
      <td className={cn(NUM, 'text-gray-700')}>{formatInt(row.failed)}</td>
      <td className={cn(NUM, 'text-gray-700')}>{formatInt(row.testSent)}</td>
      <td className={cn(NUM, empty ? 'text-gray-400' : 'text-gray-900', strong && 'font-semibold')}>
        {formatKrw(row.costKrw)}
        {row.provisionalBatches > 0 && <ProvisionalMark />}
      </td>
      <td className={cn(NUM, 'pr-5', row.averageUnitPriceKrw === null ? 'text-gray-400' : 'text-gray-700')}>
        {averageText(row.averageUnitPriceKrw)}
      </td>
    </>
  );
}

function TeamUsageTable({ summary, captionId }: { summary: SmsMonthSummary; captionId: string }) {
  const { unassigned, total } = summary;
  return (
    <section className="border-b border-gray-100">
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500"
      >
        <table className="w-full min-w-[860px] text-sm">
          <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
            팀별 사용량
            <span className="ml-2 text-xs font-normal text-gray-500">
              {summary.settlement
                ? '확정 때 고정된 숫자'
                : '잠정 = 솔라피 과금이 아직 정해지지 않은 발송이 들어 있다 · 평균 단가는 과금이 정해진 발송만'}
            </span>
          </caption>
          <thead>
            <tr className="border-b border-gray-100 text-left text-xs font-medium text-gray-500">
              <th scope="col" className={cn(TH, 'pl-5')}>팀</th>
              <th scope="col" className={cn(TH, 'text-right')}>보낸 통수</th>
              <th scope="col" className={cn(TH, 'text-right')}>받음 RCS</th>
              <th scope="col" className={cn(TH, 'text-right')}>받음 LMS</th>
              <th scope="col" className={cn(TH, 'text-right')}>실패</th>
              <th scope="col" className={cn(TH, 'text-right')}>그중 테스트</th>
              <th scope="col" className={cn(TH, 'text-right')}>실제 비용</th>
              <th scope="col" className={cn(TH, 'pr-5 text-right')}>평균 단가</th>
            </tr>
          </thead>
          <tbody>
            {summary.teams.map((t) => (
              <tr key={t.teamId} className="border-b border-gray-50">
                <th scope="row" className={cn(TH, 'pl-5 text-left font-medium text-gray-900')}>
                  {t.name}
                  {t.archived && <span className="ml-2 text-xs font-normal text-gray-400">해산</span>}
                </th>
                <UsageCells row={t} />
              </tr>
            ))}
            {/* 확정한 달은 쓴 것이 있는 줄만 고정했다 — 미배정도 보낸 것이 없으면 줄을 세우지 않는다(시안 ⑦) */}
            {(!summary.settlement || unassigned.sent > 0) && (
              <tr className="border-b border-gray-50 bg-gray-50/40">
                <th scope="row" className={cn(TH, 'pl-5 text-left font-medium text-gray-600')}>
                  미배정
                  <span className="ml-2 text-xs font-normal text-gray-400">팀 없는 설문</span>
                </th>
                <UsageCells row={unassigned} />
              </tr>
            )}
          </tbody>
          <tfoot className="text-gray-700">
            <tr className="border-t-2 border-gray-200 bg-blue-50/40">
              <th scope="row" className="px-3 py-3 pl-5 text-left text-sm font-semibold text-gray-900">
                합계
              </th>
              <td className="px-3 py-3 text-right font-semibold text-gray-900 tabular-nums">{formatInt(total.sent)}</td>
              <td className={cn(NUM, 'py-3')}>{formatInt(total.deliveredRcs)}</td>
              <td className={cn(NUM, 'py-3')}>{formatInt(total.deliveredLms)}</td>
              <td className={cn(NUM, 'py-3')}>{formatInt(total.failed)}</td>
              <td className={cn(NUM, 'py-3')}>{formatInt(total.testSent)}</td>
              <td className="px-3 py-3 text-right text-base font-semibold whitespace-nowrap text-blue-700 tabular-nums">
                {formatKrw(total.costKrw)}
                {summary.pendingBatches > 0 && (
                  <ProvisionalMark>
                    잠정 {formatInt(summary.pendingBatches)}묶음
                    {summary.overdueBatches > 0 && ` · 미정 ${formatInt(summary.overdueBatches)}`}
                  </ProvisionalMark>
                )}
              </td>
              <td className={cn(NUM, 'py-3 pr-5')}>{averageText(total.averageUnitPriceKrw)}</td>
            </tr>
            {total.resultPending > 0 && (
              <tr className="bg-gray-50/50">
                <th scope="row" colSpan={8} className="px-5 py-2 text-left text-xs font-normal text-gray-500">
                  결과 대기 <span className="tabular-nums">{formatInt(total.resultPending)}</span>통 — 보낸 통수 중 받음 ·
                  실패가 아직 정해지지 않은 문자입니다.
                </th>
              </tr>
            )}
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function CampaignTable({ summary, captionId }: { summary: SmsMonthSummary; captionId: string }) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500"
    >
      <table className="w-full min-w-[860px] text-sm">
        <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
          회차별 발송
          <span className="ml-2 text-xs font-normal text-gray-500">이 달에 문자가 나간 회차</span>
        </caption>
        <thead>
          <tr className="border-b border-gray-100 bg-white text-left text-xs font-medium text-gray-500">
            <th scope="col" className={cn(TH, 'pl-5')}>회차</th>
            <th scope="col" className={TH}>설문</th>
            <th scope="col" className={TH}>팀</th>
            <th scope="col" className={TH}>발송일시</th>
            <th scope="col" className={TH}>상태</th>
            <th scope="col" className={cn(TH, 'text-right')}>이 달 통수</th>
            <th scope="col" className={cn(TH, 'pr-5 text-right')}>비용</th>
          </tr>
        </thead>
        <tbody>
          {summary.campaigns.length === 0 && (
            <tr>
              <td colSpan={7} className="px-5 py-8 text-center text-sm text-gray-500">
                이 달에는 나간 문자가 없습니다.
              </td>
            </tr>
          )}
          {summary.campaigns.map((c) => {
            const status = SMS_CAMPAIGN_STATUS_META[c.status];
            return (
              <tr key={c.campaignId} className="border-b border-gray-50 last:border-b-0 hover:bg-gray-50/40">
                <td className={cn(TH, 'pl-5 font-medium whitespace-nowrap text-gray-900 tabular-nums')}>
                  <span className="inline-flex items-center gap-2">
                    {campaignLabel(c)}
                    {c.isTest && (
                      <span className="rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700">
                        테스트
                      </span>
                    )}
                  </span>
                </td>
                <td className={cn(TH, 'max-w-[260px] truncate text-gray-600')}>
                  {c.surveyDeleted ? (
                    <span>
                      {c.surveyTitle}
                      <span className="ml-1.5 text-xs text-gray-400">지운 설문</span>
                    </span>
                  ) : (
                    <Link
                      href={internalOperationsPaths(c.surveyId).smsCampaign(c.campaignId)}
                      className="hover:text-blue-600 hover:underline"
                    >
                      {c.surveyTitle}
                    </Link>
                  )}
                </td>
                <td className={cn(TH, 'whitespace-nowrap', c.teamName ? 'text-gray-700' : 'text-gray-400')}>
                  {c.teamName ?? '미배정'}
                </td>
                <td className={cn(TH, 'whitespace-nowrap text-gray-600')}>
                  <LocalDateTime value={c.firstSentAt} format="month-day-time" />
                </td>
                <td className={TH}>
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', status.tone)}>
                    {status.label}
                  </span>
                </td>
                <td className={cn(NUM, 'text-gray-900')}>{formatInt(c.sent)}</td>
                <td className={cn(NUM, 'pr-5 whitespace-nowrap text-gray-900')}>
                  {formatKrw(c.costKrw)}
                  {c.provisional && <ProvisionalMark>잠정</ProvisionalMark>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 확정한 달의 설문별 통수 — 회차 표 대신 그린다(시안 ⑦). 확정 때 굳힌 설문 단위 숫자라 회차 · 발송 시각은 없고,
 * 확정 뒤 지운 설문도 그때 제목으로 남는다. 「그중 과금 실패」는 엑셀에만 둔다(Q16).
 */
function SettledSurveyTable({ summary, captionId }: { summary: SmsMonthSummary; captionId: string }) {
  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500"
    >
      <table className="w-full min-w-[760px] text-sm">
        <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
          설문별 통수
          <span className="ml-2 text-xs font-normal text-gray-500">확정 때 고정된 숫자</span>
        </caption>
        <thead>
          <tr className="border-b border-gray-100 bg-white text-left text-xs font-medium text-gray-500">
            <th scope="col" className={cn(TH, 'pl-5')}>설문</th>
            <th scope="col" className={TH}>팀</th>
            <th scope="col" className={cn(TH, 'text-right')}>단체</th>
            <th scope="col" className={cn(TH, 'text-right')}>단건</th>
            <th scope="col" className={cn(TH, 'text-right')}>대체</th>
            <th scope="col" className={cn(TH, 'text-right')}>합</th>
            <th scope="col" className={cn(TH, 'pr-5 text-right')}>실제 비용</th>
          </tr>
        </thead>
        <tbody>
          {summary.surveys.length === 0 && (
            <tr>
              <td colSpan={7} className="px-5 py-6 text-center text-sm text-gray-500">
                이 달에 센 발송이 없습니다.
              </td>
            </tr>
          )}
          {summary.surveys.map((s, i) => (
            <tr key={s.surveyId ?? `deleted-${i}`} className="border-b border-gray-50 last:border-b-0 hover:bg-gray-50/40">
              <th scope="row" className={cn(TH, 'max-w-[280px] truncate pl-5 text-left font-normal text-gray-700')}>
                {s.surveyId ? (
                  <Link
                    href={internalOperationsPaths(s.surveyId).smsCampaigns}
                    className="hover:text-blue-600 hover:underline"
                  >
                    {s.surveyTitle}
                  </Link>
                ) : (
                  <>
                    {s.surveyTitle}
                    <span className="ml-1.5 text-xs text-gray-400">지운 설문</span>
                  </>
                )}
              </th>
              <td className={cn(TH, 'whitespace-nowrap', s.teamName ? 'text-gray-700' : 'text-gray-400')}>
                {s.teamName ?? '미배정'}
              </td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.bulkSent)}</td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.singleSent)}</td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(s.fallbackSent)}</td>
              <td className={cn(NUM, 'font-medium text-gray-900')}>{formatInt(s.sent)}</td>
              <td className={cn(NUM, 'pr-5 whitespace-nowrap text-gray-900')}>{formatKrw(s.costKrw)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
