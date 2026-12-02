'use client';

import { useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { Search } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { LocalDateTime } from '@/components/ui/local-date-time';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAutoFadeMessage } from '@/features/operations/hooks/use-auto-fade-message';
import { getErrorMessage } from '@/lib/get-error-message';
import { cn } from '@/lib/utils';
import type { BillingTeamRow, TeamManageSurveyRow } from '@/shared/contracts/mail-io';
import { client } from '@/shared/lib/rpc';

import { formatInt } from './_format';

interface Props {
  teams: BillingTeamRow[];
  /** 삭제되지 않은 설문 — 서버가 최근 발송 순으로 준다 */
  surveys: TeamManageSurveyRow[];
  /** 처음부터 「미배정만」을 켠 채로 연다(미배정 경고 띠에서 열 때) */
  defaultUnassignedOnly?: boolean;
}

/** 「미배정으로 되돌리기」 — Select 값은 빈 문자열을 쓸 수 없어 표식을 둔다. */
const UNASSIGN = '__unassign__';

/**
 * 「팀 관리」 창의 설문 탭 — 검색 · 「미배정만」 · 여러 개 골라 팀 지정 또는 미배정으로 되돌리기.
 *
 * 고를 수 있는 팀은 활성 팀뿐이다(보관 팀에는 새로 붙일 수 없다 — 서버도 거부한다). 고른 설문은 검색·거르기를
 * 바꿔도 남는다(검색해 가며 여러 설문을 모을 수 있게) — 그래서 화면 밖에 남은 선택 수를 함께 보인다.
 * 지정에 실패하면 고른 설문과 팀을 그대로 둔다. 정렬은 서버가 준 최근 발송 순이다.
 */
