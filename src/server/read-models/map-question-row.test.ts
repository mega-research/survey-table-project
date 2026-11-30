import { describe, expect, it } from 'vitest';

import {
  CONSOLE_OWNED_QUESTION_FIELDS,
  PERSISTED_QUESTION_FIELDS,
} from '@/db/schema/question-persisted-fields';
import { mapQuestionRow } from '@/server/read-models/survey-structure';

/**
 * 읽기 매퍼 전수 대조 — 쓰기 채널 SSOT(PERSISTED_QUESTION_FIELDS)의 읽기 방향 거울.
 *
 * mapQuestionRow 는 발행 스냅샷과 빌더 로드가 공유하는 유일한 DB행→Question 매퍼인데,
 * 필드를 명시 나열하므로 신규 컬럼 누락이 조용히 값을 떨어뜨린다 — noticeBgColor 가
 * 발행 스냅샷에서 증발해 응답 페이지에만 옛 색이 남던 실사고의 재발 방지망.
 * 모든 영속 필드를 non-null 로 채운 행을 넣고, 매핑 결과에 각 키가 존재해야 한다.
 */

// 각 필드에 매퍼의 != null 가드를 통과하는 최소 유효값을 준다.
/** 읽기 방향은 빌더 밖 화면이 쓰는 컬럼(CONSOLE_OWNED_QUESTION_FIELDS)까지 대조한다. */
const READ_FIELDS = [...PERSISTED_QUESTION_FIELDS, ...CONSOLE_OWNED_QUESTION_FIELDS];

const SENTINEL_ROW: Record<string, unknown> = {
  id: 'q1',
  surveyId: 's1',
  createdAt: new Date(),
  updatedAt: new Date(),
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
  tableHeaderGrid: { rows: [] },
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
  stickyColumnCount: 2,
  fitTableToWidth: true,
  scaleMeanEnabled: true,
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
  rankingConfig: { optionsSource: 'manual', rankCount: 2 },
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
  answerQuoteEnabled: true,
  answerQuoteName: '인용',
  answerQuoteText: '{{Q1}}',
};

describe('mapQuestionRow — 영속 필드 전수 매핑', () => {
  it('PERSISTED_QUESTION_FIELDS 의 모든 필드가 매핑 결과에 존재한다', () => {
    const mapped = mapQuestionRow(SENTINEL_ROW as never) as unknown as Record<string, unknown>;
    const missing = READ_FIELDS.filter((field) => !(field in mapped));
    expect(missing).toEqual([]);
  });

  it('sentinel 행 자체가 모든 영속 필드를 덮는다 (테스트 자기 검증)', () => {
    const uncovered = READ_FIELDS.filter(
      (field) => SENTINEL_ROW[field] === undefined || SENTINEL_ROW[field] === null,
    );
    expect(uncovered).toEqual([]);
  });
});

describe('mapQuestionRow — 문항의 슬라이더 방향', () => {
  it.each(['positive-right', 'positive-left'] as const)('%s 를 그대로 싣는다', (direction) => {
    const mapped = mapQuestionRow({ ...SENTINEL_ROW, scaleSlider: direction } as never);
    expect(mapped.scaleSlider).toBe(direction);
  });

  it('꺼진 값(NULL)은 키째 싣지 않는다 — 값이 없는 기존 문항의 로드 결과가 그대로다', () => {
    const withoutColumn = { ...SENTINEL_ROW };
    delete withoutColumn['scaleSlider'];
    const before = mapQuestionRow(withoutColumn as never);
    const after = mapQuestionRow({ ...SENTINEL_ROW, scaleSlider: null } as never);

    expect('scaleSlider' in after).toBe(false);
    expect(after).toEqual(before);
  });
});

describe('mapQuestionRow — 보기 필드 보존', () => {
  it('언어 보기의 locale 이 옵션 코드 복원을 지나도 남는다 (CONTEXT.md 「언어 문항」)', () => {
    const mapped = mapQuestionRow({
      ...SENTINEL_ROW,
      type: 'radio',
      options: [
        { id: 'o1', label: '한국어', value: '1', locale: 'ko' },
        { id: 'o2', label: '中文', value: '2', locale: 'zh' },
      ],
    } as never);
    expect(mapped.options?.map((o) => o.locale)).toEqual(['ko', 'zh']);
  });
});

describe('mapQuestionRow — 조각 좌우 반전 · 조각 한 화면 칸 수', () => {
  it('켠 값을 그대로 싣는다', () => {
    const mapped = mapQuestionRow({
      ...SENTINEL_ROW,
      mobileDrilldownReverseColumns: true,
      mobileDrilldownColumnsPerView: 5,
    } as never);
    expect(mapped.mobileDrilldownReverseColumns).toBe(true);
    expect(mapped.mobileDrilldownColumnsPerView).toBe(5);
  });

  it('꺼진 값(false · NULL)은 키째 싣지 않는다 — 기존 문항의 로드 결과가 그대로다', () => {
    const withoutColumns = { ...SENTINEL_ROW };
    delete withoutColumns['mobileDrilldownReverseColumns'];
    delete withoutColumns['mobileDrilldownColumnsPerView'];
    const before = mapQuestionRow(withoutColumns as never);
    const after = mapQuestionRow({
      ...SENTINEL_ROW,
      mobileDrilldownReverseColumns: false,
      mobileDrilldownColumnsPerView: null,
    } as never);

    expect('mobileDrilldownReverseColumns' in after).toBe(false);
    expect('mobileDrilldownColumnsPerView' in after).toBe(false);
    expect(after).toEqual(before);
  });
});

describe('mapQuestionRow — 표 안 슬라이더', () => {
  it('켠 값을 그대로 싣는다', () => {
    const mapped = mapQuestionRow({ ...SENTINEL_ROW, scaleSliderInTable: true } as never);
    expect(mapped.scaleSliderInTable).toBe(true);
  });

  it('꺼진 값(false)은 키째 싣지 않는다 — 기존 문항의 로드 결과가 그대로다', () => {
    const withoutColumn = { ...SENTINEL_ROW };
    delete withoutColumn['scaleSliderInTable'];
    const before = mapQuestionRow(withoutColumn as never);
    const after = mapQuestionRow({ ...SENTINEL_ROW, scaleSliderInTable: false } as never);

    expect('scaleSliderInTable' in after).toBe(false);
    expect(after).toEqual(before);
  });
});
