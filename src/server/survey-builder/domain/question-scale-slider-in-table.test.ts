import { describe, expect, it } from 'vitest';

import { CreateQuestionInput, UpdateQuestionData } from './question';

/**
 * 표 안 슬라이더(`scaleSliderInTable`) — 문항 생성·수정 입력 스키마.
 *
 * 문항 최상위 키는 스키마에 없으면 zod 가 조용히 떨어뜨린다(값이 저장되지 않는데 오류도 없다). 서버는 문항
 * 유형과 무관하게 받는다 — 어느 문항이 읽는지는 응답 화면의 표 배치 판정이 정한다(슬라이더 방향과 같은 태도).
 */

const createBase = { surveyId: 's1', type: 'table' as const, title: '만족도' };

describe('문항 생성 입력 — 표 안 슬라이더', () => {
  it.each([true, false])('%s 를 떨어뜨리지 않고 받는다', (value) => {
    const parsed = CreateQuestionInput.parse({ ...createBase, scaleSliderInTable: value });
    expect(parsed.scaleSliderInTable).toBe(value);
  });

  it('없으면 없는 그대로다 — 꺼진 문항', () => {
    expect('scaleSliderInTable' in CreateQuestionInput.parse(createBase)).toBe(false);
  });

  it.each(['radio', 'checkbox', 'text'] as const)('유형(%s)과 무관하게 받는다', (type) => {
    const parsed = CreateQuestionInput.parse({ ...createBase, type, scaleSliderInTable: true });
    expect(parsed.scaleSliderInTable).toBe(true);
  });

  it.each([null, 'true', 1])('불리언이 아닌 값 %s 는 거부한다 — NOT NULL 컬럼이다', (value) => {
    expect(
      CreateQuestionInput.safeParse({ ...createBase, scaleSliderInTable: value }).success,
    ).toBe(false);
  });
});

describe('문항 수정 입력 — 표 안 슬라이더', () => {
  it('false 는 「끄기」라 그대로 통과한다 — 싣지 않은 것(그대로 두기)과 구별된다', () => {
    expect(UpdateQuestionData.parse({ scaleSliderInTable: false })).toEqual({
      scaleSliderInTable: false,
    });
    expect('scaleSliderInTable' in UpdateQuestionData.parse({ title: '제목만' })).toBe(false);
  });

  it('null 은 거부한다 — 끄기는 false 다', () => {
    expect(UpdateQuestionData.safeParse({ scaleSliderInTable: null }).success).toBe(false);
  });
});
