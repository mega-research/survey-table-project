/**
 * 외주 실사 링크 procedure (ADR-0026, .pen FLOW 10-2 실사 블록의 「외주」 세그먼트).
 *
 * **관문이 목록을 뺀 모든 표면에서 `survey.manageAccess` 다** — 소유자·소유 팀 팀장·슈퍼어드민.
 * 참여자·게스트 블록이 「추가는 `survey.invite`, 해제는 `survey.manageAccess`」로 갈린 것과
 * **일부러 다르다.** 목록(`list`)만 `survey.invite` 다 — 아래 `list` 주석.
 *
 * 저쪽이 `survey.invite` 인 이유는 그것이 **계정 있는 사람**을 지목하는 일이라서다 — 되돌리기
 * 쉽고 누가 누구를 초대했는지 행으로 남는다. 반면 공유 비밀번호는 한 번 읽히면 회수 수단이
 * 비밀번호 변경뿐이고, **읽는 것 자체가 곧 접근 수단을 얻는 것**이다. 열람 권한만 있는 팀원에게
 * 그 값을 열면 외부로 나가는 열쇠가 그 손에서 만들어진다.
 *
 * `list` 와 `revealPassword` 를 가른 것도 같은 축이다. 목록 응답에 평문을 실으면 캐시·로그·RSC
 * payload 로 번지고 「누가 언제 읽었는가」가 남지 않는다 — 따로 두면 rpc-logging 이 호출 한 줄을
 * 기록한다(별도 감사 테이블은 만들지 않는다. 게스트 부여도 감사 테이블이 없다).
 */
import { ORPCError } from '@orpc/server';

import { authed } from '@/server/orpc';
import { assertSurveyCapabilityRpc } from '@/server/rpc-survey-access';
import { loadSurveyCapabilities } from '@/server/survey-access';
import {
  AccessLinkView,
  ClientResponseColumnsOutput,
  IssuedAccessLinkOutput,
  RevealedAccessLinkPasswordOutput,
  SurveyAccessLinksOutput,
  WorkspaceActionOutput,
} from '@/shared/contracts/workspace-io';

import {
  AccessLinkAlreadyIssuedError,
  AccessLinkNotFoundError,
  AccessLinkTargetInput,
  ClientResponseColumnNotAllowedError,
  ClientResponseColumnsConflictError,
  ClientResponseColumnsInput,
  IssueAccessLinkInput,
  ResetAccessLinkPasswordInput,
  SetAccessLinkLabelInput,
  SetClientLinkTabInput,
  SetClientResponseColumnsInput,
  SurveyAccessLinkInput,
} from '../domain/access-link';
import * as svc from '../services/access-links';

/**
 * 도메인 에러 → RPC 코드.
 *
 * 중복은 CONFLICT(입력은 옳고 지금 상태와 부딪힌다), 미존재는 NOT_FOUND — 게스트·참여자 쪽과
 * 같은 분류다. 문자열 Error 로 던지면 rpc-error-policy 가 500 으로 마스킹해, 정확히 거부된
 * 요청이 화면에는 「내부 오류」로 보인다.
 */
function rethrowLinkError(err: unknown): never {
  if (err instanceof AccessLinkAlreadyIssuedError) {
    throw new ORPCError('CONFLICT', { message: err.message });
  }
  if (err instanceof AccessLinkNotFoundError) {
    throw new ORPCError('NOT_FOUND', { message: err.message });
  }
  // 낡은 화면의 열 저장 — 화면이 이 코드로 새로 불러온다.
  if (err instanceof ClientResponseColumnsConflictError) {
    throw new ORPCError('CONFLICT', { message: err.message });
  }
  if (err instanceof ClientResponseColumnNotAllowedError) {
    throw new ORPCError('BAD_REQUEST', { message: err.message });
  }
  throw err;
}

/**
 * 이 설문의 그 종류 열린 링크 목록 — 발급 순, 순번 포함. 평문 비밀번호는 실리지 않는다.
 * 외주 링크는 업체 수만큼, 클라이언트 링크는 0~1개다(fieldwork-multi-company 티켓 02).
 *
 * **읽기는 `survey.invite` 다**(2026-12-03 사용자 지시) — 참여자 목록과 같은 관문이라, 공유 설정
 * 모달을 여는 내부인(참여자 — 사내 실사원 포함)이 클라이언트·외주 블록에서 「불러오지 못했다」에
 * 막히지 않는다. 여기 실리는 것은 주소·이름표·담당 범위 인원뿐이고 주소만으로는 비밀번호 화면까지만
 * 열린다. 열쇠가 되는 평문 비밀번호는 `revealPassword`(manageAccess)에만 있다 — 그래서 목록을
 * 넓혀도 외부로 나가는 열쇠를 만들 수 있는 사람은 그대로다. `canManage` 가 화면의 버튼을 잠근다.
 */
const list = authed
  .input(SurveyAccessLinkInput)
  .output(SurveyAccessLinksOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.invite');
    const [links, surveyBlock, capabilities] = await Promise.all([
      svc.listAccessLinks(input.surveyId, input.kind),
      svc.getAccessLinkSurveyBlock(input.surveyId, input.kind),
      loadSurveyCapabilities(context.user, input.surveyId),
    ]);
    return { links, canManage: capabilities.has('survey.manageAccess'), surveyBlock };
  });

