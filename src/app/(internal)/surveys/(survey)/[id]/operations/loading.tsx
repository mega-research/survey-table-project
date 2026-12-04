import { ConsoleBodySkeleton } from '@/features/operations/console-skeleton';

/**
 * 콘솔 탭 사이 이동의 뼈대 — 운영 레이아웃(머리글·탭) 아래 본문만. 머리글·탭은 경계 밖이라 그대로 남아 다른 탭을
 * 바로 또 누를 수 있다. 조사 대상·응답 내역은 자기 폴더의 표 모양 경계가 더 가깝다.
 */
export default function Loading() {
  return <ConsoleBodySkeleton shape="overview" />;
}
