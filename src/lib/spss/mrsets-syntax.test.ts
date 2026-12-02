import { describe, expect, it } from 'vitest';

import { generateSPSSColumns } from '@/lib/analytics/spss-excel-export';
import { buildMrsetNameMap } from '@/lib/spss/mrsets-syntax';
import { generateSpssSyntax } from '@/lib/spss/sps-syntax';
import type { Question } from '@/types/survey';

/** .sps 의 복수응답 세트 부분 — 앞쪽 변수 사전(라벨)은 모든 변수를 다루므로 세트 판정은 여기서 본다 */
const setsPart = (syntax: string | null) => syntax?.split('* 복수응답 세트.')[1] ?? '';

function q(overrides: Record<string, unknown>): Question {
  return {
    id: 'q1',
    title: '질문',
    required: false,
    order: 1,
    questionCode: 'Q1',
    ...overrides,
  } as unknown as Question;
}

const checkboxManual = q({
  type: 'checkbox',
  title: "이용 매체를 모두 고르세요. '복수응답'",
  options: [
    { id: 'o1', label: 'TV', value: 'o1', optionCode: '1', spssNumericCode: 1 },
    { id: 'o2', label: '라디오', value: 'o2', optionCode: '2', spssNumericCode: 2 },
  ],
});

const checkboxTableSource = q({
  id: 'q2',
  questionCode: 'Q2',
  type: 'checkbox',
  title: '보유 기기',
  tableRowsData: [
    {
      id: 'r1',
      label: '행1',
      cells: [
        { id: 'cellA', content: 'UHD', type: 'choice_opt', spssNumericCode: 1 },
        { id: 'cellB', content: 'FHD', type: 'choice_opt', spssNumericCode: 2 },
      ],
    },
  ],
});

const radioQuestion = q({
  id: 'q3',
  questionCode: 'Q3',
  type: 'radio',
  options: [{ id: 'o1', label: '예', value: 'o1', spssNumericCode: 1 }],
});

