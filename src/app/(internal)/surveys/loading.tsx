import { SurveyScreenSkeleton } from './survey-screen-skeleton';

/**
 * 설문 생성처럼 설문 하나의 화면이 아닌 `surveys` 아래 화면으로 오는 동안의 뼈대. 설문 하나의 화면(편집기·콘솔·미리보기·
 * 분석)은 더 가까운 `(survey)/loading.tsx` 가, 목록은 `(list)/loading.tsx` 가 맡는다. 모양은 대체 화면이 주소를 읽어 고른다.
 */
export default function Loading() {
  return <SurveyScreenSkeleton />;
}
