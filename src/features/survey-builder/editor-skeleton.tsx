import { SkeletonBlock, SkeletonFrame, type SkeletonAppear } from '@/components/loading/skeleton-frame';

/**
 * 설문 편집기의 로딩 뼈대 — 머리글과 세 칸(질문 생성 · 설문 편집 · 설정, 편집 페이지)의 배치를 큰 덩어리로 흉내 낸다.
 *
 * 카드 「수정」으로 들어오는 동안(설문 화면 로딩 경계)과 편집 페이지가 설문을 처음 불러오는 동안(종전의 화면 가운데
 * 큰 원)이 같은 조각을 쓴다 — 뼈대 → 편집기 한 번만 바뀐다.
 */
export function EditorSkeleton({ appear }: { appear?: SkeletonAppear } = {}) {
  return (
    <SkeletonFrame {...(appear ? { appear } : {})} label="설문을 불러오는 중">
      <div className="min-h-screen bg-gray-50">
        <div className="border-b border-gray-200 bg-white px-6 py-4">
          <div className="mx-auto flex max-w-7xl items-center justify-between">
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-8 w-24 rounded-md" />
              <SkeletonBlock className="h-7 w-80" />
            </div>
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-8 w-28 rounded-md" />
              <SkeletonBlock className="h-8 w-16 rounded-md" />
              <SkeletonBlock className="h-8 w-16 rounded-md" />
              <SkeletonBlock className="h-8 w-16 rounded-md" />
            </div>
          </div>
        </div>
        <div className="grid w-full grid-cols-[280px_1fr_280px] gap-6 p-6">
          <div className="flex h-[calc(100vh-140px)] flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4">
            <SkeletonBlock className="h-8 rounded-md" />
            {Array.from({ length: 7 }, (_, index) => (
              <SkeletonBlock key={index} className="h-10 rounded-md" />
            ))}
          </div>
          <div className="flex h-[calc(100vh-140px)] flex-col gap-4 rounded-xl border border-gray-200 bg-white p-6">
            <SkeletonBlock className="h-8 w-60 rounded-md" />
            <SkeletonBlock className="h-5 w-40" />
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="space-y-2.5 rounded-xl border border-gray-200 p-6">
                <SkeletonBlock className="h-4 w-1/3" />
                <SkeletonBlock className="h-3.5 w-4/5" />
                <SkeletonBlock className="h-3.5 w-3/5" />
              </div>
            ))}
          </div>
          <div className="flex h-[calc(100vh-140px)] flex-col gap-4 rounded-xl border border-gray-200 bg-white p-6">
            <SkeletonBlock className="h-5 w-14" />
            {Array.from({ length: 6 }, (_, index) => (
              <SkeletonBlock key={index} className="h-9 rounded-md" />
            ))}
          </div>
        </div>
      </div>
    </SkeletonFrame>
  );
}
