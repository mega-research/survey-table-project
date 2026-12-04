import { AlertTriangle, Download } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { cn } from '@/lib/utils';
import type { CycleSummary, TeamSettlementRow } from '@/shared/contracts/mail-io';

import { formatInt, formatKrw } from './_format';
import { SettledSurveyTable } from './settled-survey-table';
import { SettlementActions } from './settlement-actions';
import { OpenTeamSharesButton } from './team-shares-dialog';
import { internalOperationsPaths } from '@/utils/operations-paths';

interface Props {
  cycle: CycleSummary;
  /** 정산 쓰기(확정·취소·몫)를 할 수 있는가 — 슈퍼어드민. 아니면 숫자만 보인다(procedure 도 막는다) */
  canManage: boolean;
}

const STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  draft: { label: '초안', tone: 'bg-slate-100 text-slate-700' },
  queued: { label: '대기', tone: 'bg-amber-100 text-amber-700' },
  sending: { label: '발송중', tone: 'bg-blue-100 text-blue-700' },
  completed: { label: '완료', tone: 'bg-emerald-100 text-emerald-700' },
  partial: { label: '부분 완료', tone: 'bg-orange-100 text-orange-700' },
  cancelled: { label: '취소됨', tone: 'bg-rose-100 text-rose-700' },
};

const TH = 'px-3 py-2.5';
const NUM = 'px-3 py-2.5 text-right tabular-nums';

/** 주기 하나 — 팀별 정산 표(CONTEXT.md 「팀별 정산」)와 회차별 발송 표. */
export function CycleSummaryTable({ cycle, canManage }: Props) {
  // 표 이름(caption)과 스크롤 영역을 잇는 id — 주기마다 하나라 주기 키로 만든다.
  const idBase = `cycle-${cycle.cycleKey.replace(/[^0-9]/g, '')}`;
  return (
    <Card className="overflow-hidden">
      <header className="border-b border-gray-100 bg-gray-50/60 px-5 py-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="flex flex-wrap items-baseline gap-3">
            <h3 className="text-base font-semibold text-gray-900">
              {cycle.startLabel} ~ {cycle.endLabel}
            </h3>
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
              {cycle.planLabel}
            </span>
            <CycleStatusBadge cycle={cycle} />
          </div>
          <div className="text-sm text-gray-600 tabular-nums">
            누적 {formatInt(cycle.totalBillable)}통 ·{' '}
            <span className="text-gray-500">포함 {formatInt(cycle.includedEmails)}</span>
            {cycle.overageCount > 0 && (
              <span className="ml-1 font-semibold text-orange-600">
                · 초과 {formatInt(cycle.overageCount)}통({formatInt(cycle.overageBundles)}묶음)
              </span>
            )}
          </div>
        </div>
        <div data-cycle-actions className="mt-2 flex flex-wrap items-center justify-end gap-2">
          {/* 파일은 Route Handler 가 내려 준다 — 숫자는 이 화면과 같은 주기 요약(확정 주기는 굳힌 숫자). 내려받기라 링크로 둔다 */}
          <a
            href={`/api/billing/mail-cost/export?cycle=${encodeURIComponent(cycle.cycleKey)}`}
            download
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Download aria-hidden className="mr-1 h-3 w-3" />
            엑셀
          </a>
          {canManage && <SettlementActions cycle={cycle} confirmEarly={isBeforeConfirmRecommended(cycle)} />}
        </div>
      </header>

      <CycleNotices cycle={cycle} canManage={canManage} />

      <TeamSettlementTable cycle={cycle} captionId={`${idBase}-teams`} />

      {cycle.settlement ? (
        <SettledSurveyTable cycle={cycle} captionId={`${idBase}-surveys`} />
      ) : (
        <CampaignTable cycle={cycle} captionId={`${idBase}-campaigns`} />
      )}
    </Card>
  );
}

/**
 * 끝난 지 24시간이 안 됐는가 — 화면(RSC)이 요청마다 한 번 그리므로 그때의 시각으로 본다. 확정을 막지는 않는다.
 */
function isBeforeConfirmRecommended(cycle: CycleSummary): boolean {
  return Date.now() < cycle.confirmRecommendedAfter.getTime();
}

/** 주기 상태 — 진행 중 · 끝남 · 확정(확정한 사람 이메일 · 시각). */
function CycleStatusBadge({ cycle }: { cycle: CycleSummary }) {
  if (cycle.settlement) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
        확정
        {cycle.settlement.confirmedByEmail && <span className="font-normal">· {cycle.settlement.confirmedByEmail}</span>}
        <span className="font-normal tabular-nums">
          · <LocalDateTime value={cycle.settlement.confirmedAt} format="month-day-time" />
        </span>
      </span>
    );
  }
  if (cycle.isCurrent) {
    return (
      <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700">진행 중</span>
    );
  }
  return <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600">끝남</span>;
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="note"
      className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}

