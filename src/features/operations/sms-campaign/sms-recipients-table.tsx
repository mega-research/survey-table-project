import Link from 'next/link';

import { Card } from '@/components/ui/card';
import { LocalDateTime } from '@/components/ui/local-date-time';
import {
  PAGER_ELLIPSIS_CLASS,
  PAGER_ITEM_CLASS,
  PAGER_ITEM_CURRENT_CLASS,
  PAGER_ITEM_DISABLED_CLASS,
  PAGER_STATUS_CLASS,
} from '@/features/operations/pager-classes';
import { buildPageItems, pageBlockNavTargets } from '@/features/operations/table-primitives';
import { type MailDisplayColumn, mailColumnValue } from '@/lib/contacts/mail-display-columns';
import { RESID_DEFAULT_LABEL } from '@/lib/operations/contacts-format';
import { smsPhoneDisplay } from '@/lib/sms/phone-redaction';
import type { SmsRecipientNumberRef, SmsRecipientRow } from '@/shared/contracts/sms-io';

import { SmsResponseCell } from './sms-response-cell';
import { smsRecipientDetailText, smsRecipientStatusMeta } from './sms-status';

interface Props {
  /** 페이지 링크의 바탕 주소(쿼리 없이) */
  basePath: string;
  rows: SmsRecipientRow[];
  total: number;
  page: number;
  pageSize: number;
  /**
   * 수신자 표에 보일 열 — 컬럼 설정의 「발송 표 표시」를 켠 명단 열 · 개인정보 열(가린 값) · 컨택원.
   * 메일 회차 상세와 같은 해석이고, 외부 주체 화면이면 컨택원이 빠져 온다.
   */
  displayColumns: MailDisplayColumn[];
  showResid: boolean;
  /** 이 회차 아래 붙은 대체 회차의 상세 주소 — 다음 순위로 나간 줄에 링크를 단다 */
  fallbackCampaignHref?: string;
}

/** 다른 수신자의 번호 한 토막 — 「<열 이름> <가린 번호>」. 파기된 번호는 「파기됨」. */
function numberRefText(ref: SmsRecipientNumberRef): string {
  return `${ref.phoneColumnKey} ${smsPhoneDisplay(ref.phoneMask).text}`;
}

/**
 * 문자 회차 상세의 수신자 표 — 서버가 페이지를 나눠 준다. 번호는 가린 표시와 열 이름만 보인다.
 * 설문의 개인정보 보관기한이 지나 번호가 파기된 줄은 번호 칸이 「파기됨」이다(나머지 칸은 그대로).
 * 좁은 폭에서는 표가 가로로 스크롤된다(메일 회차 상세와 같은 처리).
 *
 * 「응답」 칸은 대상 표와 같은 응답 셀이다(완료 · 진행 % · 미응답 — 지금 상태). 메일 회차 상세에는 없는 칸이다.
 *
 * 다음 순위로 보내기의 사슬은 「자세히」 칸 아래 한 줄로 잇는다 — 없는 번호라 한 통 더 나간 줄에는
 * 「다음 순위로 보냄」(+ 대체 회차 링크), 대체 회차의 줄에는 「원래 번호」. 둘 다 가린 표시와 열 이름뿐이다.
 */
