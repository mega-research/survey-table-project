'use client';

import { useRef, useState } from 'react';

import { TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatLocalDate } from '@/lib/date-formatters';
import { getErrorMessage } from '@/lib/get-error-message';
import { formatSenderNumber, senderExpiryDaysLeft } from '@/lib/sms/sender-number';
import type { SmsSenderNumberView } from '@/shared/contracts/sms-io';
import { CreateTeamInput, RenameTeamInput } from '@/shared/contracts/workspace-io';

import { FIELD_HINT, FIELD_INPUT, FIELD_LABEL, PRIMARY_BUTTON } from '../field-styles';
import { useSetTeamSmsSender, useSmsSendersOverview } from './queries/use-sms-senders';
import { useCreateTeam, useRenameTeam } from './queries/use-teams';
import { SenderNumberField } from './sender-number-field';

interface Props {
  /** 있으면 수정, 없으면 생성 — 두 폼이 같은 칸을 쓰므로 화면도 하나로 둔다. */
  team?: { id: string; name: string };
  onClose: () => void;
  /** 만료 안내의 기준 시각 — 테스트가 고정한다 */
  now?: Date;
}

/**
 * 팀 생성·설정 모달 (.pen FLOW 7-1 「+ 새 팀」 / 7-2 「설정」).
 *
 * 이름은 전체 조직 경로를 담는다(`연구1본부 - 1팀`, ADR-0008) — 별도 본부 엔티티가 없으므로
 * 이 문자열이 조직도의 전부다. 그래서 이 화면은 슈퍼어드민만 연다.
 *
 * 설정 모드에는 「문자 발신번호」 칸이 있다(시안 `pencil/팀별발신번호_와이어플로우.pen` ③) — 비우면 그 팀
 * 설문의 문자는 대표 발신번호로 나간다. 저장은 바뀐 것만 보낸다: 번호(`sms.senders.setTeam` — 솔라피 대조)를
 * 먼저, 이름을 뒤에. 번호가 거부되면 이름도 저장하지 않고 창을 연 채 칸 아래 문구를 보인다. 두 칸은 서로
 * 독립이라 번호가 저장된 뒤 이름이 거부되는 경우는 감수한다(PRD 정한 것 2).
 */