describe('generateSpssSyntax - 질문 단위 MCGROUP', () => {
  it('manual checkbox 질문은 optionCode 변수명으로 MCGROUP을 만든다', () => {
    const questions = [checkboxManual];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax).toContain('MRSETS');
    expect(syntax).toContain('/MCGROUP NAME=$Q1');
    expect(syntax).toContain('VARIABLES=Q1_1 Q1_2');
  });

  it('MCGROUP 구성 변수 모두에 동일한 전체 범주 값 라벨을 먼저 정의한다', () => {
    const questions = [checkboxManual];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);

    expect(syntax).toContain('VALUE LABELS Q1_1 Q1_2');
    expect(syntax).toContain("  1 'TV'");
    expect(syntax).toContain("  2 '라디오'.");
    expect(syntax!.indexOf('VALUE LABELS')).toBeLessThan(syntax!.indexOf('MRSETS'));
  });

  it('설문 숫자 설정을 SPS FORMATS 명령으로 내보낸다', () => {
    const numericTable = q({
      id: 'q3',
      questionCode: 'Q3',
      type: 'table',
      title: 'KPI',
      tableColumns: [
        { id: 'c1', label: '매출', columnCode: 'sales' },
        { id: 'c2', label: '비중', columnCode: 'share' },
      ],
      tableRowsData: [
        {
          id: 'r1',
          label: '2025년',
          rowCode: 'y2025',
          cells: [
            {
              id: 'amount',
              type: 'input',
              content: '',
              spssVarType: 'Numeric',
              spssMeasure: 'Continuous',
              numberFormat: { thousandSeparator: true, decimalPlaces: 0 },
            },
            {
              id: 'share',
              type: 'input',
              content: '',
              spssVarType: 'Numeric',
              spssMeasure: 'Continuous',
              numberFormat: { unit: 'percent', decimalPlaces: 1 },
            },
          ],
        },
      ],
    });
    const questions = [checkboxManual, numericTable];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);

    expect(syntax).toContain('FORMATS Q3_y2025_sales (COMMA20.0).');
    expect(syntax).toContain('FORMATS Q3_y2025_share (PCT12.1).');
  });

  it('checkbox 세트가 없어도 FORMATS 라인이 있으면 문법을 생성한다', () => {
    const numericOnly = q({
      id: 'q7',
      questionCode: 'Q7',
      type: 'table',
      title: '매출',
      tableColumns: [{ id: 'c1', label: '매출', columnCode: 'sales' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '2025년',
          rowCode: 'y2025',
          cells: [
            {
              id: 'amount',
              type: 'input',
              content: '',
              spssVarType: 'Numeric',
              spssMeasure: 'Continuous',
              numberFormat: { thousandSeparator: true, decimalPlaces: 0 },
            },
          ],
        },
      ],
    });
    const questions = [numericOnly];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);

    expect(syntax).not.toBeNull();
    expect(syntax).toContain('FORMATS Q7_y2025_sales (COMMA20.0).');
    expect(syntax).not.toContain('MRSETS');
    expect(syntax).not.toContain('VALUE LABELS');
  });

  it('choice-group-item 값 라벨은 그룹 접두 없이 보기 라벨만 쓴다', () => {
    // 세트 LABEL 이 이미 그룹 라벨을 담으므로 카테고리 라벨에 "그룹 - " 접두는 중복이다.
    const grouped = q({
      id: 'q8',
      questionCode: 'Q8',
      type: 'checkbox',
      title: '이용경험',
      choiceGroups: [{ id: 'gc2', groupKey: 'cb2', type: 'checkbox', label: '채널' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '행1',
          cells: [
            {
              id: 'cellG',
              content: '온라인',
              type: 'choice_opt',
              choiceGroupId: 'gc2',
              spssNumericCode: 1,
            },
            {
              id: 'cellH',
              content: '오프라인',
              type: 'choice_opt',
              choiceGroupId: 'gc2',
              spssNumericCode: 2,
            },
          ],
        },
      ],
    });
    const questions = [grouped];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);

    expect(syntax).toContain("LABEL='채널'");
    expect(syntax).toContain("  1 '온라인'");
    expect(syntax).toContain("  2 '오프라인'.");
    expect(syntax).not.toContain('채널 - ');
  });

  it('카테고리가 비어 있는 세트는 VALUE LABELS 블록을 만들지 않는다', () => {
    // choiceGroupMemberCode 없는 choice-group-item — 값을 특정할 수 없어 카테고리가 빈다.
    // VALUE LABELS 를 변수명만 나열한 채 emit 하면 종결 마침표가 없는 불법 sps 가 된다.
    const question = q({ type: 'checkbox' });
    const cols = ['a', 'b'].map((suffix) => ({
      spssVarName: `Q1_${suffix}`,
      questionText: '질문',
      optionLabel: '보기',
      questionId: 'q1',
      type: 'choice-group-item' as const,
      choiceGroupKey: 'g1',
    }));
    const syntax = generateSpssSyntax(cols, [question]);

    expect(syntax).toContain('/MCGROUP NAME=$Q1_g1');
    expect(syntax).not.toContain('VALUE LABELS');
  });

  it('라벨은 작은따옴표를 이중으로 escape한다', () => {
    const questions = [checkboxManual];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax).toContain("LABEL='이용 매체를 모두 고르세요. ''복수응답'''");
  });

  it('Case A 테이블소스 checkbox도 export와 동일한 변수명으로 묶는다', () => {
    const questions = [checkboxTableSource];
    const columns = generateSPSSColumns(questions);
    const syntax = generateSpssSyntax(columns, questions);
    expect(syntax).toContain('/MCGROUP NAME=$Q2');
    expect(syntax).toContain('VARIABLES=Q2_1 Q2_2');
    const exported = columns.filter((c) => c.type === 'checkbox-item').map((c) => c.spssVarName);
    expect(exported).toEqual(['Q2_1', 'Q2_2']);
  });

  it('radio 질문은 세트를 만들지 않는다', () => {
    const questions = [radioQuestion];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax).not.toContain('MRSETS');
  });

  it('변수가 하나도 없으면 null을 반환한다', () => {
    expect(generateSpssSyntax([], [])).toBeNull();
  });

  it('명령은 마침표로 끝난다', () => {
    const questions = [checkboxManual];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax?.trimEnd().endsWith('.')).toBe(true);
  });

  it('_text 사이드카와 _etc 변수는 세트에 포함하지 않는다', () => {
    const withText = q({
      id: 'q4',
      questionCode: 'Q4',
      type: 'checkbox',
      allowOtherOption: true,
      options: [
        {
          id: 'o1',
          label: 'A',
          value: 'o1',
          optionCode: '1',
          spssNumericCode: 1,
          allowTextInput: true,
        },
        { id: 'o2', label: 'B', value: 'o2', optionCode: '2', spssNumericCode: 2 },
      ],
    });
    const questions = [withText];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax).toContain('VARIABLES=Q4_1 Q4_2.');
    expect(setsPart(syntax)).not.toContain('_text');
    expect(setsPart(syntax)).not.toContain('_etc');
  });
});

