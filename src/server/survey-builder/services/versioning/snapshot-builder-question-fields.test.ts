import { describe, expect, it } from 'vitest';

import {
  CONSOLE_OWNED_QUESTION_FIELDS,
  PERSISTED_QUESTION_FIELDS,
} from '@/db/schema/question-persisted-fields';
import type { Question } from '@/types/survey';

import { buildSurveySnapshot } from './snapshot-builder';

/**
 * 발행 스냅샷 전수 대조 — `mapQuestionRow` 와 나란한 **두 번째 읽기 경로**의 그물.
 *
 * 스냅샷 빌더도 필드를 명시 나열하므로 신규 컬럼이 조용히 빠진다. `mapQuestionRow` 만
 * 채우고 여기를 빠뜨리면 빌더에는 값이 보이는데 발행하면 증발한다 — `priorAnswerDisabled`
 * 가 실제로 그렇게 새어 나갔다(2026-09-08: 「이월값 불러오기」를 꺼도 응답 화면은 계속
 * 이월값을 채웠다). 읽기 경로가 둘이라 `map-question-row.test.ts` 만으로는 못 막는다.
 *
 * 스냅샷이 **의도적으로** 담지 않는 필드는 아래 목록에 사유와 함께 등재한다. 목록에 넣은 필드는
 * 이 대조가 보지 않으므로, 실제로 스냅샷에 실리는 필드를 넣으면 그 필드가 빠져도 초록이다 —
 * 그래서 목록의 필드가 정말 없는지도 함께 단언한다.
 */
/** 읽기 방향은 빌더 밖 화면이 쓰는 컬럼(CONSOLE_OWNED_QUESTION_FIELDS)까지 대조한다. */
const READ_FIELDS = [...PERSISTED_QUESTION_FIELDS, ...CONSOLE_OWNED_QUESTION_FIELDS];

const INTENTIONALLY_OMITTED: ReadonlySet<string> = new Set([
  // export 계열은 라이브 설정을 본다 — 내보내기 시점의 코딩북 규칙이 최신이어야 한다.
  'isCustomSpssVarName',
  'spssVarType',
  'spssMeasure',
  'exportCellOrder',
]);

/** 각 필드에 non-null 최소값을 준 질문 하나. */
const SENTINEL = {
  id: 'q1',
  surveyId: 's1',
  groupId: 'g1',
  type: 'radio',
  title: '질문',
  description: '설명',
  required: true,
  requiredMessage: '답해주세요.',
  order: 1,
  options: [{ id: 'o1', label: '보기 1' }],
  selectLevels: [{ id: 'l1', label: '레벨', options: [] }],
  tableTitle: '표 제목',
  tableColumns: [{ id: 'c1', label: '열' }],
  tableRowsData: [{ id: 'r1', label: '', cells: [] }],
  tableHeaderGrid: [[]],
  allowOtherOption: true,
  optionsColumns: 2,
  optionsAlign: 'left',
  mobileOptionsColumns: 1,
  minSelections: 1,
  maxSelections: 3,
  maxSelectionsSource: { questionId: 'q-team-count', unlimitedFrom: 5 },
  noticeContent: '<p>공지</p>',
  noticeBgColor: 'none',
  requiresAcknowledgment: true,
  placeholder: '입력',
  defaultValueTemplate: '{{name}}',
  inputType: 'number',
  emptyDefault: 0,
  numberFormat: { thousands: true },
  textValidation: { minLength: 10, rejectMeaningless: true },
  inputRows: 5,
  inputAutoGrow: true,
  titleHtml: '<p><strong>질문</strong></p>',
  collapseButtonLabel: '코드표 보기',
  collapseAttachToPrevious: true,
  distinctGroup: 'leave',
  scaleSlider: 'positive-left',
  scaleSliderInTable: true,
  piiEncrypted: true,
  tableValidationRules: [],
  sumConstraints: [],
  dynamicRowConfigs: [],
  rowRepeatConfig: { enabled: true, templateRowIds: ['r1'], maxRepeats: 20 },
  stagedRowsConfig: { enabled: true, rowIds: ['r1', 'r2'], initialVisibleCount: 1 },
  hideColumnLabels: true,
  mobileOriginalTable: true,
  mobileTableDisplayMode: 'drilldown',
  mobileDrilldownOmitLeadingColumns: 1,
  mobileDrilldownRepeatHeaderStartRow: 0,
  mobileDrilldownRepeatHeaderEndRow: 0,
  mobileDrilldownReverseColumns: true,
  mobileDrilldownColumnsPerView: 6,
  mobileItemCardBlockColumns: [1, 5],
  hideTitle: true,
  pageBreakBefore: true,
  rankingConfig: { optionsSource: 'manual', positions: 2 },
  choiceGroups: [{ id: 'cg1', groupKey: 'rad1', type: 'radio', label: '그룹' }],
  displayCondition: { logicType: 'AND', conditions: [] },
  priorAnswerCondition: { logicType: 'AND', conditions: [] },
  priorAnswerDisabled: true,
  questionCode: 'Q1',
  isCustomSpssVarName: true,
  exportLabel: '라벨',
  spssVarType: 'Numeric',
  spssMeasure: 'Nominal',
  exportCellOrder: 'row',
  stickyColumnCount: 2,
  fitTableToWidth: true,
  scaleMeanEnabled: true,
  answerQuoteEnabled: true,
  answerQuoteName: '인용',
  answerQuoteText: '{{Q1}}',
} as unknown as Question;

