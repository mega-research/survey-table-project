import { describe, expect, it } from 'vitest';

import type {
  ChoiceGroup,
  Question,
  QuestionCondition,
  QuestionGroup,
  QuestionOption,
  TableCell,
  TableRow,
} from '@/types/survey';

import { bridgeQuotaAnswers, buildQuotaLanguageBridge } from './language-bridge';

/**
 * 다국어 설문의 쿼터 — 쿼터 조건은 문항 하나(보통 한국어판)에 걸리지만, 영어·베트남어로 답한 응답자는
 * 같은 문항 코드의 다른 언어판에 답이 있다. 내보내기의 「공유 변수명 열 합치기」와 같은 규칙으로 언어판을
 * 묶고, 보기는 코드 번호로 맞춘다.
 */

const OPT = (value: string, extra: Partial<QuestionOption> = {}): QuestionOption => ({
  id: `opt-${value}`,
  label: value,
  value,
  ...extra,
});

const LANG_OPTIONS: QuestionOption[] = [
  OPT('1', { label: '한국어', locale: 'ko' }),
  OPT('2', { label: 'English', locale: 'en' }),
  OPT('3', { label: 'Tiếng Việt', locale: 'vi' }),
];

const Q = (id: string, order: number, extra: Partial<Question> = {}): Question =>
  ({ id, type: 'radio', title: id, order, required: false, ...extra }) as Question;

const langMatch = (value: string): QuestionCondition => ({
  id: `c-${value}`,
  sourceQuestionId: 'lang',
  conditionType: 'value-match',
  requiredValues: [value],
  logicType: 'AND',
});

const G = (id: string, langValue: string): QuestionGroup => ({
  id,
  surveyId: 's',
  name: id,
  order: 1,
  displayCondition: { conditions: [langMatch(langValue)], logicType: 'AND' },
});

const GROUPS = [G('g-ko', '1'), G('g-en', '2'), G('g-vi', '3')];
const LANG = Q('lang', 0, { options: LANG_OPTIONS });

