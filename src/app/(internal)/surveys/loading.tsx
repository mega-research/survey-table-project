import { SurveyScreenSkeleton } from './survey-screen-skeleton';

/**
 * 설문 화면(편집기·콘솔·미리보기·분석·생성)으로 오는 동안의 뼈대 — 설문 경계 관문 레이아웃(`[id]`)보다 위에 있어야
 * 첫 진입에 바로 뜬다. 모양은 대체 화면이 주소를 읽어 고른다(survey-screen-skeleton).
 */
export default function Loading() {
  return <SurveyScreenSkeleton />;
}
