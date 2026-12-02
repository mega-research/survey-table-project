import { ORPCError } from '@orpc/server';
import * as z from 'zod';

import { isExternalAccount } from '@/shared/contracts/auth';
import { isExternalActor } from '@/server/data-scope';
import { resolveFieldworkShare } from '@/server/fieldwork-share-scope';
import { authed, scoped } from '@/server/orpc';
import { isLinkActor } from '@/server/survey-access';
import {
  assertScopedSurveyCapabilityRpc,
  assertSurveyCapabilityRpc,
} from '@/server/rpc-survey-access';

import {
  AddContactTargetInput,
  ContactTargetRowSchema,
  DeleteContactTargetInput,
  GenerateTestContactsInput,
  GenerateTestContactsResult,
  SetContactTargetMemoInput,
  UpdateContactTargetInput,
} from '../domain/contact-target';
import * as svc from '../services/contact-targets';
import { generateTestContacts } from '../services/test-contacts';
import { contactEditorOfContext } from './contact-editor';

/**
 * 서비스의 0행 거부를 RPC 어휘로 옮긴다 (티켓 15).
 *
 * `contact-targets` 는 영향 0행을 `Error('NOT_FOUND')` 로 던진다 — WHERE 에 surveyId 가
 * 함께 걸려 있어 **타 설문 컨택을 지목하면 여기로 온다**. 매핑이 없으면 rpc-error-policy 가
 * 500 으로 마스킹해, 정확히 거부된 요청이 화면에는 「내부 오류」로 보인다.
 */
function rethrowContactNotFound(error: unknown): never {
  if (error instanceof Error && error.message === 'NOT_FOUND') {
    throw new ORPCError('NOT_FOUND', { message: '대상 컨택을 찾을 수 없습니다.' });
  }
  throw error;
}

const add = scoped
  .input(AddContactTargetInput)
  .output(ContactTargetRowSchema)
  .handler(async ({ context, input }) => {
    // 대상 추가는 기존 대상을 바꾸지 않는 쓰기(contacts.append) — 외주 링크도 갖는다(2026-12-02).
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'contacts.append');
    // 인증된 context 에서 1회 파생 — 서비스가 auth 를 재조회하지 않는다. 범위·넣은 링크도 주체에서 푼다.
    return svc.addContactTarget(
      input,
      isExternalActor(context.actor),
      resolveFieldworkShare(context.actor, input.surveyId),
      isLinkActor(context.actor) ? context.actor.linkId : null,
    );
  });

const update = scoped
  .input(UpdateContactTargetInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    // 한 명의 정보 수정은 명단 관리(contacts.manage)와 가른 칸이다 — 외주 링크도 갖는다(ADR-0027 덧붙임).
    // 대상 추가·삭제·업로드는 그대로 contacts.manage 다.
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'contacts.editInfo');
    // 편집자도 인증된 context 에서 넘긴다 — 「대상 정보 수정 현황」의 누가.
    await svc
      .updateContactTarget(
        input,
        isExternalActor(context.actor),
        contactEditorOfContext(context),
        // 범위 밖 대상은 없는 대상과 같은 NOT_FOUND 다 — 범위는 어느 쓰기든 주체에서 푼다.
        resolveFieldworkShare(context.actor, input.surveyId),
      )
      .catch(rethrowContactNotFound);
    return { ok: true as const };
  });

/**
 * 메모·연락 방법만 쓰는 좁은 표면 (티켓 26 — 티켓 25 가 여기로 넘겼다).
 *
 * 요구 capability 가 `contacts.editInfo` 가 아니라 **`contacts.writeAttempts`** 인 것이
 * 이 표면의 존재 이유다. 옛 실사 계정은 결과 회차를 쓰지만 명단은 못 고친다(ADR-0019) — 두
 * 필드가 `update` 와 같은 문에 있으면 그 구분이 사라진다.
 */
const setMemo = scoped
  .input(SetContactTargetMemoInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'contacts.writeAttempts');
    await svc
      .setContactTargetMemo(
        input,
        isExternalActor(context.actor),
        contactEditorOfContext(context),
        // 범위 밖 대상의 메모는 없는 대상과 같은 NOT_FOUND 다(티켓 05).
        resolveFieldworkShare(context.actor, input.surveyId),
      )
      .catch(rethrowContactNotFound);
    return { ok: true as const };
  });

const remove = authed
  .input(DeleteContactTargetInput)
  .output(z.object({ ok: z.literal(true) }))
  .handler(async ({ context, input }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'contacts.manage');
    await svc.deleteContactTarget(input, isExternalAccount(context.user.userType)).catch(rethrowContactNotFound);
    return { ok: true as const };
  });

const generateTest = authed
  .input(GenerateTestContactsInput)
  .output(GenerateTestContactsResult)
  .handler(async ({ context, input }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'contacts.manage');
    return generateTestContacts(input, isExternalAccount(context.user.userType));
  });

export const targets = {
  add,
  update,
  setMemo,
  remove,
  generateTest,
};
