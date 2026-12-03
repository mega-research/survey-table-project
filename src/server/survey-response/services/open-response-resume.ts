import { and, eq, isNull, sql } from 'drizzle-orm';
import 'server-only';

import { db } from '@/db';
import { responseMigrationHistory, surveyResponses, surveyVersions } from '@/db/schema';
import { decryptQuestionResponses, withoutEncryptedAnswers } from '@/lib/crypto/response-pii';
import { logger } from '@/lib/logger';
import { normalizeQuestions } from '@/lib/question/normalize';
import { toFlatQuestion } from '@/lib/question/variants';
import { applyStructuralSurvival } from '@/lib/survey-response/structural-survival';
import { changedQuestionIds } from '@/lib/survey/test-version-fingerprint';
import { loadVersionSnapshot } from '@/server/read-models/version-snapshot';
import type { SurveyControlFlags } from '@/server/read-models/survey-control';
import { pinnedVersionId } from '@/shared/contracts/survey';
import {
  isConcludedResponseStatus,
  isOpenResponseStatus,
} from '@/shared/contracts/survey-response';

import { ongoingResponseDenial } from '../domain/acceptance';
import { extractDraftSeq } from '../domain/draft-seq';
import type { ResumeOrCreateResponseOutput } from '../domain/lifecycle';
import { reopenQuotaClosedResponse } from './quota-reopen';
import { SurveyNotAcceptingResponsesError } from './response-gate';
import { isResumableTestStatus } from './test-target-attempt';

// ========================
// 열린 응답 이어가기 (CONTEXT.md 「열린 응답 이어가기」) — 재개의 한 순서
// ========================
//
// 응답자가 다시 들어왔을 때 열린 응답 행(진행중 · 이탈)을 다시 쓸 수 있게 만드는 순서를 이 module 하나가 소유한다:
//
//   테스트 여부 대조 → 쿼터 마감 다시 열기 → 열림 판정 → 중단 게이트 → 대상 버전 → 응답 버전 이관
//   → (이관하지 않았으면) 활동 시각 갱신 · 이탈 되살리기 → 복호화 → 결과 조립
//
// 진입점(테스트 대상자 · 실제 초대 · 세션)은 「어느 행을 찾는가」(`lifecycle.ts` 의 `resumeOrCreateResponse`)와 아래
// 정책만 정한다. **진입점마다 다른 것은 정책 표에만 있다** — 정책에 없는 차이는 만들 수 없다. 단계를 하나 더하면
// 세 진입점에 모두 걸린다.
//
// 판정 → 갱신은 트랜잭션 · 행 잠금 없이 간다(동시 세션은 무가드가 기존 결정). 이관 갱신만 「버전이 그대로일 때」
// 낙관 가드, 다시 열기만 상태 조건부, 되살리기는 「아직 이탈인 행」 조건부다.
//
// 단계 사이의 DB 호출 순서(조회 → 다시 열기 → 스냅샷 → 이전 지문 → 갱신)는 세 사본이던 때와 같다 — 큐 모킹 스위트
// (`resume-version-migration` · `resume-answer-rehydration` · `response-availability-gate`)가 그 순서를 지킨다.
// 복호화는 한 순서에서 갱신 뒤에 온다. 예전 테스트 대상자 사본만 갱신 앞에서 복호화했는데, 복호화는 DB 를 보지 않고
// 실패해도 던지지 않는(원문 유지 + Sentry 경고) 함수라 앞뒤를 바꿔도 돌아오는 것과 남는 행이 같다. 남는 차이는 둘이고
// 감수했다(Codex 리뷰 12/03): 테스트 대상자 이탈 되살리기의 활동 시각이 복호화 몇 ms 앞 시각으로 찍히고, 되살리기 갱신이
// 던지는 요청에서는 손상된 암호문 경고가 그 요청에 남지 않는다(다음 재개가 남긴다). 순서를 하나로 두면 어느 쪽으로
// 맞춰도 한 진입점에는 이런 차이가 생긴다 — 정책으로 갈라 둘 만한 차이가 아니다.
//
// 진입점 정책 — 지키는 테스트는 `tests/integration/resume-open-response.realdb.test.ts`(진입점 × 상황 표)와 위 큐 모킹 셋.
//
// | 정책                      | 테스트 대상자          | 실제 초대                 | 세션                              |
// | ------------------------- | ---------------------- | ------------------------- | --------------------------------- |
// | 세션 · 행 테스트 여부 대조 | 보지 않는다            | 보지 않는다               | 다르면 이어받지 않는다            |
// | 쿼터 마감 다시 열기        | 부르지 않는다          | 한다                      | 한다                              |
// | 열림 판정                  | 첫 입력과 같은 함수    | 열린 응답 술어            | 열린 응답 술어                    |
// | 열림이 아닌 행             | 재개하지 않음          | 재개하지 않음             | 종결은 상태만 알림, 모르는 값은 경고 뒤 재개하지 않음 |
// | 중단 게이트                | 타지 않는다            | 탄다(테스트 행 면제)      | 탄다(테스트 행 면제)              |
// | 대상 버전                  | 늘 테스트 버전         | 행의 테스트 여부대로      | 행의 테스트 여부대로              |
// | 이관할 수 없을 때          | 재개하지 않음 · 행 안 씀 | 갱신 · 되살리되 답 · 스텝 없이 | 갱신 · 되살리고 옛 답 그대로   |
// | 진행중 · 버전 일치의 활동 시각 | 쓰지 않는다         | 쓴다                      | 쓴다                              |
// | 재응답 허용 안내           | 싣지 않는다            | 싣는다                    | 싣지 않는다                       |
//
// 「이관할 수 없을 때」에는 대상 버전을 모르는 경우(제어 플래그를 못 읽음)도 든다 — 같은 갈래다.
//
// 정책이 아닌 것(세 진입점 공통): 이관 이력은 행이 실응답일 때만 남는다(진입점이 아니라 행의 테스트 여부) ·
// 이관이 되살리기를 함께 한다 · 저장 순번을 돌려준다 · 만료 · 종료일을 보지 않는다 · 지운 응답은 진입부가 찾지 않는다.

