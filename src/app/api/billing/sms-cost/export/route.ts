import { NextRequest, NextResponse } from 'next/server';

import { requireAuth } from '@/lib/auth';
import { withRouteLogging, type RouteLogContext } from '@/lib/logger';
import { computeSmsMonthSummary } from '@/server/sms/services/month-summary';
import { buildSmsMonthWorkbook, smsMonthWorkbookFilename } from '@/server/sms/services/month-workbook';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

function notFound(): NextResponse {
  return NextResponse.json({ error: '찾을 수 없습니다.' }, { status: 404 });
}

/**
 * 문자 비용 엑셀 — 한국 시간 달력 월 하나의 팀별 사용량 · 설문별 통수(PRD §8, ADR-0048). `?month=YYYY-MM`.
 *
 * 내부 계정 전용이고 미들웨어는 `/api` 를 막지 않으므로 첫 줄에서 `requireAuth`(세션 + active + 내부 계정,
 * `authed` 베이스와 같은 판정 — 화면 보기 권한과 같다)를 스스로 본다. 게스트 · 외부 주체는 403(PRD §8 — 메일 엑셀은
 * 404 로 접는다). 숫자는 화면과 같은 `computeSmsMonthSummary` 에서 읽는다 — 확정한 달은 확정 표의 고정 숫자.
 * 요약은 모르는 달을 지금 달로 바꿔 돌려주므로(화면의 달 고르기 규칙) 받은 달과 다르면 404 로 접는다.
 */
async function handleSmsCostExport(request: NextRequest, ctx: RouteLogContext) {
  let userId: string;
  try {
    userId = (await requireAuth()).id;
  } catch {
    return NextResponse.json({ error: '권한이 없습니다.' }, { status: 403 });
  }

  const month = request.nextUrl.searchParams.get('month');
  ctx.bind({ userId, month });
  if (!month || !MONTH_KEY.test(month)) return notFound();

  const { summary } = await computeSmsMonthSummary({ month });
  if (summary.monthKey !== month) return notFound();
  ctx.bind({ settled: Boolean(summary.settlement) });

  const workbook = buildSmsMonthWorkbook(summary, { generatedAt: new Date() });
  const buffer = await workbook.xlsx.writeBuffer();

  // Content-Disposition 은 ByteString 만 허용 — 한글은 퍼센트 인코딩 (기존 export 라우트 관행)
  const filename = encodeURIComponent(smsMonthWorkbookFilename(summary));
  return new NextResponse(buffer, {
    headers: {
      'Content-Type': XLSX_MIME,
      'Content-Disposition': `attachment; filename="${filename}"`,
      // 개인정보는 없지만 정산 금액이라 공유 캐시에 남기지 않는다
      'Cache-Control': 'no-store',
    },
  });
}

export const GET = withRouteLogging('/api/billing/sms-cost/export', handleSmsCostExport, {
  errorMessage: '문자 비용 엑셀을 만드는 중 오류가 발생했습니다.',
});
