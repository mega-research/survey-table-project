import { serve } from 'inngest/next';

import { inngest } from '@/lib/inngest/client';
import {
  campaignDispatcher,
  campaignDispatcherFast,
  campaignReconciler,
  mailFallbackSweeper,
  r2DeletionExecutor,
  r2KeyRefAudit,
  smsCampaignDispatcher,
  smsCampaignReconciler,
  smsFallbackSweeper,
  smsOptoutSync,
} from '@/server/workflows/jobs';

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    campaignDispatcher,
    campaignDispatcherFast,
    campaignReconciler,
    mailFallbackSweeper,
    r2DeletionExecutor,
    r2KeyRefAudit,
    smsCampaignDispatcher,
    smsCampaignReconciler,
    smsFallbackSweeper,
    smsOptoutSync,
  ],
});
