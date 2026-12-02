import { describe, expect, it } from 'vitest';

import { generateSPSSColumns } from '@/lib/analytics/spss-excel-export';
import { generateSpssSyntax } from '@/lib/spss/sps-syntax';
import type { Question } from '@/types/survey';

// .sps 는 엑셀 Raw Data 를 SPSS 로 읽은 데이터에 돌리는 변수 사전이다 — 실무는 .sav 를 바로 열지 않고
// 엑셀을 에디팅한 뒤 SPSS 로 읽으므로, 라벨·결측·측정수준이 여기 없으면 아무 데도 없다.

function q(overrides: Record<string, unknown>): Question {
  return { required: false, order: 1, ...overrides } as unknown as Question;
}

const opt = (code: number, label: string, extra: Record<string, unknown> = {}) => ({
  id: `o${code}`,
  label,
  value: String(code),
  spssNumericCode: code,
  optionCode: String(code),
  ...extra,
});

const scale = q({
  id: 'q1',
  type: 'radio',
  title: 'Q1. 전반적으로 만족하십니까?',
  questionCode: 'Q1',
  spssMeasure: 'Ordinal',
  options: [
    opt(1, '1점 (매우 불만족)'),
    opt(2, '2점'),
    opt(3, '3점'),
    opt(97, '해당없음', { excludeFromMean: true }),
    opt(98, '모름', { excludeFromMean: true }),
  ],
});

const multi = q({
  id: 'q2',
  type: 'checkbox',
  title: '이용 매체를 모두 고르세요',
  questionCode: 'Q2',
  order: 2,
  options: [opt(1, 'TV'), opt(2, '라디오')],
});

const memo = q({ id: 'q3', type: 'text', title: '의견', questionCode: 'Q3', order: 3 });

const syntaxOf = (questions: Question[]) =>
  generateSpssSyntax(generateSPSSColumns(questions), questions)!;

/** 문항 하나의 블록 — 주석 줄부터 문항 사이 빈 줄 둘 앞까지(문항 안 명령 사이는 빈 줄 하나) */
function blockOf(syntax: string, code: string): string {
  const start = syntax.indexOf(`* ${code}`);
  const end = syntax.indexOf('\n\n\n', start);
  return syntax.slice(start, end === -1 ? undefined : end).trimEnd();
}

