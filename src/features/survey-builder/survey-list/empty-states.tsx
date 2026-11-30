'use client';

import Link from 'next/link';

import { FileText, FolderOpen, Plus, Search, Trash2, UsersRound, X } from 'lucide-react';

import { ShallowLink } from '@/shared/lib/shallow-navigation';

/**
 * 팀 미배치 빈 상태 (.pen FLOW 9-1) — 조회 자체를 하지 않는다.
 *
 * 초대받은 설문까지 전부 차단되는 상태라는 것을 문구로 알린다(CONTEXT 「팀 미배치 사용자」).
 * 액션은 프로필뿐이다 — 사이드바 제한 메뉴와 같은 어휘.
 */
export function NoTeamEmptyState() {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-[18px] bg-[#EEF2FF]">
        <UsersRound className="h-6 w-6 text-[#2E4FCE]" />
      </span>
      <h3 className="text-[17px] font-semibold text-[#1C1C1E]">소속 팀이 없습니다</h3>
      <p className="max-w-[420px] text-[13.5px] leading-relaxed text-[#6E6E73]">
        관리자에게 팀 배정을 요청하세요. 팀이 배정되기 전에는 초대받은 설문을 포함해 어떤 설문도 볼
        수 없습니다.
      </p>
      <Link
        href="/profile"
        className="mt-1 h-9 rounded-[9px] border border-[#E5E5EA] bg-white px-4 text-[13px] leading-9 font-medium text-[#374151] hover:bg-[#F5F5F7]"
      >
        프로필 보기
      </Link>
    </div>
  );
}

/**
 * 조건에 맞는 설문 없음 — 걸린 조건을 하나씩 푸는 단추와 「모두 풀기」.
 *
 * 그룹·팀 좁힘은 주소가 가리키는 화면이라 여기서 풀지 않는다(그 화면이 비었으면 다른 빈 상태다).
 */
