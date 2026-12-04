import { ORPCError } from '@orpc/server';
import 'server-only';

import { db } from '@/db';
import { contactTargets } from '@/db/schema';
import { resolveTestContactFieldBindings } from './test-contact-columns';
import { TEST_CONTACT_FIXTURES } from './test-contact-fixtures';
import { upsertPiiValue } from '@/lib/crypto/contact-pii-repo';
import { generateInviteCode } from '@/lib/survey-url';
import { InternalFailure } from '@/server/internal-failure';

import type { GenerateTestContactsInput } from '../domain/contact-target';
import { prepareContactInsertScope } from './contact-insert-scope';
import { allocateContactResid } from './contact-resid';

/**
 * isExternal 는 procedure 가 이미 인증한 context.user.id 에서 파생해 전달한다 — 서비스가
 * auth 를 재조회하면 그 실패가 fail-open(어드민 취급)으로 이어질 수 있다.
 */
export async function generateTestContacts(
  input: GenerateTestContactsInput,
  isExternal: boolean,
): Promise<{ createdCount: number }> {
  return db.transaction(async (tx) => {
    const prepared = await prepareContactInsertScope(tx, {
      surveyId: input.surveyId,
      requestedCount: input.count,
      requireEmptyTestScope: true,
      isExternal,
    });
    if (!prepared.scheme) throw new ORPCError('CONFLICT', { message: '테스트 대상자 컬럼을 찾을 수 없습니다.' });

    const bindings = resolveTestContactFieldBindings(prepared.scheme);
    for (const fixture of TEST_CONTACT_FIXTURES.slice(0, input.count)) {
      const resid = await allocateContactResid(tx, input.surveyId, prepared.isTest);

      const [target] = await tx
        .insert(contactTargets)
        .values({
          surveyId: input.surveyId,
          resid,
          isTest: prepared.isTest,
          groupValue: fixture.region,
          attrs: {
            [bindings.company.columnKey]: fixture.company,
            [bindings.region.columnKey]: fixture.region,
          },
          inviteCode: generateInviteCode(),
        })
        .returning({ id: contactTargets.id });
      if (!target) throw new InternalFailure('테스트 대상자 저장에 실패했습니다.');

      await upsertPiiValue(
        tx,
        target.id,
        bindings.name.columnKey,
        bindings.name.fieldType,
        fixture.name,
      );
      // 가짜 전화번호는 일반 전화 열에만 넣는다 — 휴대폰 열에 넣으면 문자 번호 후보가 된다.
      if (bindings.phone) {
        await upsertPiiValue(
          tx,
          target.id,
          bindings.phone.columnKey,
          bindings.phone.fieldType,
          fixture.phone,
        );
      }
      // 받는 휴대폰 번호 — 메일의 받는 주소와 같이 대상마다 같은 값. 안 넣었으면 휴대폰 열을 비워 둔다
      // (문자에서 「번호 없음」으로 빠진다).
      if (input.recipientMobile) {
        await upsertPiiValue(
          tx,
          target.id,
          bindings.mobile.columnKey,
          bindings.mobile.fieldType,
          input.recipientMobile,
        );
      }
      await upsertPiiValue(
        tx,
        target.id,
        bindings.email.columnKey,
        bindings.email.fieldType,
        input.recipientEmail,
      );
    }

    return { createdCount: input.count };
  });
}