describe('generateSpssSyntax — 변수 사전', () => {
  it('척도 문항에 변수 라벨·값 라벨·결측·측정수준을 모두 낸다', () => {
    const block = blockOf(syntaxOf([scale]), 'Q1');
    expect(block).toBe(
      [
        '* Q1. 전반적으로 만족하십니까?.',
        'VARIABLE LABELS',
        "  Q1 'Q1. 전반적으로 만족하십니까?'.",
        '',
        'VALUE LABELS Q1',
        "  1 '1점 (매우 불만족)'",
        "  2 '2점'",
        "  3 '3점'",
        "  97 '해당없음'",
        "  98 '모름'.",
        '',
        'MISSING VALUES Q1 (97, 98).',
        'VARIABLE LEVEL Q1 (ORDINAL).',
      ].join('\n'),
    );
  });

  it('결측은 번호가 아니라 「평균에서 제외」 표시를 따른다 — 99 기타는 결측이 아니다', () => {
    const other = q({
      id: 'q4',
      type: 'radio',
      title: '품목',
      questionCode: 'Q4',
      options: [opt(1, '우유'), opt(99, '기타')],
    });
    expect(syntaxOf([other])).not.toContain('MISSING VALUES');
  });

  it('제외 코드가 넷 이상이면 범위로 낸다', () => {
    const wide = q({
      id: 'q5',
      type: 'radio',
      title: '척도',
      questionCode: 'Q5',
      options: [
        opt(1, '1점'),
        opt(2, '2점'),
        ...[96, 97, 98, 99].map((n) => opt(n, `특수${n}`, { excludeFromMean: true })),
      ],
    });
    expect(syntaxOf([wide])).toContain('MISSING VALUES Q5 (96 THRU 99).');
  });

  it('여러 줄 명령은 빈 줄 하나로 띄우고 한 줄 명령은 붙여 두며, 문항 사이는 빈 줄 둘이다', () => {
    const twoLabels = q({
      id: 'q7',
      type: 'radio',
      title: '두 라벨',
      questionCode: 'Q7',
      options: [opt(1, '예'), opt(2, '아니오')],
    });
    const syntax = syntaxOf([scale, multi]);
    // 값 라벨이 다른 변수끼리는 VALUE LABELS 가 둘 — 사이에 빈 줄
    expect(blockOf(syntax, 'Q2')).toContain("'라디오'.\n\n");
    expect(blockOf(syntax, 'Q1')).toContain("'모름'.\n\nMISSING VALUES Q1 (97, 98).\nVARIABLE LEVEL Q1 (ORDINAL).");
    expect(syntax).toContain("VARIABLE LEVEL Q1 (ORDINAL).\n\n\n* Q2");
    expect(syntax).not.toContain('\n\n\n\n');
    expect(syntaxOf([twoLabels])).toMatch(/VARIABLE LABELS\n {2}Q7 '두 라벨'\.\n\nVALUE LABELS Q7\n/);
  });

  it('복수 선택 보기 변수의 값 라벨은 「선택」이 아니라 보기 글자다', () => {
    const block = blockOf(syntaxOf([multi]), 'Q2');
    expect(block).toContain("VALUE LABELS Q2_1 Q2_2\n  1 'TV'\n  2 '라디오'.");
    expect(block).not.toContain('선택');
  });

  it('문자 변수는 변수 라벨만 내고 값 라벨·결측·측정수준을 내지 않는다', () => {
    const block = blockOf(syntaxOf([memo]), 'Q3');
    // 라벨은 .sav 와 같다 — 변수 하나짜리 문항은 제목 그대로
    expect(block).toContain("  Q3 '의견'.");
    expect(block).not.toMatch(/VALUE LABELS|MISSING VALUES|VARIABLE LEVEL/);
  });

  it('명령은 문항마다 따로다 — 한 명령이 다른 문항의 변수를 가리키지 않는다', () => {
    const syntax = syntaxOf([scale, multi, memo]);
    for (const block of syntax.split('\n\n\n').filter((b) => b.startsWith('* Q'))) {
      const code = block.match(/^\* (Q\d)/)![1]!;
      const names = [...block.matchAll(/\b(Q\d)(?:_\w+)?\b/g)].map((m) => m[1]);
      expect(new Set(names)).toEqual(new Set([code]));
    }
  });

  it('라벨의 작은따옴표는 겹치고 줄바꿈은 접는다', () => {
    const quoted = q({
      id: 'q6',
      type: 'radio',
      title: "Q6. 'AI'\n활용",
      questionCode: 'Q6',
      options: [opt(1, "그렇다 '매우'"), opt(2, '아니다')],
    });
    const syntax = syntaxOf([quoted]);
    expect(syntax).toContain("  Q6 'Q6. ''AI'' 활용'.");
    expect(syntax).toContain("  1 '그렇다 ''매우'''");
  });

  it('긴 변수 목록도 한 줄이 256자를 넘지 않는다', () => {
    const many = q({
      id: 'q7',
      type: 'checkbox',
      title: '많은 보기',
      questionCode: 'Q7_LONG_QUESTION_CODE',
      options: Array.from({ length: 40 }, (_, i) =>
        opt(i + 1, `보기 ${i + 1}`, { optionCode: `opt${String(i + 1).padStart(2, '0')}` }),
      ),
    });
    const syntax = syntaxOf([many]);
    expect(Math.max(...syntax.split('\n').map((l) => l.length))).toBeLessThanOrEqual(256);
    // 접혀도 세트는 마침표 하나로 끝난다
    const sets = syntax.split('* 복수응답 세트.')[1]!;
    expect(sets.match(/\.$/gm)).toHaveLength(1);
  });

  it('범위와 낱값을 함께 결측으로 낸다 — 제외 코드 1·97·98·99', () => {
    const wide = q({
      id: 'q8',
      type: 'radio',
      title: '척도',
      questionCode: 'Q8',
      options: [
        opt(1, '모름', { excludeFromMean: true }),
        opt(2, '2점'),
        ...[97, 98, 99].map((n) => opt(n, `특수${n}`, { excludeFromMean: true })),
      ],
    });
    expect(syntaxOf([wide])).toContain('MISSING VALUES Q8 (97 THRU 99, 1).');
  });

  it('안내문 동의는 Raw 에서 글자 「동의」라 숫자 값 라벨·측정수준을 내지 않는다', () => {
    const notice = q({
      id: 'n1',
      type: 'notice',
      title: '개인정보 동의',
      questionCode: 'PER',
      requiresAcknowledgment: true,
    });
    const block = blockOf(syntaxOf([notice]), 'PER');
    expect(block).toContain('PER ');
    expect(block).not.toMatch(/VALUE LABELS|VARIABLE LEVEL|MISSING VALUES/);
  });

  it('보기 소스 표의 선택 칸은 Raw 에 나가는 보기 키로 값 라벨을 단다', () => {
    const table = (values: [string, string]) =>
      q({
        id: 'q9',
        type: 'radio',
        title: '보기 소스 표',
        questionCode: 'Q9',
        tableColumns: [{ id: 'c1', label: '보기' }, { id: 'c2', label: '경험' }],
        tableRowsData: [
          {
            id: 'r1',
            label: '행1',
            cells: [
              { id: 'opt1', content: '항목', type: 'choice_opt', spssNumericCode: 1 },
              {
                id: 'rc1',
                content: '',
                type: 'radio',
                cellCode: 'Q9_r1_c2',
                radioOptions: [
                  { id: 'a', label: '있음', value: values[0], spssNumericCode: 1 },
                  { id: 'b', label: '없음', value: values[1], spssNumericCode: 2 },
                ],
              },
            ],
          },
        ],
      });
    // 글자 키 — 문자 변수라 값도 글자
    expect(syntaxOf([table(['Y', 'N'])])).toContain("VALUE LABELS Q9_r1_c2\n  'Y' '있음'\n  'N' '없음'.");
    // 숫자 키가 응답값과 다르면 Raw 값(키)을 따른다
    expect(syntaxOf([table(['10', '20'])])).toContain("VALUE LABELS Q9_r1_c2\n  10 '있음'\n  20 '없음'.");
  });

  it('긴 영문 라벨과 작은따옴표도 줄 상한 안에서 따옴표를 닫는다', () => {
    const title = `Q1. ${"How satisfied are you with the 'service' overall ".repeat(8)}`;
    const long = q({
      id: 'q10',
      type: 'radio',
      title,
      questionCode: 'Q10_A_VERY_LONG_QUESTION_CODE_FOR_TESTING',
      options: [opt(1, "It's 'great' ".repeat(12)), opt(2, '2')],
    });
    const lines = syntaxOf([long]).split('\n');
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(256);
    const labelLine = lines.find((l) => l.startsWith('  Q10_A_VERY'))!;
    expect(labelLine).toMatch(/'\.$/);
    // 겹친 따옴표가 반으로 잘리지 않았다 — 닫는 따옴표 앞의 작은따옴표 수가 짝수
    const body = labelLine.slice(labelLine.indexOf("'") + 1, -2);
    expect((body.match(/'/g) ?? []).length % 2).toBe(0);
  });

  it('변수가 하나도 없으면 null', () => {
    expect(generateSpssSyntax([], [])).toBeNull();
  });
});