/** 정산 숫자를 읽기 전에 알아야 할 것 — 미배정 설문 발송 · 몫 미정 · 공통비 · 팀 없음. */
function CycleNotices({ cycle, canManage }: Props) {
  const { surveys } = cycle.unassigned;
  const notices: ReactNode[] = [];

  if (cycle.shareStatus === 'no-teams') {
    notices.push(
      <Notice key="no-teams">
        <p className="font-medium">아직 팀이 없어 모든 발송을 미배정으로 셉니다.</p>
        <p className="text-amber-800">팀 관리에서 팀을 만들고 재배치 센터에서 설문의 팀을 정하면 팀별로 나눠 보입니다.</p>
      </Notice>,
    );
  } else if (surveys.length > 0) {
    notices.push(
      <Notice key="unassigned">
        <p className="font-medium">팀이 정해지지 않은 설문 {formatInt(surveys.length)}개가 보냈습니다.</p>
        <p className="text-amber-800">
          미배정 발송은 통수에 들지만 어느 팀에도 청구되지 않습니다 —{' '}
          {surveys.map((s, i) => (
            <span key={s.surveyId}>
              {i > 0 && ', '}
              {s.title} <span className="tabular-nums">{formatInt(s.count)}통</span>
            </span>
          ))}
        </p>
        <p className="text-amber-800">설문의 팀은 재배치 센터에서 정합니다 — 정하면 확정하지 않은 주기에 바로 반영됩니다.</p>
      </Notice>,
    );
  }

  if (cycle.shareStatus === 'provisional-equal') {
    notices.push(
      <Notice key="provisional">
        <p className="font-medium">이 요금제 기간의 몫을 아직 정하지 않아 팀마다 균등으로 계산하고 있습니다.</p>
        <p className="text-amber-800">
          몫을 저장해야 이 주기를 정산 확정할 수 있습니다{canManage ? '.' : ' — 몫은 슈퍼어드민이 정합니다.'}
        </p>
        {canManage && (
          <div className="pt-1">
            <OpenTeamSharesButton label="몫 정하기" cycleStartedAt={cycle.startedAt} />
          </div>
        )}
      </Notice>,
    );
  }

  if (cycle.commonOverageCostKrw > 0) {
    notices.push(
      <Notice key="common">
        <p className="font-medium">
          몫을 넘긴 팀이 없는데 미배정 발송으로 포함 통수를 넘었습니다.
        </p>
        <p className="text-amber-800">
          초과 비용 {formatKrw(cycle.commonOverageCostKrw)}은 공통비로 남습니다.{' '}
          {cycle.settlement
            ? '확정된 주기라 설문의 팀을 바꿔도 이 숫자는 그대로입니다 — 다시 계산하려면 확정을 취소하세요.'
            : '설문의 팀을 지정하면 다시 계산됩니다.'}
        </p>
      </Notice>,
    );
  }

  if (notices.length === 0) return null;
  return <div className="space-y-2 border-b border-gray-100 px-5 py-4">{notices}</div>;
}

function shareBalance(t: TeamSettlementRow): ReactNode {
  if (t.overShare > 0) {
    return <span className="font-medium text-orange-600">{formatInt(t.overShare)}통 넘김</span>;
  }
  return <span className="text-gray-500">{formatInt(t.share - t.sent)}통 남음</span>;
}

