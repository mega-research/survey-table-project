'use client';

import { useState } from 'react';

import { FileText, Globe, TriangleAlert, Users } from 'lucide-react';

import { Spinner } from '@/components/ui/spinner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getErrorMessage } from '@/lib/get-error-message';
import type { TeamListItem } from '@/shared/contracts/workspace-io';

import { FIELD_INPUT } from '../field-styles';
import { useDissolveTeam } from './queries/use-teams';

interface Props {
  team: TeamListItem;
  onClose: () => void;
  /** 해산이 확정된 뒤 — 호출측이 작업 범위·캐시 정리를 이어서 한다. */
  onDissolved: (team: TeamListItem) => void;
}

/**
 * 팀 해산 확인 (.pen FLOW 8-1) — 되돌릴 수 없는 일이라 이름을 다시 받는다.
 *
 * 그룹 삭제(FLOW 2-3)에는 이름 입력이 없는데 여기에는 있는 이유는 되돌릴 수 있느냐다.
 * 그룹은 삭제해도 설문이 미분류로 남고 다시 만들면 그만이지만, 해산은 팀원 전원을 미배치로,
 * 설문 전부를 배치 대기로 내려보내고 복구 경로가 재배치 센터(티켓 14)뿐이다.
 *
 * 영향 요약 세 줄은 **바뀌는 것 둘과 바뀌지 않는 것 하나**다. 세 번째 줄이 중요하다 —
 * 해산이 응답자·게스트·발송 중 메일에 아무 영향을 주지 않는다는 사실을 확정 직전에 말해주지
 * 않으면, 조사가 도는 팀은 아무도 해산 버튼을 누르지 못한다.
 *
 * 숫자는 목록 카드가 이미 들고 있는 값을 그대로 쓴다(별도 조회 없음). 확정 시점에 실제로
 * 몇 건이 움직였는지는 서버가 트랜잭션 안에서 재서 감사 행에 남긴다 — 화면의 숫자는 판단을
 * 돕는 근사이고, 기록으로 남는 것은 그쪽이다.
 */
export function TeamDissolveModal({ team, onClose, onDissolved }: Props) {
  const [confirmName, setConfirmName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dissolveTeam = useDissolveTeam();

  // 앞뒤 공백만 접는다(계약도 같은 규칙). 대소문자는 접지 않는다 — 한글 조직 경로라 접을
  // 이득이 없고 확인의 의미만 약해진다. 서버도 같은 대조를 한다.
  const trimmedName = confirmName.trim();
  const canDissolve = trimmedName === team.name;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canDissolve) return;
    setError(null);
    try {
      await dissolveTeam.mutateAsync({ teamId: team.id, confirmName: trimmedName });
      onDissolved(team);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, '팀을 해산하지 못했습니다.'));
    }
  }

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-[500px] gap-0 rounded-2xl p-[22px]">
        <DialogTitle className="flex items-center gap-2.5 text-[17px] font-semibold text-[#1C1C1E]">
          <TriangleAlert className="h-5 w-5 shrink-0 text-[#EF4444]" />
          {team.name}
          {objectParticle(team.name)} 해산할까요?
        </DialogTitle>
        {/* DialogDescription 이라야 aria-describedby 에 걸린다 — 평범한 p 로 두면 스크린리더가
            다이얼로그를 열 때 제목만 읽고 "되돌릴 수 없다" 는 경고를 전달하지 못한다. */}
        <DialogDescription className="mt-3.5 text-[13px] text-[#6E6E73]">
          이 작업은 되돌릴 수 없습니다. 해산을 확정하면 즉시 적용됩니다.
        </DialogDescription>

        <div className="mt-3.5 flex flex-col gap-[9px] rounded-[10px] bg-[#F9FAFB] p-3.5">
          <ImpactRow icon={<Users className="h-3.5 w-3.5 shrink-0 text-[#374151]" />}>
            팀원 {team.memberCount}명이 미배치로 전환됩니다 · 로그인과 프로필만 가능
          </ImpactRow>
          <ImpactRow icon={<FileText className="h-3.5 w-3.5 shrink-0 text-[#374151]" />}>
            설문 {team.surveyCount}개가 배치 대기로 이동합니다 · 재배치 센터에서 승계
          </ImpactRow>
          <ImpactRow icon={<Globe className="h-3.5 w-3.5 shrink-0 text-[#374151]" />}>
            외부 응답 · 게스트 열람 · 메일 발송은 계속 동작합니다
          </ImpactRow>
        </div>

        <form onSubmit={handleSubmit} className="mt-3.5 flex flex-col gap-2">
          <label htmlFor="dissolve-confirm" className="text-[12px] text-[#9CA3AF]">
            확인을 위해 팀 이름을 입력하세요
          </label>
          {/* bare input 에 FIELD_INPUT 을 붙이면 안 된다 — 그건 shadcn Input 위에 얹는
              **오버라이드 세트**라 테두리 폭·너비·좌우 패딩이 base(components/ui/input)에 있다.
              Tailwind preflight 가 border 폭을 0 으로 깔아 색만 남고 테두리가 사라진다. */}
          <Input
            id="dissolve-confirm"
            value={confirmName}
            onChange={(e) => setConfirmName(e.target.value)}
            placeholder={team.name}
            autoComplete="off"
            autoFocus
            className={`${FIELD_INPUT} rounded-[9px] border-[#E5E5EA]`}
          />

          {error && <p className="text-[12.5px] text-red-600">{error}</p>}

          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[#E5E5EA] bg-white px-3.5 py-2 text-[13px] font-medium text-[#374151] hover:bg-[#F5F5F7]"
            >
              취소
            </button>
            <button
              type="submit"
              disabled={!canDissolve || dissolveTeam.isPending}
              className="flex items-center gap-1.5 rounded-lg bg-[#EF4444] px-3.5 py-2 text-[13px] font-semibold text-white hover:bg-[#DC2626] disabled:cursor-not-allowed disabled:bg-[#E5E7EB] disabled:text-[#9CA3AF]"
            >
              {dissolveTeam.isPending && <Spinner aria-hidden className="size-3.5" />}팀 해산
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 목적격 조사 — 받침이 있으면 「을」, 없으면 「를」.
 *
 * 팀 이름은 전체 조직 경로를 담은 표시명이라 무엇으로 끝날지 정해져 있지 않다(현행 시드는
 * 전부 「N팀」이지만 규칙이 아니다). 되돌릴 수 없는 확정 화면의 첫 줄이 「소비자조사본부을」로
 * 나오면 안 된다. 한글 음절은 (코드 - 0xAC00) % 28 이 0 이 아니면 종성이 있다.
 */
function objectParticle(name: string): '을' | '를' {
  const last = name.trim().at(-1);
  if (!last) return '을';
  const code = last.charCodeAt(0);
  if (code < 0xac00 || code > 0xd7a3) return '을'; // 한글 음절이 아니면(숫자·영문) 안전한 쪽
  return (code - 0xac00) % 28 === 0 ? '를' : '을';
}

function ImpactRow({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-2 text-[12.5px] text-[#374151]">
      {icon}
      {children}
    </span>
  );
}
