import { SkeletonBlock, SkeletonFrame } from '@/components/loading/skeleton-frame';

/**
 * 설문 목록의 로딩 뼈대 — 목록 화면의 배치(`survey-list-view`)를 큰 덩어리로 흉내 낸다.
 *
 * 화면 사이 이동(사이드바 「설문 목록」)의 로딩 경계가 화면 전체(`SurveyListSkeleton`)를, 목록 안 그룹·팀 전환이
 * 카드 자리만(`SurveyCardGridSkeleton`) 쓴다. 배치(폭·여백·격자)는 실제 화면과 같은 값이라 내용이 들어올 때
 * 덜컥거리지 않는다 — 실제 화면의 격자를 바꾸면 여기도 함께 바꾼다.
 */
export function SurveyListSkeleton() {
  return (
    <SkeletonFrame label="설문 목록을 불러오는 중">
      <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-[18px] px-9 py-[30px]">
        <div className="flex items-center justify-between gap-6">
          <SkeletonBlock surface="page" className="h-8 w-36" />
          <div className="flex items-center gap-2.5">
            <SkeletonBlock surface="page" className="h-[42px] w-28 rounded-[9px]" />
            <SkeletonBlock surface="page" className="h-[42px] w-40 rounded-[9px]" />
          </div>
        </div>
        <SurveyListBodyBlocks />
      </div>
    </SkeletonFrame>
  );
}

/**
 * 머리 아래(툴바 두 줄 + 카드 격자) — 화면 안 첫 로딩은 머리가 이미 서 있어 이 부분만 쓴다. 바깥 틀은 쓰는 쪽이 준다.
 */
export function SurveyListBodyBlocks() {
  return (
    <div className="flex flex-col gap-[18px]">
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <SkeletonBlock surface="page" className="h-10 flex-1 rounded-[10px]" />
          <SkeletonBlock surface="page" className="h-10 w-24 rounded-[10px]" />
          <SkeletonBlock surface="page" className="h-10 w-20 rounded-[10px]" />
          <SkeletonBlock surface="page" className="h-10 w-24 rounded-[10px]" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock surface="page" className="h-9 w-36 rounded-[10px]" />
          <SkeletonBlock surface="page" className="h-9 w-64 rounded-[10px]" />
        </div>
      </div>
      <SurveyCardGridSkeleton />
    </div>
  );
}

/** 카드 격자 뼈대 — 목록과 같은 격자(1·2·3열)에 카드 모양 여섯 장. 바깥 틀(낭독·지연)은 쓰는 쪽이 준다. */
export function SurveyCardGridSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className="flex flex-col gap-[11px] rounded-[14px] border border-[#E5E5EA] bg-white p-5"
        >
          <div className="flex items-start gap-2">
            <SkeletonBlock className="h-10 w-10 shrink-0 rounded-[10px]" />
            <div className="flex flex-1 flex-col gap-1.5 pt-0.5">
              <SkeletonBlock className="h-4 w-4/5" />
              <SkeletonBlock className="h-4 w-1/2" />
            </div>
          </div>
          <SkeletonBlock className="h-3.5 w-2/5" />
          <div className="h-7" />
          <div className="flex items-center justify-between">
            <SkeletonBlock className="h-3 w-1/4" />
            <SkeletonBlock className="h-6 w-14 rounded-full" />
          </div>
          <div className="flex gap-1.5 pt-1.5">
            {Array.from({ length: 4 }, (_, action) => (
              <SkeletonBlock key={action} className="h-9 flex-1 rounded-[9px]" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
