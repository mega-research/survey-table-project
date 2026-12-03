import { describe, expect, it, vi } from 'vitest';

// getSurveyWithDetails와 db 트랜잭션을 모킹한다.
// 게이트 테스트 목적: 유효하지 않은 변수명이 있는 설문은 배포 전에 SpssVarNameError를 던진다.
// 트랜잭션은 게이트 통과 전에 도달하지 않으므로 db는 stub으로 충분하다.
vi.mock('@/server/read-models/survey-structure', () => ({
  getSurveyWithDetails: vi.fn(),
}));

/**
 * 앵커 조회(select 체인)는 이 파일의 관심사가 아니다 — 빈 결과로 흡수한다.
 * then 을 가진 thenable 이라 `await ...orderBy(...)` 를 그대로 받는다.
 */
function emptyDrizzleSelect() {
  const chain = {
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve([]),
    then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
  };
  return chain;
}

vi.mock('@/db', () => ({
  db: {
    transaction: vi.fn(),
    select: () => emptyDrizzleSelect(),
  },
}));

// buildSurveySnapshot은 순수 함수이므로 실제 구현 사용
// (게이트 오류 경로에서는 호출되지 않으므로 모킹 불필요)
vi.mock('@/server/survey-builder/services/versioning/snapshot-builder', () => ({
  buildSurveySnapshot: vi.fn().mockReturnValue({}),
}));

import { getSurveyWithDetails } from '@/server/read-models/survey-structure';
import { isSpssVarNameError } from '@/lib/spss/variable-name-guard';
import type { Question, Survey } from '@/types/survey';
import { publishSurvey } from '@/server/survey-builder/services/survey-publish';

const SURVEY_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makeSurvey(questions: Partial<Question>[]): Survey {
  return {
    id: SURVEY_ID,
    title: '테스트 설문',
    questions: questions.map((q, i) => ({
      id: `q${i + 1}`,
      type: 'radio',
      title: `질문${i + 1}`,
      required: false,
      order: i + 1,
      options: [],
      ...q,
    })) as Question[],
    groups: [],
  } as unknown as Survey;
}

