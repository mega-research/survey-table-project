/**
 * 차단 판정 (CONTEXT.md 「차단 판정」) — 「주어진 문항 집합에서 무엇이 진행을 막는가」를 답한다.
 *
 * 「다음」은 지금 쪽을 넘겨 `judgeStep` 을 부르고, 흐름이 그리는 쪽마다의 파생값(문항별 차단형 검증 이슈 ·
 * 필수 문구 대상 · 변동 확인 미확인 · 관리자 분류)도 같은 결과에서 읽는다 — 클릭 때의 판정과 화면의
 * 표시가 다른 계산이 되지 않게. 순서(변동 확인 → 필수 → 차단형 검증) · 확인 대기 문항 제외 · 검증
 * 컨텍스트 조립은 이 파일에 한 벌만 있다.
 *
 * 판정은 순수하다 — 화면 상태를 읽지도 쓰지도 않는다. 스크롤 · 강조 · 안내 표시는 흐름이 결과를 보고 한다.
 * 쿼터 확인(네트워크) · 마지막 쪽 되묻기 · 관리자 「경고 1회」 상태는 판정 밖이다(PRD `.scratch/blocking-verdict`).
 */
import {
  collectUnfilledChoiceGroupIssues,
  hasExplicitRequiredChoiceGroup,
  isQuestionAnswered as isQuestionAnsweredPure,
} from '@/features/survey-response/lib/answer-validation';
import { isRelaxableIssueKind } from '@/features/survey-response/lib/admin-edit-required-relax';
import {
  type NumericIssue,
  type NumericValidationCtx,
  collectNumericIssues,
  collectVisibleTableCells,
  resolveChoiceTableVisibleCellIds,
} from '@/features/survey-response/lib/numeric-validation';
import { isQuotaTargetFilled, quotaGateQuestionIds } from '@/features/survey-response/lib/quota-gate';
import { collectRequiredOptionTextIssues } from '@/features/survey-response/lib/required-option-text-validation';
import {
  collectUnconfirmedQuestionIds,
  isAwaitingChangeConfirmation,
} from '@/lib/survey/change-confirmation';
import type { PriorAnswers } from '@/lib/survey/prior-answers';
import type { QuotaGate } from '@/shared/contracts/quota';
import type { Question, QuestionGroup, SurveyLookup } from '@/types/survey';
import type { SurveyLocale } from '@/types/survey-locale';
import { type BranchEvalCtx, collectTraversedSteps } from '@/utils/branch-logic';
import type { RenderStep } from '@/utils/group-ordering';

/** 판정 재료 — 흐름이 렌더마다 가진 값 그대로다. 범위(문항 집합)는 따로 받는다. */
export interface VerdictMaterials {
  questions: Question[];
  responses: Record<string, unknown>;
  /** 편집 중인 값까지 얹은 상세 기재(`resolveEffectiveOptionTextsByQuestion`) */
  optionTextsByQuestion: Record<string, Record<string, string>>;
  /** 명단 값 — 수식 · 프리필 잠금 · 품질 검사 면제가 쓴다 */
  contactAttrs: Record<string, string | undefined>;
  /** 응답 인용값(`collectAnswerQuotes`) — 조건 평가에서 명단 값 위에 얹는다(인용 우선) */
  answerQuotes: Record<string, string>;
  lookups: SurveyLookup[];
  /** 이월 원본 — 형식 검사 면제 판정에만 */
  priorAnswers: PriorAnswers | null;
  /** 변동 확인용 이월(조건으로 걸러진 것) — 스위치가 꺼져 있으면 null */
  confirmPriorAnswers: PriorAnswers | null;
  quotaGate: QuotaGate | null | undefined;
  /** 검증 문구 언어(한 줄 글자 — 미정이면 한국어) */
  locale: SurveyLocale;
  /** 지나온 경로 위 문항(`collectTraversedQuestionIds`) — 문항 사이의 중복 불가 묶음이 비교 상대를 좁힌다 */
  traversedQuestionIds: ReadonlySet<string>;
}