export function TeamManageSurveysTab({ teams, surveys, defaultUnassignedOnly = false }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useAutoFadeMessage(2500);
  const [query, setQuery] = useState('');
  const [unassignedOnly, setUnassignedOnly] = useState(defaultUnassignedOnly);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [target, setTarget] = useState<string>('');

  const activeTeams = teams.filter((t) => t.archivedAt === null);
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const liveIds = new Set(surveys.map((s) => s.surveyId));
  // 새로고침으로 목록에서 사라진(지워진) 설문은 선택에서도 뺀다.
  const selectedIds = [...selected].filter((id) => liveIds.has(id));

  const needle = query.trim().toLowerCase();
  const visible = surveys.filter(
    (s) => (!unassignedOnly || s.teamId === null) && (needle === '' || s.title.toLowerCase().includes(needle)),
  );
  const visibleSelected = visible.filter((s) => selected.has(s.surveyId)).length;
  const hiddenSelected = selectedIds.length - visibleSelected;
  const allVisibleSelected = visible.length > 0 && visibleSelected === visible.length;
  const unassignedCount = surveys.filter((s) => s.teamId === null).length;

  const toggle = (surveyId: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(surveyId);
      else next.delete(surveyId);
      return next;
    });
  };

  const toggleAllVisible = (on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const s of visible) {
        if (on) next.add(s.surveyId);
        else next.delete(s.surveyId);
      }
      return next;
    });
  };

  // 보관된 팀을 골라 둔 채(다른 탭에서 보관) 돌아와도 지정하지 못하게 활성 팀만 받는다.
  const targetValid = target === UNASSIGN || activeTeams.some((t) => t.id === target);

  const handleAssign = () => {
    if (selectedIds.length === 0 || !targetValid) return;
    const teamId = target === UNASSIGN ? null : target;
    const ids = selectedIds;
    const label = teamId === null ? '미배정으로 되돌렸습니다' : `「${teamById.get(teamId)?.name ?? ''}」에 지정했습니다`;
    setError(null);
    startTransition(async () => {
      try {
        await client.mail.billing.teams.assignSurveys({ surveyIds: ids, teamId });
      } catch (e) {
        // 고른 설문과 팀은 그대로 둔다 — 고친 뒤 다시 누르면 된다.
        setError(getErrorMessage(e, '팀을 지정하지 못했습니다.'));
        return;
      }
      setSelected(new Set());
      setMessage(`설문 ${formatInt(ids.length)}개를 ${label}.`);
      router.refresh();
    });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-56 flex-1">
          <span className="sr-only">설문 제목 검색</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="설문 제목 검색"
            className="h-9 pl-8"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <Checkbox checked={unassignedOnly} onCheckedChange={(v) => setUnassignedOnly(v === true)} />
          미배정만 <span className="text-gray-400 tabular-nums">({formatInt(unassignedCount)})</span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2">
        <span className="text-sm text-gray-700 tabular-nums">
          {selectedIds.length === 0 ? '고른 설문 없음' : `설문 ${formatInt(selectedIds.length)}개 고름`}
          {hiddenSelected > 0 && (
            <span className="ml-1 text-gray-500">(지금 목록 밖 {formatInt(hiddenSelected)}개 포함)</span>
          )}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Select value={targetValid ? target : ''} onValueChange={(v) => setTarget(v ?? '')} disabled={pending}>
            <SelectTrigger className="h-9 w-48 bg-white" aria-label="지정할 팀">
              <SelectValue placeholder="팀 고르기" />
            </SelectTrigger>
            <SelectContent>
              {activeTeams.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
              <SelectItem value={UNASSIGN}>미배정으로 되돌리기</SelectItem>
            </SelectContent>
          </Select>
          <Button size="sm" onClick={handleAssign} disabled={pending || selectedIds.length === 0 || !targetValid}>
            {pending ? '지정 중...' : '지정'}
          </Button>
          {selectedIds.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())} disabled={pending}>
              선택 해제
            </Button>
          )}
        </div>
      </div>

      <div className="min-h-5 text-sm">
        <p role="status" className="text-emerald-700">
          {message}
        </p>
        {error && (
          <p role="alert" className="text-red-600">
            {error}
          </p>
        )}
      </div>

      <div className="max-h-[50vh] overflow-auto rounded-lg border border-gray-100">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="sticky top-0 z-10 bg-gray-50">
            <tr className="border-b border-gray-100 text-left text-xs font-medium text-gray-500">
              <th scope="col" className="w-10 px-3 py-2.5">
                <Checkbox
                  aria-label="보이는 설문 모두 고르기"
                  checked={allVisibleSelected}
                  indeterminate={!allVisibleSelected && visibleSelected > 0}
                  onCheckedChange={(v) => toggleAllVisible(v === true)}
                  disabled={visible.length === 0}
                />
              </th>
              <th scope="col" className="px-3 py-2.5">설문</th>
              <th scope="col" className="w-32 px-3 py-2.5">팀</th>
              <th scope="col" className="w-36 px-3 py-2.5">최근 발송</th>
              <th scope="col" className="w-28 px-3 py-2.5">만든 날</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-sm text-gray-500">
                  {surveys.length === 0 ? '설문이 없습니다.' : '조건에 맞는 설문이 없습니다.'}
                </td>
              </tr>
            ) : (
              visible.map((s) => {
                const team = s.teamId ? teamById.get(s.teamId) : undefined;
                const checked = selected.has(s.surveyId);
                return (
                  <tr
                    key={s.surveyId}
                    className={cn('border-b border-gray-50 last:border-b-0', checked && 'bg-blue-50/50')}
                  >
                    <td className="px-3 py-2">
                      <Checkbox
                        aria-label={`「${s.title}」 고르기`}
                        checked={checked}
                        onCheckedChange={(v) => toggle(s.surveyId, v === true)}
                      />
                    </td>
                    <th scope="row" className="max-w-[320px] truncate px-3 py-2 text-left font-normal text-gray-900">
                      {s.title}
                    </th>
                    <td className={cn('px-3 py-2 whitespace-nowrap', team ? 'text-gray-700' : 'text-gray-400')}>
                      {team ? (
                        <>
                          {team.name}
                          {team.archivedAt !== null && <span className="ml-1 text-xs text-gray-400">(보관됨)</span>}
                        </>
                      ) : (
                        '미배정'
                      )}
                    </td>
                    <td className="px-3 py-2 text-gray-600 tabular-nums">
                      {s.lastSentAt ? <LocalDateTime value={s.lastSentAt} format="month-day-time" /> : '—'}
                    </td>
                    <td className="px-3 py-2 text-gray-500 tabular-nums">
                      <LocalDateTime value={s.createdAt} format="date" />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
