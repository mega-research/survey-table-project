import { SkeletonBlock, SkeletonFrame } from '@/components/loading/skeleton-frame';

/**
 * 운영 콘솔의 로딩 뼈대 — 머리글(`operations-page-header`)·탭 줄(`operations-tab-strip`)·본문의 배치를 큰 덩어리로 흉내 낸다.
 *
 * 설문 화면 첫 진입(카드 「현황」)은 머리글·탭까지 통째(`ConsoleSkeleton`)를, 콘솔 탭 사이 이동은 머리글·탭이 그대로라
 * 본문만(`ConsoleBodySkeleton`) 쓴다. 본문은 둘이다 — 현황 모양(제목·지표 줄·차트 판)과 표 모양(조사 대상·응답 내역).
 */
export type ConsoleBodyShape = 'overview' | 'table';

export function ConsoleSkeleton({ body }: { body: ConsoleBodyShape }) {
  return (
    <SkeletonFrame label="운영 콘솔을 불러오는 중">
      <div className="min-h-screen bg-gray-50">
        <div className="border-b border-gray-200 bg-white px-6 py-4">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-8 w-24 rounded-md" />
              <SkeletonBlock className="h-6 w-80" />
            </div>
            <div className="flex items-center gap-3">
              <SkeletonBlock className="h-8 w-20 rounded-md" />
              <SkeletonBlock className="h-8 w-16 rounded-md" />
              <SkeletonBlock className="h-8 w-20 rounded-md" />
            </div>
          </div>
        </div>
        <div className="border-b border-gray-200 bg-white">
          <div className="mx-auto flex max-w-7xl gap-7 px-6 py-3.5">
            {[72, 64, 72, 40, 64, 40].map((width, index) => (
              <SkeletonBlock key={index} className="h-[18px]" style={{ width }} />
            ))}
          </div>
        </div>
        <ConsoleBodyBlocks shape={body} />
      </div>
    </SkeletonFrame>
  );
}

/** 콘솔 탭 사이 이동 — 머리글·탭은 운영 레이아웃이 그대로 그리고 있으니 본문만. */
export function ConsoleBodySkeleton({ shape }: { shape: ConsoleBodyShape }) {
  return (
    <SkeletonFrame label="탭 내용을 불러오는 중">
      <ConsoleBodyBlocks shape={shape} />
    </SkeletonFrame>
  );
}

function ConsoleBodyBlocks({ shape }: { shape: ConsoleBodyShape }) {
  if (shape === 'table') {
    return (
      <div className="mx-auto max-w-7xl px-6 py-8">
        <div className="mb-4 flex items-end justify-between">
          <div className="flex flex-col gap-2">
            <SkeletonBlock surface="page" className="h-6 w-40" />
            <SkeletonBlock surface="page" className="h-3.5 w-20" />
          </div>
          <div className="flex gap-2">
            <SkeletonBlock surface="page" className="h-9 w-24 rounded-md" />
            <SkeletonBlock surface="page" className="h-9 w-20 rounded-md" />
          </div>
        </div>
        <div className="space-y-4 rounded-xl border border-gray-200 bg-white px-5 py-4">
          <div className="flex gap-2">
            <SkeletonBlock className="h-10 w-[180px] rounded-md" />
            <SkeletonBlock className="h-10 w-36 rounded-md" />
          </div>
          <div className="overflow-hidden rounded border border-gray-200">
            <div className="h-8 bg-slate-50" />
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className="flex items-center gap-6 border-t border-slate-100 px-3 py-2.5">
                <SkeletonBlock className="h-3.5 w-12" />
                <SkeletonBlock className="h-3.5 w-40" />
                <SkeletonBlock className="h-3.5 w-16" />
                <SkeletonBlock className="h-3.5 w-24" />
                <SkeletonBlock className="h-3.5 w-12" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-7xl space-y-4 px-6 py-8">
      <div className="flex flex-col gap-2">
        <SkeletonBlock surface="page" className="h-6 w-28" />
        <SkeletonBlock surface="page" className="h-3.5 w-56" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="space-y-2 rounded-xl border border-gray-200 bg-white px-4 py-3">
            <SkeletonBlock className="h-3 w-1/2" />
            <SkeletonBlock className="h-6 w-3/4" />
          </div>
        ))}
      </div>
      <div className="space-y-3 rounded-xl border border-gray-200 bg-white px-5 py-4">
        <SkeletonBlock className="h-4 w-24" />
        <SkeletonBlock className="h-44" />
      </div>
    </div>
  );
}