/** 검증 컨텍스트에 싣는 재료 — 화면 조각(보기 표 필수 안내 · 경고 제약)은 판정 재료 전부가 없어 이만큼만 넘긴다. */
export type ValidationCtxMaterials = Pick<
  VerdictMaterials,
  'questions' | 'responses' | 'contactAttrs' | 'answerQuotes' | 'lookups'
> &
  Partial<Pick<VerdictMaterials, 'optionTextsByQuestion' | 'priorAnswers' | 'traversedQuestionIds'>>;

/**
 * 검증 컨텍스트 — 차단형 검증 · 충족 판정 · 경고 제약 · 보기 표의 보이는 칸이 받는 재료를 여기서만 만든다.
 *
 * 재료를 둘로 나눠 싣는다(Q8). 조건 평가는 명단 값 위에 응답 인용값(인용 우선 — 화면의 `useBranchEvalCtx` ·
 * 흐름의 `evalCtx` · 서버의 `createAnswerEvalCtx` 와 같은 규칙), 수식 · 프리필 잠금 · 품질 검사 면제는 명단 값만
 * (화면의 수식 컨텍스트 · 입력 칸 잠금 판정과 같다). 조건에 넘기는 응답은 원본 그대로다 — 화면의 칸 단위
 * 조건도 계산 칸 값을 얹지 않는다.
 */
export function buildValidationCtx(
  m: ValidationCtxMaterials,
  questionId: string,
): NumericValidationCtx {
  return {
    allResponses: m.responses,
    allQuestions: m.questions,
    optionTexts: m.optionTextsByQuestion?.[questionId],
    lookups: m.lookups,
    contactAttrs: m.contactAttrs,
    conditionAttrs: { ...m.contactAttrs, ...m.answerQuotes },
    ...(m.priorAnswers !== undefined ? { priorAnswers: m.priorAnswers } : {}),
    ...(m.traversedQuestionIds ? { traversedQuestionIds: m.traversedQuestionIds } : {}),
  };
}

/** 필수 여부 — 문항 필수 · 쿼터 게이트 문항 · 그룹별 필수 오버라이드. */
export function isQuestionRequired(question: Question, quotaGate: QuotaGate | null | undefined): boolean {
  return (
    question.required ||
    quotaGateQuestionIds(quotaGate).has(question.id) ||
    // 질문 필수 OFF 여도 그룹별 required:true 오버라이드가 있으면 차단 판정에 태운다
    hasExplicitRequiredChoiceGroup(question)
  );
}

/**
 * 충족 판정 — 타입별 답 · 텍스트 쿼터 칸 · 상세 기재 누락. 표는 화면에 보이는 칸만 본다.
 * 진행 수(답한 문항 수)도 이 술어를 쓴다.
 */
export function isQuestionAnswered(question: Question, m: VerdictMaterials): boolean {
  const response = m.responses[question.id];
  const visibilityCtx = buildValidationCtx(m, question.id);
  // 보기를 표로 그리는 문항의 보이는 칸 — 숨은 칸(행·열 조건, 고르지 않은 동적 행)의 필수 그룹은
  // 빼고, 숨은 칸을 가리키는 선택은 답으로 치지 않는다.
  const choiceVisibleCellIds = resolveChoiceTableVisibleCellIds(question, response, visibilityCtx);
  const visibleCellIds =
    question.type === 'table'
      ? new Set(
          collectVisibleTableCells(
            question,
            response && typeof response === 'object' ? (response as Record<string, unknown>) : {},
            visibilityCtx,
          ).map((cell) => cell.id),
        )
      : choiceVisibleCellIds;
  return (
    isQuestionAnsweredPure(question, response, { visibleCellIds: choiceVisibleCellIds }) &&
    // 텍스트형 쿼터 차원 — 대상 칸이 비면 쿼터 확인이 발동하지 않으므로 미답변으로 막는다.
    isQuotaTargetFilled(m.quotaGate, question.id, response) &&
    !collectRequiredOptionTextIssues(
      question,
      response,
      m.optionTextsByQuestion[question.id],
      visibleCellIds ? { visibleCellIds } : undefined,
    ).questionMissing
  );
}

