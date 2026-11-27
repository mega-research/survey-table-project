import { NextRequest, NextResponse } from 'next/server';

import { requireAuth } from '@/lib/auth';
import { isAdminUserAllowed } from '@/lib/auth/admin-allowlist';
import { isGuestUser } from '@/lib/auth/guest-grants';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import { computeCycleBreakdown } from '@/server/mail/services/billing-cycle-summary';
import {
  buildSettlementWorkbook,
  settlementWorkbookFilename,
} from '@/server/mail/services/billing-settlement-workbook';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function notFound(): NextResponse {
  return NextResponse.json({ error: '찾을 수 없습니다.' }, { status: 404 });
}

/**
 * 메일 비용 정산 엑셀 — 주기 하나의 팀별 정산 · 설문별 통수 (PRD §8).
 *
 * 관리자 전용이고 미들웨어는 `/api` 를 막지 않으므로 첫 줄에서 세션 + admin allowlist 를 스스로 본다.
 * 관리자가 아니면 주소가 있다는 것도 알리지 않는다(404). 게스트는 allowlist 와 무관하게 거부한다
 * (`authed` 베이스와 같은 판정 — grant-first). 숫자는 화면과 같은 주기 요약에서 읽는다.
 */
async function handleSettlementExport(request: NextRequest, ctx: RouteLogContext) {
  let userId: string;
  try {
    userId = (await requireAuth()).id;
  } catch {
    return notFound();
  }
  if (isGuestUser(userId) || !isAdminUserAllowed(userId)) {
    ctx.bind({ userId, denied: true });
    return notFound();
  }

  const cycleKey = request.nextUrl.searchParams.get('cycle');
  ctx.bind({ userId, cycleKey });
  if (!cycleKey) return notFound();

  const { cycles } = await computeCycleBreakdown();
  const cycle = cycles.find((c) => c.cycleKey === cycleKey);
  if (!cycle) return notFound();
  ctx.bind({ settled: cycle.settlement !== null });

  const workbook = buildSettlementWorkbook(cycle, { generatedAt: new Date() });
  const buffer = await workbook.xlsx.writeBuffer();

  // Content-Disposition 은 ByteString 만 허용 — 한글은 퍼센트 인코딩 (기존 export 라우트 관행)
  const filename = encodeURIComponent(settlementWorkbookFilename(cycle));
  return new NextResponse(buffer, {
    headers: {
      'Content-Type': XLSX_MIME,
      'Content-Disposition': `attachment; filename="${filename}"`,
      // 개인정보는 없지만 정산 금액이라 공유 캐시에 남기지 않는다
      'Cache-Control': 'no-store',
    },
  });
}

export const GET = withRouteLogging('/api/billing/mail-cost/export', handleSettlementExport, {
  errorMessage: '정산 엑셀을 만드는 중 오류가 발생했습니다.',
});
