import { describe, expect, it, vi } from 'vitest';

// Sentry 는 실전송 방지용 목 — 호출 여부만 검증
vi.mock('@sentry/nextjs', () => ({
  captureMessage: vi.fn(),
}));

// getKey 가 호출 시점에 env 를 읽으므로 import 전 세팅이면 충분하지만,
// 파일 최상단에서 확정해 순서 이슈를 원천 차단한다.
process.env['CONTACT_PII_AES_KEY'] = Buffer.alloc(32, 7).toString('base64');

import {
  decryptAnswerValue,
  decryptOptTextsSidecar,
  decryptQuestionResponses,
  encryptOptTextsSidecar,
  isServerCiphertext,
  encryptAnswerForQuestion,
  encryptAnswerValue,
  encryptResponsesForStorage,
  encryptTableCellValues,
  isEncryptedAnswerValue,
  MIGRATION_HISTORY_PII_MARKER,
  withoutEncryptedAnswers,
} from '@/lib/crypto/response-pii';

describe('encryptAnswerValue / decryptAnswerValue', () => {
  it('문자열을 암호화하면 v1: 접두사 토큰이 되고 복호화하면 원문으로 돌아온다', () => {
    const enc = encryptAnswerValue('김철수');
    expect(typeof enc).toBe('string');
    expect(enc as string).toMatch(/^v\d+:/);
    expect(decryptAnswerValue(enc)).toBe('김철수');
  });

  it('빈 문자열과 non-string 값은 그대로 통과한다', () => {
    expect(encryptAnswerValue('')).toBe('');
    expect(encryptAnswerValue(null)).toBe(null);
    expect(encryptAnswerValue(undefined)).toBe(undefined);
    expect(encryptAnswerValue(42)).toBe(42);
    expect(encryptAnswerValue(['a'])).toEqual(['a']);
    expect(encryptAnswerValue({ k: 'v' })).toEqual({ k: 'v' });
  });

  it('이미 암호문인 값은 이중 암호화하지 않는다', () => {
    const once = encryptAnswerValue('010-1234-5678');
    const twice = encryptAnswerValue(once);
    expect(twice).toBe(once);
  });

  it('위조 v1: 값은 복호화 실패 시 원문을 반환한다 (throw 금지)', () => {
    const forged = 'v1:' + Buffer.alloc(40, 1).toString('base64');
    expect(decryptAnswerValue(forged)).toBe(forged);
  });

  it('접두사 없는 평문은 복호화 시도 없이 그대로 반환한다', () => {
    expect(decryptAnswerValue('그냥 평문')).toBe('그냥 평문');
    expect(isEncryptedAnswerValue('그냥 평문')).toBe(false);
  });
});

describe('encryptResponsesForStorage / decryptQuestionResponses', () => {
  it('PII 문항 id 의 string 값만 암호화하고 나머지는 보존한다', () => {
    const responses = { q1: '김철수', q2: '서울시', q3: ['a', 'b'], q4: 3 };
    const out = encryptResponsesForStorage(responses, new Set(['q1', 'q3', 'q4']));
    expect(out['q1']).toMatch(/^v\d+:/);
    expect(out['q2']).toBe('서울시'); // 비 PII 문항은 평문 유지
    expect(out['q3']).toEqual(['a', 'b']); // 배열은 대상 아님
    expect(out['q4']).toBe(3); // 숫자는 대상 아님
    // 원본 불변
    expect(responses['q1']).toBe('김철수');
  });

  it('혼재 데이터(평문+암호문)를 복호화하면 암호문만 풀린다', () => {
    const enc = encryptResponsesForStorage({ q1: '김철수' }, new Set(['q1']));
    const mixed = { ...enc, q2: '평문 답변', q3: ['a'] };
    const out = decryptQuestionResponses(mixed);
    expect(out).toEqual({ q1: '김철수', q2: '평문 답변', q3: ['a'] });
  });
});

