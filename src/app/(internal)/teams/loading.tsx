import { TeamListSkeleton } from '@/features/workspace/team-management/team-skeletons';

/** 팀 관리로 오는 동안의 뼈대(화면 사이 이동 로딩). 상세는 [teamId]/loading 이 더 가까운 경계라 그쪽이 뜬다. */
export default function Loading() {
  return <TeamListSkeleton />;
}
