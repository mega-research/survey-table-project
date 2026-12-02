import { SurveyListSkeleton } from '@/features/survey-builder/survey-list/survey-list-skeleton';

/** 설문 목록으로 오는 동안의 뼈대 — 목록 페이지만 감싼다(라우트 그룹 (list)). surveys 폴더에 두면 카드 → 콘솔 이동에도 목록 뼈대가 뜬다. */
export default function Loading() {
  return <SurveyListSkeleton />;
}
