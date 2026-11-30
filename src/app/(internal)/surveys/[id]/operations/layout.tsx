import { notFound } from 'next/navigation';

import { eq } from 'drizzle-orm';

import { db } from '@/db';
import { surveyDocuments, teams, users } from '@/db/schema';
import { OperationsPageHeader } from '@/features/operations/operations-page-header';
import { internalOperationsBase } from '@/utils/operations-paths';
import { OperationsTabStrip } from '@/features/operations/operations-tab-strip';
import { ShareSettingsButton } from '@/features/survey-builder/sharing/share-settings-button';
import { requirePageUser } from '@/lib/auth/require-page-user';
import { getControlState } from '@/server/operations/services/control';
import { loadPageSurveyCapabilities } from '@/server/page-survey-access';
import { getSurveyById } from '@/server/survey-builder/services/survey-read';

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}

/**
 * `/surveys/[id]/operations/*` 공통 레이아웃.
 *
 * - 헤더(목록으로 + 제목 + 새로고침/편집)와 탭 스트립을 한 번만 렌더링.
 * - survey 존재 확인 + soft-delete 차단도 layout 단에서 일괄 처리.
 * - 하위 page.tsx 는 main 영역만 책임.
 */
export default async function OperationsLayout({ children, params }: LayoutProps) {
  const { id: surveyId } = await params;
  const survey = await getSurveyById(surveyId);
  if (!survey || survey.deletedAt) notFound();
  // 관문은 상위 `[id]` 레이아웃이 survey.view 로 이미 졌다 — 여기서 다시 묻지 않고
  // 헤더·탭이 무엇을 그릴지 정할 판정 결과만 읽는다. 화면이 스스로 판정을 복제하지 않도록
  // 불리언이 아니라 capability 집합을 그대로 넘긴다.
  // 세션을 잃었으면 오류 화면 대신 원래 경로를 실어 로그인으로 보낸다(requirePageUser — hotfix 이식)
  const viewer = await requirePageUser();
  const [control, capabilities, documentRows, ownerRows, teamRows] = await Promise.all([
    getControlState(surveyId),
    // `[id]` 레이아웃의 관문이 같은 요청에서 이미 판정했다 — 요청 단위 캐시가 그 결과를 돌려준다.
    loadPageSurveyCapabilities(viewer, surveyId),
    // 조사표가 붙은 설문에서만 '문항 수요' 탭을 낸다 — 다른 설문에는 쓸 일이 없다.
    db
      .select({ id: surveyDocuments.id })
      .from(surveyDocuments)
      .where(eq(surveyDocuments.surveyId, surveyId))
      .limit(1),
    // 헤더 「공유」 모달의 소유자·소유 팀 표기 — 설문 카드가 목록 행에서 읽는 것과 같은 두 이름.
    survey.ownerUserId
      ? db.select({ name: users.name }).from(users).where(eq(users.id, survey.ownerUserId)).limit(1)
      : Promise.resolve([]),
    survey.teamId
      ? db.select({ name: teams.name }).from(teams).where(eq(teams.id, survey.teamId)).limit(1)
      : Promise.resolve([]),
  ]);
  // 위에서 설문 존재를 확인했으므로 null 은 그 사이 삭제된 극단 케이스 — 404 로 접는다.
  if (!control) notFound();

  return (
    <div className="min-h-screen bg-gray-50">
      <OperationsPageHeader
        surveyId={surveyId}
        // 머리는 카드 제목(관리용 이름)을 보인다 — 없으면 설문지 제목(0140).
        surveyTitle={survey.cardTitle ?? survey.title}
        capabilities={capabilities}
        control={control}
        shareAction={
          <ShareSettingsButton
            surveyId={surveyId}
            surveyTitle={survey.cardTitle ?? survey.title}
            visibility={survey.visibility}
            canManageAccess={capabilities.has('survey.manageAccess')}
            currentOwnerName={ownerRows[0]?.name ?? null}
            currentOwnerUserId={survey.ownerUserId}
            ownerTeamName={teamRows[0]?.name ?? null}
          />
        }
      />
      <OperationsTabStrip
        basePath={internalOperationsBase(surveyId)}
        capabilities={capabilities}
        hasSurveyDocument={documentRows.length > 0}
      />
      {children}
    </div>
  );
}
