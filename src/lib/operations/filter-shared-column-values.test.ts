import { describe, expect, it } from 'vitest';

import { FILTER_NONE_VALUE, contactColumnChoices, shapeColumnValues } from './filter-shared';

/**
 * 값 목록 후처리 한 벌 — 열 머리 값 목록(flag · 20) · 컨택원 수정 값 목록(flag · 20) · 회차 수신자 깔때기(cut · 200)가
 * 같은 규칙으로 다듬는다. 상한을 넘었을 때의 접는 법만 표면마다 다르다(PRD `.scratch/list-columns` Q7).
 */
describe('shapeColumnValues', () => {
  const rows = (...values: Array<string | null>) => values.map((value) => ({ value }));

  it('빈 값은 목록에서 빼고 hasEmpty 로만, 센티널과 같은 실제 값은 뺀다, 숫자 인식 순서', () => {
    const out = shapeColumnValues(rows('10', null, '2', FILTER_NONE_VALUE, '가'), {
      limit: 20,
      overflow: 'flag',
    });
    expect(out.values.map((v) => v.value)).toEqual(['2', '10', '가']);
    expect(out.hasEmpty).toBe(true);
    expect(out.overflowed).toBe(false);
  });

  it('flag — 들어온 순서로 상한까지만 보고 넘쳤다고 알린다(센티널도 센다, 빈 값은 세지 않는다)', () => {
    const out = shapeColumnValues(rows('c', 'b', null, FILTER_NONE_VALUE), { limit: 2, overflow: 'flag' });
    expect(out.overflowed).toBe(true);
    expect(out.values.map((v) => v.value)).toEqual(['b', 'c']);
  });

  it('cut — 정렬한 뒤 상한에서 조용히 자른다', () => {
    const out = shapeColumnValues(rows('c', 'a', 'b'), { limit: 2, overflow: 'cut' });
    expect(out.values.map((v) => v.value)).toEqual(['a', 'b']);
    expect(out.overflowed).toBe(true);
  });

  it('행의 다른 칸(인원)은 그대로 실려 간다', () => {
    const out = shapeColumnValues(
      [
        { value: '서울', count: 2 },
        { value: null, count: 1 },
      ],
      { limit: 20, overflow: 'flag' },
    );
    expect(out.values).toEqual([{ value: '서울', count: 2 }]);
  });
});

describe('contactColumnChoices', () => {
  it('선택지 열이 아니면 null', () => {
    expect(contactColumnChoices('system.resid')).toBeNull();
    expect(contactColumnChoices('attrs.지역')).toBeNull();
    expect(contactColumnChoices('pii.이메일')).toBeNull();
    expect(contactColumnChoices('answer.q1')).toBeNull();
  });

  it('결과코드 · 컨택원은 재료에 빈 값 선택지를 붙인다', () => {
    expect(
      contactColumnChoices('system.contact_result', { resultCodes: [{ code: '01', label: '01.완료' }] }),
    ).toEqual([
      { value: '01', label: '01.완료' },
      { value: FILTER_NONE_VALUE, label: '— (없음)' },
    ]);
    expect(
      contactColumnChoices('system.contact_owner', { assignmentOptions: [{ id: 'a', name: 'A팀' }] }),
    ).toEqual([
      { value: 'a', label: 'A팀' },
      { value: FILTER_NONE_VALUE, label: '— (없음)' },
    ]);
  });

  it('응답 상태는 지금 걸린 레거시 값을 그 의미의 글자로 함께 보인다', () => {
    const values = contactColumnChoices('system.web', { current: ['false'] })!.map((o) => o.value);
    expect(values[0]).toBe('false');
    expect(contactColumnChoices('system.web')!.map((o) => o.value)).not.toContain('false');
  });
});