/** 발급 — 자동 생성 비밀번호를 **이때 한 번** 평문으로 함께 돌려준다. */
const issue = authed
  .input(IssueAccessLinkInput)
  .output(IssuedAccessLinkOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc
      .issueAccessLink({
        surveyId: input.surveyId,
        kind: input.kind,
        password: input.password,
        label: input.label,
        actorId: context.user.id,
      })
      .catch(rethrowLinkError);
  });

/**
 * 비밀번호 재설정 — 주소는 그대로 두고 이미 들어와 있던 외주 세션을 끊는다.
 *
 * 링크가 유출됐을 때·업체를 갈아치울 때의 유일한 대응 경로다. 토큰 재발급 표면을 만들지 말 것 —
 * 주소만 새어도 비밀번호 화면까지만 보이므로 주소를 갈아끼워 막아지는 것이 없고, 주소가 고정이라
 * 연구원이 공유 문서에 박아 둔 링크가 계속 유효하다.
 */
const resetPassword = authed
  .input(ResetAccessLinkPasswordInput)
  .output(IssuedAccessLinkOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc
      .resetAccessLinkPassword({
        surveyId: input.surveyId,
        linkId: input.linkId,
        password: input.password,
        actorId: context.user.id,
      })
      .catch(rethrowLinkError);
  });

/** 평문 조회 — 업체가 잊었을 때 연구원이 바로 답해 준다. 호출이 구조화 로그에 남는다. */
const revealPassword = authed
  .input(AccessLinkTargetInput)
  .output(RevealedAccessLinkPasswordOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    const password = await svc
      .revealAccessLinkPassword({ surveyId: input.surveyId, linkId: input.linkId })
      .catch(rethrowLinkError);
    return { password };
  });

/**
 * 외주 링크의 이름표 저장 — 빈 값은 지운다 (fieldwork-multi-company 티켓 02).
 *
 * 이름표는 연구원의 메모라 외부로 나가지 않는다. 그래도 관문을 발급과 같은 `survey.manageAccess`
 * 로 두는 것은 이름표가 **링크 카드의 일부**이기 때문이다 — 링크를 볼 수 없는 사람이 이름을 고칠
 * 자리가 없다. 응답에 평문 비밀번호는 없다.
 */
const setLabel = authed
  .input(SetAccessLinkLabelInput)
  .output(AccessLinkView)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc
      .setAccessLinkLabel({ surveyId: input.surveyId, linkId: input.linkId, label: input.label })
      .catch(rethrowLinkError);
  });

/**
 * 클라이언트 링크의 현황 탭 하나를 켜거나 끈다 (ADR-0029).
 *
 * 받는 것은 칩 하나와 그 값이다 — 응답은 저장 뒤의 전체 모습이라 화면이 그것으로 다시 그린다.
 * 관문이 발급과 같은 `survey.manageAccess` 인 것이 요점이다. 탭을 켜는 일은 이미 나간 링크의
 * 범위를 넓히는 일이라 — 조사 대상(마스킹)·쿼터가 외부에 열린다 — 발급할 자격이 있는 사람만
 * 해야 한다. 게스트 계정의 탭 저장이 같은 이유로 같은 자격을 요구했다.
 */
const setClientTab = authed
  .input(SetClientLinkTabInput)
  .output(AccessLinkView)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc.setClientLinkTab(input).catch(rethrowLinkError);
  });

/**
 * 클라이언트 링크 응답 내역의 열 설정 — 조회 (티켓 04). 후보에는 보일 수 있는 열만 있다.
 * 관문은 탭 저장과 같은 `survey.manageAccess` 다 — 열을 고르는 일도 이미 나간 링크의 범위를 넓힌다.
 */
const clientResponseColumns = authed
  .input(ClientResponseColumnsInput)
  .output(ClientResponseColumnsOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc.getClientResponseColumns(input.surveyId).catch(rethrowLinkError);
  });

/**
 * 열 설정 저장 — `expectedVersion` 이 어긋나면 CONFLICT, 보일 수 없는 열이 있으면 BAD_REQUEST.
 * 응답은 저장 뒤의 모습이라 화면이 그것으로 다시 그린다.
 */
const setClientResponseColumns = authed
  .input(SetClientResponseColumnsInput)
  .output(ClientResponseColumnsOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    return svc.setClientResponseColumns(input).catch(rethrowLinkError);
  });

/** 종료 — 행 삭제가 아니라 상태 전환이다. 종료 뒤 재발급이 된다. */
const close = authed
  .input(AccessLinkTargetInput)
  .output(WorkspaceActionOutput)
  .handler(async ({ input, context }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'survey.manageAccess');
    await svc
      .closeAccessLink({ surveyId: input.surveyId, linkId: input.linkId, actorId: context.user.id })
      .catch(rethrowLinkError);
    return { success: true } as const;
  });

export const accessLinks = {
  list,
  issue,
  resetPassword,
  revealPassword,
  setLabel,
  setClientTab,
  clientResponseColumns,
  setClientResponseColumns,
  close,
};
