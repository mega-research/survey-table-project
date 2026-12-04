'use client';

import { useId, useState, useTransition, type FormEvent } from 'react';

import { useRouter } from 'next/navigation';

import { Equal } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAutoFadeMessage } from '@/features/operations/hooks/use-auto-fade-message';
import { useFormattedNumericInput } from '@/hooks/use-formatted-numeric-input';
import { getErrorMessage } from '@/lib/get-error-message';
import { cn } from '@/lib/utils';
import type { BillingTeamRow, TeamSharePeriodRow } from '@/shared/contracts/mail-io';
import type { NumberFormat } from '@/types/survey';
import { client } from '@/shared/lib/rpc';

import { formatInt } from './_format';

interface Props {
  teams: BillingTeamRow[];
  periods: TeamSharePeriodRow[];
  /** 처음 고를 요금제 기간. 없으면 지금 기간 → 가장 최근 기간 */
  defaultPeriodId?: string | undefined;
}

/** 몫 칸 — 0 이상 정수, 천 단위 쉼표는 화면에만. */
const SHARE_NUMBER_FORMAT: NumberFormat = { thousandSeparator: true, decimalPlaces: 0, min: 0 };

/** 몫 칸의 raw 값("12500", 빈 칸) → 통. 빈 칸은 0. */
function parseShare(raw: string): number {
  return /^\d+$/.test(raw) ? Number(raw) : 0;
}

/**
 * 「팀 몫」 창의 본문 — 요금제 기간을 골라 팀마다 몫(통)을 정한다 (PRD §6 — CONTEXT.md 「팀 몫」).
 *
 * - 칸의 처음 값은 저장한 몫, 저장한 적 없으면 지금 정산이 쓰는 활성 팀 균등 분할이다.
 * - 합 = 포함 통수일 때만 저장 버튼이 열린다. 이 합은 버튼을 여는 데만 쓴다 — 저장 판정은 서버가 기간 행을
 *   잠근 채 다시 한다. 버튼이 왜 막혔는지는 버튼 옆 글자(모자람·넘음)가 늘 말한다.
 * - 고친 값은 기간마다 따로 붙잡아 둔다 — 기간을 바꿨다 돌아와도, 저장이 실패해도 입력이 남는다.
 * - 해산한 팀은 그 기간에 몫이 남아 있을 때만 줄로 보인다(0 으로 돌려 놓을 수 있게).
 * - 팀 자체(만들기·이름·순서·해산)는 역할 v2 의 팀 관리가 정한다 — 여기서는 몫만 쓴다.
 */
