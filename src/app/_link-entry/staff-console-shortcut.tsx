import Link from 'next/link';

import { UserCheck } from 'lucide-react';

import { buttonVariants } from '@/components/ui/button';

/**
 * 링크 입구(클라이언트 · 외주 실사)의 직원 바로가기 — 시안 `pencil/링크입구_직원바로가기_와이어플로우.pen`.
 *
 * 그릴지는 서버가 정한다(`loadStaffConsoleShortcut` — 내부·활성 계정 + 그 설문의 현황 권한). 이 조각은
 * 받은 재료를 그리기만 하고, 재료가 없으면 입구가 아예 부르지 않는다 — 고객사·외주 화면에는 흔적이 없다.
 *
 * 주 버튼(「들어가기」)과 헷갈리지 않게 연한 테두리 버튼으로 둔다. 이동이라 `<button>` 이 아니라 링크다 —
 * 보이는 글자가 곧 접근 이름이고, 아이콘은 장식이라 읽지 않는다.
 */
export function StaffConsoleShortcut({ href, account }: { href: string; account: string }) {
  return (
    <div className="mt-[22px] flex flex-col gap-3">
      <div className="flex items-center gap-2.5">
        <span className="h-px flex-1 bg-[#E5E7EB]" aria-hidden="true" />
        <span className="text-[12px] text-[#6B7280]">담당자 계정</span>
        <span className="h-px flex-1 bg-[#E5E7EB]" aria-hidden="true" />
      </div>
      <Link
        href={href}
        className={buttonVariants({
          variant: 'outline',
          className:
            'h-11 w-full gap-2 rounded-[10px] border-[#C7D2FE] bg-[#F5F7FF] text-[14px] font-semibold text-[#2E4FCE] shadow-none hover:border-[#A5B4FC] hover:bg-[#EEF2FF]',
        })}
      >
        <UserCheck className="h-4 w-4" aria-hidden="true" />
        담당자 계정 - 현황페이지로 가기
      </Link>
      <p className="text-center text-[12px] leading-[1.5] break-all text-[#6B7280]">
        {account} 로 로그인됨 · 이 설문을 관리하는 계정에만 보입니다
      </p>
    </div>
  );
}