/** 재개가 읽는 응답 행 — 진입부가 찾아 넘긴다. */
export interface ResumableRow {
  id: string;
  status: string;
  isTest: boolean;
  versionId: string | null;
  questionResponses: Record<string, unknown> | null;
  currentStepId: string | null;
  metadata: Record<string, unknown> | null;
}

/** 진입부의 조회가 고르는 열 — 두 조회(조사 대상 · 세션 키)가 같은 모양을 읽는다. */
export const RESUMABLE_ROW_COLUMNS = {
  id: surveyResponses.id,
  status: surveyResponses.status,
  isTest: surveyResponses.isTest,
  versionId: surveyResponses.versionId,
  questionResponses: surveyResponses.questionResponses,
  currentStepId: surveyResponses.currentStepId,
  metadata: surveyResponses.metadata,
};

export interface ResumePolicy {
  /**
   * 세션의 테스트 여부와 행이 다르면 이어받지 않는다(재개하지 않음, 행 안 씀). 익명 테스트 링크와 공개 링크는
   * 브라우저에 같은 세션 키를 써서, 테스트 모드를 끈 뒤 공개 링크로 들어오면 예전 테스트 행을 이어받고 그 행의
   * 쓰기 가드가 저장마다 거부했다(2026-10-15). 반대로 테스트 링크가 실응답 행을 이어받으면 테스트 답이
   * 실데이터에 섞인다. 재개하지 않으면 클라이언트가 저장 키를 지우고 새 세션으로 시작한다.
   * 초대 쪽은 조사 대상이 행을 정하므로 보지 않는다.
   */
  requireSessionPartitionMatch: boolean;
  /** 쿼터 마감 행이면 목표가 늘어 자리가 생겼는지 보고 이탈로 되돌린다. 테스트 행은 다시 열기 대상이 아니다. */
  reopenQuotaClosed: boolean;
  /**
   * 열림(이어 갈 수 있음) 판정. 테스트 대상자는 첫 입력(`acquireTestTargetResponse`)과 **같은 판정 함수**를 쓴다 —
   * 둘이 갈리면 진입에서 복원한 답을 첫 입력이 지우는 조용한 유실이 된다.
   */
  isOpen: (status: string) => boolean;
  /**
   * 열림이 아닌 행:
   * - 'skip' — 재개하지 않음(null). 초대의 종결 · 모르는 값은 첫 답변 경로(decideResponseReuse)가 막고,
   *   테스트 대상자는 첫 입력(`acquireTestTargetResponse`)이 제자리 초기화한다.
   * - 'report-concluded' — 종결이면 답 없이 상태만 알리고(호출자가 「이미 끝남」 화면), 모르는 값이면 경고 로그 뒤 재개하지 않음.
   */
  notOpen: 'skip' | 'report-concluded';
  /** 중단 게이트를 타는가 — 타도 행이 테스트면 면제(운영자 QA). 테스트 대상자는 아예 타지 않는다. */
  pausedGate: boolean;
  /** 이어 갈 버전 — 'test' 늘 지금 테스트 버전 | 'row' 행의 테스트 여부대로(테스트 행은 테스트 버전, 실응답은 배포본) */
  targetVersion: 'test' | 'row';
  /**
   * 버전이 다른데 이관할 수 없을 때(스냅샷 훼손 · 갱신 경합 0행 · 버전 미연결 행 · 제어 플래그를 못 읽음):
   * - 'skip' — 재개하지 않고 행을 쓰지 않는다. 행이 구버전에 남아 첫 입력이 제자리 초기화한다.
   * - 'touch-without-answers' — 갱신 · 되살리되 답 · 스텝을 싣지 않는다. 구버전 답을 신버전 화면에 그대로
   *   주입하는 유령 답 문제를 되살리지 않기 위함.
   * - 'touch-with-stored-answers' — 갱신 · 되살리고 옛 답을 그대로 싣는다(바꾸지 않기로 했다).
   */
  unmigratable: 'skip' | 'touch-without-answers' | 'touch-with-stored-answers';
  /** 진행중이고 이관하지 않을 때 활동 시각을 올리는가(stale 방지). 이탈 되살리기는 이와 무관하게 늘 쓴다. */
  touchActivity: boolean;
  /** 재응답 허용으로 되돌린 행이면 「끝까지 제출해야 반영된다」 안내 표식을 싣는가 */
  reeditNotice: boolean;
}

