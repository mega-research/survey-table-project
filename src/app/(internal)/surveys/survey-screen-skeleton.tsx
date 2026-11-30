'use client';

import { usePathname } from 'next/navigation';

import { SkeletonBlock, SkeletonFrame } from '@/components/loading/skeleton-frame';
import { ConsoleSkeleton } from '@/features/operations/console-skeleton';
import { SurveyListSkeleton } from '@/features/survey-builder/survey-list/survey-list-skeleton';
import { EditorSkeleton } from '@/features/survey-builder/editor-skeleton';

/**
 * 설문 화면으로 오는 동안의 뼈대 — 주소로 모양을 고른다(화면 사이 이동 로딩 티켓 02).
 *
 * 설문 화면(`[id]`)의 레이아웃은 설문 경계 관문을 먼저 기다린다. 그 위에서 대체 화면을 보이려면 경계가 `surveys/` 폴더에
 * 있어야 하는데, 그 경계는 편집기·콘솔·미리보기·분석·생성을 모두 감싼다 — 그래서 대체 화면이 새 주소를 읽어 고른다.
 * Next 16.4.6 은 미리 받은 경계로 이동을 바로 확정하며 그때 주소가 새 주소다(PRD 「Implementation Decisions」 확인 결과).
 * 목록은 `(list)` 경계가 더 가까워 보통 그쪽이 뜨지만, 이 경계가 목록 주소로 뜨는 경우에도 같은 모양을 그린다.
 */
export function SurveyScreenSkeleton() {
  const kind = surveyScreenSkeletonKind(usePathname() ?? '');
  switch (kind) {
    case 'list':
      return <SurveyListSkeleton />;
    case 'editor':
      return <EditorSkeleton />;
    case 'console-table':
      return <ConsoleSkeleton body="table" />;
    case 'console':
      return <ConsoleSkeleton body="overview" />;
    case 'other':
      return <PlainPageSkeleton />;
  }
}

export type SurveyScreenSkeletonKind = 'list' | 'editor' | 'console' | 'console-table' | 'other';

/** 주소 → 뼈대 모양. 순수 함수라 따로 시험한다. */
export function surveyScreenSkeletonKind(pathname: string): SurveyScreenSkeletonKind {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] !== 'surveys') return 'other';
  if (parts.length === 1) return 'list';
  const [, , section, tab] = parts;
  if (section === 'edit') return 'editor';
  if (section === 'operations') {
    return tab === 'contacts' || tab === 'profiles' ? 'console-table' : 'console';
  }
  return 'other';
}

/** 미리보기·분석·생성처럼 따로 모양을 두지 않은 설문 화면 — 머리 줄과 본문 판 하나. */
function PlainPageSkeleton() {
  return (
    <SkeletonFrame>
      <div className="min-h-screen bg-gray-50">
        <div className="border-b border-gray-200 bg-white px-6 py-4">
          <div className="mx-auto flex max-w-7xl items-center gap-3">
            <SkeletonBlock className="h-8 w-24 rounded-md" />
            <SkeletonBlock className="h-6 w-72" />
          </div>
        </div>
        <div className="mx-auto max-w-7xl px-6 py-8">
          <SkeletonBlock surface="page" className="h-[60vh] rounded-xl" />
        </div>
      </div>
    </SkeletonFrame>
  );
}
