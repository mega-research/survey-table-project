import { ReassignmentSkeleton } from '@/features/workspace/reassignment/reassignment-skeletons';

/** 재배치 센터로 오는 동안의 뼈대. 단건 재배치는 surveys/[surveyId]/loading 이 더 가까운 경계라 그쪽이 뜬다. */
export default function Loading() {
  return <ReassignmentSkeleton />;
}
