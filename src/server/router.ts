import { analytics } from '@/server/analytics/procedures/analytics';
import { auth } from '@/server/auth/procedures/auth';
import { users } from '@/server/auth/procedures/users';
import { assignments } from '@/server/contacts/procedures/assignments';
import { attempts } from '@/server/contacts/procedures/attempts';
import { attrs } from '@/server/contacts/procedures/attrs';
import { attrValues } from '@/server/contacts/procedures/attr-values';
import { columns } from '@/server/contacts/procedures/columns';
import { fieldworkShares } from '@/server/contacts/procedures/fieldwork-shares';
import { idLists } from '@/server/contacts/procedures/id-lists';
import { priorAnswers } from '@/server/contacts/procedures/prior-answers';
import { resultCodes } from '@/server/contacts/procedures/result-codes';
import { targets } from '@/server/contacts/procedures/targets';
import { uploads } from '@/server/contacts/procedures/uploads';
import { transfer } from '@/server/library/procedures/library-transfer';
import { questionCategories } from '@/server/library/procedures/question-categories';
import { savedCells } from '@/server/library/procedures/saved-cells';
import { savedLookups } from '@/server/library/procedures/saved-lookups';
import { savedQuestions } from '@/server/library/procedures/saved-questions';
import { anchors } from '@/server/survey-document/procedures/anchors';
import { documents } from '@/server/survey-document/procedures/documents';
import { groups } from '@/server/survey-builder/procedures/groups';
import { lookups } from '@/server/survey-builder/procedures/lookups';
import { publicRead } from '@/server/survey-builder/procedures/public-read';
import { publish } from '@/server/survey-builder/procedures/publish';
import { questions } from '@/server/survey-builder/procedures/questions';
import { read } from '@/server/survey-builder/procedures/read';
import { save } from '@/server/survey-builder/procedures/save';
import { surveys } from '@/server/survey-builder/procedures/surveys';
import { testSample } from '@/server/survey-builder/procedures/test-sample';
import { billing } from '@/server/mail/procedures/billing';
import { billingShares } from '@/server/mail/procedures/billing-shares';
import { billingSettlements } from '@/server/mail/procedures/billing-settlements';
import { campaigns } from '@/server/mail/procedures/campaigns';
import { preview } from '@/server/mail/procedures/preview';
import { templates } from '@/server/mail/procedures/templates';
import { unsubscribe } from '@/server/mail/procedures/unsubscribe';
import { fileCleanup } from '@/server/media/procedures/file-cleanup';
import { media } from '@/server/media/procedures/media';
import { control } from '@/server/operations/procedures/control';
import { profileColumns } from '@/server/operations/procedures/profile-columns';
import { progress } from '@/server/operations/procedures/progress';
import { scaleMean } from '@/server/operations/procedures/scale-mean';
import { quota } from '@/server/quota/procedures/quota';
import { billing as smsBilling } from '@/server/sms/procedures/billing';
import { senders as smsSenders } from '@/server/sms/procedures/senders';
import { campaigns as smsCampaigns } from '@/server/sms/procedures/campaigns';
import { optout as smsOptout } from '@/server/sms/procedures/optout';
import { single as smsSingle } from '@/server/sms/procedures/single';
import { templates as smsTemplates } from '@/server/sms/procedures/templates';
import { fieldwork } from '@/server/workspace/procedures/fieldwork';
import { accessLinkSession } from '@/server/workspace/procedures/access-link-session';
import { accessLinks } from '@/server/workspace/procedures/access-links';
import { fieldworkOrgs } from '@/server/workspace/procedures/fieldwork-orgs';
import { guests } from '@/server/workspace/procedures/guests';
import { members } from '@/server/workspace/procedures/members';
import { ownership } from '@/server/workspace/procedures/ownership';
import { participants } from '@/server/workspace/procedures/participants';
import { personalMarks } from '@/server/workspace/procedures/personal-marks';
import { reassignment } from '@/server/workspace/procedures/reassignment';
import { sharing } from '@/server/workspace/procedures/sharing';
import { surveyGroups } from '@/server/workspace/procedures/survey-groups';
import { teams } from '@/server/workspace/procedures/teams';
import { duplicate } from '@/server/survey-response/procedures/duplicate';
import { edit } from '@/server/survey-response/procedures/edit';
import { lifecycle } from '@/server/survey-response/procedures/lifecycle';
import { manage } from '@/server/survey-response/procedures/manage';
import { response } from '@/server/survey-response/procedures/response';

