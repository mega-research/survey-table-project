// This file configures the initialization of Sentry on the client.
// The added config here will be used whenever a users loads a page in their browser.
// https://docs.sentry.io/platforms/javascript/guides/nextjs/
import * as Sentry from '@sentry/nextjs';

import { isReplayRecordedPath } from '@/lib/sentry-replay-scope';
import { scrubAccessTokensInEvent } from '@/lib/sentry-url-scrub';

// 세션 리플레이는 응답자 화면에서 연 탭만 녹화한다(lib/sentry-replay-scope). 콘솔·클라이언트·외주 링크 화면에서 연 탭은
// 리플레이를 아예 싣지 않고, 녹화 중인 탭이라도 응답자 화면 밖에서 난 오류에는 리플레이를 보내지 않는다.
const replayOnThisTab =
  typeof window !== 'undefined' && isReplayRecordedPath(window.location.pathname);

Sentry.init({
  ...(process.env['NEXT_PUBLIC_SENTRY_DSN'] !== undefined ? { dsn: process.env['NEXT_PUBLIC_SENTRY_DSN'] } : {}),

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0,

  // Session Replay — 응답자 화면에서만(위 replayOnThisTab). 월 예약 한도가 50건이라 오류가 난 세션만 녹화한다. 일반 세션을 10% 녹화하던 때는
  // 닷새 만에 40건을 써서 정작 오류가 난 세션을 남길 자리가 없었다(2026-11-11). 한도는 그달에 받은
  // 건수 기준이라 옛 녹화를 지워도 늘지 않는다.
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1.0,
  integrations: replayOnThisTab
    ? [
        Sentry.replayIntegration({
          beforeErrorSampling: () => isReplayRecordedPath(window.location.pathname),
        }),
      ]
    : [],

  // PII 비전송: 사용자 IP·요청 컨텍스트가 Sentry 이벤트에 첨부되는 것을 차단.
  // Session Replay 는 기본 마스킹(maskAllText/maskAllInputs)에 의존한다.
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/configuration/options/#sendDefaultPii
  sendDefaultPii: false,

  // 주소의 초대·테스트 토큰과 짧은 초대 링크 코드는 응답을 이어 쓸 권한이라 보내기 직전에 지운다(lib/sentry-url-scrub).
  beforeSend: (event) => scrubAccessTokensInEvent(event),
  beforeSendTransaction: (event) => scrubAccessTokensInEvent(event),

  // 브라우저·확장 프로그램이 페이지에 심는 자기 스크립트의 오류는 우리 코드가 아니다.
  // 스택에 우리 번들 프레임이 없고 응답 진행에도 영향이 없어 이슈만 어지럽힌다.
  // - __firefox__: Firefox iOS 계열(Brave iOS 포함)의 읽기 모드 주입 스크립트
  // - window.ethereum: Brave 지갑·MetaMask 등 지갑 확장 주입
  // - Object Not Found Matching Id: 메일 링크를 여는 윈도우 프로그램의 내장 브라우저(Outlook 링크 검사 등,
  //   CefSharp)가 페이지에 심는 스크립트의 오류. 초대 링크(/i/…)에서 Error 가 아닌 글자로 던져진다(2026-11-25)
  // - NAHybridApp: 네이버 앱 내장 브라우저(iOS WKWebView)가 페이지에 밀어 넣는 연결 객체. 앱이 그 객체를
  //   심기 전에 자기 스크립트를 먼저 돌리면 ReferenceError 가 난다 — 프레임은 페이지 1행 global code 뿐(2026-11-30, 수신거부 화면)
  // - zaloJSV2: 베트남 메신저 Zalo 앱 내장 브라우저(안드로이드 WebView)가 심는 연결 객체. NAHybridApp 과 같은
  //   경위의 ReferenceError, 프레임은 <anonymous>:1 뿐(2026-12-01, 응답 화면)
  ignoreErrors: [
    /__firefox__/,
    /NAHybridApp/,
    /zaloJSV2/,
    /window\.ethereum/,
    /Object Not Found Matching Id:\d+, MethodName:\w+, ParamCount:\d+/,
    /ResizeObserver loop (limit exceeded|completed with undelivered notifications)/,
  ],
  denyUrls: [
    /^chrome-extension:\/\//i,
    /^moz-extension:\/\//i,
    /^safari-(web-)?extension:\/\//i,
    /extensions\//i,
  ],
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
