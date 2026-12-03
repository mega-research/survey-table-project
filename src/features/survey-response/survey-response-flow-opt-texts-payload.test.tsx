import { beforeEach, describe, expect, it } from 'vitest';

import { useSurveyResponseStore } from '@/features/survey-response/stores/survey-response-store';
import { buildOptTextsPayload } from '@/features/survey-response/survey-response-flow';
import type { Question } from '@/types/survey';

/**
 * 제출 페이로드의 기타·상세 기재 사이드카 — 선택한 보기의 상세 기재만 남기되, 보기형 표(표를 그린 radio·checkbox)의
 * 입력 칸 값은 선택과 무관한 칸 답이라 남긴다(Codex 재리뷰 12/03). 전에는 다른 보기의 상세 기재가 하나라도 있으면
 * 사이드카가 걸러진 것으로 통째 바뀌어 입력 칸 답이 완료에서 사라졌다.
 */
const question = {
  id: 'q-choice',
  type: 'radio',
  title: '연락 방법',
  required: false,
  order: 0,
  options: [
    { id: 'opt-1', label: '기타', value: '1' },
    { id: 'opt-2', label: '전화', value: '2' },
  ],
  tableRowsData: [
    {
      id: 'r1',
      label: '연락',
      cells: [
        { id: 'cc-note', content: '', type: 'input' },
        { id: 'cc-job', content: '', type: 'select' },
      ],
    },
  ],
} as unknown as Question;

beforeEach(() => useSurveyResponseStore.getState().resetResponseState());

describe('buildOptTextsPayload', () => {
  it('선택한 보기의 상세 기재와 보기형 표 입력 칸 값을 함께 남기고, 선택하지 않은 보기의 기재는 뺀다', () => {
    useSurveyResponseStore
      .getState()
      .seedOptionTexts({ 'q-choice': { 'opt-1': '기타 내용', 'opt-2': '안 고른 보기', 'cc-note': '저녁에' } }, {
        replace: true,
      });
    const payload = buildOptTextsPayload([question], { 'q-choice': '1' });
    expect(payload['__optTexts__']).toEqual({ 'q-choice': { 'opt-1': '기타 내용', 'cc-note': '저녁에' } });
  });

  it('고른 보기에 상세 기재가 없어도 입력 칸 값은 남는다', () => {
    useSurveyResponseStore.getState().seedOptionTexts({ 'q-choice': { 'cc-note': '저녁에' } }, { replace: true });
    const payload = buildOptTextsPayload([question], { 'q-choice': '2' });
    expect(payload['__optTexts__']).toEqual({ 'q-choice': { 'cc-note': '저녁에' } });
  });

  it('같은 표의 칸 선택(select 칸)도 입력 칸과 함께 남는다 — 입력 칸 때문에 사이드카가 걸러질 때 빠지지 않게', () => {
    useSurveyResponseStore
      .getState()
      .seedOptionTexts({ 'q-choice': { 'cc-note': '저녁에', 'cc-job': 'job-3' } }, { replace: true });
    const payload = buildOptTextsPayload([question], { 'q-choice': '2' });
    expect(payload['__optTexts__']).toEqual({ 'q-choice': { 'cc-note': '저녁에', 'cc-job': 'job-3' } });
  });
});
