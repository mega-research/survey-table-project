/**
 * 응답 완료(제출) — 아래는 제출 시점 쿼터 하드 차단의 규칙이다 (CONTEXT.md 「진행 중 마감」, ADR 0025).
 *
 * ── 배선과 규칙 ──
 * - **제출 시점 하드 차단(유일한 강제 지점)** — `completeResponse` 가 트랜잭션 첫 문장으로
 *   `pg_advisory_xact_lock(hashtext(surveyId), hashtext(cellKey))` 를 잡고(응답 행 잠금보다 **먼저**, 교착
 *   방지) 잠금 아래에서 셀 완료 수를 다시 센다(`countQuotaCellCompleted` — 모수 로더에 tx 를 `executor` 로
 *   넘긴다).
 * - 목표 이상이면 답변은 저장하되 `status='quotaful_out'`·`is_completed=false`·`completed_at` 없음·컨택 완료
 *   링크 없음이고, 결과는 `{ kind: 'quota_closed', closedMessage }` 다.
 * - 이미 `quotaful_out` 인 행의 늦은 제출도 같은 결과(「이미 완료」가 아니다).
 * - 판정 재료는 평문 답(PII 암호화 전) + 서버가 읽은 조사 대상 attrs 이고 입장 판정과 같은 `deriveCategoryIds`
 *   를 쓴다.
 * - 자격미달로 끝나는 제출은 셀을 소비하지 않아 판정하지 않는다.
 * - **빈 complete(페이로드 없음)도 판정한다** — draft 로 저장한 답을 페이로드 없이 완료해 우회하는 길을 막는다.
 * - 잠금 순서(advisory → 응답 행)를 지키려 잠금 전 저장분으로 셀 키를 고르고, 잠금 아래 저장분으로 다시
 *   분류한다.
 * - 그 사이 draft 가 셀을 바꿨으면(미분류였다가 분류된 경우 포함) 트랜잭션을 되돌리고 바뀐 셀의 잠금부터 다시
 *   잡아 처음부터 판정한다 — 잠금을 쥔 채 두 번째 셀을 잠그면 순서가 깨진다.
 * - 3회째도 바뀌면 완료로 만들지 않고 거부한다(fail-closed, 2026-09-30 — 정상 응답 화면은 늘 페이로드를 보내 이
 *   경로에 오지 않으므로 조작된 동시 요청만 해당).
 * - 잠금 아래에서 미분류가 됐으면 쿼터에 걸리지 않는다.
 * - 경합은 `complete-response-quota-hard-close.realdb.test.ts` 가 실 Postgres 로 지킨다.
 * - 플랜 읽기·셀 분류·셀 완료 수는 `server/read-models/quota-cell.ts` 한 곳이고 입장 판정 `checkQuota` 도 같은
 *   것을 쓴다.
 *
 * ── 「완료」 조건 (`quota_config.totalTarget`, CONTEXT.md 「완료 조건」) ──
 * 설문 전체 완료 수(온라인 완료 + 실사 완료 처리)의 목표다. 문항에 묶이지 않을 뿐 다른 조건과 같은 쿼터
 * 플랜의 일부라 집행 스위치와 「진행 중 마감」 옵션을 그대로 따른다 — 아래는 「진행 중 마감」이 켜진
 * 플랜의 제출 시점 하드 차단이고, 꺼진 플랜은 셀과 같이 초과 표식만 남긴다(`detectQuotaOverflow`).
 * - 트랜잭션 **첫 문장으로** 설문 단위 advisory lock 을 잡고(순서: 설문 전체 → 쿼터 셀 → 응답 행), 잠금
 *   아래에서 플랜과 전체 완료 수를 **둘 다 다시 읽는다** — 마지막 자리에 동시에 도착한 제출이 함께 완료되지
 *   않고, 잠금을 기다리는 사이 운영자가 바꾼 목표(올림·내림·해제·집행 끔)도 그 제출에 적용된다.
 * - 잠금 아래에서 다시 읽은 플랜은 **셀 판정에도 쓴다** — 대기 중 집행·진행 중 마감이 꺼졌으면 셀도 막지 않고,
 *   셀 목표·조건이 바뀌었으면 최신 플랜으로 셀을 다시 분류해 그 셀의 잠금을 잡는다. (「완료」 조건이 없는
 *   플랜은 설문 잠금을 잡지 않으므로 종전대로 잠금 전에 읽은 플랜으로 셀을 판정한다.)
 * - 목표 이상이면 셀 하드 차단과 같은 쓰기·같은 결과다(답변 저장, `quotaful_out`, `{ kind: 'quota_closed' }`).
 * - **이미 종결된 같은 응답의 재제출은 막지 않는다** — 마지막 자리를 채운 사람이 응답 유실로 다시 누르거나
 *   다른 탭이 늦게 제출하면 그 사람은 완료자다. 아래 멱등 처리(「이미 완료」)로 보낸다.
 * - 자격미달로 끝나는 제출은 전체 완료 수에 들지 않으므로 막지 않는다(셀과 같은 규칙).
 * - 면제도 셀과 같다 — 테스트 응답, 재응답 허용으로 되돌려진 응답(`reeditPendingSince`), 관리자 응답 수정.
 *   담당자가 기록하는 실사 완료 처리도 잠금에 참여하지 않는다(운영자가 만드는 완료).
 * - 수용한 틈 — 「완료」 조건이나 「진행 중 마감」이 **없던** 플랜에 그것을 켜는 순간 이미 플랜을 읽고 지나간
 *   제출은 잠금 없이 완료된다(그 순간 날고 있던 요청 몇 건). 조건 없는 설문의 모든 제출에 잠금·질의를
 *   더하지 않으려는 선택이다.
 */

