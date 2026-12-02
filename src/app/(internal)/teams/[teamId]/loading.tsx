import { TeamDetailSkeleton } from '@/features/workspace/team-management/team-skeletons';

/** 팀 상세로 오는 동안의 뼈대 — 없으면 바깥 teams/loading(목록 모양)이 상세에 뜬다. */
export default function Loading() {
  return <TeamDetailSkeleton />;
}