export const RESUME_POLICIES = {
  testTarget: {
    requireSessionPartitionMatch: false,
    reopenQuotaClosed: false,
    isOpen: isResumableTestStatus,
    notOpen: 'skip',
    pausedGate: false,
    targetVersion: 'test',
    unmigratable: 'skip',
    touchActivity: false,
    reeditNotice: false,
  },
  invite: {
    requireSessionPartitionMatch: false,
    reopenQuotaClosed: true,
    isOpen: isOpenResponseStatus,
    notOpen: 'skip',
    pausedGate: true,
    targetVersion: 'row',
    unmigratable: 'touch-without-answers',
    touchActivity: true,
    reeditNotice: true,
  },
  session: {
    requireSessionPartitionMatch: true,
    reopenQuotaClosed: true,
    isOpen: isOpenResponseStatus,
    notOpen: 'report-concluded',
    pausedGate: true,
    targetVersion: 'row',
    unmigratable: 'touch-with-stored-answers',
    touchActivity: true,
    reeditNotice: false,
  },
} as const satisfies Record<string, ResumePolicy>;

/**
 * 찾아 둔 열린(일 수 있는) 응답 행을 이어 간다 — 이어 갈 응답 / 재개하지 않음(null) / 종결 상태 알림.
 * 중단이면 거부 오류를 던진다.
 */