import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { contactTargets, surveyResponses } from '@/db/schema';
import { decryptQuestionResponses } from '@/lib/crypto/response-pii';
import { logger } from '@/lib/logger';
import { bindRequestLog } from '@/lib/logger/request-log-scope';
import { sumActiveSeconds } from '@/lib/operations/active-seconds';
import { isMidSurveyCloseActive, resolveMidSurveyClosedMessage } from '@/lib/quota/closed-message';
import { type NormalizedQuotaConfig, quotaTotalTarget } from '@/lib/quota/normalize';
import { InternalFailure } from '@/server/internal-failure';
import {
  isConcludedResponseStatus,
  isOpenResponseStatus,
  openResponseStatusValues,
  type PageVisit,
} from '@/shared/contracts/survey-response';

import type { CompleteResponseInput, CompleteResponseResult } from '../domain/response';
import {
  assertResponseCompletable,
  loadSurveyGateRow,
  loadVersionGateRow,
  toGateBlockedResult,
} from './response-gate';
import {
  countQuotaCellCompleted,
  isQuotaTotalFull,
  loadQuotaPlan,
  type QuotaTargetCell,
  resolveQuotaTargetCell,
} from '@/server/read-models/quota-cell';
import { finalizeAnswers, loadFinalizationMaterial } from './answer-finalization';
import { isResponseGone } from './response-answer-write';
import { responseResetError } from './response-reset';
import {
  isVersionSnapshotPruned,
  syncTestVersionBeforeWrite,
  TestResponseVersionPrunedError,
} from './response-version-snapshot';
import {
  detectQuotaOverflow,
  dropOversizedStoredValues,
  restorePrefillAnswers,
  sanitizeSubmittedResponses,
} from './submitted-answers';
import { lockAndAssertResponseMutation } from './test-target-attempt';

/** 빈 complete 의 셀 재판정 횟수 — 넘으면 조작된 동시 요청으로 보고 거부한다 */
const QUOTA_CELL_RETRY_LIMIT = 3;

/** 잠금 아래 저장분의 쿼터 셀이 잠금 전에 고른 셀과 다르다 — 트랜잭션을 되돌리고 이 셀로 다시 한다 */
class QuotaCellChangedError extends Error {
  constructor(readonly cell: QuotaTargetCell) {
    super('quota cell changed under lock');
  }
}

/**
 * 응답 완료 확정 — 게이트 재검증부터 정제·암호화·쿼터 판정·컨택 후처리까지.
 *
 * response.service 에서 갈라져 나왔다. 이 모듈은 그쪽 심볼을 하나도 쓰지 않는다(순환 금지) —
 * 갈라내기 전 실측에서 나가는 의존 0 · 들어오는 참조 0 인 리프였다.
 */

/** 「완료」 조건 잠금의 두 번째 키 — 쿼터 셀 키(카테고리 id 를 이은 글자)와 겹치지 않는 고정 글자 */
const QUOTA_TOTAL_LOCK_KEY = 'quota-total';

