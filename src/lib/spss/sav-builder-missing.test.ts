import { describe, expect, it } from 'vitest';

import { generateSavBuffer } from '@/lib/spss/sav-builder';
import type { Question, SurveySubmission } from '@/types/survey';

// ADR 0046 — 「평균에서 제외」 보기의 값이 .sav 변수 레코드의 사용자 결측으로 들어간다.
// sav-writer@1.0.0 은 결측값 자리를 0 으로 고정해 썼다(patches/sav-writer@1.0.0.patch 가 연다).
// 레코드를 직접 읽어 개수·값과, 결측값 뒤 레코드가 어긋나지 않았는지(다음 레코드 종류)를 본다.

interface VarRecord {
  short: string;
  nMissing: number;
  missing: number[];
}

/** SPSS 시스템 파일의 변수 레코드(rec_type 2)를 읽는다. 헤더는 176바이트 고정. */
function readVariableRecords(buf: Buffer): { vars: VarRecord[]; nextRecType: number } {
  let pos = 176;
  const vars: VarRecord[] = [];
  while (buf.readInt32LE(pos) === 2) {
    const type = buf.readInt32LE(pos + 4);
    const hasLabel = buf.readInt32LE(pos + 8);
    const nMissing = buf.readInt32LE(pos + 12);
    const short = buf.subarray(pos + 24, pos + 32).toString('latin1').trim();
    pos += 32;
    if (hasLabel === 1) {
      const len = buf.readInt32LE(pos);
      pos += 4 + Math.ceil(len / 4) * 4;
    }
    const missing: number[] = [];
    for (let i = 0; i < Math.abs(nMissing); i++) {
      missing.push(buf.readDoubleLE(pos));
      pos += 8;
    }
    if (type !== -1) vars.push({ short, nMissing, missing });
  }
  return { vars, nextRecType: buf.readInt32LE(pos) };
}

function submission(id: string, responses: Record<string, unknown>): SurveySubmission {
  return {
    id,
    surveyId: 's1',
    startedAt: new Date(),
    isCompleted: true,
    questionResponses: responses,
    updatedAt: new Date(),
  } as unknown as SurveySubmission;
}

const scale = {
  id: 'q1',
  type: 'radio',
  title: '만족도',
  required: false,
  order: 1,
  questionCode: 'Q1',
  options: [
    ...[1, 2, 3, 4, 5].map((n) => ({
      id: `o${n}`,
      label: `${n}점`,
      value: String(n),
      spssNumericCode: n,
    })),
    { id: 'o97', label: '해당없음', value: '97', spssNumericCode: 97, excludeFromMean: true },
    { id: 'o98', label: '모름', value: '98', spssNumericCode: 98, excludeFromMean: true },
  ],
} as unknown as Question;

const otherAs99 = {
  id: 'q2',
  type: 'radio',
  title: '품목',
  required: false,
  order: 2,
  questionCode: 'Q2',
  options: [
    { id: 'p1', label: '우유', value: '1', spssNumericCode: 1 },
    { id: 'p99', label: '기타', value: '99', spssNumericCode: 99 },
  ],
} as unknown as Question;

const memo = {
  id: 'q3',
  type: 'text',
  title: '의견',
  required: false,
  order: 3,
  questionCode: 'Q3',
} as unknown as Question;

describe('generateSavBuffer — 사용자 결측', () => {
  it('평균에서 제외한 보기의 값을 변수 레코드의 결측값으로 쓴다', async () => {
    const buf = await generateSavBuffer(
      [scale, otherAs99, memo],
      [submission('r1', { q1: '4', q2: '99', q3: '좋음' }), submission('r2', { q1: '98' })],
    );
    const { vars, nextRecType } = readVariableRecords(buf);
    // 짧은 이름(8자)은 sav-writer 가 스스로 다시 매겨 원래 이름과 어긋난다 — 레코드는 변수 순서로 본다
    const [q1, q2, q3] = vars.map(({ nMissing, missing }) => ({ nMissing, missing }));

    expect(vars).toHaveLength(3);
    expect(q1).toEqual({ nMissing: 2, missing: [97, 98] });
    // 99 기타는 표시가 없어 결측이 아니다
    expect(q2).toEqual({ nMissing: 0, missing: [] });
    // 문자 변수는 결측을 걸지 않는다
    expect(q3).toEqual({ nMissing: 0, missing: [] });
    // 결측값 8바이트들 뒤로 레코드 경계가 맞아야 다음 레코드(값 라벨 3 또는 확장 7)가 읽힌다
    expect([3, 7]).toContain(nextRecType);
  });

  it('범위 하나와 낱값 하나(n_missing_values -3)는 low·high·낱값 순으로 쓴다', async () => {
    const wide = {
      id: 'q4',
      type: 'radio',
      title: '척도',
      required: false,
      order: 1,
      questionCode: 'Q4',
      options: [
        { id: 'm1', label: '모름', value: '1', spssNumericCode: 1, excludeFromMean: true },
        { id: 'p2', label: '2점', value: '2', spssNumericCode: 2 },
        ...[97, 98, 99].map((n) => ({
          id: `x${n}`,
          label: `특수${n}`,
          value: String(n),
          spssNumericCode: n,
          excludeFromMean: true,
        })),
      ],
    } as unknown as Question;
    const buf = await generateSavBuffer([wide, memo], [submission('r1', { q4: '2' })]);
    const { vars, nextRecType } = readVariableRecords(buf);
    expect(vars[0]).toMatchObject({ nMissing: -3, missing: [97, 99, 1] });
    expect(vars[1]).toMatchObject({ nMissing: 0, missing: [] });
    expect([3, 7]).toContain(nextRecType);
  });
});
