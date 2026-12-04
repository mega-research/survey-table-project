import 'server-only';

import { smsInviteUrlPlaceholder } from '@/lib/sms/message';
import { InternalFailure } from '@/server/internal-failure';

/**
 * 개인 링크의 앞머리 주소(NEXT_PUBLIC_APP_URL, 끝 슬래시 없음). 문자에 실리는 링크는 절대 주소여야
 * 하고 그 길이가 본문 바이트 한도에 들어가므로, 값이 없으면 모르는 채 넘어가지 않고 멈춘다
 * (메일 미리보기 · 테스트 발송과 같은 차단).
 */
export function requireSmsLinkBaseUrl(): string {
  const baseUrl = (process.env['NEXT_PUBLIC_APP_URL'] ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new InternalFailure('NEXT_PUBLIC_APP_URL 환경변수가 설정되지 않았습니다.');
  }
  return baseUrl;
}

/** 실제 개인 링크와 길이가 같은 자리표시 링크 — 템플릿 저장 검증과 편집 화면이 바이트 수를 재는 데 쓴다. */
export function getSmsLinkPlaceholder(): string {
  return smsInviteUrlPlaceholder(requireSmsLinkBaseUrl());
}
