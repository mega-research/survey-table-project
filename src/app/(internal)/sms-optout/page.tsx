import { PhoneOff } from 'lucide-react';

import { BackButton } from '@/features/operations/mail-cost/back-button';
import { SmsOptoutManager } from '@/features/operations/sms-optout/sms-optout-manager';
import { requireAdminPage } from '@/lib/auth/require-admin-page';

export const metadata = { title: '문자 수신거부' };

/**
 * 관리자 「문자 수신거부」 — 전사 공통 수신거부 번호 목록(설문 밖). 문자 탭 메뉴에서 온다.
 *
 * 내부 계정이면 누구나 연다(2026-12-04 사용자 결정) — 목록 · 들여오기 · 지우기 RPC(`sms.optout.*`, authed)와
 * 같은 판정이다. 화면이 받는 것은 가린 번호 · 출처 · 등록일뿐이다.
 */
export default async function SmsOptoutPage() {
  await requireAdminPage();

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="border-b border-gray-200 bg-white px-6 py-4">
        <div className="mx-auto flex max-w-7xl items-center gap-4">
          <BackButton />
          <div className="h-6 w-px bg-gray-300" />
          <div className="flex items-center gap-2">
            <PhoneOff className="h-5 w-5 text-blue-500" aria-hidden />
            <h1 className="text-lg font-medium text-gray-900">문자 수신거부</h1>
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-7xl px-6 py-8">
        <SmsOptoutManager />
      </main>
    </div>
  );
}