describe('generateSpssSyntax - 테이블 checkbox 셀 단위 MCGROUP', () => {
  const tableQuestion = q({
    id: 'q5',
    questionCode: 'T1',
    type: 'table',
    tableColumns: [{ id: 'c1', label: '열1' }],
    tableRowsData: [
      {
        id: 'r1',
        label: '행1',
        cells: [
          {
            id: 'cellCb',
            content: '',
            type: 'checkbox',
            cellCode: 'T1_r1_c1',
            exportLabel: 'T1_열1_행1',
            checkboxOptions: [
              { id: 'co1', label: '보기A', value: 'co1', spssNumericCode: 5 },
              { id: 'co2', label: '보기B', value: 'co2', spssNumericCode: 7 },
            ],
          },
        ],
      },
      {
        id: 'r2',
        label: '행2',
        cells: [
          {
            id: 'cellRadio',
            content: '',
            type: 'radio',
            cellCode: 'T1_r2_c1',
            radioOptions: [{ id: 'ro1', label: 'R', value: 'ro1', spssNumericCode: 1 }],
          },
        ],
      },
    ],
  });

  it('checkbox 셀마다 cellCode 이름으로 MCGROUP을 만들고 변수명은 export와 일치한다', () => {
    const questions = [tableQuestion];
    const columns = generateSPSSColumns(questions);
    const syntax = generateSpssSyntax(columns, questions);

    const cellVars = columns
      .filter((c) => c.tableCellId === 'cellCb' && c.tableCellType === 'checkbox')
      .map((c) => c.spssVarName);
    expect(cellVars.length).toBe(2);
    expect(syntax).toContain(
      `/MCGROUP NAME=$T1_r1_c1 LABEL='T1_열1_행1' VARIABLES=${cellVars.join(' ')}`,
    );
    expect(syntax).toContain("  5 '보기A'");
    expect(syntax).toContain("  7 '보기B'.");
  });

  it('radio 셀은 세트를 만들지 않는다', () => {
    const questions = [tableQuestion];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(setsPart(syntax)).not.toContain('T1_r2_c1');
  });

  it('cellCode가 없는 checkbox 셀은 건너뛴다', () => {
    const noCode = q({
      id: 'q6',
      questionCode: 'T2',
      type: 'table',
      tableColumns: [{ id: 'c1', label: '열1' }],
      tableRowsData: [
        {
          id: 'r1',
          label: '행1',
          cells: [
            {
              id: 'cellX',
              content: '',
              type: 'checkbox',
              checkboxOptions: [{ id: 'o1', label: 'A', value: 'o1', spssNumericCode: 1 }],
            },
          ],
        },
      ],
    });
    const questions = [noCode];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    // cellCode 없는 셀이 스킵되고 다른 세트도 없으므로 MRSETS 가 없어야 한다
    expect(syntax).not.toContain('MRSETS');
  });

  it('세트마다 MRSETS 명령을 따로 낸다 — 엑셀에서 지운 열 하나가 다른 세트까지 날리지 않게', () => {
    const questions = [checkboxManual, tableQuestion];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    const mcgroupLines = syntax!.split('\n').filter((l) => l.includes('/MCGROUP'));
    expect(mcgroupLines.length).toBe(2);
    expect(syntax!.match(/^MRSETS$/gm)).toHaveLength(2);
    expect(mcgroupLines.every((l) => l.endsWith('.'))).toBe(true);
  });
});

describe('generateSpssSyntax - 변수 하나짜리 세트', () => {
  // SPSS MRSETS 는 세트마다 변수 둘 이상을 요구한다 — 하나짜리 /MCGROUP 이 하나라도 있으면
  // MRSETS 명령 전체가 오류로 멈춰 멀쩡한 세트까지 정의되지 않는다(피지컬 AI C1-3 「해당 없음」 칸).
  const singleOptionCell = q({
    id: 'q7',
    questionCode: 'C1_3',
    type: 'table',
    tableColumns: [{ id: 'c1', label: '2024년 실적' }],
    tableRowsData: [
      {
        id: 'r1',
        label: '해당 없음',
        cells: [
          {
            id: 'cellNa',
            content: '',
            type: 'checkbox',
            cellCode: 'C1_3_r01_c02',
            checkboxOptions: [{ id: 'na', label: '해당 없음', value: 'na', spssNumericCode: 1 }],
          },
        ],
      },
    ],
  });

  it('보기 하나짜리 체크 칸은 MCGROUP 을 만들지 않고 값 라벨만 남긴다', () => {
    const questions = [singleOptionCell];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    expect(syntax).not.toBeNull();
    expect(syntax).not.toContain('MRSETS');
    expect(syntax).not.toContain('/MCGROUP');
    expect(syntax).toContain("VALUE LABELS C1_3_r01_c02_1\n  1 '해당 없음'.");
  });

  it('하나짜리 세트가 섞여도 나머지 세트는 MRSETS 로 나간다', () => {
    const questions = [checkboxManual, singleOptionCell];
    const syntax = generateSpssSyntax(generateSPSSColumns(questions), questions);
    const mcgroupLines = syntax!.split('\n').filter((l) => l.includes('/MCGROUP'));
    expect(mcgroupLines).toHaveLength(1);
    expect(mcgroupLines[0]).toContain('NAME=$Q1 ');
    expect(mcgroupLines[0]!.endsWith('.')).toBe(true);
  });

  it('코딩북의 다중응답 세트 열에도 하나짜리 세트를 적지 않는다', () => {
    const questions = [checkboxManual, singleOptionCell];
    const names = buildMrsetNameMap(generateSPSSColumns(questions), questions);
    expect(names.get('C1_3_r01_c02_1')).toBeUndefined();
    expect(names.get('Q1_1')).toBe('$Q1');
  });
});
