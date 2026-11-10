/**
 * 문자 어휘의 사본 셋이 같은가 — 어휘 배열(이 폴더의 sms.ts) · 스키마 check()(src/db/schema/sms.ts) ·
 * 마이그레이션(0158).
 *
 * Drizzle 의 `$type<>` 은 TypeScript 전용이라 SQL CHECK 를 만들지 않는다. 배열만 늘리고 배포하면
 * tsc 는 통과하는데 새 값을 담은 INSERT 가 CHECK 에서 깨진다(루트 AGENTS.md 주의사항 1).
 * 값을 늘리는 마이그레이션을 새로 쓰면 아래 `LATEST_CHECK_MIGRATION` 을 그 파일로 바꾼다.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  smsCampaignKindValues,
  smsCampaignStatusValues,
  smsDeliveryChannelValues,
  smsFailureCategoryValues,
  smsOptoutSourceValues,
  smsRecipientStatusValues,
  smsSendBatchStageValues,
} from './sms';

const ROOT = path.resolve(__dirname, '../../..');
/** 제약마다 지금 정의가 들어 있는 마이그레이션 */
const LATEST_CHECK_MIGRATION: Record<string, string> = {
  sms_campaigns_kind_check: '0158_sms_campaigns.sql',
  sms_campaigns_status_check: '0158_sms_campaigns.sql',
  sms_send_batches_stage_check: '0158_sms_campaigns.sql',
  sms_recipients_status_check: '0158_sms_campaigns.sql',
  sms_recipients_failure_category_check: '0158_sms_campaigns.sql',
  sms_recipients_delivery_channel_check: '0158_sms_campaigns.sql',
  sms_optout_numbers_source_check: '0159_sms_optout_numbers.sql',
};

const VOCABULARY: Record<string, readonly string[]> = {
  sms_campaigns_kind_check: smsCampaignKindValues,
  sms_campaigns_status_check: smsCampaignStatusValues,
  sms_send_batches_stage_check: smsSendBatchStageValues,
  sms_recipients_status_check: smsRecipientStatusValues,
  sms_recipients_failure_category_check: smsFailureCategoryValues,
  sms_recipients_delivery_channel_check: smsDeliveryChannelValues,
  sms_optout_numbers_source_check: smsOptoutSourceValues,
};

/** 제약 이름 뒤 첫 `IN ( … )` 목록의 따옴표 값들 */
function valuesAfter(source: string, constraint: string): string[] {
  const at = source.indexOf(constraint);
  if (at < 0) return [];
  const list = /IN\s*\(([^)]*)\)/.exec(source.slice(at));
  return [...(list?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

const sorted = (values: readonly string[]) => [...values].sort();

describe('문자 어휘 — 배열 · 스키마 check() · 마이그레이션 CHECK 가 같은 목록이다', () => {
  const schemaSource = fs.readFileSync(path.join(ROOT, 'src/db/schema/sms.ts'), 'utf8');

  it.each(Object.keys(VOCABULARY))('%s', (constraint) => {
    const expected = sorted(VOCABULARY[constraint]!);
    expect(expected.length).toBeGreaterThan(0);

    const migration = fs.readFileSync(
      path.join(ROOT, 'supabase/migrations', LATEST_CHECK_MIGRATION[constraint]!),
      'utf8',
    );
    expect(sorted(valuesAfter(migration, `CONSTRAINT ${constraint}`))).toEqual(expected);
    expect(sorted(valuesAfter(schemaSource, `'${constraint}'`))).toEqual(expected);
  });
});