/** 보기표 radio — 칸 id 접두 + 보기 수. 그룹 하나(default)에 모두 담긴다. */
function choiceTable(prefix: string, count: number): Pick<Question, 'tableRowsData' | 'choiceGroups'> {
  const cells: TableCell[] = Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-c${i + 1}`,
    type: 'choice_opt',
    content: `${i + 1}`,
    choiceGroupId: `${prefix}-grp`,
  })) as TableCell[];
  const rows: TableRow[] = [{ id: `${prefix}-r1`, cells } as TableRow];
  const groups: ChoiceGroup[] = [
    { id: `${prefix}-grp`, groupKey: 'default', label: '학과', type: 'radio' } as ChoiceGroup,
  ];
  return { tableRowsData: rows, choiceGroups: groups };
}

const custom = { isCustomSpssVarName: true, questionCode: 'SQ5' };

describe('buildQuotaLanguageBridge — 언어판 찾기', () => {
  it('같은 문항 코드·직접 지정 변수명·다른 언어 묶음이면 언어판이다', () => {
    const questions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', options: [OPT('a'), OPT('b')] }),
      Q('en', 2, { ...custom, groupId: 'g-en', options: [OPT('x'), OPT('y')] }),
    ];
    const bridge = buildQuotaLanguageBridge(questions, GROUPS, ['ko']);
    expect(bridge['ko']?.map((s) => s.questionId)).toEqual(['en']);
  });

  it('변수명을 직접 지정하지 않았으면 묶지 않는다 — 내보내기도 합치지 않는다', () => {
    const questions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', options: [OPT('a')] }),
      Q('en', 2, { questionCode: 'SQ5', groupId: 'g-en', options: [OPT('x')] }),
    ];
    expect(buildQuotaLanguageBridge(questions, GROUPS, ['ko'])).toEqual({});
  });

  it('언어 문항이 없는 설문은 아무것도 묶지 않는다', () => {
    const questions = [
      Q('ko', 1, { ...custom, options: [OPT('a')] }),
      Q('en', 2, { ...custom, options: [OPT('x')] }),
    ];
    expect(buildQuotaLanguageBridge(questions, [], ['ko'])).toEqual({});
  });

  it('같은 언어 묶음에 같은 코드가 둘이면 어느 쪽인지 모호해 묶지 않는다', () => {
    const questions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', options: [OPT('a')] }),
      Q('en1', 2, { ...custom, groupId: 'g-en', options: [OPT('x')] }),
      Q('en2', 3, { ...custom, groupId: 'g-en', options: [OPT('y')] }),
    ];
    expect(buildQuotaLanguageBridge(questions, GROUPS, ['ko'])).toEqual({});
  });

  it('유형이 다르면 묶지 않는다', () => {
    const questions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', options: [OPT('a')] }),
      Q('en', 2, { ...custom, type: 'text', groupId: 'g-en' }),
    ];
    expect(buildQuotaLanguageBridge(questions, GROUPS, ['ko'])).toEqual({});
  });

  it('쿼터가 영어판에 걸려 있어도 한국어판을 언어판으로 찾는다', () => {
    const questions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', options: [OPT('a')] }),
      Q('en', 2, { ...custom, groupId: 'g-en', options: [OPT('x')] }),
    ];
    expect(buildQuotaLanguageBridge(questions, GROUPS, ['en'])['en']?.map((s) => s.questionId)).toEqual([
      'ko',
    ]);
  });
});

describe('bridgeQuotaAnswers — 언어판 답을 쿼터 문항의 답으로', () => {
  const questions = [
    LANG,
    Q('ko', 1, {
      ...custom,
      groupId: 'g-ko',
      options: [OPT('k1'), OPT('k2'), OPT('k3', { spssNumericCode: 9 })],
    }),
    Q('en', 2, {
      ...custom,
      groupId: 'g-en',
      options: [OPT('e1'), OPT('e2'), OPT('e9', { spssNumericCode: 9 })],
    }),
    Q('vi', 3, { ...custom, groupId: 'g-vi', options: [OPT('v1'), OPT('v2')] }),
  ];
  const bridge = buildQuotaLanguageBridge(questions, GROUPS, ['ko']);

  it('보기는 코드 번호로 맞춘다 — 영어판 2번은 한국어판 2번', () => {
    expect(bridgeQuotaAnswers(bridge, { en: 'e2' })['ko']).toEqual(['k2']);
  });

  it('직접 적은 코드(spssNumericCode)도 같은 코드끼리', () => {
    expect(bridgeQuotaAnswers(bridge, { en: 'e9' })['ko']).toEqual(['k3']);
  });

  it('기타 래퍼 응답도 푼다', () => {
    expect(bridgeQuotaAnswers(bridge, { vi: { selectedValue: 'v1', hasOther: true } })['ko']).toEqual([
      'k1',
    ]);
  });

  it('쿼터 문항에 이미 답이 있으면 건드리지 않는다', () => {
    expect(bridgeQuotaAnswers(bridge, { ko: 'k1', en: 'e2' })['ko']).toBe('k1');
  });

  it('짝이 없는 보기는 버린다 — 맞는 보기가 없으면 답을 만들지 않는다', () => {
    expect(bridgeQuotaAnswers(bridge, { vi: 'unknown' })).not.toHaveProperty('ko');
  });

  it('원래 답 객체를 바꾸지 않는다', () => {
    const answers = { en: 'e2' };
    bridgeQuotaAnswers(bridge, answers);
    expect(answers).toEqual({ en: 'e2' });
  });

  it('보기표 radio(그룹 답 {default: 칸 id})도 그룹 안 순번으로 맞춘다', () => {
    const tableQuestions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', ...choiceTable('ko', 34) }),
      Q('en', 2, { ...custom, groupId: 'g-en', ...choiceTable('en', 34) }),
    ];
    const tableBridge = buildQuotaLanguageBridge(tableQuestions, GROUPS, ['ko']);
    expect(bridgeQuotaAnswers(tableBridge, { en: { default: 'en-c1' } })['ko']).toEqual(['ko-c1']);
    expect(bridgeQuotaAnswers(tableBridge, { en: { default: 'en-c34' } })['ko']).toEqual(['ko-c34']);
  });

  it('숫자·글자 답은 그대로 옮긴다', () => {
    const numeric = [
      LANG,
      Q('ko', 1, { ...custom, type: 'text', inputType: 'number', groupId: 'g-ko' }),
      Q('en', 2, { ...custom, type: 'text', inputType: 'number', groupId: 'g-en' }),
    ];
    const numericBridge = buildQuotaLanguageBridge(numeric, GROUPS, ['ko']);
    expect(bridgeQuotaAnswers(numericBridge, { en: '42' })['ko']).toBe('42');
  });

  it('표 문항은 같은 모양일 때 칸을 자리로 맞춘다', () => {
    const table = (prefix: string): Partial<Question> => ({
      type: 'table',
      tableRowsData: [
        {
          id: `${prefix}-r1`,
          cells: [
            { id: `${prefix}-label`, type: 'text', content: 'addr' },
            { id: `${prefix}-in`, type: 'input', content: '' },
          ],
        },
      ] as TableRow[],
    });
    const tableQuestions = [
      LANG,
      Q('ko', 1, { ...custom, groupId: 'g-ko', ...table('ko') }),
      Q('en', 2, { ...custom, groupId: 'g-en', ...table('en') }),
    ];
    const tableBridge = buildQuotaLanguageBridge(tableQuestions, GROUPS, ['ko']);
    expect(bridgeQuotaAnswers(tableBridge, { en: { 'en-in': 'Seoul' } })['ko']).toEqual({
      'ko-in': 'Seoul',
    });
  });

  it('표 모양이 다르면 칸을 맞추지 않는다', () => {
    const tableQuestions = [
      LANG,
      Q('ko', 1, {
        ...custom,
        type: 'table',
        groupId: 'g-ko',
        tableRowsData: [{ id: 'r', cells: [{ id: 'ko-in', type: 'input' }] }] as TableRow[],
      }),
      Q('en', 2, {
        ...custom,
        type: 'table',
        groupId: 'g-en',
        tableRowsData: [
          { id: 'r', cells: [{ id: 'en-a', type: 'input' }, { id: 'en-b', type: 'input' }] },
        ] as TableRow[],
      }),
    ];
    expect(buildQuotaLanguageBridge(tableQuestions, GROUPS, ['ko'])).toEqual({});
  });
});