describe('publishSurvey — SPSS 변수명 게이트', () => {
  it('유효하지 않은 변수명(대시 포함)이 있으면 SpssVarNameError를 던진다', async () => {
    // Q-1 은 허용되지 않는 문자(-)가 포함되어 있어 게이트에서 차단되어야 한다
    vi.mocked(getSurveyWithDetails).mockResolvedValue(
      makeSurvey([{ questionCode: 'Q-1', type: 'radio', options: [{ id: 'o1', label: '예', value: 'o1' }] }]),
    );

    await expect(publishSurvey({ surveyId: SURVEY_ID })).rejects.toSatisfy(isSpssVarNameError);
  });

  it('유효한 변수명이면 게이트를 통과해 트랜잭션까지 도달한다', async () => {
    vi.mocked(getSurveyWithDetails).mockResolvedValue(
      makeSurvey([{ questionCode: 'Q1', type: 'radio', options: [{ id: 'o1', label: '예', value: 'o1' }] }]),
    );

    const { db } = await import('@/db');
    // 트랜잭션 진입 시 에러를 던져 실DB 없이 "게이트 통과"를 확인
    vi.mocked(db.transaction).mockRejectedValue(new Error('db-stub'));

    await expect(publishSurvey({ surveyId: SURVEY_ID })).rejects.toThrow('db-stub');
    // SpssVarNameError가 아닌 일반 에러 → 게이트는 통과
    expect(db.transaction).toHaveBeenCalled();
  });

  describe('일회성 행 제외 (Q11 — 내보내기 변수 계획)', () => {
    // 내보내기에서 빼는 행은 발행 검사도 보지 않는다 — 그 행의 칸이 깨진 이름이어도 내보내기에는 나가지 않는다.
    const EXCLUDED_SURVEY_ID = '6d9adc1c-d559-44d0-a51e-ce2662fd131f';
    const tableWithBrokenExcludedRow = (): Partial<Question> => ({
      type: 'table',
      questionCode: 'Q3_2',
      tableColumns: [{ id: 'col1', label: '값', columnCode: 'c1' }],
      tableRowsData: [
        { id: 'row10', label: '남는 행', rowCode: 'r10', cells: [{ id: 'cell10', type: 'input', content: '' }] },
        {
          id: 'row11',
          label: '빼는 행',
          rowCode: 'r11',
          cells: [{ id: 'cell11', type: 'input', content: '', cellCode: 'bad-name', isCustomCellCode: true }],
        },
      ],
    } as unknown as Partial<Question>);

    it('등재 설문은 제외 행의 칸을 검사하지 않는다', async () => {
      vi.mocked(getSurveyWithDetails).mockResolvedValue(
        { ...makeSurvey([tableWithBrokenExcludedRow()]), id: EXCLUDED_SURVEY_ID } as Survey,
      );
      const { db } = await import('@/db');
      vi.mocked(db.transaction).mockRejectedValue(new Error('db-stub'));
      await expect(publishSurvey({ surveyId: EXCLUDED_SURVEY_ID })).rejects.toThrow('db-stub');
    });

    it('등재되지 않은 설문은 같은 행을 그대로 검사한다', async () => {
      vi.mocked(getSurveyWithDetails).mockResolvedValue(makeSurvey([tableWithBrokenExcludedRow()]));
      await expect(publishSurvey({ surveyId: SURVEY_ID })).rejects.toSatisfy(isSpssVarNameError);
    });
  });

  describe('공유 변수명 (CONTEXT.md 「공유 변수명」, ADR 0034)', () => {
    const LANG: Partial<Question> = {
      id: 'lang',
      type: 'radio',
      questionCode: 'LANG',
      isCustomSpssVarName: true,
      options: [
        { id: 'o-ko', label: '한국어', value: '1', locale: 'ko' },
        { id: 'o-zh', label: '中文', value: '2', locale: 'zh' },
      ],
    };
    const shared = (id: string, groupId: string): Partial<Question> => ({
      id,
      groupId,
      type: 'text',
      questionCode: 'Q1',
      isCustomSpssVarName: true,
    });
    const languageGroup = (id: string, value: string, order: number) => ({
      id,
      surveyId: SURVEY_ID,
      name: id,
      order,
      displayCondition: {
        logicType: 'AND',
        conditions: [
          {
            id: `c-${id}`,
            sourceQuestionId: 'lang',
            conditionType: 'value-match',
            requiredValues: [value],
            logicType: 'AND',
          },
        ],
      },
    });
    const withGroups = (questions: Partial<Question>[]): Survey => ({
      ...makeSurvey(questions),
      groups: [languageGroup('g-ko', '1', 1), languageGroup('g-zh', '2', 2)],
    }) as unknown as Survey;

    it('서로 다른 언어 묶음의 같은 변수명은 게이트를 통과한다', async () => {
      vi.mocked(getSurveyWithDetails).mockResolvedValue(
        withGroups([LANG, shared('ko-q1', 'g-ko'), shared('zh-q1', 'g-zh')]),
      );
      const { db } = await import('@/db');
      vi.mocked(db.transaction).mockRejectedValue(new Error('db-stub'));

      await expect(publishSurvey({ surveyId: SURVEY_ID })).rejects.toThrow('db-stub');
    });

    it('같은 언어 묶음 안의 같은 변수명은 여전히 막힌다', async () => {
      vi.mocked(getSurveyWithDetails).mockResolvedValue(
        withGroups([LANG, shared('ko-q1', 'g-ko'), shared('ko-q1b', 'g-ko'), shared('zh-q1', 'g-zh')]),
      );

      await expect(publishSurvey({ surveyId: SURVEY_ID })).rejects.toSatisfy(isSpssVarNameError);
    });
  });
});
