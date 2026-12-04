'use client';

import { CircleX, TriangleAlert, WifiOff } from 'lucide-react';

import { Spinner } from '@/components/ui/spinner';

import { useRetryCountdownSeconds } from './hooks/use-save-retry';

import type { SurveyLocale } from '@/types/survey-locale';
import { systemText } from '@/utils/system-strings';

/**
 * 응답 유실 방지 1단계의 화면 장치 둘 — 시안 `pencil/응답유실방지_와이어플로우.pen`.
 *
 * 평소에는 아무것도 보이지 않는다. 다만 **알림 칸(aria-live)은 처음부터 그려 둔다** — 칸이 글과 함께 새로
 * 생기면 스크린리더가 놓칠 수 있어, 비어 있는 칸에 글을 넣는 식으로 알린다. 연결 끊김·자동 재시도 멈춤·저장 불가는
 * 데이터를 잃을 수 있는 급한 알림이라 assertive 다. 1초마다 줄어드는 카운트다운은 칸 밖에 둬서 매초 읽히지 않게 한다.
 *
 * 색은 노랑(기다리면 되는 일시 문제)·빨강(응답자가 연락해야 함) 두 단계, 테두리 + 옅은 배경으로만 가른다.
 */

export type SaveBandState = 'hidden' | 'offline' | 'unsavable';

/** 화면 위쪽 띠 — 중간 저장·응답 시작이 끊겼거나(노랑) 저장할 수 없을 때(빨강). */
export function SaveStatusBand({ state, locale }: { state: SaveBandState; locale: SurveyLocale }) {
  return (
    <div aria-live="assertive" aria-atomic="true">
      {state === 'offline' ? (
        <div className="flex items-center gap-2.5 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-[13px] leading-relaxed text-amber-900 md:px-8">
          <WifiOff aria-hidden className="h-[18px] w-[18px] shrink-0 text-amber-700" />
          <p>{systemText('saveGuard.offline', locale)}</p>
        </div>
      ) : state === 'unsavable' ? (
        <div className="flex items-center gap-2.5 border-b border-red-300 bg-red-50 px-4 py-2.5 text-[13px] leading-relaxed text-red-900 md:px-8">
          <CircleX aria-hidden className="h-[18px] w-[18px] shrink-0 text-red-700" />
          <p>{systemText('saveGuard.serverUnsavable', locale)}</p>
        </div>
      ) : null}
    </div>
  );
}

export type SubmitRetryState =
  | { kind: 'hidden' }
  /** 자동으로 다시 보내는 중. `nextAttemptAt` 은 다음 시도 시각(ms, 보내는 중이면 null) — 남은 초는 카운트다운 줄이 센다. */
  | { kind: 'retrying'; nextAttemptAt: number | null; sending: boolean }
  /** 처음 실패부터 10분이 지나 자동 재시도를 멈췄다 — 버튼·연결 복구·화면 복귀 때만 보낸다. */
  | { kind: 'stopped'; sending: boolean }
  /** 다시 보내도 안 되는 실패(응답 행 없음·삭제) — 버튼 없이 문의처. */
  | { kind: 'unsavable'; contactEmail: string | null };

const BOX_TONE = {
  retrying: {
    frame: 'border-slate-300 bg-slate-50 text-slate-700',
    title: 'text-slate-900',
    icon: 'text-slate-500',
  },
  stopped: {
    frame: 'border-amber-500 bg-amber-50 text-amber-900',
    title: 'text-amber-900',
    icon: 'text-amber-700',
  },
  unsavable: {
    frame: 'border-red-300 bg-red-50 text-red-900',
    title: 'text-red-900',
    icon: 'text-red-700',
  },
} as const;

/**
 * 제출 자리 안내 상자 — 완료 제출이 실패했을 때 토스트 대신 제출 버튼 위에 머문다.
 * `variant` 는 놓이는 자리의 모양만 가른다: 휴대폰은 하단 고정 바 위에 붙는 띠, PC 는 제출 줄 위의 둥근 상자.
 */
