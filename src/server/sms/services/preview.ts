import 'server-only';

import { and, asc, eq } from 'drizzle-orm';

import { db } from '@/db';
import { contactTargets } from '@/db/schema/contacts';
import { buildInviteUrl } from '@/lib/survey-url';
import { loadOperationsDataScope, targetScopeCondition } from '@/server/data-scope';
import type { SmsPreviewSample } from '@/shared/contracts/sms-io';

import { requireSmsLinkBaseUrl } from './link-base';

/**
 * 문자 미리보기용 샘플 대상 — 콘솔이 보는 파티션에서 resid 가 가장 작은 조사 대상 한 명의
 * 일반 명단 값과 개인 링크. 대상이 없으면 null.
 *
 * 번호 · 이메일 같은 암호화된 개인정보 열은 읽지 않는다 — 문자 본문 치환 재료가 아니다
 * (메일 미리보기의 `getFirstContactSample` 은 주소를 복호화하므로 쓰지 않는다).
 */
export async function getSmsPreviewSample(surveyId: string): Promise<SmsPreviewSample | null> {
  const scope = await loadOperationsDataScope(surveyId);
  const [row] = await db
    .select({
      attrs: contactTargets.attrs,
      inviteCode: contactTargets.inviteCode,
      resid: contactTargets.resid,
    })
    .from(contactTargets)
    .where(and(eq(contactTargets.surveyId, surveyId), targetScopeCondition(scope)))
    .orderBy(asc(contactTargets.resid))
    .limit(1);
  if (!row) return null;
  return {
    attrs: row.attrs,
    inviteUrl: buildInviteUrl(row.inviteCode, requireSmsLinkBaseUrl()),
    resid: row.resid,
  };
}