export function SmsRecipientsTable({
  basePath,
  rows,
  total,
  page,
  pageSize,
  displayColumns,
  showResid,
  fallbackCampaignHref,
}: Props) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const nav = pageBlockNavTargets(page, totalPages);
  const hrefFor = (p: number) => `${basePath}?page=${p}`;

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">수신자 목록</h2>
        <p className="mt-1 text-sm text-slate-500">총 {total.toLocaleString('ko-KR')}건</p>
      </div>

      {rows.length === 0 ? (
        <Card className="border-dashed">
          <div className="px-6 py-10 text-center text-sm text-slate-500">수신자가 없습니다.</div>
        </Card>
      ) : (
        // 표시 열이 늘면 가로로 넘친다 — 키보드로도 스크롤할 수 있게 영역에 초점을 준다.
        <Card className="overflow-x-auto" tabIndex={0} role="region" aria-label="수신자 목록 표">
          <table className="w-full min-w-[880px]">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50/50 text-left text-xs font-medium tracking-wide text-gray-500 uppercase">
                {showResid ? (
                  <th scope="col" className="px-3 py-2">
                    {RESID_DEFAULT_LABEL}
                  </th>
                ) : null}
                {displayColumns.map((c) => (
                  <th key={c.key} scope="col" className="px-3 py-2">
                    {c.label}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2">번호</th>
                <th scope="col" className="px-3 py-2">번호 열</th>
                <th scope="col" className="px-3 py-2">상태</th>
                <th scope="col" className="px-3 py-2">응답</th>
                <th scope="col" className="px-3 py-2">자세히</th>
                <th scope="col" className="px-3 py-2">결과 일시</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const status = smsRecipientStatusMeta(r.status);
                const detail = smsRecipientDetailText(r);
                // 보관기한이 지나 파기된 번호는 표식 원문 대신 「파기됨」으로 보인다.
                const phone = smsPhoneDisplay(r.phoneMask);
                return (
                  <tr
                    key={r.id}
                    className="border-b border-gray-100 text-sm last:border-b-0 hover:bg-gray-50/50"
                  >
                    {showResid ? (
                      <td className="px-3 py-2 font-mono text-xs text-slate-600">
                        {r.resid !== null ? `#${r.resid}` : <span className="text-slate-400">삭제됨</span>}
                      </td>
                    ) : null}
                    {displayColumns.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-slate-600">
                        {mailColumnValue(c, r.attrs, r.piiMasks ?? {}, r.assignmentName) || '—'}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-slate-900 tabular-nums">
                      {phone.redacted ? <span className="text-slate-400">{phone.text}</span> : phone.text}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{r.phoneColumnKey}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${status.tone}`}
                      >
                        {status.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {/* 대상이 지워진 수신자는 응답을 알 수 없다 — 「미응답」이라고 말하지 않는다 */}
                      {r.contactTargetId === null ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <SmsResponseCell
                          status={r.responseStatus ?? null}
                          progressPct={r.progressPct ?? null}
                        />
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      {detail || '—'}
                      {r.fallback ? (
                        <p className="mt-0.5 text-xs text-slate-500">
                          다음 순위로 보냄 — {numberRefText(r.fallback)}
                          {fallbackCampaignHref ? (
                            <>
                              {' · '}
                              <Link href={fallbackCampaignHref} className="text-blue-600 hover:underline">
                                대체 회차 보기
                              </Link>
                            </>
                          ) : null}
                        </p>
                      ) : null}
                      {r.source ? (
                        <p className="mt-0.5 text-xs text-slate-500">
                          원래 번호 — {numberRefText(r.source)}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-600">
                      <LocalDateTime value={r.deliveredAt ?? r.failedAt ?? r.sentAt} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      {totalPages > 1 ? (
        <nav aria-label="수신자 페이지" className="flex items-center justify-end gap-1 text-sm">
          <span className={PAGER_STATUS_CLASS}>
            {page} / {totalPages}
          </span>
          {nav.prev !== null ? (
            <Link href={hrefFor(nav.prev)} className={PAGER_ITEM_CLASS}>
              이전
            </Link>
          ) : (
            <span className={PAGER_ITEM_DISABLED_CLASS}>이전</span>
          )}
          {buildPageItems(page, totalPages).map((item, i) =>
            item === 'ellipsis' ? (
              <span key={`ellipsis-${i}`} className={PAGER_ELLIPSIS_CLASS}>
                …
              </span>
            ) : item === page ? (
              <span key={item} aria-current="page" className={PAGER_ITEM_CURRENT_CLASS}>
                {item}
              </span>
            ) : (
              <Link key={item} href={hrefFor(item)} className={PAGER_ITEM_CLASS}>
                {item}
              </Link>
            ),
          )}
          {nav.next !== null ? (
            <Link href={hrefFor(nav.next)} className={PAGER_ITEM_CLASS}>
              다음
            </Link>
          ) : (
            <span className={PAGER_ITEM_DISABLED_CLASS}>다음</span>
          )}
        </nav>
      ) : null}
    </section>
  );
}
