import { describe, expect, it } from 'vitest';

import {
  judgeRescue,
  latestCompleteInput,
  mergeRescuedAnswers,
  OptionalRescueContextField,
  rescueObjectKey,
} from './response-rescue';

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


describe('judgeRescue — 복구 판정표', () => {
  const saved = '2026-12-03T01:00:00.000Z';
  const before = new Date('2026-12-03T00:59:00.000Z');
  const after = new Date('2026-12-03T01:05:00.000Z');
  const okSurvey = { exists: true, retentionExpired: false };
  const complete = [{ kind: 'draft' as const, savedAt: saved }, { kind: 'complete' as const, savedAt: saved }];
  const draftsOnly = [{ kind: 'draft' as const, savedAt: saved }];
  const open = {
    status: 'in_progress',
    deleted: false,
    lastActivityAt: before,
    sameSurvey: true,
    isTest: false,
    restoredByRescue: false,
  };

  it.each([
    ['설문 없음', { survey: { exists: false, retentionExpired: false }, row: null }, complete, { action: 'discard', reason: 'survey_missing' }],
    ['보유기한 지남', { survey: { exists: true, retentionExpired: true }, row: null }, complete, { action: 'discard', reason: 'retention_expired' }],
    ['그 뒤 정상 완료', { survey: okSurvey, row: { ...open, status: 'completed' } }, complete, { action: 'discard', reason: 'already_concluded' }],
    ['자격미달로 종결', { survey: okSurvey, row: { ...open, status: 'screened_out' } }, complete, { action: 'discard', reason: 'already_concluded' }],
    ['휴지통', { survey: okSurvey, row: { ...open, deleted: true } }, complete, { action: 'discard', reason: 'deleted' }],
    ['진행 중 + 보관 뒤 변경', { survey: okSurvey, row: { ...open, lastActivityAt: after } }, complete, { action: 'review', reason: 'changed_after_rescue' }],
    ['진행 중 + 완료 파일', { survey: okSurvey, row: open }, complete, { action: 'complete_existing' }],
    ['3시간 유휴로 drop 이 된 열린 행 + 완료 파일', { survey: okSurvey, row: { ...open, status: 'drop' } }, complete, { action: 'complete_existing' }],
    ['모르는 상태는 사람이 본다', { survey: okSurvey, row: { ...open, status: 'weird' } }, complete, { action: 'review', reason: 'unknown_status' }],
    ['행의 실제 설문이 다르다', { survey: okSurvey, row: { ...open, sameSurvey: false } }, complete, { action: 'discard', reason: 'survey_mismatch' }],
    ['테스트 응답 행', { survey: okSurvey, row: { ...open, isTest: true } }, complete, { action: 'discard', reason: 'test_response' }],
    ['지난 실행이 만든 행은 그 뒤 활동이 있어도 이어 간다', { survey: okSurvey, row: { ...open, lastActivityAt: after, restoredByRescue: true } }, complete, { action: 'complete_existing' }],
    ['진행 중 + 중간 저장만', { survey: okSurvey, row: open }, draftsOnly, { action: 'write_answers_existing' }],
    ['행 없음 + 같은 세션 다른 행', { survey: okSurvey, row: null, otherRowForSession: true }, complete, { action: 'discard', reason: 'session_restarted' }],
    ['행 없음 + 완료 파일', { survey: okSurvey, row: null }, complete, { action: 'create_and_complete', rowMissing: true }],
    ['행 없음 + 중간 저장만', { survey: okSurvey, row: null }, draftsOnly, { action: 'create_in_progress', rowMissing: true }],
  ] as const)('%s', (_label, state, records, expected) => {
    expect(
      judgeRescue({ otherRowForSession: false, ...state, records }),
    ).toEqual(expected);
  });
});

describe('mergeRescuedAnswers — 응답 시작 첫 답 위에 중간 저장을 seq 순으로', () => {
  it('뒤 seq 가 앞 seq 를 덮고, 도착 순서와 상관없다', () => {
    const merged = mergeRescuedAnswers([
      { kind: 'draft', savedAt: '2026-12-03T01:00:02Z', input: { seq: 3, answers: { q1: 'c', q3: 'z' } } },
      { kind: 'create', savedAt: '2026-12-03T01:00:00Z', input: { questionId: 'q1', value: 'a' } },
      { kind: 'draft', savedAt: '2026-12-03T01:00:01Z', input: { seq: 2, answers: { q1: 'b', q2: 'y' } } },
      { kind: 'complete', savedAt: '2026-12-03T01:00:03Z', input: { data: { questionResponses: { q9: 'ignored' } } } },
    ]);
    expect(merged).toEqual({ q1: 'c', q2: 'y', q3: 'z' });
  });
});

describe('latestCompleteInput', () => {
  it('가장 늦은 완료 제출 입력, 없으면 null', () => {
    expect(
      latestCompleteInput([
        { kind: 'complete', savedAt: '2026-12-03T01:00:05Z', input: { n: 2 } },
        { kind: 'complete', savedAt: '2026-12-03T01:00:01Z', input: { n: 1 } },
      ]),
    ).toEqual({ n: 2 });
    expect(latestCompleteInput([{ kind: 'draft', savedAt: '2026-12-03T01:00:00Z', input: {} }])).toBeNull();
  });
});
