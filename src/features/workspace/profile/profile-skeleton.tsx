import { SkeletonBlock, SkeletonFrame, type SkeletonAppear } from '@/components/loading/skeleton-frame';

/**
 * 프로필의 로딩 뼈대 — 기본 정보·비밀번호 카드 둘(`profile-view`)의 배치를 큰 덩어리로 흉내 낸다.
 * 로딩 경계와 화면 안 첫 로딩이 같은 조각을 쓴다(지금의 빈 화면 + 작은 스피너 대신).
 */
export function ProfileSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="프로필을 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[720px] space-y-6">
          <SkeletonBlock surface="page" className="h-4 w-24" />
          <div className="flex flex-col gap-2">
            <SkeletonBlock surface="page" className="h-7 w-24" />
            <SkeletonBlock surface="page" className="h-3.5 w-56" />
          </div>
          <div className="space-y-5 rounded-[14px] border border-[#E5E5EA] bg-white p-6">
            <SkeletonBlock className="h-4 w-20" />
            <div className="flex items-center gap-4">
              <SkeletonBlock className="h-[72px] w-[72px] rounded-full" />
              <SkeletonBlock className="h-8 w-28 rounded-[9px]" />
            </div>
            <SkeletonBlock className="h-9 rounded-lg" />
            <div className="grid grid-cols-2 gap-4">
              <SkeletonBlock className="h-9 rounded-lg" />
              <SkeletonBlock className="h-9 rounded-lg" />
            </div>
          </div>
          <div className="space-y-5 rounded-[14px] border border-[#E5E5EA] bg-white p-6">
            <SkeletonBlock className="h-4 w-20" />
            <SkeletonBlock className="h-9 rounded-lg" />
            <div className="grid grid-cols-2 gap-4">
              <SkeletonBlock className="h-9 rounded-lg" />
              <SkeletonBlock className="h-9 rounded-lg" />
            </div>
          </div>
        </div>
      </div>
    </SkeletonFrame>
  );
}