import { health } from '@/server/health';

export const router = {
  health,
  library: {
    savedQuestions,
    savedLookups,
    savedCells,
    questionCategories,
    transfer,
  },
  surveyBuilder: {
    surveys,
    save,
    publish,
    questions,
    groups,
    read,
    publicRead,
    lookups,
    testSample,
  },
  surveyDocument: {
    documents,
    anchors,
  },
  auth: {
    ...auth,
    users,
  },
  media: {
    ...media,
    fileCleanup,
  },
  analytics,
  contacts: {
    targets,
    columns,
    uploads,
    attempts,
    resultCodes,
    attrs,
    attrValues,
    idLists,
    priorAnswers,
    assignments,
    fieldworkShares,
  },
  mail: {
    templates,
    preview,
    campaigns,
    billing: {
      ...billing,
      shares: billingShares,
      settlements: billingSettlements,
    },
    unsubscribe,
  },
  sms: {
    templates: smsTemplates,
    campaigns: smsCampaigns,
    optout: smsOptout,
    single: smsSingle,
    billing: smsBilling,
    senders: smsSenders,
  },
  surveyResponse: {
    response,
    lifecycle,
    duplicate,
    edit,
    manage,
  },
  operations: {
    progress,
    profileColumns,
    control,
    scaleMean,
  },
  quota,
  workspace: {
    teams,
    members,
    // 설문 그룹. surveyBuilder.groups(문항 그룹)와 이름이 겹치지 않게 키를 길게 쓴다.
    surveyGroups,
    // 재배치 센터 — 팀을 잃은 사람·설문의 인박스 (슈퍼어드민 전용).
    reassignment,
    // 공유 설정 — 공개 범위 (.pen FLOW 4-2). 실사 블록은 티켓 24.
    sharing,
    // 개인 표시 — 즐겨찾기(설문 즐겨찾기·태그 티켓 06). 나에게만 보이는 정리 표시, 내 태그는 티켓 07.
    personalMarks,
    // 설문 참여자 — 팀 경계를 넘는 유일한 접근 경로 (.pen FLOW 4-2, 티켓 18).
    participants,
    // 클라이언트(게스트) 부여 + 현황 탭 화이트리스트 (.pen FLOW 4-2, 티켓 21).
    guests,
    // 소유권 이전 · 승계 제안 (.pen FLOW 4-4·9-3, 티켓 19).
    ownership,
    // 실사 업체 — 외주 실사 인력의 소속 경계 (.pen FLOW 10-4, 티켓 24). 슈퍼어드민 전용.
    fieldworkOrgs,
    // 설문 실사 초대 — 개인 단위 (.pen FLOW 4-2 실사 블록, 티켓 25).
    // ADR-0026 이 이 모델을 대체하며, 철거는 링크 모델이 동작한 뒤 한 번에 한다.
    fieldwork,
    // 링크(외주 실사 · 클라이언트) — 계정이 아니라 설문당 접속 수단 (.pen FLOW 10-2,
    // ADR-0026·0029). 여섯 표면 전부 survey.manageAccess 다 — 비밀번호를 읽는 것이 곧 접근
    // 수단을 얻는 것이다. 종류는 입력으로 받는다(기본값 없는 필수).
    accessLinks,
    // 링크 세션 — **링크를 받은 외부인이 부르는 pub 표면**이다(.pen FLOW 10-3). 위 관리
    // 표면과 청중이 정반대라 그룹을 갈라 둔다: 섞으면 「로그인 없이 열린다」가 코드에서
    // 읽히지 않는다. 종류별로 표면 쌍이 따로다(로그가 적는 것이 RPC 이름이다).
    accessLinkSession,
  },
};

export type AppRouter = typeof router;
