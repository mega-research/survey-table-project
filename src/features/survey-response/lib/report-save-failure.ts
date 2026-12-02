import * as Sentry from '@sentry/nextjs';

/**
 * 응답 저장을 끝내 못 한 순간을 Sentry 에 남긴다 — 응답 유실 방지 1단계(PRD 수락 기준 9).
 *
 * 남기는 것은 **설문 id · 응답 id · 실패 종류 · 시도 수** 뿐이다. 답 내용·이메일·명단 값은 인자로 받지도 않는다 —
 * 인자 모양이 곧 보내는 범위다(`report-save-failure.test.ts` 가 키 목록을 못박는다).
 * 같은 응답의 같은 종류는 이 페이지에서 한 번만 보낸다(응답자당 종류별 한 번) — 멈춘 뒤 화면 복귀마다 다시 실패해도
 * 이벤트가 쌓이지 않는다. 종류별 fingerprint 로 Sentry 이슈도 종류마다 하나로 모인다.
 *
 * 브라우저가 끊겼다고 알리는 동안에는 보내지 않고 연결이 돌아온 때 한 번 보낸다 — 브라우저 SDK 는 보내지 못한 이벤트를
 * 쌓아 두지 않아, 가장 오래 끊긴 응답이 운영 집계에서 빠진다. 「한 번만」 기록은 접수 때 남겨 대기 중에 두 번 쌓이지 않는다.
 * 메시지라(예외가 아님) 오류 녹화(Session Replay) 버퍼를 보내지 않는다 — 월 녹화 한도를 쓰지 않는다.
 * 페이지 주소의 초대·테스트 토큰은 클라이언트 `beforeSend`(`lib/sentry-url-scrub`)가 지운다.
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
  const send = () =>
    capture(`response save guard: ${kind}`, {
      level: 'error',
      fingerprint: ['response-save-guard', kind],
      tags: { operation: 'response_save_guard', save_failure: kind, ...(surveyId ? { surveyId } : {}) },
      extra: { responseId, attempts },
    });
  if (typeof navigator !== 'undefined' && navigator.onLine === false && typeof window !== 'undefined') {
    window.addEventListener('online', send, { once: true });
  } else {
    send();
  }
  return true;
}

/** 테스트 전용 — 한 번만 보내기 기록을 비운다. */
export function resetSaveFailureReportsForTest(): void {
  reported.clear();
}