/** 막은 사유 — 순서대로 하나만 낸다. 막는 것이 없으면 null(통과). */
export type StepBlock =
  /** 변동 확인을 밝히지 않은 문항 — 첫 문항을 강조하고 변동 확인 안내로 간다 */
  | { kind: 'change-confirm'; questionId: string }
  /**
   * 빠진 필수 — 전부 강조하고 하단 필수 안내를 세우고 첫 문항의 검증 안내로 간다.
   * `withNumericNotice` 면 첫 문항에 차단형 검증 이슈(상세 기재 누락 등)도 있어 그 안내를 함께 켠다 —
   * 상세 기재 누락이 문항 카드가 아니라 입력란을 가리키게 하는 장치다.
   */
  | { kind: 'required'; questionIds: string[]; withNumericNotice: boolean }
  /** 차단형 검증 — 첫 위반 문항을 강조하고 검증 안내로 간다 */
  | { kind: 'numeric'; questionId: string };

export interface StepVerdict {
  /** 변동 확인을 기다리는 잠긴 문항 — 필수 · 차단형 검증 대상에서 빠진다 */
  awaitingConfirmationIds: ReadonlySet<string>;
  /** 변동 확인을 밝히지 않은 문항(표시 순서) */
  unconfirmedIds: string[];
  /** 빠진 필수(표시 순서, 확인 대기 제외) */
  unansweredRequiredIds: string[];
  /** 문항별 차단형 검증 이슈(표시 순서, 확인 대기 제외) */
  numericIssuesByQuestion: Map<string, NumericIssue[]>;
  block: StepBlock | null;
}

/**
 * 쪽 범위 판정 — `stepQuestions` 는 그 쪽에 보이는 문항(표시 순서).
 * 관리자 수정의 완화는 이 결과를 분류해 쓰는 쪽(흐름)의 몫이다 — `classifyStepIssues`.
 */
export function judgeStep(stepQuestions: readonly Question[], m: VerdictMaterials): StepVerdict {
  const awaitingConfirmationIds = new Set(
    stepQuestions
      .filter((q) => isAwaitingChangeConfirmation(q, m.confirmPriorAnswers, m.responses))
      .map((q) => q.id),
  );
  const unconfirmedIds = collectUnconfirmedQuestionIds(
    stepQuestions,
    m.confirmPriorAnswers,
    m.responses,
  );
  const checked = stepQuestions.filter((q) => !awaitingConfirmationIds.has(q.id));
  const unansweredRequiredIds = checked
    .filter((q) => isQuestionRequired(q, m.quotaGate) && !isQuestionAnswered(q, m))
    .map((q) => q.id);
  const numericIssuesByQuestion = new Map<string, NumericIssue[]>();
  for (const q of checked) {
    const issues = collectNumericIssues(
      q,
      m.responses[q.id],
      buildValidationCtx(m, q.id),
      m.locale,
    );
    if (issues.length > 0) numericIssuesByQuestion.set(q.id, issues);
  }

  return {
    awaitingConfirmationIds,
    unconfirmedIds,
    unansweredRequiredIds,
    numericIssuesByQuestion,
    block: decideStepBlock(unconfirmedIds, unansweredRequiredIds, numericIssuesByQuestion),
  };
}

function decideStepBlock(
  unconfirmedIds: readonly string[],
  unansweredRequiredIds: readonly string[],
  numericIssuesByQuestion: ReadonlyMap<string, NumericIssue[]>,
): StepBlock | null {
  // 변동 확인이 앞이다 — 잠긴 문항은 필수 · 검증이 요구하는 조작 자체가 불가능하고, 밝히는 순간 이월 값이
  // 복사돼 두 검증의 대상으로 돌아온다.
  const firstUnconfirmed = unconfirmedIds[0];
  if (firstUnconfirmed) return { kind: 'change-confirm', questionId: firstUnconfirmed };
  const firstUnanswered = unansweredRequiredIds[0];
  if (firstUnanswered) {
    return {
      kind: 'required',
      questionIds: [...unansweredRequiredIds],
      withNumericNotice: (numericIssuesByQuestion.get(firstUnanswered)?.length ?? 0) > 0,
    };
  }
  const firstViolated = numericIssuesByQuestion.keys().next().value;
  if (firstViolated) return { kind: 'numeric', questionId: firstViolated };
  return null;
}

