import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reportSaveFailure, resetSaveFailureReportsForTest } from './report-save-failure';

describe('reportSaveFailure', () => {
  beforeEach(() => resetSaveFailureReportsForTest());

  it('설문 id·응답 id·종류·시도 수만 보낸다 — 답 내용이 실릴 자리가 없다', () => {
    const capture = vi.fn();
    reportSaveFailure(
      { kind: 'submit_stopped', surveyId: 'survey-1', responseId: 'response-1', attempts: 12 },
      capture,
    );
    expect(capture).toHaveBeenCalledTimes(1);
    const [message, context] = capture.mock.calls[0]!;
    expect(message).toBe('response save guard: submit_stopped');
    expect(context).toEqual({
      level: 'error',
      fingerprint: ['response-save-guard', 'submit_stopped'],
      tags: { operation: 'response_save_guard', save_failure: 'submit_stopped', surveyId: 'survey-1' },
      extra: { responseId: 'response-1', attempts: 12 },
    });
  });

  it('같은 응답의 같은 종류는 한 번만, 종류가 다르면 따로 보낸다', () => {
    const capture = vi.fn();
    const base = { surveyId: 'survey-1', responseId: 'response-1', attempts: 3 };
    expect(reportSaveFailure({ ...base, kind: 'draft_stopped' }, capture)).toBe(true);
    expect(reportSaveFailure({ ...base, kind: 'draft_stopped', attempts: 9 }, capture)).toBe(false);
    expect(reportSaveFailure({ ...base, kind: 'draft_unsavable' }, capture)).toBe(true);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('브라우저가 끊겼다고 알리는 동안은 보내지 않고, 연결이 돌아오면 한 번 보낸다', () => {
    const capture = vi.fn();
    const onLine = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    reportSaveFailure({ kind: 'draft_stopped', surveyId: 's', responseId: 'r', attempts: 9 }, capture);
    reportSaveFailure({ kind: 'draft_stopped', surveyId: 's', responseId: 'r', attempts: 10 }, capture);
    expect(capture).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    expect(capture).toHaveBeenCalledTimes(1);
    onLine.mockRestore();
  });

  it('응답 행이 아직 없어도(응답 시작 실패) 보낸다', () => {
    const capture = vi.fn();
    reportSaveFailure({ kind: 'draft_stopped', surveyId: 'survey-1', responseId: null, attempts: 7 }, capture);
    expect(capture.mock.calls[0]![1].extra).toEqual({ responseId: null, attempts: 7 });
  });
});
