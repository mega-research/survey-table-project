import { ORPCError } from '@orpc/server';

import { authed } from '@/server/orpc';

import {
  importSmsOptoutInputSchema,
  listSmsOptoutInputSchema,
  removeSmsOptoutInputSchema,
  removeSmsOptoutResultSchema,
  smsOptoutImportResultSchema,
  smsOptoutListSchema,
} from '../domain/sms-optout';
import * as svc from '../services/optout-numbers';

/**
 * 문자 수신거부 번호 — 전사 공통 목록의 RPC. 설문에 묶이지 않으므로 `scoped` 가 아니라 `authed` 다:
 * 게스트 아닌 관리자만 부른다(게스트 · 보기 전용 게스트는 grant-first 로 늘 FORBIDDEN).
 *
 * 경계를 건너는 것은 가린 번호 · 출처 · 등록일과 건수뿐이다. 번호로 찾기의 입력은 서버가 해시로
 * 바꿔 대조하고 어디에도 남기지 않는다(RPC 로그는 입력 본문을 싣지 않는다).
 */

const list = authed
  .input(listSmsOptoutInputSchema)
  .output(smsOptoutListSchema)
  .handler(({ input }) => svc.listSmsOptoutNumbers(input));

const importFile = authed
  .input(importSmsOptoutInputSchema)
  .output(smsOptoutImportResultSchema)
  .handler(async ({ context, input }) => {
    try {
      return await svc.importSmsOptoutFile(input.file, context.user.id);
    } catch (err) {
      // 담당자가 파일을 고쳐 다시 올릴 수 있는 문제 — 문구를 그대로 보인다.
      if (err instanceof svc.SmsOptoutImportError) {
        throw new ORPCError('BAD_REQUEST', { message: err.message });
      }
      throw err;
    }
  });

const remove = authed
  .input(removeSmsOptoutInputSchema)
  .output(removeSmsOptoutResultSchema)
  .handler(async ({ input }) => ({ removed: await svc.removeSmsOptoutNumber(input.id) }));

export const optout = {
  list,
  import: importFile,
  remove,
};
