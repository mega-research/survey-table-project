import { ORPCError } from '@orpc/server';
import { and, eq, isNull } from 'drizzle-orm';
import 'server-only';

import type { DbTransaction } from '@/db';
import { surveyAccessLinks } from '@/db/schema';
import { getSchemeRouting } from '@/lib/contacts/match-contacts';
import type { ContactColumnScheme } from '@/shared/contracts/contacts';

/**
 * 외주 실사 링크가 조사 대상을 **추가**할 때의 공용 조각 — 한 명 추가와 추가 업로드가 함께 쓴다 (2026-12-02).
 *
 * 외주는 명단을 **넓히기만** 한다. 그래서 셋을 지킨다.
 * - **열은 연구원이 만든 것만** — 컬럼 설정에 없는 열은 저장하지 않는다(열 구조는 명단 관리 `contacts.manage` 의 일).
 * - **나눈 링크는 자기가 넣은 대상을 자기 범위에 넣는다** — 안 넣으면 넣은 업체가 자기 대상을 못 본다
 *   (범위 표 쓰기는 공용 조각 `server/fieldwork-share-write` 의 `shareTargetsAddedByLink`).
 * - **누가 넣었는가를 남긴다** — `contact_targets.added_by_link_id`(0178). 일괄 쓰기는 대상 정보 수정 현황에
 *   남지 않아, 잘못 들어온 대상을 골라 지울 근거가 이 칸이다.
 *
 * 잠금 순서는 담당 범위 쓰기(`server/fieldwork-share-write`)와 같다 — 설문 행이 먼저(호출자가 이미 잡았다),
 * 그다음 링크. 링크는 FOR SHARE 로 잡아 같은 순간의 링크 종료(링크 FOR UPDATE)와 줄을 세운다 — 종료가 이기면
 * 여기서 NOT_FOUND, 이 쪽이 이기면 종료가 방금 넣은 범위 행까지 함께 푼다.
 */

/** 이 설문의 열린 외주 링크인지 잠금 아래에서 확인한다. 아니면 없는 설문과 같은 NOT_FOUND. */
export async function lockOpenAddingLink(
  tx: DbTransaction,
  surveyId: string,
  linkId: string,
): Promise<void> {
  const rows = await tx
    .select({ id: surveyAccessLinks.id })
    .from(surveyAccessLinks)
    .where(
      and(
        eq(surveyAccessLinks.id, linkId),
        eq(surveyAccessLinks.surveyId, surveyId),
        eq(surveyAccessLinks.kind, 'fieldwork'),
        isNull(surveyAccessLinks.closedAt),
      ),
    )
    .for('share');
  if (rows.length === 0) throw new ORPCError('NOT_FOUND', { message: '설문을 찾을 수 없습니다.' });
}

/** 외주가 넣을 수 있는 열 — 컬럼 설정의 명단 열(일반·개인정보). 스킴이 없으면(명단 전) 넣을 수 없다. */
export function linkWritableColumns(scheme: ContactColumnScheme | null): {
  attrKeys: ReadonlySet<string>;
  piiKeys: ReadonlySet<string>;
} {
  if (!scheme) {
    throw new ORPCError('BAD_REQUEST', {
      message: '아직 올라온 명단이 없습니다. 담당 연구원이 명단을 먼저 올려야 대상을 추가할 수 있습니다.',
    });
  }
  const routing = getSchemeRouting(scheme);
  return { attrKeys: routing.knownAttrKeys, piiKeys: new Set(Object.keys(routing.piiByKey)) };
}

/** 컬럼 설정에 있는 키만 남긴다 — 외주는 열을 새로 만들지 못한다. */
export function pickKnownKeys(
  values: Record<string, string>,
  known: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (known.has(k)) out[k] = v;
  return out;
}
