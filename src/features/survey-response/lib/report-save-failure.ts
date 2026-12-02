import * as Sentry from '@sentry/nextjs';

/**
 * 응답 저장을 끝내 못 한 순간을 Sentry 에 남긴다 — 응답 유실 방지 1단계(PRD 수락 기준 9).
 *
 * 남기는 것은 **설문 id · 응답 id · 실패 종류 · 시도 수** 뿐이다. 답 내용·이메일·명단 값은 인자로 받지도 않는다 —
 * 인자 모양이 곧 보내는 범위다(`report-save-failure.test.ts` 가 키 목록을 못박는다).
 * 같은 응답의 같은 종류는 이 페이지에서 한 번만 보낸다(응답자당 종류별 한 번) — 멈춘 뒤 화면 복귀마다 다시 실패해도
 * 이벤트가 쌓이지 않는다. 종류별 fingerprint 로 Sentry 이슈도 종류마다 하나로 모인다.
 */
export type SaveFailureReportKind =
  | 'draft_stopped'
  | 'draft_unsavable'
  | 'submit_stopped'
  | 'submit_unsavable';

export interface SaveFailureReport {
  kind: SaveFailureReportKind;
  surveyId: string | null;
  responseId: string | null;
  attempts: number;
}

type Capture = (message: string, context: Parameters<typeof Sentry.captureMessage>[1]) => unknown;

const reported = new Set<string>();

export function reportSaveFailure(
  { kind, surveyId, responseId, attempts }: SaveFailureReport,
  capture: Capture = Sentry.captureMessage,
): boolean {
  const key = `${kind}:${surveyId ?? '-'}:${responseId ?? '-'}`;
  if (reported.has(key)) return false;
  reported.add(key);
  capture(`응답 저장 실패 — ${kind}`, {
    level: 'error',
    fingerprint: ['response-save-guard', kind],
    tags: { operation: 'response_save_guard', save_failure: kind, ...(surveyId ? { surveyId } : {}) },
    extra: { responseId, attempts },
  });
  return true;
}

/** 테스트 전용 — 한 번만 보내기 기록을 비운다. */
export function resetSaveFailureReportsForTest(): void {
  reported.clear();
}
