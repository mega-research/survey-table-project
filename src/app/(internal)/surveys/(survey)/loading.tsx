import { SurveyScreenSkeleton } from '../survey-screen-skeleton';

/**
 * 설문 하나의 화면(편집기·콘솔·미리보기·분석)으로 오는 동안의 뼈대 — 주소로 모양을 고른다.
 *
 * 이 경계가 `[id]` **위**(라우트 그룹)에 있는 것이 요점이다. Next 는 목록의 카드 링크를 미리 받을 때 새 하위 트리를 첫
 * 경계까지 렌더하는데, 경계가 `[id]` 아래(콘솔 탭 본문 경계)에서야 나오면 `[id]` 관문과 운영 레이아웃(설문·집계·문서·팀 조회)이
 * 화면에 보이는 카드마다 미리 돈다(Codex 리뷰). 여기서 멈추면 미리 받기는 이 뼈대만 가져간다.
 */
export default function Loading() {
  return <SurveyScreenSkeleton />;
}
