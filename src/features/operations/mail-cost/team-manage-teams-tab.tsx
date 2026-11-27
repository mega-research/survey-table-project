'use client';

import { useEffect, useRef, useState, useTransition, type FormEvent } from 'react';

import { useRouter } from 'next/navigation';

import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Pencil, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAutoFadeMessage } from '@/features/operations/hooks/use-auto-fade-message';
import { getErrorMessage } from '@/lib/get-error-message';
import { cn } from '@/lib/utils';
import type { BillingTeamRow } from '@/shared/contracts/mail-io';
import { client } from '@/shared/lib/rpc';

import { formatInt } from './_format';

interface Props {
  teams: BillingTeamRow[];
}

type MoveDir = 'up' | 'down';

/**
 * 「팀 관리」 창의 팀 탭 — 새 팀 · 이름 바꾸기 · 순서 위아래 · 보관/되살리기.
 *
 * 활성 팀은 순서대로, 보관된 팀은 흐리게 아래로 모은다. 순서는 활성 팀끼리만 바꾸고, 저장할 때는 보관 팀까지
 * 포함한 전체 목록을 보낸다(서버가 그사이 팀이 생겼는지 대조한다). 순서를 바꾸면 응답을 기다리지 않고 먼저
 * 옮겨 보이고, 실패하면 되돌린다. 누른 버튼에 포커스를 남기고 결과는 상태 줄 하나로 한 번만 알린다.
 */
