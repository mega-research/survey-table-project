import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import 'server-only';

import { db, type DbOrTx } from '@/db';
import { questionGroups, questions } from '@/db/schema/surveys';
import {
  buildQuotaLanguageBridge,
  type QuotaLanguageBridge,
  quotaQuestionIds,
} from '@/lib/quota/language-bridge';
import type { NormalizedQuotaConfig } from '@/lib/quota/normalize';
import { prepareExportQuestions } from '@/lib/analytics/export-variable-plan';
import { isValidUUID } from '@/lib/utils';
import type { Question } from '@/types/survey';

import { mapGroupRow } from './survey-structure';

/**
 * 쿼터 문항의 언어판 다리 (`lib/quota/language-bridge`). 다국어 설문이 아니거나 묶을 언어판이 없으면 null.
 *
 * 구조는 설문의 현재 문항 표에서 읽는다 — 내보내기(공유 변수명 열 합치기)·척도 평균과 같은 원천이다. 문항·칸 id 는
 * 발행 스냅샷과 같으므로 발행본 응답의 답에 그대로 맞는다. 쿼터 문항이 변수명을 직접 지정하지 않았으면
 * 묶일 수 없으므로 설문 전체를 읽기 전에 그것부터 본다(다국어가 아닌 설문의 판정 비용을 늘리지 않는다).
 *
 * 쿼터 판정이 부르는 자리(현황판 · 입장 확인 · 제출 차단 · 쿼터마감 다시 열기)는 모두 같은 다리를 쓴다 —
 * 한쪽만 얹으면 「현황판은 분류, 집행은 미분류」가 된다. 트랜잭션 안에서 부르면 그 tx 를 넘긴다.
 */
export async function loadQuotaLanguageBridge(
  surveyId: string,
  config: NormalizedQuotaConfig,
  executor: DbOrTx = db,
): Promise<QuotaLanguageBridge | null> {
  // 문항 id 칸은 uuid 라 모양이 아닌 id 를 넣으면 조회가 오류로 끝난다 — 이 판정은 제출 경로 안에서 돌므로, 쿼터 설정에
  // 깨진 id 하나가 섞였다고 제출이 실패하면 안 된다. 그런 id 는 문항이 될 수 없으니 빼고 본다.
  const targetIds = quotaQuestionIds(config).filter(isValidUUID);
  if (targetIds.length === 0) return null;

  const targets = await executor
    .select({ questionCode: questions.questionCode, isCustom: questions.isCustomSpssVarName })
    .from(questions)
    .where(and(eq(questions.surveyId, surveyId), inArray(questions.id, targetIds)));
  if (!targets.some((t) => t.isCustom && t.questionCode?.trim())) return null;

  // 언어 문항(보기에 언어가 붙은 radio)이 없으면 다국어 설문이 아니다 — 변수명을 직접 지정한 일반 설문이
  // 판정마다 문항 표 전체를 읽지 않게 한 줄로 먼저 본다. 판정의 정본은 아래 `resolveLanguageSetLocales` 다.
  const [language] = await executor
    .select({ id: questions.id })
    .from(questions)
    .where(
      and(
        eq(questions.surveyId, surveyId),
        eq(questions.type, 'radio'),
        sql`jsonb_path_exists(${questions.options}, '$[*] ? (exists(@.locale))')`,
      ),
    )
    .limit(1);
  if (!language) return null;

  // 차례로 읽는다 — executor 가 트랜잭션이면 한 연결 위라 동시에 보내도 이득이 없다.
  const questionRows = await executor
    .select()
    .from(questions)
    .where(eq(questions.surveyId, surveyId))
    .orderBy(asc(questions.order));
  const groupRows = await executor
    .select()
    .from(questionGroups)
    .where(eq(questionGroups.surveyId, surveyId))
    .orderBy(asc(questionGroups.order));
  // 보기 코드는 내보내기와 같은 사슬로 읽는다(정규화 → 코드 복원) — 값 대응이 내보내기 열의 값과 같아야 한다.
  // 쓰임 quotaLanguageBridge 는 변수를 만들지 않아 일회성 행 제외를 걸지 않는다(쓰임 표의 why).
  const structure = prepareExportQuestions(
    'quotaLanguageBridge',
    surveyId,
    questionRows,
  ) as unknown as Question[];
  const bridge = buildQuotaLanguageBridge(
    structure,
    groupRows.map(mapGroupRow),
    targetIds,
  );
  return Object.keys(bridge).length > 0 ? bridge : null;
}