export async function resumeOpenResponse(input: {
  surveyId: string;
  row: ResumableRow;
  /** 설문 제어 플래그 — 못 읽었으면 null(중단 판정 없이 통과 · 대상 버전 모름) */
  flags: SurveyControlFlags | null;
  /** 이 요청이 유효한 테스트 링크로 왔는가 */
  sessionIsTest: boolean;
  policy: ResumePolicy;
}): Promise<ResumeOrCreateResponseOutput> {
  const { surveyId, row, flags, policy } = input;

  if (policy.requireSessionPartitionMatch && row.isTest !== input.sessionIsTest) return null;

  const now = new Date();
  const draftSeq = extractDraftSeq(row.metadata);

  // 쿼터 마감이어도 목표가 늘어 자리가 생겼으면 drop 으로 되돌려 아래 되살리기로 잇는다.
  const status = policy.reopenQuotaClosed ? await reopenQuotaClosedOnResume(row, flags) : row.status;

  if (!policy.isOpen(status)) {
    if (policy.notOpen === 'skip') return null;
    // 종결 상태 — 알려진 값만 알리고(종결 화이트리스트는 contracts 의 concludedResponseStatusValues 가 SSOT)
    // 알 수 없으면 null 로 새 응답 흐름에 넘긴다.
    if (isConcludedResponseStatus(row.status)) {
      return { id: row.id, status: row.status, resumed: false };
    }
    logger.warn(
      { surveyId, responseId: row.id, status: row.status },
      '[resumeOrCreateResponse] 알 수 없는 status 발견 — 새 응답 흐름 fallback',
    );
    return null;
  }

  // 중단 모드(스펙 5절): 행이 테스트면 면제 — 세션 쪽은 테스트 여부 대조 뒤라 「행 또는 유효한 테스트 링크」와
  // 같고, 초대 쪽은 테스트 링크 토큰과 섞일 수 없다(진입부가 거부). flags 미조회(설문 삭제 등)는 fail-open.
  if (policy.pausedGate && flags) {
    const denial = ongoingResponseDenial(flags, { isTest: row.isTest });
    if (denial) throw new SurveyNotAcceptingResponsesError(denial);
  }

  const reviveFromDrop = status === 'drop';
  const targetVersionId = resumeTargetVersionId(
    flags,
    policy.targetVersion === 'test' ? true : row.isTest,
  );
  const versionMatches = row.versionId === targetVersionId;
  const storedResponses = row.questionResponses ?? {};
  const migration = versionMatches
    ? null
    : await migrateResumedRowIfStale({
        responseId: row.id,
        surveyId,
        isTest: row.isTest,
        rowVersionId: row.versionId,
        currentVersionId: targetVersionId,
        storedResponses,
        reviveFromDrop,
        now,
      });
  const unmigratable = !versionMatches && !migration;
  if (unmigratable && policy.unmigratable === 'skip') return null;

  // 이관 갱신이 되살리기(status → in_progress)와 활동 시각까지 함께 했다. 이관하지 않았으면 이탈 되살리기 또는
  // stale 방지용 활동 시각 갱신.
  if (!migration && (reviveFromDrop || policy.touchActivity)) {
    await touchOrReviveResponse(row.id, { revive: reviveFromDrop, now });
  }

  // 답 · 스텝 복원. 초대는 링크 소지 = 이어가기 권한(2026-08-12 제품 결정): 초대 링크는 조사 대상별 개인 발송이라
  // 토큰 소지 자체를 소유 증명으로 보고 다른 기기 · 시크릿 탭 재진입에도 답과 진행 위치를 복원한다. 링크 유출 시
  // 제3자가 입력된 답을 열람할 수 있는 트레이드오프는 명시적으로 수용했다 — 과거의 세션 일치 가드(원 브라우저에만
  // 복원)는 이 결정으로 제거됐다.
  const restore = !(unmigratable && policy.unmigratable === 'touch-without-answers');
  return {
    id: row.id,
    status: 'in_progress',
    resumed: reviveFromDrop,
    ...(restore
      ? {
          questionResponses: decryptQuestionResponses(
            migration?.survivingResponses ?? storedResponses,
            { responseId: row.id },
          ),
          currentStepId: row.currentStepId,
        }
      : {}),
    ...(migration && migration.affectedQuestionIds.length > 0
      ? { affectedQuestionIds: migration.affectedQuestionIds }
      : {}),
    ...(draftSeq !== undefined ? { draftSeq } : {}),
    // 재응답 허용으로 되돌린 행 — 상단 안내 배너("끝까지 제출해야 반영") 트리거.
    ...(policy.reeditNotice && row.metadata?.['reeditPendingSince'] ? { reeditPending: true } : {}),
  };
}

// ========================
// 한 순서 안의 단계
// ========================