export function TeamManageTeamsTab({ teams }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useAutoFadeMessage(2500);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  // 순서를 먼저 옮겨 보이는 값 — 서버가 새 목록을 주면(router.refresh) 버린다.
  const [localOrder, setLocalOrder] = useState<string[] | null>(null);
  const [seenTeams, setSeenTeams] = useState(teams);
  if (teams !== seenTeams) {
    setSeenTeams(teams);
    setLocalOrder(null);
  }

  const active = teams.filter((t) => t.archivedAt === null);
  const archived = teams.filter((t) => t.archivedAt !== null);
  const byId = new Map(teams.map((t) => [t.id, t]));
  const orderedActive = localOrder
    ? localOrder.map((id) => byId.get(id)).filter((t): t is BillingTeamRow => t !== undefined && t.archivedAt === null)
    : active;

  // 옮긴 뒤에도 누른 버튼에 포커스를 둔다 — 맨 위·맨 아래에 닿아 그 버튼이 막혔으면 반대쪽 버튼으로.
  // 저장하는 동안은 버튼이 막혀(연타 방지) 포커스를 받지 못하므로 저장이 끝난 뒤에 돌려놓는다.
  const listRef = useRef<HTMLTableSectionElement>(null);
  const refocus = useRef<{ id: string; dir: MoveDir } | null>(null);
  useEffect(() => {
    const target = refocus.current;
    if (pending || !target || !listRef.current) return;
    refocus.current = null;
    const find = (dir: MoveDir) =>
      listRef.current?.querySelector<HTMLButtonElement>(`button[data-move="${dir}"][data-team-id="${target.id}"]`);
    const same = find(target.dir);
    const button = same && !same.disabled ? same : find(target.dir === 'up' ? 'down' : 'up');
    button?.focus();
  });

  const run = (work: () => Promise<unknown>, success: string, onFail?: () => void, onDone?: () => void) => {
    setError(null);
    startTransition(async () => {
      try {
        await work();
      } catch (e) {
        onFail?.();
        setError(getErrorMessage(e, '저장하지 못했습니다.'));
        return;
      }
      onDone?.();
      setMessage(success);
      router.refresh();
    });
  };

  const handleCreate = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    run(
      () => client.mail.billing.teams.create({ name }),
      `「${name}」 팀을 만들었습니다.`,
      undefined,
      () => setNewName(''),
    );
  };

  const handleRename = (e: FormEvent<HTMLFormElement>, team: BillingTeamRow) => {
    e.preventDefault();
    const name = editName.trim();
    if (!name || name === team.name) {
      setEditingId(null);
      return;
    }
    run(
      () => client.mail.billing.teams.rename({ id: team.id, name }),
      `이름을 「${name}」(으)로 바꿨습니다.`,
      undefined,
      () => setEditingId(null),
    );
  };

  const handleMove = (team: BillingTeamRow, dir: MoveDir) => {
    const ids = orderedActive.map((t) => t.id);
    const from = ids.indexOf(team.id);
    const to = dir === 'up' ? from - 1 : from + 1;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    const previous = localOrder;
    setLocalOrder(ids);
    refocus.current = { id: team.id, dir };
    run(
      () => client.mail.billing.teams.reorder({ ids: [...ids, ...archived.map((t) => t.id)] }),
      `「${team.name}」을(를) ${to + 1}번째로 옮겼습니다.`,
      () => setLocalOrder(previous),
    );
  };

  const handleArchive = (team: BillingTeamRow, archive: boolean) => {
    run(
      () => client.mail.billing.teams.setArchived({ id: team.id, archived: archive }),
      archive ? `「${team.name}」 팀을 보관했습니다.` : `「${team.name}」 팀을 되살렸습니다.`,
    );
  };

  const rows = [...orderedActive, ...archived];

  return (
    <div className="space-y-4">
      <form onSubmit={handleCreate} className="flex items-end gap-2">
        <label className="flex-1 space-y-1">
          <span className="block text-xs font-medium text-gray-700">새 팀 이름</span>
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={40}
            placeholder="예: 1팀"
            disabled={pending}
            className="h-9"
          />
        </label>
        <Button type="submit" size="sm" disabled={pending || newName.trim() === ''}>
          <Plus className="mr-1 h-4 w-4" />팀 추가
        </Button>
      </form>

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
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-gray-50">
            <tr className="border-b border-gray-100 text-left text-xs font-medium text-gray-500">
              <th scope="col" className="w-14 px-3 py-2.5">순서</th>
              <th scope="col" className="px-3 py-2.5">팀</th>
              <th scope="col" className="w-24 px-3 py-2.5 text-right">설문</th>
              <th scope="col" className="w-64 px-3 py-2.5 text-right">
                <span className="sr-only">동작</span>
              </th>
            </tr>
          </thead>
          <tbody ref={listRef}>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-8 text-center text-sm text-gray-500">
                  아직 팀이 없습니다. 위에서 팀을 만들면 설문을 붙일 수 있습니다.
                </td>
              </tr>
            ) : (
              rows.map((t) => {
                const isArchived = t.archivedAt !== null;
                const index = orderedActive.indexOf(t);
                const editing = editingId === t.id;
                return (
                  <tr
                    key={t.id}
                    className={cn('border-b border-gray-50 last:border-b-0', isArchived && 'bg-gray-50/60 text-gray-400')}
                  >
                    <td className="px-3 py-2 tabular-nums text-gray-500">{isArchived ? '—' : index + 1}</td>
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {editing ? (
                        <form onSubmit={(e) => handleRename(e, t)} className="flex items-center gap-2">
                          <Input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            maxLength={40}
                            aria-label={`「${t.name}」 새 이름`}
                            autoFocus
                            disabled={pending}
                            className="h-8"
                          />
                          <Button type="submit" size="sm" className="h-8" disabled={pending}>
                            저장
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8"
                            onClick={() => setEditingId(null)}
                            disabled={pending}
                          >
                            취소
                          </Button>
                        </form>
                      ) : (
                        <span className={cn(isArchived ? 'text-gray-400' : 'text-gray-900')}>
                          {t.name}
                          {isArchived && <span className="ml-2 text-xs font-normal">보관됨</span>}
                        </span>
                      )}
                    </th>
                    <td className="px-3 py-2 text-right tabular-nums">{formatInt(t.surveyCount)}개</td>
                    <td className="px-3 py-2">
                      {!editing && (
                        <div className="flex items-center justify-end gap-1">
                          {!isArchived && (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 w-8 p-0"
                                data-move="up"
                                data-team-id={t.id}
                                aria-label={`「${t.name}」 위로`}
                                disabled={pending || index === 0}
                                onClick={() => handleMove(t, 'up')}
                              >
                                <ArrowUp className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 w-8 p-0"
                                data-move="down"
                                data-team-id={t.id}
                                aria-label={`「${t.name}」 아래로`}
                                disabled={pending || index === orderedActive.length - 1}
                                onClick={() => handleMove(t, 'down')}
                              >
                                <ArrowDown className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8"
                                aria-label={`「${t.name}」 이름 바꾸기`}
                                disabled={pending}
                                onClick={() => {
                                  setEditingId(t.id);
                                  setEditName(t.name);
                                }}
                              >
                                <Pencil className="mr-1 h-3.5 w-3.5" />
                                이름
                              </Button>
                            </>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8"
                            aria-label={isArchived ? `「${t.name}」 되살리기` : `「${t.name}」 보관`}
                            disabled={pending}
                            onClick={() => handleArchive(t, !isArchived)}
                          >
                            {isArchived ? (
                              <>
                                <ArchiveRestore className="mr-1 h-3.5 w-3.5" />
                                되살리기
                              </>
                            ) : (
                              <>
                                <Archive className="mr-1 h-3.5 w-3.5" />
                                보관
                              </>
                            )}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">
        팀 순서는 정산 표에 보이는 순서이고, 몫 나머지를 나눌 때 앞 팀부터 받습니다. 보관한 팀은 새 설문을 받지
        않지만 지난 주기의 정산 줄에는 남습니다.
      </p>
    </div>
  );
}