function TeamSettlementTable({ cycle, captionId }: { cycle: CycleSummary; captionId: string }) {
  const { unassigned } = cycle;
  return (
    <section className="border-b border-gray-100">
      <div tabIndex={0} role="region" aria-labelledby={captionId} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500">
        <table className="w-full min-w-[720px] text-sm">
          <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
            팀별 정산
          </caption>
          <thead>
            <tr className="border-b border-gray-100 text-left text-xs font-medium text-gray-500">
              <th scope="col" className={cn(TH, 'pl-5')}>팀</th>
              <th scope="col" className={cn(TH, 'text-right')}>몫</th>
              <th scope="col" className={cn(TH, 'text-right')}>보낸 통수</th>
              <th scope="col" className={cn(TH, 'text-right')}>몫 대비</th>
              <th scope="col" className={cn(TH, 'pr-5 text-right')}>부담 금액</th>
            </tr>
          </thead>
          <tbody>
            {cycle.teams.map((t) => (
              <tr key={t.teamId} className="border-b border-gray-50">
                <th scope="row" className={cn(TH, 'pl-5 text-left font-medium text-gray-900')}>
                  {t.name}
                  {t.archived && <span className="ml-2 text-xs font-normal text-gray-400">해산</span>}
                </th>
                <td className={cn(NUM, 'text-gray-600')}>{formatInt(t.share)}</td>
                <td className={cn(NUM, 'text-gray-900')}>{formatInt(t.sent)}</td>
                <td className={NUM}>{shareBalance(t)}</td>
                <td className={cn(NUM, 'pr-5', t.costKrw > 0 ? 'font-semibold text-gray-900' : 'text-gray-400')}>
                  {formatKrw(t.costKrw)}
                </td>
              </tr>
            ))}
            <tr className="border-b border-gray-50 bg-gray-50/40">
              <th scope="row" className={cn(TH, 'pl-5 text-left font-medium text-gray-600')}>
                미배정
                <span className="ml-2 text-xs font-normal text-gray-400 tabular-nums">
                  받은 메일 {formatInt(unassigned.receivedCount)} · 회신 전달 {formatInt(unassigned.forwardedCount)} 포함
                </span>
              </th>
              <td className={cn(NUM, 'text-gray-400')}>—</td>
              <td className={cn(NUM, 'text-gray-700')}>{formatInt(unassigned.sent)}</td>
              <td className={cn(NUM, 'text-gray-400')}>—</td>
              <td className={cn(NUM, 'pr-5', cycle.commonOverageCostKrw > 0 ? 'font-medium text-amber-700' : 'text-gray-400')}>
                {cycle.commonOverageCostKrw > 0 ? `공통비 ${formatKrw(cycle.commonOverageCostKrw)}` : '청구 없음'}
              </td>
            </tr>
          </tbody>
          <tfoot className="text-gray-700">
            <tr className="border-t-2 border-gray-200 bg-gray-50/50">
              <th scope="row" colSpan={2} className={cn(TH, 'pl-5 text-right text-xs font-medium text-gray-500')}>
                총 통수 · 포함 {formatInt(cycle.includedEmails)}
              </th>
              <td className={cn(NUM, 'font-medium text-gray-900')}>{formatInt(cycle.totalBillable)}</td>
              <td className={NUM}>
                {cycle.overageCount > 0 ? (
                  <span className="text-orange-600">
                    초과 {formatInt(cycle.overageCount)}통({formatInt(cycle.overageBundles)}묶음)
                  </span>
                ) : (
                  <span className="text-gray-400">초과 없음</span>
                )}
              </td>
              <td className={cn(NUM, 'pr-5')}>{formatKrw(cycle.overageCostKrw)}</td>
            </tr>
            <tr className="bg-gray-50/50">
              <th scope="row" colSpan={4} className={cn(TH, 'text-right text-xs font-medium text-gray-500')}>
                기본료(공통비)
              </th>
              <td className={cn(NUM, 'pr-5')}>{formatKrw(cycle.monthlyFeeKrw)}</td>
            </tr>
            <tr className="border-t border-gray-200 bg-blue-50/40">
              <th scope="row" colSpan={4} className="px-3 py-3 text-right text-sm font-semibold text-gray-900">
                기간 합계
              </th>
              <td className="px-3 py-3 pr-5 text-right text-base font-semibold text-blue-700 tabular-nums">
                {formatKrw(cycle.totalCostKrw)}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function CampaignTable({ cycle, captionId }: { cycle: CycleSummary; captionId: string }) {
  return (
    <div tabIndex={0} role="region" aria-labelledby={captionId} className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-blue-500">
      <table className="w-full min-w-[900px] text-sm">
        <caption id={captionId} className="px-5 pt-4 pb-2 text-left text-sm font-semibold text-gray-900">
          회차별 발송
        </caption>
        <thead>
          <tr className="border-b border-gray-100 bg-white text-left text-xs font-medium text-gray-500">
            <th scope="col" className={cn(TH, 'pl-5')}>회차</th>
            <th scope="col" className={TH}>설문</th>
            <th scope="col" className={TH}>팀</th>
            <th scope="col" className={TH}>제목</th>
            <th scope="col" className={TH}>발송일시</th>
            <th scope="col" className={TH}>상태</th>
            <th scope="col" className={cn(TH, 'pr-5 text-right')}>이 주기 통수</th>
          </tr>
        </thead>
        <tbody>
          {cycle.campaigns.map((c) => {
            const status = STATUS_LABEL[c.status] ?? {
              label: c.status,
              tone: 'bg-slate-100 text-slate-600',
            };
            return (
              <tr
                key={c.campaignId}
                className="border-b border-gray-50 last:border-b-0 hover:bg-gray-50/40"
              >
                <td className={cn(TH, 'pl-5 font-medium text-gray-900 tabular-nums')}>
                  {c.kind === 'single' ? '단건' : c.kind === 'fallback' ? '대체' : c.runNumber}
                </td>
                <td className={cn(TH, 'max-w-[200px] truncate text-gray-600')}>
                  {c.archivedAt === null ? (
                    <Link
                      href={internalOperationsPaths(c.surveyId).mailCampaign(c.campaignId)}
                      className="hover:text-blue-600 hover:underline"
                    >
                      {c.surveyTitle}
                    </Link>
                  ) : (
                    <span>{c.surveyTitle}</span>
                  )}
                </td>
                <td className={cn(TH, 'whitespace-nowrap', c.teamName ? 'text-gray-700' : 'text-gray-400')}>
                  {c.teamName ?? '미배정'}
                </td>
                <td className={cn(TH, 'max-w-[260px] text-gray-700')}>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate">{c.title}</span>
                    {c.isTest && (
                      <span className="shrink-0 rounded-full bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700">
                        테스트
                      </span>
                    )}
                  </div>
                </td>
                <td className={cn(TH, 'text-gray-600')}>
                  <LocalDateTime value={c.startedAt} format="month-day-time" />
                </td>
                <td className={TH}>
                  <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', status.tone)}>
                    {status.label}
                  </span>
                </td>
                <td className={cn(NUM, 'pr-5 text-gray-900')}>{formatInt(c.billableCount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
