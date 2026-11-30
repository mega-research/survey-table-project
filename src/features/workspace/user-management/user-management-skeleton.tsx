import { SkeletonBlock, SkeletonFrame, type SkeletonAppear } from '@/components/loading/skeleton-frame';

/**
 * 사용자 관리의 로딩 뼈대 — 머리·필터 줄·표(`user-management-view`)의 배치를 큰 덩어리로 흉내 낸다.
 * 로딩 경계와 화면 안 첫 로딩이 같은 조각을 쓴다.
 */
export function UserManagementSkeleton() {
  return (
    <SkeletonFrame label="사용자 목록을 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[1048px] space-y-6">
          <SkeletonBlock surface="page" className="h-4 w-24" />
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-2">
              <SkeletonBlock surface="page" className="h-7 w-32" />
              <SkeletonBlock surface="page" className="h-3.5 w-56" />
            </div>
            <SkeletonBlock surface="page" className="h-[38px] w-28 rounded-[9px]" />
          </div>
          <div className="flex items-center gap-2">
            <SkeletonBlock surface="page" className="h-[30px] w-64 rounded-lg" />
            <span className="flex-1" />
            <SkeletonBlock surface="page" className="h-8 w-[200px] rounded-lg" />
            <SkeletonBlock surface="page" className="h-8 w-36 rounded-lg" />
          </div>
          <div className="overflow-hidden rounded-[11px] border border-[#E5E5EA] bg-white">
            <div className="h-10 bg-[#F9FAFB]" />
            <UserRowBlocks />
          </div>
        </div>
      </div>
    </SkeletonFrame>
  );
}

/**
 * 표 줄 자리만의 뼈대 — 필터를 바꿔 다시 불러오는 동안 머리·필터·표 머리 줄은 그대로 두고 줄 자리만 채운다.
 * 화면 전체를 뼈대로 바꾸면 방금 고른 필터가 사라진다. 들어오는 동안의 뼈대와 같은 줄 모양이다.
 */
export function UserTableRowsSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="사용자 목록을 불러오는 중">
      <UserRowBlocks />
    </SkeletonFrame>
  );
}

function UserRowBlocks() {
  return (
    <>
      {Array.from({ length: 7 }, (_, index) => (
        <div key={index} className="flex items-center gap-4 border-t border-[#E5E5EA] px-5 py-3.5">
          <SkeletonBlock className="h-[30px] w-[30px] shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <SkeletonBlock className="h-3.5 w-28" />
            <SkeletonBlock className="h-3 w-48" />
          </div>
          <SkeletonBlock className="h-3.5 w-14" />
          <SkeletonBlock className="h-3.5 w-32" />
          <SkeletonBlock className="h-5 w-12 rounded-full" />
        </div>
      ))}
    </>
  );
}
