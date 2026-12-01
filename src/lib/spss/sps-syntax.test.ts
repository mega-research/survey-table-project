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

/** 문항 하나의 블록 — 주석 줄부터 빈 줄 앞까지 */
function blockOf(syntax: string, code: string): string {
  const start = syntax.split('\n').findIndex((l) => l.startsWith(`* ${code}`));
  const lines = syntax.split('\n').slice(start);
  return lines.slice(0, lines.indexOf('')).join('\n');
}

describe('generateSpssSyntax — 변수 사전', () => {
  it('척도 문항에 변수 라벨·값 라벨·결측·측정수준을 모두 낸다', () => {
    const block = blockOf(syntaxOf([scale]), 'Q1');
    expect(block).toBe(
      [
        '* Q1. 전반적으로 만족하십니까?.',
        'VARIABLE LABELS',
        "  Q1 'Q1. 전반적으로 만족하십니까?'.",
        'VALUE LABELS Q1',
        "  1 '1점 (매우 불만족)'",
        "  2 '2점'",
        "  3 '3점'",
        "  97 '해당없음'",
        "  98 '모름'.",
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
    for (const block of syntax.split('\n\n').filter((b) => b.startsWith('* Q'))) {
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

  it('변수가 하나도 없으면 null', () => {
    expect(generateSpssSyntax([], [])).toBeNull();
  });
});