describe('표 input 셀 단위 암호화 (셀 piiEncrypted)', () => {
  it('encryptTableCellValues 는 지정한 셀의 string 값만 암호화하고 나머지 셀·비문자열은 보존한다', () => {
    const value = { c1: '김철수', c2: '서울', c3: ['a', 'b'], c4: 12 };
    const out = encryptTableCellValues(value, new Set(['c1', 'c4'])) as Record<string, unknown>;
    expect(isEncryptedAnswerValue(out['c1'])).toBe(true);
    expect(out['c2']).toBe('서울');
    expect(out['c3']).toEqual(['a', 'b']);
    expect(out['c4']).toBe(12);
    // 원본 불변
    expect(value.c1).toBe('김철수');
  });

  it('객체가 아닌 값(문자열·배열·null)은 그대로 통과한다', () => {
    expect(encryptTableCellValues('그냥 문자열', new Set(['c1']))).toBe('그냥 문자열');
    expect(encryptTableCellValues(['a'], new Set(['c1']))).toEqual(['a']);
    expect(encryptTableCellValues(null, new Set(['c1']))).toBe(null);
  });

  it('decryptAnswerValue 는 표 답변 객체 안의 암호문 셀만 풀고 평문 셀·배열은 보존한다', () => {
    const stored = encryptTableCellValues({ c1: '김철수', c2: '서울', c3: ['a'] }, new Set(['c1']));
    expect(decryptAnswerValue(stored)).toEqual({ c1: '김철수', c2: '서울', c3: ['a'] });
  });

  it('encryptResponsesForStorage 는 질문 단위와 셀 단위 대상을 함께 받는다 — 왕복 복호화', () => {
    const responses = {
      q1: '홍길동',
      q2: { c1: '010-1234-5678', c2: '기타' },
      q3: '평문 유지',
    };
    const stored = encryptResponsesForStorage(responses, {
      questionIds: new Set(['q1']),
      cellIds: new Map([['q2', new Set(['c1'])]]),
    });
    expect(isEncryptedAnswerValue(stored['q1'])).toBe(true);
    const q2 = stored['q2'] as Record<string, unknown>;
    expect(isEncryptedAnswerValue(q2['c1'])).toBe(true);
    expect(q2['c2']).toBe('기타');
    expect(stored['q3']).toBe('평문 유지');
    expect(decryptQuestionResponses(stored)).toEqual(responses);
  });

  it('encryptAnswerForQuestion — 질문 플래그면 값 전체, 셀 플래그면 해당 셀만', () => {
    expect(
      isEncryptedAnswerValue(
        encryptAnswerForQuestion('홍길동', { piiEncrypted: true, piiCellIds: [] }),
      ),
    ).toBe(true);
    const cellOnly = encryptAnswerForQuestion(
      { c1: '홍길동', c2: '서울' },
      { piiEncrypted: false, piiCellIds: ['c1'] },
    ) as Record<string, unknown>;
    expect(isEncryptedAnswerValue(cellOnly['c1'])).toBe(true);
    expect(cellOnly['c2']).toBe('서울');
    expect(encryptAnswerForQuestion('평문', { piiEncrypted: false, piiCellIds: [] })).toBe('평문');
  });
});

describe('withoutEncryptedAnswers — 이관 이력에 담을 답에서 암호문을 걷는다', () => {
  it('최상위 암호문과 표 칸 안 암호문만 표식으로 바꾸고 나머지는 그대로 둔다', () => {
    const cipher = encryptAnswerValue('홍길동') as string;
    const cellCipher = encryptAnswerValue('010-1234-5678') as string;
    const input = {
      'q-name': cipher,
      'q-radio': '2',
      'q-check': ['a', 'b'],
      'q-table': { c1: cellCipher, c2: '서울', c3: ['x'] },
      __optTexts__: { 'q-radio': { o2: '기타' } },
    };

    expect(withoutEncryptedAnswers(input)).toEqual({
      'q-name': MIGRATION_HISTORY_PII_MARKER,
      'q-radio': '2',
      'q-check': ['a', 'b'],
      'q-table': { c1: MIGRATION_HISTORY_PII_MARKER, c2: '서울', c3: ['x'] },
      __optTexts__: { 'q-radio': { o2: '기타' } },
    });
    // 원본은 건드리지 않는다
    expect(input['q-name']).toBe(cipher);
  });

  it('표식은 암호문 접두사와 겹치지 않는다 — 다시 걸러도 그대로다', () => {
    expect(isEncryptedAnswerValue(MIGRATION_HISTORY_PII_MARKER)).toBe(false);
    const once = withoutEncryptedAnswers({ q: encryptAnswerValue('x') });
    expect(withoutEncryptedAnswers(once)).toEqual(once);
  });
});

