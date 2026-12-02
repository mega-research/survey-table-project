import { SurveyReassignSkeleton } from '@/features/workspace/reassignment/reassignment-skeletons';

/** 단건 재배치로 오는 동안의 뼈대 — 없으면 바깥 reassignment/loading(목록 모양)이 뜬다. */
export default function Loading() {
  return <SurveyReassignSkeleton />;
}