interface ResumedRowMigration {
  /** 구조 생존 판정을 통과해 저장된 답변 맵 (저장 형태 — PII 는 암호문 그대로) */
  survivingResponses: Record<string, unknown>;
  /** 답이 폐기·부분 제거된 질문 ID — 클라이언트 재개 위치 롤백의 입력 */
  affectedQuestionIds: string[];
}

/**
 * 이 응답이 이어 갈 버전 — 테스트 응답은 지금 테스트 버전(CONTEXT.md 「테스트 버전」, 없으면 배포본),
 * 실응답은 배포본. 플래그를 못 읽었으면 undefined(이관하지 않는다 — 종전 fail-open).
 */
function resumeTargetVersionId(
  flags: SurveyControlFlags | null | undefined,
  isTest: boolean,
): string | null | undefined {
  return flags ? pinnedVersionId(flags, isTest) : undefined;
}

/**
 * 응답 버전 이관 (response version migration, ADR-0014) — 재개 시점의 versionId 재고정.
 *
 * 구버전에 고정된 미완료 응답을 현재 발행 버전으로 재고정하고, 기존 답변을
 * 구조 생존 판정으로 걸러 얹는다. 원 버전은 metadata.migratedFromVersionId 로
 * 보존한다 (jsonb_set 부분 갱신 — draftSeq 등 기존 키 불변, 최초 이관 출처 우선).
 *
 * 이관하지 않는 경우(null 반환 — 호출자는 진입점 정책의 「이관할 수 없을 때」로 간다):
 * - versionId 미연결(레거시) 행 또는 현재 버전과 일치
 * - 현재 버전 스냅샷 부재·훼손(questions 비배열) — 응답자를 막지 않는다
 * - UPDATE 경합 0행 (동시 이관·재핀) — 이번 재개는 기존 동작으로 폴백
 *
 * 주의: questionResponses 는 통 교체다. 재개는 페이지 로드 직후라 이 세션의 draft 와
 * 경합하지 않지만, 타 탭 draft 가 SELECT~UPDATE 사이에 끼면 그 배치는 유실될 수 있는
 * 잔여 window 다 (WHERE version_id 낙관 가드는 동시 "이관"만 차단).
 *
 * 실응답이면 옮기기 전·후 답(암호문은 표식)과 두 버전을 이관 이력 한 줄로 같은 트랜잭션에
 * 남긴다 — 통 교체로 사라지는 옮기기 전 답을 보관한다(CONTEXT.md 「이관 이력」). 낙관 가드가
 * 0행이면 쓰지 않으므로 같은 재개가 두 번 와도 한 줄이다. 테스트 응답은 남기지 않는다.
 */
