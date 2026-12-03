import { describe, expect, it } from 'vitest';

import { OptionalRescueContextField, rescueObjectKey } from './response-rescue';

const SURVEY = '11111111-1111-4111-8111-111111111111';
const RESPONSE = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-03T01:02:03.456Z');

describe('rescueObjectKey — 같은 응답의 파일은 한 접두어 아래', () => {
  it('응답 id 가 있으면 <설문>/<응답>/<종류>-<seq>-<시각>-<꼬리>.bin', () => {
    expect(
      rescueObjectKey({
        surveyId: SURVEY,
        responseId: RESPONSE,
        sessionId: 's1',
        kind: 'draft',
        seq: 7,
        now: NOW,
        tail: 'ab12cd34',
      }),
    ).toBe(`${SURVEY}/${RESPONSE}/draft-7-2026-12-03T01-02-03-456Z-ab12cd34.bin`);
  });

  it('응답 시작은 응답 id 가 없어 세션 id 로 묶는다', () => {
    expect(
      rescueObjectKey({
        surveyId: SURVEY,
        responseId: null,
        sessionId: 'sess-1',
        kind: 'create',
        seq: null,
        now: NOW,
        tail: 'ff',
      }),
    ).toBe(`${SURVEY}/session-sess-1/create-0-2026-12-03T01-02-03-456Z-ff.bin`);
  });

  it('키에 쓸 수 없는 식별자(경로 꾸미기)는 null', () => {
    const base = { sessionId: null, kind: 'complete' as const, seq: null, now: NOW, tail: 'ff' };
    expect(rescueObjectKey({ ...base, surveyId: SURVEY, responseId: '../x' })).toBeNull();
    expect(rescueObjectKey({ ...base, surveyId: 'a/b', responseId: RESPONSE })).toBeNull();
    expect(rescueObjectKey({ ...base, surveyId: SURVEY, responseId: null })).toBeNull();
  });
});

describe('OptionalRescueContextField — 복구 재료가 이상해도 저장 요청은 깨지지 않는다', () => {
  it('정상 값은 그대로', () => {
    const ctx = { surveyId: SURVEY, sessionId: 's', versionId: null, inviteToken: 'tok' };
    expect(OptionalRescueContextField.parse(ctx)).toEqual(ctx);
  });

  it('없으면 undefined', () => {
    expect(OptionalRescueContextField.parse(undefined)).toBeUndefined();
  });

  it('모양이 틀리면 거부 대신 undefined', () => {
    expect(OptionalRescueContextField.parse({ surveyId: 3 })).toBeUndefined();
    expect(OptionalRescueContextField.parse('x'.repeat(10))).toBeUndefined();
  });
});