describe('기타·상세 기재 사이드카의 개인정보 칸 (보기형 표 입력 칸)', () => {
  const targets = { questionIds: new Set<string>(), cellIds: new Map([['q-choice', new Set(['c-phone'])]]) };

  it('사이드카 안의 개인정보 칸만 암호화하고, 다른 칸·다른 문항의 글자는 그대로 둔다 — 왕복 복호화', () => {
    const responses = {
      'q-choice': { g1: 'c-phone' },
      __optTexts__: {
        'q-choice': { 'c-phone': '010-1234-5678', 'c-note': '메모' },
        'q-other': { 'opt-9': '기타 의견' },
      },
    };
    const stored = encryptResponsesForStorage(responses, targets);
    const side = stored['__optTexts__'] as Record<string, Record<string, string>>;
    expect(isEncryptedAnswerValue(side['q-choice']!['c-phone'])).toBe(true);
    expect(side['q-choice']!['c-note']).toBe('메모');
    expect(side['q-other']).toEqual({ 'opt-9': '기타 의견' });
    // 보기형 표의 답(그룹키 → 칸 id)은 암호화 대상이 아니다.
    expect(stored['q-choice']).toEqual({ g1: 'c-phone' });
    expect(decryptQuestionResponses(stored)).toEqual(responses);
  });

  it('decryptOptTextsSidecar 는 암호문 칸만 풀고, 바뀐 것이 없으면 같은 객체를 돌려준다', () => {
    const plain = { q: { a: '평문' } };
    expect(decryptOptTextsSidecar(plain)).toBe(plain);
    const enc = { q: { a: encryptAnswerValue('비밀'), b: '평문' } };
    expect(decryptOptTextsSidecar(enc)).toEqual({ q: { a: '비밀', b: '평문' } });
  });

  it('이관 이력에서는 사이드카 안의 암호문도 표식으로 바뀐다', () => {
    const stored = encryptResponsesForStorage(
      { __optTexts__: { 'q-choice': { 'c-phone': '010', 'c-note': '메모' } } },
      targets,
    );
    expect(withoutEncryptedAnswers(stored)).toEqual({
      __optTexts__: { 'q-choice': { 'c-phone': MIGRATION_HISTORY_PII_MARKER, 'c-note': '메모' } },
    });
  });
});

describe('이관 이력 — 사이드카 문항 자리에 바로 암호문이 있는 모양', () => {
  it('문항 자리의 암호문도 표식으로 바꾼다', () => {
    const cipher = encryptAnswerValue('비밀');
    expect(withoutEncryptedAnswers({ __optTexts__: { q: cipher, r: { a: '평문' } } })).toEqual({
      __optTexts__: { q: MIGRATION_HISTORY_PII_MARKER, r: { a: '평문' } },
    });
  });
});

describe('사이드카의 암호문은 접두사가 아니라 전체 모양으로 가른다 (Codex 리뷰)', () => {
  const cells = new Map([['q', new Set(['c-phone'])]]);

  it('「v1: …」로 시작하는 평문 개인정보 칸도 암호화하고, 진짜 암호문은 두 번 싸지 않는다', () => {
    const cipher = encryptAnswerValue('010-1111-2222') as string;
    expect(isServerCiphertext(cipher)).toBe(true);
    expect(isServerCiphertext('v1: 010-1234-5678')).toBe(false);
    const out = encryptOptTextsSidecar({ q: { 'c-phone': 'v1: 010-1234-5678' } }, cells) as Record<
      string,
      Record<string, string>
    >;
    expect(isServerCiphertext(out['q']!['c-phone'])).toBe(true);
    expect(decryptOptTextsSidecar(out)).toEqual({ q: { 'c-phone': 'v1: 010-1234-5678' } });
    expect(encryptOptTextsSidecar({ q: { 'c-phone': cipher } }, cells)).toEqual({ q: { 'c-phone': cipher } });
  });

  it('「v2: 기존 포장」 같은 평문 기재는 이력 표식·복호화가 건드리지 않는다', () => {
    const plain = { q: { 'opt-1': 'v2: 기존 포장을 유지' }, r: 'v1: 메모' };
    expect(withoutEncryptedAnswers({ __optTexts__: plain })).toEqual({ __optTexts__: plain });
    expect(decryptOptTextsSidecar(plain)).toBe(plain);
  });
});