export async function completeResponse(
  input: CompleteResponseInput,
): Promise<CompleteResponseResult> {
  const { responseId, data } = input;

  // 완료 게이트(하드체크): 폐쇄/draft/중단/비공개 설문 완료를 차단한다. **마감(endDate)은 보지
  // 않는다** — 마감은 새 응답 접수를 닫는 것이지 이미 진행 중인 응답을 몰수하는 것이 아니라서, 마감
  // 시각에 걸친 응답자는 끝까지 진행해 저장된다(CHECKS_FOR.completeResponse 주석 참조).
  // 전체 완료 수의 상한은 이 게이트가 아니라 쿼터 플랜의 「완료」 조건이 맡는다(아래 쿼터 판정).
  // 위반은 던지지 않고 blocked 로 접어 돌려준다(진입 경로 admitAndCreateResponse 와 같은 규약).
  // 던지면 운영에서 마스킹돼 500 이 되고, 응답자는 설문을 다 채운 뒤 사유를 모른 채
  // 재시도 토스트만 반복해서 본다 — 빠져나갈 길이 없다.
  // 응답 행에서 surveyId/versionId/contactTargetId 를 읽어 게이트 입력으로 사용한다.
  const gateRow = await db.query.surveyResponses.findFirst({
    where: eq(surveyResponses.id, responseId),
    columns: {
      surveyId: true,
      versionId: true,
      contactTargetId: true,
      isTest: true,
      // 재응답 허용 표식(reeditPendingSince) — 쿼터 하드 차단 면제 판정에 쓴다.
      metadata: true,
      // 응답자가 마지막으로 선 페이지 — 응답 확정의 경로 밖 strip 이 계산한 경로와 맞춰 본다.
      currentStepId: true,
      deletedAt: true,
    },
  });
  // 지운 응답(없음 · 휴지통)에 닿은 제출 — 저장할 곳이 없다. 응답 초기화 신호로 돌려 응답 화면이 처음 화면으로 가게 한다
  // (보관하지 않는다 — 12/04 사용자 결정). 게이트 · 확정 재료를 읽기 전에 끊는다. 읽은 뒤 지운 경합은 아래 잠금 아래 0행 판정이 받는다.
  if (!gateRow || gateRow.deletedAt != null) throw responseResetError();
  // 제출 입력에는 responseId 만 있다 — 요청 로그 한 줄이 어느 설문의 제출인지 여기서 싣는다.
  if (gateRow) bindRequestLog({ surveyId: gateRow.surveyId });
  if (gateRow) {
    // 테스트 응답이면 테스트 버전을 지금 저장본에 맞춘다 — 바뀌었으면 아래 정제(페이로드)와 빈 complete
    // 확인이 안내로 접는다.
    await syncTestVersionBeforeWrite({ id: responseId, ...gateRow });
    const survey = await loadSurveyGateRow(gateRow.surveyId);
    const version = await loadVersionGateRow(gateRow.versionId);
    try {
      assertResponseCompletable(survey, version, {
        contactTargetId: gateRow.contactTargetId,
        // 응답 행 자체의 isTest 컬럼이 권위 소스 — create 시점에 확정된 값을 그대로 신뢰한다
        // (여기서 재차 testToken 을 검증하지 않는다. complete 는 responseId 만 받는 pub 엔드포인트).
        isTest: gateRow.isTest,
      });
    } catch (err) {
      // 가용성 사유만 접는다. 변조 가드 등 그 밖의 예외는 toGateBlockedResult 가 null 을
      // 돌려주므로 종전대로 던져 나간다.
      const blocked = toGateBlockedResult(err);
      if (blocked) return blocked;
      throw err;
    }
  }

  // 정제 파이프라인 — 순서가 계약이다. 오염 가드 → prefill 복원 → (calc 재계산) → PII 암호화.
  // 각 단계의 사유는 해당 함수 주석에 있다. #5 변조 가드(updateQuestionResponse 와 대칭).
  let validatedResponses: Record<string, unknown> | undefined = data?.questionResponses;
  if (data?.questionResponses && gateRow) {
    validatedResponses = await sanitizeSubmittedResponses(data.questionResponses, gateRow);
  }

  // 빈 페이로드는 "페이로드 없음" 과 동일하게 취급한다.
  //
  // questionResponses:{} 로 complete 를 부르면 아래 판정·재계산이 모두 "페이로드 경로" 로
  // 흘러 저장된 답변을 재조회하지 않는다. 그 결과 draft/beacon 으로 저장해 둔 자격미달
  // 답변이 판정 대상에서 빠져 completed 로 확정되고, 저장분까지 {} 로 덮인다
  // (적대적 리뷰 지적 — 스펙 §클라이언트 비신뢰 재확정을 우회하는 경로).
  // undefined 로 낮추면 빈 complete 경로가 row lock 아래에서 저장분을 읽어 재계산·판정하는
  // 기존 방어를 그대로 태운다. 멤버십 필터가 전량을 걸러 {} 가 된 경우도 같은 취급이 맞다.
  if (validatedResponses && Object.keys(validatedResponses).length === 0) {
    validatedResponses = undefined;
  }

  if (validatedResponses && gateRow) {
    await restorePrefillAnswers(validatedResponses, gateRow);
  }

  // 응답 확정 (CONTEXT.md 「응답 확정」) — 숨은 문항 strip → 경로 밖 strip → 게이팅 strip → calc 재계산 → 등록
  // 사이드카만 → 자격미달 판정 → 암호화. 클라이언트가 이미 지우고 계산하지만 이탈 beacon 이 지움
  // 전 값을, 요청 변조·구버전 클라이언트가 수식과 다른 값을 보낼 수 있다 — 응답 시점 버전
  // 스냅샷으로 다시 확정한다("수식 결과와 다른 저장값은 존재하지 않는다" — 계산 셀 불변식).
  // 판정은 클라이언트 신고를 믿지 않고 스냅샷의 분기 규칙을 서버가 다시 평가한다(pub 표면).
  //
  // 재료는 여기(잠금 밖)서 읽는다. 빈 complete 는 아래 트랜잭션의 row lock 아래에서 저장분을
  // 확정한다 — data 없이 complete 만 부르는 우회(위조값을 draft/beacon 으로 먼저 저장)를 막고,
  // 읽기~UPDATE 사이에 도착한 draft 를 잃지 않기 위해서다. 스냅샷 미확보(레거시 versionId null,
  // prune, 손상 행)면 확정 단계를 건너뛴다 — 응답자 저장을 막지 않는 fail-safe.
  const material = gateRow
    ? await loadFinalizationMaterial({
        surveyId: gateRow.surveyId,
        versionId: gateRow.versionId,
        contactTargetId: gateRow.contactTargetId,
        responseId,
      })
    : null;
  // 스냅샷이 비워진 버전의 테스트 응답 — 테스트 중 저장본이 바뀌어 새 테스트 버전이 생겼다. 페이로드
  // 경로는 sanitizeSubmittedResponses 가 같은 안내로 접고, 빈 complete 는 여기서 접는다 — 확정을 건너뛰고
  // 완료되면 화면에서 본 구조와 다른 응답이 남는다(CONTEXT.md 「테스트 버전」).
  if (gateRow?.isTest && gateRow.versionId && !material?.snapshot) {
    if (await isVersionSnapshotPruned(gateRow.versionId)) throw new TestResponseVersionPrunedError();
  }

  let screenedOut = false;
  // 페이로드 경로의 저장값 — 아래 쿼터 판정은 평문(validatedResponses)으로 하고, 저장 직전에 갈아 끼운다.
  let payloadStored: Record<string, unknown> | undefined;
  if (validatedResponses && material) {
    const finalized = finalizeAnswers(material, validatedResponses, {
      lastStepId: gateRow?.currentStepId ?? null,
    });
    validatedResponses = finalized.plain;
    payloadStored = finalized.stored;
    screenedOut = finalized.screenedOut ?? false;
  }

  // 쿼터 — 옵션에 따라 두 경로로 갈린다. 쿼터 차원 매칭은 평문 답변 기준이므로 PII 암호화보다
  // 먼저 판정 재료를 만든다.
  //
  // 1) 「진행 중 마감」 켜짐(ADR 0025): 제출 트랜잭션 안에서 설문+셀 키 advisory lock 을 잡고
  //    셀 완료 수를 다시 세어, 목표를 채운 뒤 도착한 제출을 완료로 만들지 않는다(아래 tx).
  //    여기서는 셀만 분류한다. 면제 — 재응답 허용으로 되돌려진 응답(reeditPendingSince)은
  //    "되돌려 놓고 재제출이 막히는 고아"를 만들지 않도록 2) 로 보낸다. 자격미달로 끝나는
  //    제출은 완료 수에 들지 않으므로 셀을 소비하지 않는다 — 판정하지 않는다.
  //    빈 complete(페이로드 없음)도 판정한다 — draft 로 저장한 답을 페이로드 없이 완료해
  //    우회하는 길을 막기 위해서다(클라이언트 값을 믿지 않는다). 셀은 잠금 아래에서 읽은
  //    저장분으로 다시 분류하되, 잠금 순서(advisory → 응답 행)를 지키려면 셀 키를 먼저 알아야
  //    하므로 잠금 전 저장분으로 키를 고른다. 그 사이 draft 가 셀을 바꿨으면(미분류였다가
  //    분류된 경우 포함) 트랜잭션을 되돌리고 바뀐 셀의 잠금부터 다시 잡아 처음부터 센다 —
  //    잠금을 쥔 채 두 번째 셀을 잠그면 순서가 깨져 교착할 수 있다. 계속 바뀌면 거부한다.
  // 2) 꺼짐(기존 설문): soft 초과 감지 — 게이트 통과~완료 사이 race 로 셀이 먼저 찬 완료를
  //    식별해 metadata.quotaOverflow 표식만 남긴다(2026-08-11 정책). 잠금 없음. 빈 complete
  //    경로는 종전대로 생략한다(통계 식별용 표식이지 집행이 아니다).
  let quotaOverflow = false;
  let quotaPlan: NormalizedQuotaConfig | null = null;
  let hardCloseCell: QuotaTargetCell | null = null;
  // 「완료」 조건의 하드 차단 — 진행 중 마감이 켜진 플랜에 완료 조건이 있다(면제 응답 제외).
  // 값은 잠금 전에 읽은 플랜 기준이라, 판정에는 잠금 아래에서 다시 읽은 플랜을 쓴다.
  let hardCloseTotal = false;
  // 페이로드 경로의 셀 분류 재료(평문) — 설문 잠금 아래에서 다시 읽은 플랜으로 셀을 다시 분류할 때 쓴다.
  // 아래에서 validatedResponses 를 저장값(암호문)으로 갈아 끼우기 전에 잡아 둔다.
  let plainForQuota: Record<string, unknown> | undefined;
  // 빈 complete 의 하드 차단 — 잠금 아래에서 저장분으로 다시 분류해야 한다는 표식.
  let hardCloseFromStored = false;
  if (gateRow && !gateRow.isTest) {
    quotaPlan = await loadQuotaPlan(gateRow.surveyId);
    const reeditPending = Boolean(gateRow.metadata?.['reeditPendingSince']);
    // 타입 가드를 살리려 불리언이 아니라 플랜 자체를 들고 간다.
    const hardClosePlan = isMidSurveyCloseActive(quotaPlan) && !reeditPending ? quotaPlan : null;
    hardCloseTotal = hardClosePlan !== null && quotaTotalTarget(hardClosePlan) !== null;
    if (validatedResponses) {
      if (hardClosePlan && !screenedOut) {
        plainForQuota = validatedResponses;
        hardCloseCell = await resolveQuotaTargetCell(
          gateRow.surveyId,
          hardClosePlan,
          validatedResponses,
          gateRow.contactTargetId,
        );
      } else {
        quotaOverflow = await detectQuotaOverflow(
          gateRow.surveyId,
          validatedResponses,
          gateRow.contactTargetId,
          quotaPlan,
        );
      }
    } else if (hardClosePlan) {
      const [stored] = await db
        .select({ questionResponses: surveyResponses.questionResponses })
        .from(surveyResponses)
        .where(eq(surveyResponses.id, responseId))
        .limit(1);
      const storedPlain = decryptQuestionResponses(
        (stored?.questionResponses ?? {}) as Record<string, unknown>,
        { responseId },
      );
      hardCloseCell = await resolveQuotaTargetCell(
        gateRow.surveyId,
        hardClosePlan,
        storedPlain,
        gateRow.contactTargetId,
      );
      // 잠금 전에 미분류여도 잠금 아래에서 다시 분류한다 — 그 사이 draft 가 셀을 정했을 수 있다
      hardCloseFromStored = true;
    }
  }

  // 저장값으로 갈아 끼운다. 바이트 필터 2단(저장값 기준): 받은 답 검사의 평문 필터를 통과했어도
  // 암호문은 상한을 넘을 수 있다 — 그 키만 silent drop 하고 완주자의 완료 자체는 막지 않는다.
  if (payloadStored) {
    validatedResponses = dropOversizedStoredValues(payloadStored);
  }

  const completedAt = new Date();
  // 하드 차단 결과 — tx 안에서 정해지고 tx 밖 후처리·반환이 본다.
  let quotaFull = false;
  // 이미 quotaful_out 인 행에 늦게 도착한 complete(페이지 재확인이 먼저 마킹한 경우).
  let lateQuotaClosed = false;
  // 「완료」 조건으로 끝난 쿼터마감인가 — 로그 구분용(tx 안에서 정해진다).
  let closedByTotal = false;
  const completeInTransaction = () => db.transaction(async (tx) => {
    // 「완료」 조건 — 설문 단위 잠금을 **가장 먼저** 잡는다(순서: 설문 전체 → 쿼터 셀 → 응답 행).
    // 같은 설문의 제출이 여기서 한 줄로 서고, 잠금은 commit 에 풀리므로 다음 대기자는 앞선 제출의
    // 완료 행을 보고 센다(READ COMMITTED — 잠금 뒤 새 문장).
    let totalFullUnderLock = false;
    // 이 트랜잭션이 셀 판정에 쓸 플랜과 셀 — 기본은 잠금 전에 읽은 것이고, 설문 잠금을 잡은 제출은
    // 잠금 아래에서 다시 읽은 것으로 갈아 끼운다. 전체만 최신 플랜으로 풀고 셀은 옛 플랜으로 막으면
    // 운영자가 마감을 푼 뒤에도 대기하던 제출이 옛 설정으로 쿼터마감된다.
    let activePlan: NormalizedQuotaConfig | null = quotaPlan;
    let activeCell: QuotaTargetCell | null = hardCloseCell;
    if (hardCloseTotal && gateRow) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${gateRow.surveyId}), hashtext(${QUOTA_TOTAL_LOCK_KEY}))`,
      );
      // 플랜도 잠금 아래에서 다시 읽는다 — 잠금을 기다리는 사이 운영자가 목표를 올렸거나 내렸거나
      // 없앴거나 집행·진행 중 마감을 껐을 수 있다.
      const livePlan = await loadQuotaPlan(gateRow.surveyId, tx);
      if (!isMidSurveyCloseActive(livePlan)) {
        // 하드 차단이 풀렸다 — 전체도 셀도 막지 않는다.
        activePlan = null;
        activeCell = null;
      } else {
        activePlan = livePlan;
        if (await isQuotaTotalFull(tx, gateRow.surveyId, livePlan)) {
          // 이미 종결된 같은 응답의 재제출(다른 탭·응답 유실 재시도)은 막지 않는다 — 마지막 자리를
          // 채운 그 사람이 마감 화면을 보면 안 된다. 아래 UPDATE 가 0행이 되어 기존 멱등 처리
          // (이미 완료·쿼터마감 행의 늦은 제출)로 간다.
          const [self] = await tx
            .select({ status: surveyResponses.status })
            .from(surveyResponses)
            .where(eq(surveyResponses.id, responseId))
            .limit(1);
          totalFullUnderLock = !self || !isConcludedResponseStatus(self.status);
        }
        // 셀도 최신 플랜으로 다시 분류한다(셀 목표 변경·조건 삭제 반영). 아직 셀 잠금을 잡기 전이라
        // 바뀐 셀의 잠금을 아래에서 그대로 잡으면 순서(설문 전체 → 셀)가 지켜진다. 빈 complete 는
        // 응답 행 잠금 아래에서 저장분으로 다시 분류하므로 여기서는 플랜만 갈아 끼운다.
        if (!totalFullUnderLock && plainForQuota) {
          activeCell = await resolveQuotaTargetCell(
            gateRow.surveyId,
            livePlan,
            plainForQuota,
            gateRow.contactTargetId,
            tx,
          );
        }
      }
    }
    // 쿼터 하드 차단 — 설문+셀 키 트랜잭션 advisory lock 을 **응답 행 잠금보다 먼저** 잡아
    // 순서를 고정한다(교착 방지). 같은 셀의 제출은 여기서 직렬화되고, 잠금 아래에서 다시 센
    // 완료 수가 목표 이상이면 이 제출은 완료가 아니라 쿼터마감이 된다. 잠금은 commit 에 풀리므로
    // 다음 대기자는 이 제출의 완료 행을 보고 센다. 옵션이 꺼진 설문은 이 블록에 오지 않는다.
    if (!totalFullUnderLock && activeCell && gateRow && activePlan) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${gateRow.surveyId}), hashtext(${activeCell.cellKey}))`,
      );
      // 빈 complete 는 잠금 아래에서 저장분을 읽은 뒤(아래) 다시 분류해 센다.
      if (!hardCloseFromStored) {
        const current = await countQuotaCellCompleted(tx, gateRow.surveyId, activePlan, activeCell);
        quotaFull = current >= activeCell.target;
      }
    }
    if (gateRow?.isTest) {
      await lockAndAssertResponseMutation(tx, {
        responseId,
        attemptId: input.attemptId,
        sessionId: input.sessionId,
      });
    }
    // 빈 complete 의 응답 확정 — row lock 을 잡은 뒤 저장분을 읽어 확정한다. 동시 draft UPDATE 는
    // 이 lock 을 대기하므로 읽기~쓰기 사이 유실 경합이 없다. 자격미달 판정과 쿼터 셀 재분류도
    // 이 잠금 아래의 확정 평문으로 한다 — draft 로 저장해 둔 자격미달 답변이 payload 없는
    // complete 로 우회 완료되지 않게(스펙 §클라이언트 비신뢰 재확정).
    //
    // 저장분은 확정이 바꿨을 때만 다시 쓴다. 이 경로에는 크기 가드를 두지 않는다 — 재료가 이미
    // 저장된 행이라 새 주입 표면이 아니고, 복호화→재암호화 왕복은 크기를 되돌릴 뿐이다. 여기서
    // drop 하면 이미 수집된 답변을 완료 시점에 조용히 잃는다.
    let storedRecalcResponses: Record<string, unknown> | undefined;
    // 스냅샷이 없으면 확정할 것이 없다(fail-safe) — 쿼터 셀을 저장분으로 다시 분류할 때만 읽는다.
    if (!validatedResponses && material && (material.snapshot || hardCloseFromStored)) {
      const [locked] = await tx
        .select({ questionResponses: surveyResponses.questionResponses })
        .from(surveyResponses)
        .where(eq(surveyResponses.id, responseId))
        .for('update');
      // 수식이 암호화된 숫자 단답을 참조할 수 있으므로 평문화 후 확정, 저장 직전 재암호화.
      const finalized = finalizeAnswers(
        material,
        decryptQuestionResponses((locked?.questionResponses ?? {}) as Record<string, unknown>, {
          responseId,
        }),
        { lastStepId: gateRow?.currentStepId ?? null },
      );
      const judgedResponses = finalized.plain;
      if (finalized.changed) storedRecalcResponses = finalized.stored;
      screenedOut = finalized.screenedOut ?? false;
      // 빈 complete 의 하드 차단 — 잠금 아래 최종 평문으로 셀을 다시 분류한다. 자격미달이면 셀을
      // 소비하지 않는다. 잠금 전에 고른 셀과 다르면 이 셀의 잠금을 쥐고 있지 않으므로 세지 않고
      // 되돌린다 — 바깥 재시도가 바뀐 셀의 잠금부터 다시 잡는다. 미분류가 됐으면 쿼터에 걸리지 않는다.
      if (!totalFullUnderLock && hardCloseFromStored && gateRow && activePlan && !screenedOut) {
        const lockedCell = await resolveQuotaTargetCell(
          gateRow.surveyId,
          activePlan,
          judgedResponses,
          gateRow.contactTargetId,
          tx,
        );
        // 쥐고 있는 셀 잠금(activeCell)과 다른 셀이면 세지 않고 되돌린다.
        if (lockedCell && lockedCell.cellKey !== activeCell?.cellKey) {
          throw new QuotaCellChangedError(lockedCell);
        }
        if (lockedCell) {
          const current = await countQuotaCellCompleted(tx, gateRow.surveyId, activePlan, lockedCell);
          quotaFull = current >= lockedCell.target;
        }
      }
    }
    // 「완료」 조건에 막힌 제출도 쿼터마감이다 — 여기서부터는 셀 하드 차단과 같은 길을 간다.
    // 자격미달로 끝나는 제출은 전체 완료 수에 들지 않으므로 막지 않는다(셀과 같은 규칙) — 빈 complete 의
    // 자격미달 판정은 위 응답 행 잠금 아래에서 정해지므로 여기서 본다.
    if (totalFullUnderLock && !screenedOut) {
      quotaFull = true;
      closedByTotal = true;
    }
    // metadata 에 이번 완료로 새로 얹을 키만 모은다 (exposedQuestionIds/exposedRowIds/quotaOverflow).
    // 아래 UPDATE 는 이 값을 객체 리터럴로 통째 대입하지 않고 jsonb `||` 병합으로 반영한다 —
    // 관리자 수정이 남긴 migratedFromVersionId, draftSeq 등 기존 키가
    // in_progress 재진입 완료 시 이 UPDATE 에 지워지는 걸 막기 위함 (whole-branch 리뷰 I-1).
    const newMetadataKeys: Record<string, unknown> = {
      ...(data?.exposedQuestionIds ? { exposedQuestionIds: data.exposedQuestionIds } : {}),
      ...(data?.exposedRowIds ? { exposedRowIds: data.exposedRowIds } : {}),
      // soft quota: 초과 완료 식별 플래그 (위 detectQuotaOverflow 판정 결과)
      ...(quotaOverflow ? { quotaOverflow: true } : {}),
    };
    // 응답 원본(JSONB) 저장 + 운영 현황 추적 컬럼 갱신
    const [updated] = await tx
      .update(surveyResponses)
      .set({
        // 자격미달은 부적격이라 완료 수(분자)에 들어가면 안 된다 — is_completed 로 갈린다.
        // 쿼터마감(하드 차단)도 완료가 아니다 — 완료 시각을 남기지 않고 답변만 저장한다.
        isCompleted: !screenedOut && !quotaFull,
        ...(quotaFull ? {} : { completedAt }),
        // 운영 현황 콘솔용 추적 컬럼
        status: quotaFull ? 'quotaful_out' : screenedOut ? 'screened_out' : 'completed',
        progressPct: 100,
        lastActivityAt: completedAt,
        // 서버 클럭 기준 경과 초 (started_at부터 now()까지)
        totalSeconds: sql`EXTRACT(EPOCH FROM (now() - ${surveyResponses.startedAt}))::int`,
        // 마지막 pageVisits 항목의 leftAt이 NULL이면 now()로 백필
        // (sweep_stale_sessions 함수의 CASE 패턴과 동일)
        pageVisits: sql`CASE
          WHEN jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) > 0
           AND (COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb) -> -1 ->> 'leftAt') IS NULL
          THEN jsonb_set(
                 COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb),
                 ARRAY[(jsonb_array_length(COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)) - 1)::text, 'leftAt'],
                 to_jsonb(now())
               )
          ELSE COALESCE(${surveyResponses.pageVisits}, '[]'::jsonb)
        END`,
        ...(validatedResponses
          ? { questionResponses: validatedResponses }
          : storedRecalcResponses
            ? { questionResponses: storedRecalcResponses }
            : {}),
        ...(Object.keys(newMetadataKeys).length > 0
          ? {
              // 기존 metadata 와 병합 — 객체 리터럴 통째 대입 금지(jsonb 컬럼에
              // JSON.stringify 직접 바인딩도 금지, ::jsonb 텍스트 캐스트만 허용하는 레포 관례).
              metadata: sql`COALESCE(${surveyResponses.metadata}, '{}'::jsonb) || ${JSON.stringify(newMetadataKeys)}::jsonb`,
            }
          : {}),
      })
      // soft-delete(deletedAt) 또는 종결 상태(completed/screened_out/quotaful_out/bad)
      // 행은 완료 처리에서 제외한다. pub 엔드포인트는 responseId 만 있으면 호출 가능하므로,
      // 지연/리플레이된 complete 호출이 삭제된 행을 되살리거나 종결 status 를 덮어쓰지 못하게 막는다.
      // drop 은 종결이 아니다 — sweep 이 3시간 활동 없는 행에 붙인 표시라, 탭을 열어 둔 채 자리를
      // 비웠다 돌아와 제출한 응답자의 답을 받아 완료로 확정한다(2026-10-20 — 전에는 「이미 완료」로
      // 흡수해 마지막 답을 버리고 조사 대상을 응답함으로 연결했다).
      .where(
        and(
          eq(surveyResponses.id, responseId),
          isNull(surveyResponses.deletedAt),
          inArray(surveyResponses.status, openResponseStatusValues),
        ),
      )
      .returning();

    let completedResponse = updated;
    let alreadyCompleted = false;
    if (!completedResponse) {
      // 가드에 막혀 0행 — 이미 완료된 같은 응답이면 멱등 재시도로 보고 기존 행을 그대로 반환.
      // (정상 제출 후 네트워크 응답 유실로 인한 사용자 수동 재시도 케이스 보존)
      const [existing] = await tx
        .select()
        .from(surveyResponses)
        .where(eq(surveyResponses.id, responseId))
        .limit(1);
      // 가드는 isCompleted 가 아니라 status 로 종결을 판정한다 — screened_out 행은
      // is_completed=false 인데도 이미 종결 상태라, isCompleted 만 보면 자격미달 응답의
      // 재시도 complete 가 멱등 흡수 대신 에러로 떨어진다(리뷰 지적).
      if (existing && !isOpenResponseStatus(existing.status) && existing.deletedAt == null) {
        completedResponse = existing;
        // 이미 종결된 행에 대한 늦은 complete — 다른 화면이 먼저 제출했거나 본인 재시도.
        // 클라이언트가 가짜 감사 화면 대신 "이미 완료된 설문입니다" 안내로 접도록 표식한다.
        alreadyCompleted = true;
        // 잠금 아래 quotaFull 판정은 이 UPDATE 가 적용됐을 때만 뜻이 있다 — 다른 탭이 먼저
        // 완료해 셀을 채운 같은 응답이면 그 사람은 완료자다. 마감 결과를 돌려주면 안 된다.
        quotaFull = false;
        // 쿼터마감 행이면 "이미 완료" 가 아니라 마감 화면이 맞다 — 페이지 재확인(quota.check)이
        // 먼저 quotaful_out 으로 마킹한 뒤 제출이 도착한 경우. 이때 마지막 페이지 답변은
        // 위 UPDATE 가 0행이라 버려졌으므로 여기서 저장한다 — "답변은 저장한 채 쿼터마감"
        // (ADR 0025). 상태·완료 시각은 건드리지 않는다.
        lateQuotaClosed = existing.status === 'quotaful_out';
        if (lateQuotaClosed && validatedResponses) {
          const saved = await tx
            .update(surveyResponses)
            .set({ questionResponses: validatedResponses, lastActivityAt: completedAt })
            .where(
              and(
                eq(surveyResponses.id, responseId),
                eq(surveyResponses.status, 'quotaful_out'),
                isNull(surveyResponses.deletedAt),
              ),
            )
            .returning({ id: surveyResponses.id });
          // 읽은 뒤 이 쓰기 사이에 지웠다 — 마지막 답을 하나도 못 썼는데 마감으로 확정하지 않는다(Codex 리뷰).
          if (saved.length === 0 && (await isResponseGone(responseId, tx))) throw responseResetError();
        }
      } else if (!existing || existing.deletedAt != null) {
        // 행이 없거나(관리자 「응답 초기화」 — hardReset 은 행을 지운다) 휴지통에 있다 — 첫 읽기 뒤에 지운 경합. 되살리지 않고
        // 중간 저장의 0행 판정(judgeDraftZeroRow)과 같은 응답 초기화 신호로 돌려준다. 500 이면 응답 화면이 일시 장애로 보고
        // 계속 다시 보낸다(응답 유실 방지 1단계).
        throw responseResetError();
      } else {
        // 열린 상태인데 UPDATE 가 0행 — 가드 조건상 일어나면 안 된다(불변식 위반).
        throw new InternalFailure(
          `completeResponse: 완료 처리 불가 행 (responseId=${responseId}, status=${existing?.status ?? 'not_found'}, deleted=${existing?.deletedAt != null})`,
        );
      }
    }

    if (updated) {
      // totalSeconds 정정: pageVisits 활성시간 합으로 덮어쓴다.
      // (UPDATE 1의 벽시계 EXTRACT는 활성 segment가 없을 때의 폴백으로 남는다.)
      // 백필된 updated.pageVisits 기준 — 마지막 leftAt이 now()로 채워진 상태.
      const activeSeconds = sumActiveSeconds(updated.pageVisits as PageVisit[] | null);
      if (activeSeconds !== null) {
        await tx
          .update(surveyResponses)
          .set({ totalSeconds: activeSeconds })
          .where(eq(surveyResponses.id, responseId));
      }
    }

    // 대상자 테스트 응답만 response 완료와 target 연결을 원자적으로 커밋한다.
    // 테스트 reset/acquire와 같은 survey → target → response 잠금 순서를 보존해야 하므로
    // lockAndAssertResponseMutation에서 target을 먼저 잠근 뒤 여기서 같은 행을 갱신한다.
    if (completedResponse.isTest && completedResponse.contactTargetId && !quotaFull) {
      await tx
        .update(contactTargets)
        .set({
          respondedAt: completedAt,
          responseId: completedResponse.id,
          updatedAt: completedAt,
        })
        .where(
          and(
            eq(contactTargets.id, completedResponse.contactTargetId),
            eq(contactTargets.surveyId, completedResponse.surveyId),
          ),
        );
    }

    return alreadyCompleted ? { ...completedResponse, alreadyCompleted: true } : completedResponse;
  });

  // 빈 complete 의 셀이 잠금 전후로 달랐으면 바뀐 셀로 처음부터 다시 한다 — 되돌린 트랜잭션은
  // 아무것도 남기지 않는다. 정상 응답 화면은 늘 페이로드를 보내 이 경로에 오지 않으므로, 셀이
  // 계속 바뀌는 것은 조작된 동시 요청이다. 그때는 완료로 만들지 않고 거부한다(fail-closed).
  let result: Awaited<ReturnType<typeof completeInTransaction>> | undefined;
  for (let attempt = 1; result === undefined; attempt += 1) {
    quotaFull = false;
    lateQuotaClosed = false;
    closedByTotal = false;
    try {
      result = await completeInTransaction();
    } catch (err) {
      if (!(err instanceof QuotaCellChangedError)) throw err;
      logger.warn(
        { surveyId: gateRow?.surveyId, responseId, attempt },
        '[quota] 빈 complete 의 저장분 셀이 잠금 전과 달라 바뀐 셀로 다시 판정한다',
      );
      if (attempt >= QUOTA_CELL_RETRY_LIMIT) {
        throw new InternalFailure(
          `completeResponse: 쿼터 셀이 판정 중 계속 바뀌어 완료를 거부한다 (responseId=${responseId})`,
        );
      }
      hardCloseCell = err.cell;
    }
  }

  if (closedByTotal && quotaFull) {
    logger.info(
      { surveyId: gateRow?.surveyId, responseId },
      '[quota] 제출이 「완료」 조건에 막혀 쿼터마감으로 끝났다',
    );
  }

  // 실제 대상자 연결은 응답 완료 커밋 이후 best-effort로 유지한다. 이를 완료 트랜잭션에
  // 넣으면 response → target 순서가 되어, target → response 순서인 컨택 삭제/hard reset과
  // 교착할 수 있다. 후처리 실패는 이미 커밋된 완료 응답을 rollback하지 않는다.
  // 쿼터마감으로 끝난 제출은 완료가 아니다 — 컨택 완료 링크·완료 후처리를 타지 않고
  // 응답 화면에 마감 화면 재료(문구)만 돌려준다.
  if (quotaFull || lateQuotaClosed) {
    const plan = quotaPlan ?? (await loadQuotaPlan(result.surveyId));
    return {
      kind: 'quota_closed',
      closedMessage: plan ? resolveMidSurveyClosedMessage(plan) : null,
    };
  }

  if (!result.isTest && result.contactTargetId) {
    try {
      await db
        .update(contactTargets)
        .set({
          respondedAt: completedAt,
          responseId: result.id,
          updatedAt: completedAt,
        })
        .where(
          and(
            eq(contactTargets.id, result.contactTargetId),
            eq(contactTargets.surveyId, result.surveyId),
          ),
        );
    } catch (err) {
      logger.error(
        {
          surveyId: result.surveyId,
          responseId: result.id,
          contactTargetId: result.contactTargetId,
          err,
        },
        '[completeResponse] contact_targets UPDATE 실패 — 응답 완료는 성공',
      );
    }
  }

  // revalidatePath('/analytics') 는 백엔드에서 제거 — 공개 응답이 admin /analytics
  // 캐시를 cross 무효화하던 부분으로, 소비처 통합 단계에서 query invalidation 등으로 보강.
  return result;
}
