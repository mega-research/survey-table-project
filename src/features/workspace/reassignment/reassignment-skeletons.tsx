import { SkeletonBlock, SkeletonFrame, type SkeletonAppear } from '@/components/loading/skeleton-frame';

/**
 * 재배치 센터의 로딩 뼈대 — 목록(`reassignment-view`: 요약 카드·두 탭·표)과 단건 재배치(`survey-reassign-view`).
 * 로딩 경계와 화면 안 첫 로딩이 같은 조각을 쓴다.
 */
export function ReassignmentSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="재배치 목록을 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[1048px] space-y-[18px]">
          <SkeletonBlock surface="page" className="h-4 w-20" />
          <div className="flex items-start justify-between">
            <div className="flex flex-col gap-2">
              <SkeletonBlock surface="page" className="h-7 w-32" />
              <SkeletonBlock surface="page" className="h-3.5 w-64" />
            </div>
            <SkeletonBlock surface="page" className="h-7 w-24 rounded-full" />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="flex flex-col gap-2 rounded-[10px] border border-[#E5E5EA] bg-white p-[15px]">
                <SkeletonBlock className="h-3 w-1/2" />
                <SkeletonBlock className="h-6 w-1/4" />
              </div>
            ))}
          </div>
          <SkeletonBlock surface="page" className="h-[38px] rounded-[10px]" />
          <div className="overflow-hidden rounded-xl border border-[#E5E5EA] bg-white">
            <div className="h-10 border-b border-[#E5E5EA] bg-[#F9FAFB]" />
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="flex items-center gap-4 border-b border-[#F1F1F4] px-4 py-[15px] last:border-b-0">
                <div className="flex flex-1 flex-col gap-1.5">
                  <SkeletonBlock className="h-3.5 w-40" />
                  <SkeletonBlock className="h-3 w-56" />
                </div>
                <SkeletonBlock className="h-3.5 w-[180px]" />
                <SkeletonBlock className="h-8 w-[120px] rounded-lg" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </SkeletonFrame>
  );
}

export function SurveyReassignSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="설문 재배치 정보를 불러오는 중">
      <div className="min-h-screen bg-[#F9FAFB] px-4 py-8">
        <div className="mx-auto max-w-[820px] space-y-[18px]">
          <SkeletonBlock surface="page" className="h-4 w-20" />
          <SkeletonBlock surface="page" className="h-7 w-2/3" />
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="space-y-4 rounded-[14px] border border-[#E5E5EA] bg-white p-6">
              <SkeletonBlock className="h-4 w-28" />
              <SkeletonBlock className="h-9 rounded-lg" />
              <SkeletonBlock className="h-9 rounded-lg" />
            </div>
          ))}
        </div>
      </div>
    </SkeletonFrame>
  );
}
