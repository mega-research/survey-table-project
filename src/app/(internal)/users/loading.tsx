import { UserManagementSkeleton } from '@/features/workspace/user-management/user-management-skeleton';

/** 사용자 관리로 오는 동안의 뼈대(화면 사이 이동 로딩). */
export default function Loading() {
  return <UserManagementSkeleton />;
}