async function migrateResumedRowIfStale(input: {
  responseId: string;
  surveyId: string;
  isTest: boolean;
  rowVersionId: string | null | undefined;
  currentVersionId: string | null | undefined;
  storedResponses: Record<string, unknown>;
  reviveFromDrop: boolean;
  now: Date;
}): Promise<ResumedRowMigration | null> {
  const { responseId, rowVersionId, currentVersionId, storedResponses, reviveFromDrop, now } =
    input;
  if (rowVersionId == null || currentVersionId == null || rowVersionId === currentVersionId) {
    return null;
  }
  const fromVersionId = rowVersionId;

  const snap = await loadVersionSnapshot(currentVersionId);
  // 여기서는 snapshotQuestions 를 쓰지 않는다 — 구조가 깨졌을 때 빈 배열로 접으면
  // 아래 생존 판정이 저장된 답을 전부 지운다. 배열이 아니면 이관 자체를 포기한다.
  if (!Array.isArray(snap?.questions)) return null;

  const questions = normalizeQuestions(snap.questions, 'preserve').map(toFlatQuestion);
  const survival = applyStructuralSurvival(storedResponses, questions);
  // 테스트 버전끼리 옮길 때는 답이 남아도 정의가 바뀐 문항(문구·조건 포함)·새 문항·설정이 바뀐 그룹의
  // 문항까지 데려갈 곳에 넣는다 — 고친 곳을 바로 확인하게. 지문은 테스트 버전에만 있어 실응답 이관은
  // 종전과 같다(CONTEXT.md 「테스트 버전」).
  const [previous] = await db
    .select({ fingerprints: surveyVersions.fingerprints })
    .from(surveyVersions)
    .where(eq(surveyVersions.id, rowVersionId))
    .limit(1);
  const changedIds = changedQuestionIds(previous?.fingerprints ?? null, snap);
  const affectedQuestionIds = [...new Set([...survival.affectedQuestionIds, ...changedIds])];

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(surveyResponses)
      .set({
        versionId: currentVersionId,
        // jsonb 컬럼 — 객체 그대로 바인딩 (JSON.stringify 금지: 이중 인코딩)
        questionResponses: survival.survivingResponses,
        metadata: sql`jsonb_set(
          COALESCE(${surveyResponses.metadata}, '{}'::jsonb),
          '{migratedFromVersionId}',
          COALESCE(${surveyResponses.metadata}->'migratedFromVersionId', to_jsonb(${fromVersionId}::text)),
          true
        )`,
        lastActivityAt: now,
        ...(reviveFromDrop ? { status: 'in_progress' } : {}),
      })
      .where(and(eq(surveyResponses.id, responseId), eq(surveyResponses.versionId, fromVersionId)))
      .returning({ id: surveyResponses.id });
    if (row && !input.isTest) {
      await tx.insert(responseMigrationHistory).values({
        responseId,
        surveyId: input.surveyId,
        fromVersionId,
        toVersionId: currentVersionId,
        answersBefore: withoutEncryptedAnswers(storedResponses),
        answersAfter: withoutEncryptedAnswers(survival.survivingResponses),
        actor: 'respondent',
      });
    }
    return row;
  });
  if (!updated) return null;

  return {
    survivingResponses: survival.survivingResponses,
    affectedQuestionIds,
  };
}

/**
 * 재개 시 행 터치 — 되살리기(drop → in_progress) 또는 stale 방지용 lastActivityAt 갱신.
 *
 * 활동 시각 갱신의 WHERE 가 id 뿐인 것은 종전 그대로다 — status 가드로 되살리기 경합을 감지하는 쪽은
 * response.service 의 reviveDroppedResponse(첫 답변 INSERT 경로) 이고, 이 경로는 판정 직후의 무조건 UPDATE 다.
 */
async function touchOrReviveResponse(
  responseId: string,
  opts: { revive: boolean; now: Date },
): Promise<void> {
  // 되살리기는 그 행이 지금도 이탈(drop)·미완료·미삭제일 때만 — 화면이 시간 제한으로 끊고 다시 보낸 재개의 **늦게 도착한
  // 원래 요청**이 그사이 완료된 행을 진행 중으로 되돌리지 않게(Codex 리뷰 12/03). 0행이면 그 행은 이미 다른 상태다.
  await db
    .update(surveyResponses)
    .set(
      opts.revive
        ? { status: 'in_progress', lastActivityAt: opts.now }
        : { lastActivityAt: opts.now },
    )
    .where(
      opts.revive
        ? and(
            eq(surveyResponses.id, responseId),
            eq(surveyResponses.status, 'drop'),
            eq(surveyResponses.isCompleted, false),
            isNull(surveyResponses.deletedAt),
          )
        : eq(surveyResponses.id, responseId),
    );
}

/**
 * 재진입한 쿼터 마감 행 — 목표가 늘어 자리가 생겼으면 drop 으로 되돌리고 바뀐 status 를 돌려준다.
 * 호출부는 돌려받은 status 로 평소 재개 판정(drop 되살리기)을 이어 간다. 자리를 예약하지는 않는다 —
 * 초과 방지는 페이지 재확인과 제출 시점 하드 차단이 맡는다.
 *
 * 설문이 지금 응답을 받지 않으면(중단·종료) 열지 않는다 — 열어 두면 응답자는 어차피 막히고
 * 상태만 쿼터 마감에서 이탈로 바뀐다.
 */
async function reopenQuotaClosedOnResume(
  row: { id: string; status: string },
  flags: SurveyControlFlags | null,
): Promise<string> {
  if (row.status !== 'quotaful_out') return row.status;
  if (!flags || ongoingResponseDenial(flags, { isTest: false })) return row.status;
  return (await reopenQuotaClosedResponse(row.id)) ? 'drop' : row.status;
}
