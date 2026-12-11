import { ctxLogger, inngest } from '@/lib/inngest/client';
import type { SmsGateway } from '@/server/sms/domain/sms-gateway';
import {
  type SmsOptoutSyncResult,
  syncSmsOptoutNumbers,
} from '@/server/sms/services/optout-sync';

const FUNCTION_ID = 'sms-optout-sync';

/** 잡이 쓰는 step 의 얼굴 — 테스트가 가짜 step 으로 본문을 돌릴 수 있게 좁혀 둔다. */
export interface SmsOptoutSyncStep {
  run: <T>(id: string, callback: () => Promise<T>) => Promise<T>;
}

interface SmsOptoutSyncLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * 솔라피 080 수신거부 목록을 문자 수신거부 번호 목록으로 가져온다. 로그는 건수 한 줄이다 —
 * 번호는 싣지 않는다.
 */
export async function runSmsOptoutSync(
  step: SmsOptoutSyncStep,
  logger: SmsOptoutSyncLogger,
  deps: { gateway?: SmsGateway } = {},
): Promise<SmsOptoutSyncResult> {
  const result = await step.run('sync-optout-numbers', () => syncSmsOptoutNumbers(deps));
  logger.info(
    {
      functionId: FUNCTION_ID,
      fetched: result.fetched,
      added: result.added,
      skipped: result.skipped,
      senderCount: result.senderCount,
      failedSenderCount: result.failedSenderCount,
      noActiveSender: result.noActiveSender,
      gatewayKind: result.gatewayKind,
    },
    '문자 수신거부 번호 가져오기 완료',
  );
  return result;
}

/**
 * 문자 수신거부 번호 가져오기 cron — 하루 한 번(KST 04:30).
 *
 * 조사 대상이 문자 끝의 080 번호로 거부하면 솔라피의 목록에만 남는다. 그 목록을 날마다 우리
 * 목록(`sms_optout_numbers`)으로 옮겨, 발송 전 번호 판정이 그 번호를 미리 뺀다(예상 제외 건수는
 * 최대 하루 늦다 — 그사이에는 솔라피가 발송 때 거르고 그 결과가 오면 전이가 즉시 목록에 넣는다).
 *
 * 다시 돌려도 같다 — 이미 있는 번호는 유일 제약이 건너뛴다. 문자 발송 서비스가 연결되기 전에는
 * 가짜 발송기의 빈 목록이라 아무것도 하지 않는다.
 *
 * 운영: Inngest 함수가 하나 는다 — 배포 뒤 대시보드에서 수동 Resync.
 */
export const smsOptoutSync = inngest.createFunction(
  { id: FUNCTION_ID, triggers: [{ cron: 'TZ=Asia/Seoul 30 4 * * *' }], retries: 2 },
  async (ctx) => runSmsOptoutSync(ctx.step as SmsOptoutSyncStep, ctxLogger(ctx)),
);