/**
 * 막은 칸 — 운영 도구(`survey:render --next`) 보고용. 차단형 검증 이슈 칸, 필수 사유면 화면 안내와 같은 가시성으로 센
 * 미충족 보기 그룹 칸과 **비어 있는** 텍스트형 쿼터 대상 칸. `issuesByQuestion` 은 막힌 쪽의 판정(`judgeStep`) 결과다.
 */
export function collectBlockedCellIds(
  block: StepBlock,
  issuesByQuestion: ReadonlyMap<string, NumericIssue[]>,
  m: VerdictMaterials,
): string[] {
  const questionIds = block.kind === 'required' ? block.questionIds : [block.questionId];
  const out = new Set<string>();
  for (const id of questionIds) {
    for (const issue of issuesByQuestion.get(id) ?? []) {
      for (const cellId of issue.cellIds ?? []) out.add(cellId);
    }
    if (block.kind !== 'required') continue;
    const question = m.questions.find((q) => q.id === id);
    if (!question) continue;
    const response = m.responses[id];
    const visibleCellIds = resolveChoiceTableVisibleCellIds(question, response, buildValidationCtx(m, id));
    for (const group of collectUnfilledChoiceGroupIssues(question, response, { visibleCellIds })) {
      for (const cellId of group.cellIds) out.add(cellId);
    }
    if (!isQuotaTargetFilled(m.quotaGate, id, response)) {
      for (const cellId of m.quotaGate?.cellIdsByQuestion?.[id] ?? []) out.add(cellId);
    }
  }
  return [...out];
}

/** 경로 범위에서 막힌 자리 — 그 쪽으로 옮기면 그 쪽에서 「다음」을 눌렀을 때와 같은 화면이 된다. */
export interface PathBlock {
  stepIndex: number;
  block: StepBlock;
}

export interface PathScope {
  steps: RenderStep[];
  groups: QuestionGroup[];
  /** 경로 시뮬레이션의 조건 재료 — 흐름의 evalCtx(계산 칸 값 · 인용값을 얹은 것) */
  evalCtx: BranchEvalCtx;
  /**
   * 관리자 응답 수정 — 필수를 건너뛰고 차단형 검증은 완화할 수 없는 종류만 막는다(경고 없음). 빈 필수 ·
   * 형식 불일치는 「다음」이 쪽마다 경고 한 번 뒤 통과시켰고, 방문하지 않은 쪽의 빈 필수는 관리자가 값을 알 수
   * 없어 채울 수 없다 — 최종 저장을 막지 않는다(완화 정책 무변경).
   */
  adminEdit: boolean;
}

/**
 * 경로 범위 판정 — 제출. 지나온 쪽(분기로 건너뛴 쪽 · 표시 조건으로 숨은 문항 제외)을 앞에서부터 훑어
 * **처음 막히는 쪽의 쪽 범위 판정**을 돌려준다. 막는 것이 없으면 null.
 */
export function judgePath(scope: PathScope, m: VerdictMaterials): PathBlock | null {
  const traversed = collectTraversedSteps(
    scope.steps,
    m.responses,
    m.questions,
    scope.groups,
    scope.evalCtx,
  );
  for (const { index, displayable } of traversed) {
    const verdict = judgeStep(displayable, m);
    if (scope.adminEdit) {
      const firstBlocking = [...verdict.numericIssuesByQuestion].find(([, issues]) =>
        issues.some((issue) => !isRelaxableIssueKind(issue.kind)),
      );
      if (firstBlocking) return { stepIndex: index, block: { kind: 'numeric', questionId: firstBlocking[0] } };
      continue;
    }
    if (verdict.block) return { stepIndex: index, block: verdict.block };
  }
  return null;
}
