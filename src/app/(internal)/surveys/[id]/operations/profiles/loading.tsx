import { ConsoleBodySkeleton } from '@/features/operations/console-skeleton';

/** 표 화면으로 오는 동안의 본문 뼈대 — 머리글·탭은 운영 레이아웃이 그대로 그린다(콘솔 탭 사이 이동 로딩). */
export default function Loading() {
  return <ConsoleBodySkeleton shape="table" />;
}
