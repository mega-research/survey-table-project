'use client';

import { useState } from 'react';

import Link from 'next/link';

import { ArrowLeft, ArrowRight, MoreVertical, Plus, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { formatSenderNumber } from '@/lib/sms/sender-number';
import type { SmsSenderNumberView } from '@/shared/contracts/sms-io';
import { SYSTEM_SCOPE, TEAM_KIND_LABEL } from '@/shared/contracts/workspace';
import type { TeamListItem } from '@/shared/contracts/workspace-io';
import { useWorkScopeOptional } from '@/shared/lib/work-scope-context';

import { PRIMARY_BUTTON } from '../field-styles';
import { DefaultSenderRow, SenderStatusBadge } from './default-sender-row';
import { useSmsSendersOverview } from './queries/use-sms-senders';
import { useSetTeamKind, useTeams } from './queries/use-teams';
import { TeamDissolveModal } from './team-dissolve-modal';
import { TeamFormModal } from './team-form-modal';
import { TeamListSkeleton } from './team-skeletons';

/** 카드 하단 지표 — `3 멤버 · 8 설문` (.pen FLOW 7-1). */
function CardStats({ items }: { items: { value: number; label: string }[] }) {
  return (
    <div className="flex gap-[14px] pt-[6px] text-[13px] text-[#374151]">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-[3px]">
          <span className="font-bold">{item.value}</span>
          <span>{item.label}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * 팀 카드의 「발신」 줄 — 이 팀 설문의 문자가 어느 번호로 나가는가(시안 ①). 팀 번호가 없으면 대표 발신번호로
 * 나간다. 번호를 바꾸는 곳은 팀 상세 「설정」이다 — 여기는 보여 주기만 한다.
 */
function TeamSenderLine({ sender, now }: { sender: SmsSenderNumberView | null | undefined; now: Date }) {
  // undefined = 현황을 아직 못 받음(조회 중 · 실패) — 「대표로 보냄」이라고 단정하지 않는다.
  if (sender === undefined) return null;
  return (
    <div className="mt-1 flex items-center gap-2 rounded-md bg-[#F5F7FF] px-2 py-[5px] text-[12px]">
      <span className="font-semibold text-[#6E6E73]">발신</span>
      {sender ? (
        <>
          <span className="font-semibold tabular-nums text-[#1C1C1E]">{formatSenderNumber(sender.number)}</span>
          <SenderStatusBadge sender={sender} now={now} />
        </>
      ) : (
        <span className="text-[#6E6E73]">대표 발신번호로 보냄</span>
      )}
    </div>
  );
}

function TeamCard({
  team,
  sender,
  now,
  onDissolve,
}: {
  team: TeamListItem;
  /** null = 팀 번호 없음(대표로) · undefined = 현황을 아직 모름 */
  sender: SmsSenderNumberView | null | undefined;
  now: Date;
  onDissolve: () => void;
}) {
  const { mutate: setTeamKind, isPending: kindPending } = useSetTeamKind();
  const isFieldwork = team.kind === 'fieldwork';

  function toggleKind() {
    setTeamKind(
      { teamId: team.id, kind: isFieldwork ? 'standard' : 'fieldwork' },
      {
        onSuccess: () =>
          toast.success(
            isFieldwork
              ? `${team.name}을 일반 팀으로 되돌렸습니다`
              : `${team.name}을 실사팀으로 지정했습니다`,
          ),
        onError: (err) =>
          toast.error(err instanceof Error ? err.message : '팀 종류를 바꾸지 못했습니다.'),
      },
    );
  }

  return (
    <div data-team-card className="flex flex-col gap-[5px] rounded-xl border border-[#E5E5EA] bg-white p-[14px]">
      <div className="flex items-center justify-between">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[15.5px] font-semibold text-[#1C1C1E]">{team.name}</span>
          {isFieldwork && (
            <span className="shrink-0 rounded-full bg-[#FEF3C7] px-2 py-px text-[11.5px] font-semibold text-[#B45309]">
              {TEAM_KIND_LABEL.fieldwork}
            </span>
          )}
        </span>
        {/* 케밥은 일반 팀 카드에만 있다 — 메가리서치는 팀이 아니라 대상이 될 수 없다. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`${team.name} 메뉴`}
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#F5F5F7] text-[#6E6E73] hover:bg-[#EEF0F4]"
          >
            <MoreVertical className="h-4 w-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[150px]">
            <DropdownMenuItem render={<Link href={`/teams/${team.id}`} />}>
              팀 상세
            </DropdownMenuItem>
            {/* 실사팀 표시는 사이드바 모양만 바꾼다 — 권한은 그대로다(0139). */}
            <DropdownMenuItem onClick={toggleKind} disabled={kindPending}>
              {isFieldwork ? '일반 팀으로 되돌리기' : '실사팀으로 지정'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* .pen FLOW 7-1 의 케밥은 이 항목을 **항상 강조**해 둔다(bg #FEF2F2) — 되돌릴 수
                없는 액션이라 hover 로만 드러나면 안 된다. 말줄임표도 목업 그대로: 누르는 즉시
                일어나지 않고 확인 단계가 하나 더 있다는 뜻이다. */}
            <DropdownMenuItem
              onClick={onDissolve}
              className="justify-between bg-[#FEF2F2] font-semibold text-[#EF4444] data-[highlighted]:bg-[#FEE2E2] data-[highlighted]:text-[#EF4444]"
            >
              팀 해산…
              <TriangleAlert className="h-3.5 w-3.5" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* 카드 부제는 팀마다 다른 설명이 아니라 고정 문구다 — 팀이 무엇인지를 말한다(.pen 7-1). */}
      <span className="text-[13px] text-[#6E6E73]">독립 접근 단위</span>
      <CardStats
        items={[
          { value: team.memberCount, label: '멤버' },
          { value: team.surveyCount, label: '설문' },
        ]}
      />
      <TeamSenderLine sender={sender} now={now} />
    </div>
  );
}

/**
 * 팀 관리 (.pen FLOW 7-1) — 슈퍼어드민 전용.
 *
 * 맨 위 「메가리서치」 카드는 팀이 아니라 시스템 전체 보기다(ADR-0006). teams 행이 없으므로
 * 케밥도 상세도 없고, 팀 수·전체 설문 수만 보여준다. **재배치 센터의 유일한 입구가 이 카드다**
 * (.pen FLOW 8-2) — 사이드바 항목을 만들지 않는 이유는 거기 있는 사람과 설문이 어느 팀에도
 * 속하지 않아 팀 범위로는 설명되지 않기 때문이다.
 */
export function TeamListView() {
  const [createOpen, setCreateOpen] = useState(false);
  // **id 만 들고 렌더 시점에 최신 행을 읽는다.** 객체 스냅샷을 붙들면 그 사이 이름이
  // 바뀌었을 때 모달이 옛 이름을 보여주고 서버가 그 이름을 거부한다 — 화면이 방금 자기가
  // 보여준 문자열을 거부하는 셈이라 사용자는 오타를 의심하며 같은 입력을 반복한다.
  // 영향 요약의 숫자가 낡는 문제도 같은 수정으로 닫힌다.
  const [dissolveTargetId, setDissolveTargetId] = useState<string | null>(null);
  const { data, isLoading, error } = useTeams();
  // 팀 카드의 「발신」 줄 — 대표 발신번호 줄과 같은 캐시다.
  const senders = useSmsSendersOverview();
  const senderByTeam = new Map((senders.data?.teams ?? []).map((t) => [t.teamId, t]));
  const now = new Date();
  // 셸 밖(테스트 렌더)에서도 이 화면이 서므로 optional 로 받는다.
  const workScope = useWorkScopeOptional();

  const teams = data?.teams ?? [];
  const summary = data?.systemSummary;
  // 목록에서 사라지면(다른 사람이 먼저 해산) 모달도 자연히 닫힌다.
  const dissolveTarget = teams.find((t) => t.id === dissolveTargetId) ?? null;

  // 첫 로딩은 들어오는 동안의 뼈대(로딩 경계)와 같은 조각 — 뼈대 → 내용 한 번만 바뀐다(스피너를 끼우지 않는다).
  if (isLoading) return <TeamListSkeleton appear="immediate" />;

  return (
    <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
      <div className="mx-auto max-w-[1048px] space-y-6">
        <Link
          href="/surveys"
          className="inline-flex items-center gap-1 text-[13px] text-[#6E6E73] hover:text-[#1C1C1E]"
        >
          <ArrowLeft className="h-4 w-4" />
          설문 목록
        </Link>

        <div className="flex items-start justify-between">
          <h1 className="text-[22px] font-semibold text-[#1C1C1E]">팀 관리</h1>
          <Button onClick={() => setCreateOpen(true)} className={PRIMARY_BUTTON}>
            <Plus className="mr-1 h-4 w-4" />새 팀
          </Button>
        </div>

        <section className="flex flex-col gap-[5px] rounded-xl border border-[#C7D2FE] bg-[#EEF2FF] p-4">
          <div className="flex items-center justify-between">
            <span className="text-[17px] font-semibold text-[#1C1C1E]">메가리서치</span>
            <span className="rounded-full bg-[#DBEAFE] px-[9px] py-1 text-[11px] font-semibold text-[#2E4FCE]">
              시스템 전체 보기
            </span>
          </div>
          <span className="text-[13px] text-[#6E6E73]">
            슈퍼어드민 전용 · 모든 팀 · 재배치 센터
          </span>
          <div className="flex items-end justify-between">
            <CardStats
              items={[
                { value: summary?.teamCount ?? 0, label: '팀' },
                { value: summary?.surveyCount ?? 0, label: '전체 설문' },
              ]}
            />
            <Link
              href="/reassignment"
              className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-[7px] text-[12.5px] font-semibold text-[#2E4FCE] hover:bg-[#F5F7FF]"
            >
              재배치 센터
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <DefaultSenderRow />
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[14px] font-bold text-[#1C1C1E]">조직 단위</h2>
            <span className="text-[11.5px] font-medium text-[#9CA3AF]">
              전체 조직명을 포함한 독립 팀 · 자동 공유 없음
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {teams.map((team) => (
              <TeamCard
                key={team.id}
                team={team}
                sender={senders.data && !senders.isError ? (senderByTeam.get(team.id) ?? null) : undefined}
                now={now}
                onDissolve={() => setDissolveTargetId(team.id)}
              />
            ))}
          </div>

          {error && (
            <p className="py-10 text-center text-[13px] text-red-600">
              팀 목록을 불러오지 못했습니다.
            </p>
          )}
          {!isLoading && !error && teams.length === 0 && (
            <p className="py-10 text-center text-[13px] text-[#9CA3AF]">
              아직 팀이 없습니다. 「새 팀」으로 조직 단위를 만드세요.
            </p>
          )}

          <p className="pt-2 text-[11.5px] leading-relaxed text-[#9CA3AF]">
            팀 이름에 전체 조직 경로를 포함합니다. 각 카드는 독립 접근 단위이며, 특정 설문에
            명시적으로 초대할 때만 타 팀 사용자가 접근합니다.
          </p>
        </section>
      </div>

      {createOpen && <TeamFormModal onClose={() => setCreateOpen(false)} />}
      {dissolveTarget && (
        <TeamDissolveModal
          team={dissolveTarget}
          onClose={() => setDissolveTargetId(null)}
          onDissolved={(team) => {
            // 해산한 팀을 보고 있었다면 작업 범위를 시스템 전체 보기로 되돌린다. 안 그러면
            // 쿠키에 남은 teamId 로 스위처가 「알 수 없는 팀」에 갇힌다 — 슈퍼어드민의 팀
            // 범위는 멤버십으로 걸러지지 않아 archived 팀 id 도 그대로 통과한다.
            if (workScope?.scope.kind === 'team' && workScope.scope.teamId === team.id) {
              workScope.setScope(SYSTEM_SCOPE);
            }
          }}
        />
      )}
    </div>
  );
}