export function TeamFormModal({ team, onClose, now: nowProp }: Props) {
  const [name, setName] = useState(team?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  // null = 아직 손대지 않음 — 그동안은 현황의 지금 번호를 보인다(현황이 늦게 와도 칸이 비어 열리지 않게).
  const [senderInput, setSenderInput] = useState<string | null>(null);
  const [senderError, setSenderError] = useState<string | null>(null);
  const senderRef = useRef<HTMLInputElement>(null);
  const createTeam = useCreateTeam();
  const renameTeam = useRenameTeam();
  const setTeamSender = useSetTeamSmsSender();
  const overview = useSmsSendersOverview(Boolean(team));
  const isPending = createTeam.isPending || renameTeam.isPending || setTeamSender.isPending;
  const now = nowProp ?? new Date();

  // 지금 번호를 확인하기 전(조회 중 · 실패)에는 칸을 잠근다 — 빈 칸을 「번호 없음」으로 읽고 저장하지 않게.
  const overviewReady = Boolean(overview.data) && !overview.isError;
  const teamSender = team && overviewReady ? (overview.data?.teams.find((t) => t.teamId === team.id) ?? null) : null;
  const currentSender = teamSender ? formatSenderNumber(teamSender.number) : '';
  const defaultSender = overview.data?.defaultSender
    ? formatSenderNumber(overview.data.defaultSender.number)
    : null;
  const senderValue = senderInput ?? currentSender;

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSenderError(null);

    // 규칙은 경계 계약 한 곳에만 둔다 — 길이·공백 처리를 여기서 재현하면 서버와 갈린다.
    try {
      if (team) {
        const parsed = RenameTeamInput.safeParse({ teamId: team.id, name });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? '입력을 다시 확인해 주세요.');
          return;
        }
        const nextSender = senderValue.trim();
        if (overviewReady && senderInput !== null && nextSender !== currentSender) {
          try {
            await setTeamSender.mutateAsync({ teamId: team.id, number: nextSender === '' ? null : nextSender });
          } catch (err) {
            // 솔라피 대조 결과는 서버 문구 그대로 — 칸으로 초점을 돌려 함께 읽힌다.
            setSenderError(getErrorMessage(err, '발신번호를 저장하지 못했습니다.'));
            senderRef.current?.focus();
            return;
          }
        }
        if (parsed.data.name !== team.name) await renameTeam.mutateAsync(parsed.data);
      } else {
        const parsed = CreateTeamInput.safeParse({ name });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? '입력을 다시 확인해 주세요.');
          return;
        }
        await createTeam.mutateAsync(parsed.data);
      }
      onClose();
    } catch (err) {
      // 같은 이름의 활성 팀은 서버가 CONFLICT 로 막는다 — 문구를 그대로 보여준다.
      setError(getErrorMessage(err, '팀을 저장하지 못했습니다.'));
    }
  }

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-w-[480px] gap-0 rounded-2xl p-7">
        <DialogTitle className="text-[16.5px] font-semibold text-[#1C1C1E]">
          {team ? '팀 설정' : '새 팀'}
        </DialogTitle>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-[18px]">
          <div className="space-y-2">
            <Label htmlFor="team-name" className={FIELD_LABEL}>
              팀 이름
            </Label>
            <Input
              id="team-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="연구1본부 - 1팀"
              className={FIELD_INPUT}
              autoFocus
            />
            <p className={FIELD_HINT}>
              전체 조직 경로를 포함해 적습니다. 권한은 이름이 아니라 팀 자체로 판정합니다.
            </p>
          </div>

          {team && (
            <div className="space-y-2">
              <SenderNumberField
                label="문자 발신번호"
                value={senderValue}
                onChange={(value) => setSenderInput(value)}
                placeholder={
                  !overviewReady
                    ? '발신번호 현황을 확인하는 중…'
                    : defaultSender
                      ? `비우면 대표 발신번호(${defaultSender})로 보냅니다`
                      : '비우면 대표 발신번호로 보냅니다'
                }
                disabled={!overviewReady}
                hint="이 팀 설문의 다음 문자 회차부터 적용됩니다. 솔라피에 등록된 번호만 저장됩니다."
                error={senderError}
                inputRef={senderRef}
              />
              {overview.isError && (
                <p role="alert" className="flex items-center gap-2 text-[12px] text-red-700">
                  발신번호 현황을 불러오지 못했습니다.
                  <button
                    type="button"
                    onClick={() => void overview.refetch()}
                    className="rounded-md border border-[#E5E5EA] bg-white px-2 py-[3px] text-[12px] font-semibold text-[#1C1C1E] hover:bg-[#F5F5F7]"
                  >
                    다시 불러오기
                  </button>
                </p>
              )}
              {teamSender && senderInput === null && <SenderExpiryNotice sender={teamSender} now={now} />}
            </div>
          )}

          {error && <p className="text-[12.5px] text-red-600">{error}</p>}

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onClose}
              className="h-[38px] rounded-[9px] px-4 text-[13px] text-[#6E6E73]"
            >
              취소
            </Button>
            <Button
              type="submit"
              disabled={isPending}
              className={PRIMARY_BUTTON}
            >
              {team ? '저장' : '팀 만들기'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 등록된 팀 번호를 곧 못 쓰게 되거나 이미 못 쓸 때 — 칸 아래 한 줄. 상태를 모르면 아무것도 없다. */
function SenderExpiryNotice({ sender, now }: { sender: SmsSenderNumberView; now: Date }) {
  const daysLeft =
    sender.status === 'active' ? senderExpiryDaysLeft(sender.expiresAt ? new Date(sender.expiresAt) : null, now) : null;
  if (sender.status === 'inactive') {
    return (
      <p className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[12px] text-red-700">
        <TriangleAlert aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
        솔라피에서 쓸 수 없는 번호입니다 — 지금은 대표 발신번호로 보냅니다. 솔라피 콘솔에서 연장하거나 번호를 지우세요.
      </p>
    );
  }
  if (daysLeft === null || !sender.expiresAt) return null;
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[12px] text-amber-900">
      <TriangleAlert aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
      {formatLocalDate(sender.expiresAt)} 만료 — {daysLeft}일 남았습니다. 솔라피 콘솔에서 연장하세요. 지우면 대표
      발신번호로 보냅니다.
    </p>
  );
}
