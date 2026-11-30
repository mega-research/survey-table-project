import { SkeletonBlock, SkeletonFrame, type SkeletonAppear } from '@/components/loading/skeleton-frame';

/**
 * 팀 관리 화면들의 로딩 뼈대 — 목록(`team-list-view`)·상세(`team-detail-view`)의 배치를 큰 덩어리로 흉내 낸다.
 * 로딩 경계와 화면 안 첫 로딩이 같은 조각을 쓴다 — 뼈대 → 내용 한 번만 바뀐다.
 */
export function TeamListSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="팀 목록을 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[1048px] space-y-6">
          <SkeletonBlock surface="page" className="h-4 w-24" />
          <div className="flex items-start justify-between">
            <SkeletonBlock surface="page" className="h-7 w-28" />
            <SkeletonBlock surface="page" className="h-[38px] w-24 rounded-[9px]" />
          </div>
          <SkeletonBlock surface="page" className="h-[92px] rounded-xl" />
          <div className="space-y-3">
            <SkeletonBlock surface="page" className="h-4 w-20" />
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }, (_, index) => (
                <div
                  key={index}
                  className="flex flex-col gap-2 rounded-xl border border-[#E5E5EA] bg-white p-[14px]"
                >
                  <SkeletonBlock className="h-[18px] w-3/5" />
                  <SkeletonBlock className="h-3 w-2/5" />
                  <SkeletonBlock className="h-3 w-1/3" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </SkeletonFrame>
  );
}

export function TeamDetailSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="팀 정보를 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[1048px] space-y-5">
          <SkeletonBlock surface="page" className="h-4 w-24" />
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-2">
              <SkeletonBlock surface="page" className="h-8 w-48" />
              <SkeletonBlock surface="page" className="h-3.5 w-64" />
            </div>
            <SkeletonBlock surface="page" className="h-[38px] w-28 rounded-[9px]" />
          </div>
          <MemberTableSkeleton rows={6} />
        </div>
      </div>
    </SkeletonFrame>
  );
}

function MemberTableSkeleton({ rows }: { rows: number }) {
  return (
    <div className="overflow-hidden rounded-[11px] border border-[#E5E5EA] bg-white">
      <div className="h-10 border-b border-[#E5E5EA] bg-[#F9FAFB]" />
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-4 border-t border-[#F1F1F4] px-5 py-3.5 first:border-t-0">
          <SkeletonBlock className="h-[30px] w-[30px] shrink-0 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <SkeletonBlock className="h-3.5 w-28" />
            <SkeletonBlock className="h-3 w-44" />
          </div>
          <SkeletonBlock className="h-3.5 w-24" />
          <SkeletonBlock className="h-6 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