export function TeamSharesForm({ teams, periods, defaultPeriodId }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useAutoFadeMessage(2500);
  const sumId = useId();
  const periodLabelId = useId();

  const fallbackPeriodId = (periods.find((p) => p.isCurrent) ?? periods[0])?.periodId ?? '';
  const [periodId, setPeriodId] = useState(
    defaultPeriodId && periods.some((p) => p.periodId === defaultPeriodId) ? defaultPeriodId : fallbackPeriodId,
  );
  // 기간 id → (팀 id → 고친 raw 값). 고치지 않은 칸은 처음 값(저장한 몫 / 균등)을 그린다.
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});

  const period = periods.find((p) => p.periodId === periodId);
  if (!period) {
    return (
      <p className="py-8 text-center text-sm text-gray-500">
        요금제 기간이 없습니다. 「요금제·결제일 관리」에서 기간을 먼저 등록해 주세요.
      </p>
    );
  }

  const saved = period.savedShares ? new Map(period.savedShares.map((s) => [s.teamId, s.shareEmails])) : null;
  const equal = new Map(period.equalShares.map((s) => [s.teamId, s.shareEmails]));
  const rows = teams.filter((t) => t.archivedAt === null || (saved?.get(t.id) ?? 0) > 0);
  const initialOf = (teamId: string): string => String((saved ? saved.get(teamId) : equal.get(teamId)) ?? 0);
  const periodDrafts = drafts[period.periodId] ?? {};
  const valueOf = (teamId: string): string => periodDrafts[teamId] ?? initialOf(teamId);

  const sum = rows.reduce((acc, t) => acc + parseShare(valueOf(t.id)), 0);
  const diff = sum - period.includedEmails;
  const canSave = rows.length > 0 && diff === 0 && !pending;

  const setValue = (teamId: string, raw: string) => {
    setError(null);
    setDrafts((prev) => ({ ...prev, [period.periodId]: { ...prev[period.periodId], [teamId]: raw } }));
  };

  const fillEqual = () => {
    setError(null);
    setDrafts((prev) => ({
      ...prev,
      [period.periodId]: Object.fromEntries(rows.map((t) => [t.id, String(equal.get(t.id) ?? 0)])),
    }));
  };

  const handleSave = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSave) return;
    const shares = rows.map((t) => ({ teamId: t.id, shareEmails: parseShare(valueOf(t.id)) }));
    setError(null);
    startTransition(async () => {
      try {
        await client.mail.billing.shares.save({ periodId: period.periodId, shares });
      } catch (err) {
        // 고친 값은 그대로 둔다 — 다시 저장하면 된다.
        setError(getErrorMessage(err, '몫을 저장하지 못했습니다.'));
        return;
      }
      setMessage(`${period.startDate}부터의 몫을 저장했습니다.`);
      router.refresh();
    });
  };

  return (
    <form onSubmit={handleSave} className="space-y-4" aria-label="팀 몫">
      <div className="space-y-1">
        <span id={periodLabelId} className="block text-xs font-medium text-gray-700">
          요금제 기간
        </span>
        <Select
          value={period.periodId}
          // 닫힌 상자에 보일 글자 — Base UI Select 는 `items` 가 없으면 값(기간 id)을 그대로 그린다
          items={periods.map((p) => ({
            value: p.periodId,
            label: `${p.startDate}부터 · ${p.planLabel} · 포함 ${formatInt(p.includedEmails)}통${p.isCurrent ? ' · 지금' : ''}`,
          }))}
          onValueChange={(next) => {
            setError(null);
            if (next) setPeriodId(next);
          }}
          disabled={pending}
        >
          <SelectTrigger className="w-[480px]" aria-labelledby={periodLabelId}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {periods.map((p) => (
              <SelectItem key={p.periodId} value={p.periodId}>
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <span className="tabular-nums">{p.startDate}부터</span>
                  <span className="text-gray-600">· {p.planLabel}</span>
                  <span className="text-xs tabular-nums text-gray-500">· 포함 {formatInt(p.includedEmails)}통</span>
                  {p.isCurrent && (
                    <span className="rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                      지금
                    </span>
                  )}
                  {p.savedShares === null && <span className="text-xs text-amber-700">몫 미정</span>}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {(period.savedShares === null || period.hasConfirmedCycle) && (
        <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {period.savedShares === null && (
            <p>
              이 기간의 몫을 아직 저장하지 않아 정산은 활성 팀 균등으로 임시 계산 중입니다. 저장하면 이 기간의 주기가
              저장한 몫으로 다시 계산됩니다.
            </p>
          )}
          {period.hasConfirmedCycle && (
            <p>
              이 기간에 정산 확정된 주기가 있습니다. 확정된 주기 숫자는 바뀌지 않습니다 — 저장한 몫은 확정하지 않은
              주기에만 반영됩니다.
            </p>
          )}
        </div>
      )}

      <div className="max-h-[45vh] overflow-auto rounded-lg border border-gray-100">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-gray-50">
            <tr className="border-b border-gray-100 text-left text-xs font-medium text-gray-500">
              <th scope="col" className="px-3 py-2.5">
                팀
              </th>
              <th scope="col" className="w-48 px-3 py-2.5 text-right">
                몫(통)
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={2} className="px-3 py-8 text-center text-sm text-gray-500">
                  활성 팀이 없습니다. 팀 관리에서 팀을 만들면 몫을 정할 수 있습니다.
                </td>
              </tr>
            ) : (
              rows.map((t) => (
                <ShareRow
                  key={t.id}
                  team={t}
                  value={valueOf(t.id)}
                  onChange={(raw) => setValue(t.id, raw)}
                  disabled={pending}
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p id={sumId} className="text-sm tabular-nums text-gray-700">
          합 <span className="font-medium text-gray-900">{formatInt(sum)}</span> / 포함{' '}
          {formatInt(period.includedEmails)}통
          <span className={cn('ml-2', diff === 0 ? 'text-emerald-700' : 'text-red-600')}>
            {diff === 0
              ? '— 맞습니다'
              : diff < 0
                ? `— ${formatInt(-diff)}통 모자랍니다`
                : `— ${formatInt(diff)}통 넘습니다`}
          </span>
        </p>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={fillEqual} disabled={pending || rows.length === 0}>
            <Equal className="mr-1 h-4 w-4" />
            균등으로 채우기
          </Button>
          <Button type="submit" size="sm" disabled={!canSave} aria-describedby={sumId}>
            몫 저장
          </Button>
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

      <p className="text-xs text-gray-500">
        몫은 발송 한도가 아닙니다 — 넘겨도 막지 않고, 주기 전체가 포함 통수를 넘었을 때만 몫을 넘긴 팀끼리 넘긴 양의
        비율로 초과 비용을 나눕니다. 균등 분할의 나머지는 팀 순서 앞 팀부터 1통씩 받습니다.
      </p>
    </form>
  );
}

interface ShareRowProps {
  team: BillingTeamRow;
  value: string;
  onChange: (raw: string) => void;
  disabled: boolean;
}

/** 팀 한 줄 — 팀 이름이 몫 칸의 라벨이다. */
function ShareRow({ team, value, onChange, disabled }: ShareRowProps) {
  const inputId = useId();
  const isArchived = team.archivedAt !== null;
  const { displayValue, handleChange, handleFocus, handleBlur } = useFormattedNumericInput({
    rawValue: value,
    onRawChange: onChange,
    numberFormat: SHARE_NUMBER_FORMAT,
    enabled: true,
  });
  return (
    <tr className={cn('border-b border-gray-50 last:border-b-0', isArchived && 'bg-gray-50/60')}>
      <th scope="row" className="px-3 py-2 text-left font-medium">
        <label htmlFor={inputId} className={isArchived ? 'text-gray-400' : 'text-gray-900'}>
          {team.name}
        </label>
        {isArchived && <span className="ml-2 text-xs font-normal text-gray-400">해산</span>}
      </th>
      <td className="px-3 py-1.5">
        <Input
          id={inputId}
          name={`share-${team.id}`}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          value={displayValue}
          onChange={handleChange}
          onFocus={handleFocus}
          onBlur={handleBlur}
          disabled={disabled}
          className="ml-auto h-8 w-40 text-right tabular-nums"
        />
      </td>
    </tr>
  );
}