export function SubmitRetryBox({
  state,
  locale,
  variant,
  onRetryNow,
}: {
  state: SubmitRetryState;
  locale: SurveyLocale;
  variant: 'mobile' | 'desktop';
  onRetryNow: () => void;
}) {
  const shape =
    variant === 'mobile'
      ? 'border-t px-4 py-3.5'
      : 'rounded-[10px] border px-[18px] py-3.5';

  // 숨김 ↔ 보임이 바뀌어도 알림 칸(첫 자식)은 같은 노드로 남아야 한다 — 바깥 틀은 늘 같은 div 이고
  // 모양 클래스만 붙었다 떨어진다.
  if (state.kind === 'hidden') {
    return (
      <div>
        <div aria-live="assertive" aria-atomic="true" />
      </div>
    );
  }

  const tone = BOX_TONE[state.kind];
  const sending = state.kind !== 'unsavable' && state.sending;
  const iconClass = `h-[18px] w-[18px] shrink-0 ${tone.icon}`;
  const titleKey =
    state.kind === 'retrying'
      ? 'saveGuard.retryTitle'
      : state.kind === 'stopped'
        ? 'saveGuard.stoppedTitle'
        : 'saveGuard.unsavableTitle';
  const bodyKey =
    state.kind === 'retrying'
      ? 'saveGuard.retryBody'
      : state.kind === 'stopped'
        ? 'saveGuard.stoppedBody'
        : 'saveGuard.unsavableBody';

  return (
    <div className={`flex flex-col gap-2.5 ${shape} ${tone.frame}`}>
      <div aria-live="assertive" aria-atomic="true">
        <p className={`flex items-center gap-2 text-sm font-bold ${tone.title}`}>
          {/* 회전 표시는 공식 부품 — 제목이 상태를 말하므로 낭독에서는 뺀다(알림 칸 안의 영어 「Loading」 방지) */}
          {state.kind === 'retrying' ? (
            <Spinner aria-hidden role={undefined} aria-label={undefined} className={iconClass} />
          ) : state.kind === 'stopped' ? (
            <TriangleAlert aria-hidden className={iconClass} />
          ) : (
            <CircleX aria-hidden className={iconClass} />
          )}
          {systemText(titleKey, locale)}
        </p>
        <p className="mt-1 text-[13px] leading-relaxed">{systemText(bodyKey, locale)}</p>
      </div>

      {state.kind === 'retrying' ? (
        <RetryCountdownLine
          nextAttemptAt={state.sending ? null : state.nextAttemptAt}
          locale={locale}
        />
      ) : null}

      {state.kind === 'unsavable' ? (
        state.contactEmail ? (
          <div className="text-[13px]">
            <p>{systemText('notice.contactEmail', locale)}</p>
            <p className="mt-0.5 font-semibold break-all">{state.contactEmail}</p>
          </div>
        ) : null
      ) : (
        <button
          type="button"
          onClick={onRetryNow}
          disabled={sending}
          className={`flex items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 ${
            state.kind === 'stopped'
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'border border-blue-600 bg-white text-blue-700 hover:bg-blue-50'
          } ${variant === 'mobile' ? 'w-full' : 'self-end'}`}
        >
          {systemText('saveGuard.retryNow', locale)}
        </button>
      )}
    </div>
  );
}

/**
 * 카운트다운 줄 — 1초 시계를 이 줄만 구독해 매초 이 줄만 다시 그린다(응답 화면 전체가 아니라).
 * 알림 칸 밖이라 매초 낭독되지 않는다.
 */
function RetryCountdownLine({
  nextAttemptAt,
  locale,
}: {
  nextAttemptAt: number | null;
  locale: SurveyLocale;
}) {
  const secondsLeft = useRetryCountdownSeconds(nextAttemptAt);
  return (
    <p className="text-[13px] leading-relaxed tabular-nums">
      {secondsLeft === null
        ? systemText('saveGuard.retrySending', locale)
        : systemText('saveGuard.retryCountdown', locale, { seconds: secondsLeft })}
    </p>
  );
}