describe('발행 스냅샷 — 영속 필드 전수 대조', () => {
  const snapshotSentinel = () => {
    const snapshot = buildSurveySnapshot({
      id: 's1',
      title: '설문',
      questions: [SENTINEL],
      groups: [],
      settings: { isPublic: true, allowMultipleResponses: false, showProgressBar: true },
      lookups: [],
    } as never);
    return snapshot.questions[0] as unknown as Record<string, unknown>;
  };

  it('스냅샷이 담아야 할 영속 필드가 결과에 존재한다', () => {
    const question = snapshotSentinel();
    const missing = READ_FIELDS.filter(
      (field) => !INTENTIONALLY_OMITTED.has(field) && question[field] === undefined,
    );
    expect(missing).toEqual([]);
  });

  it('일부러 뺀다고 적은 필드는 정말 스냅샷에 없다', () => {
    const question = snapshotSentinel();
    const present = [...INTENTIONALLY_OMITTED].filter((field) => question[field] !== undefined);
    expect(present).toEqual([]);
  });

  it('개인정보 암호화 표시는 스냅샷에 실린다 — 저장 경계가 「배포본 ∪ 지금 문항」으로 암호화 대상을 고른다', () => {
    // submitted-answers 의 loadPiiQuestionIds 가 스냅샷의 piiEncrypted 를 SQL 로 읽는다. 여기서 빠지면
    // 배포 뒤 지금 문항에서 끈 문항의 진행 중 응답이 그 버전의 설정과 달리 평문으로 저장된다.
    expect(snapshotSentinel()['piiEncrypted']).toBe(true);
  });

  it('sentinel 이 모든 영속 필드를 덮는다 (테스트 자기 검증)', () => {
    const row = SENTINEL as unknown as Record<string, unknown>;
    const uncovered = READ_FIELDS.filter((field) => row[field] == null);
    expect(uncovered).toEqual([]);
  });
});

describe('발행 스냅샷 — 문항의 슬라이더 방향', () => {
  const snapshotQuestion = (question: Question) =>
    buildSurveySnapshot({
      id: 's1',
      title: '설문',
      questions: [question],
      groups: [],
      settings: { isPublic: true, allowMultipleResponses: false, showProgressBar: true },
      lookups: [],
    } as never).questions[0] as unknown as Record<string, unknown>;

  const radio = { id: 'q1', type: 'radio', title: '추천 의향', required: true, order: 1 };

  it.each(['positive-right', 'positive-left'] as const)('%s 를 그대로 얼린다', (direction) => {
    const frozen = snapshotQuestion({ ...radio, scaleSlider: direction } as unknown as Question);
    expect(frozen['scaleSlider']).toBe(direction);
  });

  it('꺼진 문항은 저장되는 스냅샷이 한 글자도 달라지지 않는다 — null 이 실려 와도 싣지 않는다', () => {
    const before = JSON.stringify(snapshotQuestion(radio as unknown as Question));
    const cleared = JSON.stringify(
      snapshotQuestion({ ...radio, scaleSlider: null } as unknown as Question),
    );

    expect(cleared).toBe(before);
    expect(cleared).not.toContain('scaleSlider');
  });
});

describe('발행 스냅샷 — 조각 좌우 반전 · 조각 한 화면 칸 수', () => {
  const snapshotQuestion = (question: Question) =>
    buildSurveySnapshot({
      id: 's1',
      title: '설문',
      questions: [question],
      groups: [],
      settings: { isPublic: true, allowMultipleResponses: false, showProgressBar: true },
      lookups: [],
    } as never).questions[0] as unknown as Record<string, unknown>;

  const table = { id: 'q1', type: 'table', title: '만족도', required: true, order: 1 };

  it('켠 값을 그대로 얼린다', () => {
    const frozen = snapshotQuestion({
      ...table,
      mobileDrilldownReverseColumns: true,
      mobileDrilldownColumnsPerView: 6,
    } as unknown as Question);
    expect(frozen['mobileDrilldownReverseColumns']).toBe(true);
    expect(frozen['mobileDrilldownColumnsPerView']).toBe(6);
  });

  it('꺼진 문항은 저장되는 스냅샷이 한 글자도 달라지지 않는다 — false·null 이 실려 와도 싣지 않는다', () => {
    const before = JSON.stringify(snapshotQuestion(table as unknown as Question));
    const cleared = JSON.stringify(
      snapshotQuestion({
        ...table,
        mobileDrilldownReverseColumns: false,
        mobileDrilldownColumnsPerView: null,
      } as unknown as Question),
    );

    expect(cleared).toBe(before);
    expect(cleared).not.toContain('mobileDrilldownReverseColumns');
    expect(cleared).not.toContain('mobileDrilldownColumnsPerView');
  });
});

describe('발행 스냅샷 — 표 안 슬라이더', () => {
  const snapshotQuestion = (question: Question) =>
    buildSurveySnapshot({
      id: 's1',
      title: '설문',
      questions: [question],
      groups: [],
      settings: { isPublic: true, allowMultipleResponses: false, showProgressBar: true },
      lookups: [],
    } as never).questions[0] as unknown as Record<string, unknown>;

  const table = { id: 'q1', type: 'table', title: '만족도', required: true, order: 1 };

  it('켠 값을 그대로 얼린다', () => {
    const frozen = snapshotQuestion({ ...table, scaleSliderInTable: true } as unknown as Question);
    expect(frozen['scaleSliderInTable']).toBe(true);
  });

  it('꺼진 문항은 저장되는 스냅샷이 한 글자도 달라지지 않는다 — false 가 실려 와도 싣지 않는다', () => {
    const before = JSON.stringify(snapshotQuestion(table as unknown as Question));
    const cleared = JSON.stringify(
      snapshotQuestion({ ...table, scaleSliderInTable: false } as unknown as Question),
    );

    expect(cleared).toBe(before);
    expect(cleared).not.toContain('scaleSliderInTable');
  });
});