export function NoResultsEmptyState({
  conditions,
  onClearAll,
}: {
  conditions: { key: string; label: string; onClear: () => void }[];
  onClearAll: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F5F5F7]">
        <Search className="h-6 w-6 text-[#9CA3AF]" />
      </span>
      <h3 className="text-[16px] font-semibold text-[#1C1C1E]">조건에 맞는 설문이 없습니다</h3>
      {conditions.length > 0 && (
        <>
          <p className="text-[13.5px] text-[#6E6E73]">걸린 조건을 풀어 보세요.</p>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {conditions.map((condition) => (
              <button
                key={condition.key}
                type="button"
                onClick={condition.onClear}
                aria-label={`${condition.label} 조건 풀기`}
                className="flex h-8 items-center gap-1.5 rounded-full border border-[#E5E5EA] bg-white px-3 text-[13px] text-[#374151] hover:bg-[#F5F5F7]"
              >
                {condition.label}
                <X className="h-3.5 w-3.5 text-[#9CA3AF]" aria-hidden />
              </button>
            ))}
            {conditions.length > 1 && (
              <button
                type="button"
                onClick={onClearAll}
                className="h-8 rounded-full px-3 text-[13px] font-medium text-[#2E4FCE] hover:underline"
              >
                모두 풀기
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** 설문 0건(필터 없이 진짜 빈 목록) — 팀 범위만 생성 CTA 노출. */
export function NoSurveysEmptyState({ canCreate }: { canCreate: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F5F5F7]">
        <FileText className="h-6 w-6 text-[#9CA3AF]" />
      </span>
      <h3 className="text-[16px] font-semibold text-[#1C1C1E]">아직 설문이 없습니다</h3>
      <p className="text-[13.5px] text-[#6E6E73]">첫 번째 설문을 만들어 보세요.</p>
      {canCreate && (
        <Link
          href="/surveys/create"
          className="mt-1 flex h-9 items-center gap-1.5 rounded-[9px] bg-[#2E4FCE] px-4 text-[13px] font-semibold text-white hover:bg-[#2743AE]"
        >
          <Plus className="h-4 w-4" />새 설문 만들기
        </Link>
      )}
    </div>
  );
}

/**
 * 그룹은 있는데 담긴 설문이 0건인 상태 (티켓 12).
 *
 * 이걸 「검색 결과가 없습니다」로 접으면 안 된다 — 검색어도 필터도 비어 있어서 그 화면의
 * 「초기화」 버튼이 아무 일도 하지 않는다(그룹 좁힘은 URL 소유라 필터 초기화로 안 풀린다).
 * 사용자는 빈 그룹 대신 고장난 필터를 보게 된다.
 */
export function EmptyGroupState() {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-[18px] bg-[#EEF2FF]">
        <FolderOpen className="h-6 w-6 text-[#2E4FCE]" />
      </span>
      <h3 className="text-[17px] font-semibold text-[#1C1C1E]">이 그룹에 담긴 설문이 없습니다</h3>
      <p className="max-w-[420px] text-[13.5px] leading-relaxed text-[#6E6E73]">
        위의 「설문 담기」로 미분류 설문을 넣거나, 설문 카드의 「그룹 이동」으로 단건씩 옮길 수
        있습니다.
      </p>
      <ShallowLink
        href="/surveys"
        className="mt-1 h-9 rounded-[9px] border border-[#E5E5EA] bg-white px-4 text-[13px] leading-9 font-medium text-[#374151] hover:bg-[#F5F5F7]"
      >
        전체 목록으로
      </ShallowLink>
    </div>
  );
}

/**
 * 빈 휴지통 (티켓 17).
 *
 * 「설문을 만들어보세요」(NoSurveysEmptyState)를 쓰지 않는 이유는 여기가 만드는 곳이 아니기
 * 때문이다. 삭제가 되돌릴 수 있는 일이라는 것과, 그럼에도 지금 되돌릴 것이 없다는 것을
 * 한 화면에서 말한다.
 */
export function EmptyDeletedState() {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-[18px] bg-[#F5F5F7]">
        <Trash2 className="h-6 w-6 text-[#9CA3AF]" />
      </span>
      <h3 className="text-[17px] font-semibold text-[#1C1C1E]">삭제된 설문이 없습니다</h3>
      <p className="max-w-[420px] text-[13.5px] leading-relaxed text-[#6E6E73]">
        삭제된 설문은 응답 데이터와 함께 보관되며 여기서 되돌릴 수 있습니다.
      </p>
    </div>
  );
}

/**
 * 「내 설문」에서 결과가 없는데 같은 조건으로 팀 전체에는 있는 상태 (0158).
 *
 * 「아직 설문이 없습니다」·「조건에 맞는 설문이 없습니다」로 접으면 남이 소유한 설문을 함께 맡는 팀원이
 * 설문이 사라졌다고 읽는다. 팀 전체에 몇 개 있는지와 한 번에 넘어가는 단추를 준다.
 */
export function MineEmptyState({
  teamWideTotal,
  onShowTeam,
}: {
  teamWideTotal: number;
  onShowTeam: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-24 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#F5F5F7]">
        <UsersRound className="h-6 w-6 text-[#9CA3AF]" />
      </span>
      <h3 className="text-[16px] font-semibold text-[#1C1C1E]">내 설문에는 없습니다</h3>
      <p className="text-[13.5px] text-[#6E6E73]">
        팀 전체에서 <span className="tabular-nums">{teamWideTotal.toLocaleString('ko-KR')}</span>
        개를 찾았습니다. 내가 소유하거나 참여자로 초대된 설문만 「내 설문」에 보입니다.
      </p>
      <button
        type="button"
        onClick={onShowTeam}
        className="mt-1 flex h-9 items-center rounded-[9px] border border-[#E5E5EA] bg-white px-4 text-[13px] font-semibold text-[#1C1C1E] hover:bg-[#F5F5F7]"
      >
        팀 전체 보기
      </button>
    </div>
  );
}
