import * as z from 'zod';

import { loadOperationsDataScope } from '@/server/data-scope';
import { resolveFieldworkShare } from '@/server/fieldwork-share-scope';
import { authed, scoped } from '@/server/orpc';
import {
  assertScopedSurveyCapabilityRpc,
  assertSurveyCapabilityRpc,
} from '@/server/rpc-survey-access';
import { type Actor, isLinkActor } from '@/server/survey-access';

import { EXCEL_UNREADABLE_ERROR, rethrowExcelError } from '../services/excel-errors';

import { GetExistingContactsCountInput } from '../domain/contact-column';
import {
  IngestContactUploadInput,
  IngestContactUploadResultSchema,
  MatchContactUploadInput,
  MatchContactUploadResultSchema,
  ParseExcelPreviewInput,
  ParseExcelPreviewResultSchema,
} from '../domain/contact-upload';
import type { ContactUploadMapping } from '@/shared/contracts/contacts';
import * as columnsSvc from '../services/contact-columns';
import * as uploadsSvc from '../services/contact-uploads';

/**
 * 명단 업로드 표면 — `scoped` 다. 외주 실사 링크도 **추가 업로드**를 한다(2026-12-02, `contacts.append`).
 *
 * 관문은 두 겹이다. 첫 줄은 언제나 `contacts.append`(추가는 기존 대상을 바꾸지 않는 쓰기)이고, 교체·병합은
 * 기존 대상을 지우거나 덮으므로 `contacts.manage` 를 **더** 묻는다. 링크 주체는 그 칸이 없어 교체·병합이 관문에서
 * 막히고, 서비스(`ingestContactUploadByLink`)도 추가가 아니면 다시 거부한다.
 */
async function assertUploadMode(
  actor: Actor,
  surveyId: string,
  mapping: ContactUploadMapping,
): Promise<void> {
  await assertScopedSurveyCapabilityRpc(actor, surveyId, 'contacts.append');
  if (mapping.mode !== 'append') {
    await assertScopedSurveyCapabilityRpc(actor, surveyId, 'contacts.manage');
  }
}

const parsePreview = scoped
  .errors(EXCEL_UNREADABLE_ERROR)
  .input(ParseExcelPreviewInput)
  .output(ParseExcelPreviewResultSchema)
  .handler(async ({ context, input, errors }) => {
    // 무상태 엑셀 파싱이지만 외주 링크도 지나는 문이라 설문 id 를 받아 관문을 진다 — scoped 표면은 전부 그렇다.
    await assertScopedSurveyCapabilityRpc(context.actor, input.surveyId, 'contacts.append');
    try {
      return await uploadsSvc.parseExcelPreview(input);
    } catch (error) {
      rethrowExcelError(error, errors);
    }
  });

const ingest = scoped
  .errors(EXCEL_UNREADABLE_ERROR)
  .input(IngestContactUploadInput)
  .output(IngestContactUploadResultSchema)
  .handler(async ({ context, input, errors }) => {
    await assertUploadMode(context.actor, input.surveyId, input.mapping);
    try {
      if (isLinkActor(context.actor)) {
        return await uploadsSvc.ingestContactUploadByLink(input, {
          linkId: context.actor.linkId,
          share: resolveFieldworkShare(context.actor, input.surveyId),
        });
      }
      return await uploadsSvc.ingestContactUpload(input);
    } catch (error) {
      rethrowExcelError(error, errors);
    }
  });

const matchPreview = scoped
  .errors(EXCEL_UNREADABLE_ERROR)
  .input(MatchContactUploadInput)
  .output(MatchContactUploadResultSchema)
  .handler(async ({ context, input, errors }) => {
    await assertUploadMode(context.actor, input.surveyId, input.mapping);
    try {
      if (isLinkActor(context.actor)) {
        return await uploadsSvc.matchContactUploadByLink(input, {
          linkId: context.actor.linkId,
          share: resolveFieldworkShare(context.actor, input.surveyId),
        });
      }
      return await uploadsSvc.matchContactUpload(input);
    } catch (error) {
      rethrowExcelError(error, errors);
    }
  });

const existingCount = authed
  .input(GetExistingContactsCountInput)
  .output(z.number())
  .handler(async ({ context, input }) => {
    await assertSurveyCapabilityRpc(context.user, input.surveyId, 'contacts.manage');
    return columnsSvc.getExistingContactsCount(
      input.surveyId,
      await loadOperationsDataScope(input.surveyId),
    );
  });

export const uploads = {
  parsePreview,
  ingest,
  matchPreview,
  existingCount,
};
