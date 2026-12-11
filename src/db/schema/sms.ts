// 표·열 설명과 함정: src/server/sms/AGENTS.md 「표와 열」 — 이 파일의 표·열을 더하거나 바꾸기 전에 읽는다.
import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import type {
  SmsCampaignFilterSnapshot,
  SmsCampaignKind,
  SmsCampaignStatus,
  SmsDeliveryChannel,
  SmsFailureCategory,
  SmsOptoutSource,
  SmsRecipientStatus,
  SmsSendBatchStage,
} from '@/shared/contracts/sms';

import { contactTargets } from './contacts';
import { surveys } from './surveys';
import { teams } from './workspace';

// ─────────────────────────────────────────────────────────────────────────────
// 문자 발송 — 메일 표를 같이 쓰지 않는 전용 표(ADR-0037). 채널과 무관한 열은 메일 표와 이름 · 뜻이 같다.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * sms_templates — 설문의 문자 템플릿(0180). 글자뿐이다 — 제목 · 본문 · 버튼 이름.
 * 개인 링크 줄과 수신거부 문구는 저장하지 않는다(발송 때 시스템이 붙인다, lib/sms/message).
 */
export const smsTemplates = pgTable(
  'sms_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** LMS 제목 — 40byte(EUC-KR) 이하 */
    title: text('title').notNull().default(''),
    /** 본문 평문 — 명단 토큰(`{{키}}`)만 담는다. 링크 토큰은 저장 검증이 막는다 */
    body: text('body').notNull().default(''),
    /** 링크 줄 머리(RCS 에서는 버튼 글자) */
    buttonLabel: text('button_label').notNull().default('설문하러 가기'),
    /** 제목 · 본문에 쓰인 명단 토큰 키 */
    variablesUsed: jsonb('variables_used').notNull().default([]).$type<string[]>(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    surveyUpdatedIdx: index('sms_templates_survey_updated_idx').on(table.surveyId, table.updatedAt),
  }),
);

export const smsTemplatesRelations = relations(smsTemplates, ({ one }) => ({
  survey: one(surveys, {
    fields: [smsTemplates.surveyId],
    references: [surveys.id],
  }),
}));

// ─────────────────────────────────────────────────────────────────────────────
// sms_campaigns — 문자 회차(0182). 단체 · 단건 · 대체 셋 중 하나.
// 어휘(kind · status)의 SoT 는 계약(@/shared/contracts/sms)이고, 아래 check() 와 마이그레이션이
// 같은 목록의 사본이다 — 셋을 함께 고친다.
// ─────────────────────────────────────────────────────────────────────────────

export const smsCampaigns = pgTable(
  'sms_campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    smsTemplateId: uuid('sms_template_id').references(() => smsTemplates.id, {
      onDelete: 'set null',
    }),
    /** 단체 1~ · 단건 1000001~ · 대체 2000001~ — 문자 안에서 따로 센다(next_sms_campaign_run_number) */
    runNumber: integer('run_number').notNull(),
    isTest: boolean('is_test').notNull().default(false),
    kind: text('kind').$type<SmsCampaignKind>().notNull().default('bulk'),
    /** 대체 회차(kind='fallback')의 부모 회차 — 부모마다 대체 회차는 하나(부분 유일 인덱스). */
    parentCampaignId: uuid('parent_campaign_id').references((): AnyPgColumn => smsCampaigns.id, {
      onDelete: 'set null',
    }),
    /**
     * 회차 만들기 요청의 식별자 — 화면이 발송 확인 창을 열 때 만든다. 같은 요청이 두 번 와도
     * (버튼 연타 · 끊긴 통신 뒤 재시도) 회차는 하나다(설문 안 유일). 대체 회차 등 서버가 만든 회차는 NULL.
     */
    clientRequestId: uuid('client_request_id'),

    // 발송 시점 스냅샷 — 템플릿을 고치거나 지워도 이 회차가 보낸 글자는 그대로다.
    titleSnapshot: text('title_snapshot').notNull(),
    bodySnapshot: text('body_snapshot').notNull(),
    buttonLabelSnapshot: text('button_label_snapshot').notNull(),
    /**
     * 발신번호(숫자만) — 회차를 만들 때 설문의 지금 팀의 번호 → 대표 발신번호로 정해 고정한다(아래
     * `sms_settings` · `sms_team_sender_numbers`). 대체 회차는 부모 번호. 가짜 발송 회차는 빈 글자
     */
    senderNumberSnapshot: text('sender_number_snapshot').notNull().default(''),
    filterSnapshot: jsonb('filter_snapshot')
      .notNull()
      .default({})
      .$type<SmsCampaignFilterSnapshot>(),

    createdBy: uuid('created_by'),
    /** 다음 순위로 보내기 — 없는 번호로 확정되면 다음 휴대폰 열로 한 통 더. 대체 회차는 부모 값을 물려받는다. */
    fallbackEnabled: boolean('fallback_enabled').notNull().default(true),
    /** 가짜 발송 표식 — 실제로 나가지 않은 회차. 한 번 서면 바뀌지 않는다(쓰는 곳은 회차 만들기뿐). */
    simulated: boolean('simulated').notNull().default(false),
    status: text('status').$type<SmsCampaignStatus>().notNull().default('queued'),
    /** 접수 실패(status='rejected') 이유 — 담당자에게 보일 한 줄 */
    rejectReason: text('reject_reason'),

    // 건수 — 상태가 실제로 바뀐 수신자에 한해 같은 트랜잭션에서 움직인다.
    /** 대상 — 이 회차의 수신자 행 수 */
    recipientCount: integer('recipient_count').notNull().default(0),
    /** 접수됨 — 묶음 발송이 받아들여진 수신자(누적) */
    sentCount: integer('sent_count').notNull().default(0),
    deliveredCount: integer('delivered_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    /** 발송 직전 재확인에서 건너뛴 수신자 */
    skippedUnsubscribedCount: integer('skipped_unsubscribed_count').notNull().default(0),
    deliveredRcsCount: integer('delivered_rcs_count').notNull().default(0),
    deliveredLmsCount: integer('delivered_lms_count').notNull().default(0),

    // 비용(원) — 예상은 발송 직전 인원 × 단가, 실제는 묶음의 과금 합계. 확정 전에는 「잠정」.
    estimatedCost: integer('estimated_cost'),
    actualCost: integer('actual_cost'),
    costConfirmedAt: timestamp('cost_confirmed_at', { withTimezone: true }),

    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    surveyScopeRunUnique: unique('sms_campaigns_survey_scope_run_unique').on(
      table.surveyId,
      table.isTest,
      table.runNumber,
    ),
    fallbackParentUnique: uniqueIndex('sms_campaigns_fallback_parent_unique')
      .on(table.parentCampaignId)
      .where(sql`${table.kind} = 'fallback' AND ${table.parentCampaignId} IS NOT NULL`),
    clientRequestUnique: uniqueIndex('sms_campaigns_client_request_unique')
      .on(table.surveyId, table.clientRequestId)
      .where(sql`${table.clientRequestId} IS NOT NULL`),
    surveyCreatedIdx: index('sms_campaigns_survey_created_idx').on(
      table.surveyId,
      table.isTest,
      table.createdAt,
    ),
    kindCheck: check('sms_campaigns_kind_check', sql`${table.kind} IN ('bulk', 'single', 'fallback')`),
    statusCheck: check(
      'sms_campaigns_status_check',
      sql`${table.status} IN ('queued', 'sending', 'completed', 'rejected', 'cancelled')`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────────
// sms_send_batches — 발송 묶음(0182). 솔라피 그룹 하나에 대응한다.
// 단체 · 단건 회차는 묶음 하나, 대체 회차는 대체 발송이 나갈 때마다 묶음 하나.
// 그룹은 발송이 한 번만 허용돼 중복 발송을 막는 자리다(수신자별 발송 잠금을 두지 않는다 — ADR-0037).
// ─────────────────────────────────────────────────────────────────────────────

export const smsSendBatches = pgTable(
  'sms_send_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => smsCampaigns.id, { onDelete: 'cascade' }),
    /** 솔라피 그룹 id — 만든 직후 저장한다. NULL = 아직 그룹을 만들지 않았다(또는 보내지 않고 버렸다) */
    solapiGroupId: text('solapi_group_id'),
    stage: text('stage').$type<SmsSendBatchStage>().notNull().default('created'),
    /** 접수 실패(stage='rejected') 이유 */
    rejectReason: text('reject_reason'),
    /** 솔라피가 준 과금 합계(원) — 회차의 실제 비용을 확정하는 재료 */
    chargedAmount: integer('charged_amount'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    solapiGroupUnique: uniqueIndex('sms_send_batches_solapi_group_unique')
      .on(table.solapiGroupId)
      .where(sql`${table.solapiGroupId} IS NOT NULL`),
    campaignIdx: index('sms_send_batches_campaign_idx').on(table.campaignId),
    stageCheck: check(
      'sms_send_batches_stage_check',
      sql`${table.stage} IN ('created', 'messages_added', 'sent', 'rejected')`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────────
// sms_recipients — 문자 수신자(0182). 회차 안에서 조사 대상 한 명에게 나간 한 통과 그 결과.
// 번호 평문은 어디에도 없다 — 암호문 · blind index · 가린 표시 · 명단 열 키만 둔다.
// 설문의 개인정보 보관기한이 지나면 파기 스윕(0184)이 번호 세 열을 바꾼다 — 암호문 · 가린 표시는 표식
// 글자로, blind index 는 NULL 로(lib/sms/phone-redaction). 보낸 본문 · 상태 · 결과는 남는다.
// ─────────────────────────────────────────────────────────────────────────────

export const smsRecipients = pgTable(
  'sms_recipients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => smsCampaigns.id, { onDelete: 'cascade' }),
    batchId: uuid('batch_id').references(() => smsSendBatches.id, { onDelete: 'set null' }),
    /** 조사 대상이 지워지면 NULL — 기록은 남는다 */
    contactTargetId: uuid('contact_target_id').references(() => contactTargets.id, {
      onDelete: 'set null',
    }),
    /** 대체 발송 수신자면 없는 번호로 확정된 출처 수신자 */
    sourceRecipientId: uuid('source_recipient_id').references((): AnyPgColumn => smsRecipients.id, {
      onDelete: 'set null',
    }),
    inviteTokenSnapshot: uuid('invite_token_snapshot'),

    /** 보낼 번호(숫자만)의 암호문 — 평문은 발송 직전 메모리에서만 */
    phoneCipher: text('phone_cipher').notNull(),
    /** contact_pii 와 같은 blind index(휴대폰 정규화) — 없는 번호 · 수신거부 번호 대조용. NULL = 대조 불가 */
    phoneBlindIndex: text('phone_blind_index'),
    /** 화면에 보이는 가린 표시 — `010-****-5678` */
    phoneMask: text('phone_mask').notNull(),
    /** 번호를 꺼낸 명단 휴대폰 열(contact_pii.column_key) — 다음 순위 번호를 고를 때 기준 */
    phoneColumnKey: text('phone_column_key').notNull(),

    /** 이 수신자에게 나간 제목 · 최종 본문 — 회차를 만들 때 고정한다 */
    sentTitle: text('sent_title').notNull(),
    sentBody: text('sent_body').notNull(),

    status: text('status').$type<SmsRecipientStatus>().notNull().default('queued'),
    solapiMessageId: text('solapi_message_id'),
    /** 솔라피 상태코드 원본 — 분류 규칙을 고치면 지난 기록도 다시 분류할 수 있게 그대로 남긴다 */
    statusCode: text('status_code'),
    failureCategory: text('failure_category').$type<SmsFailureCategory>(),
    /** 받은 방식 — RCS 로 받음 / LMS 로 받음 */
    deliveryChannel: text('delivery_channel').$type<SmsDeliveryChannel>(),
    /** 건너뛴 이유 등 사람이 읽는 한 줄 */
    errorReason: text('error_reason'),
    /**
     * 다음 순위로 보내기 처리 대기 — 없는 번호로 바뀌는 트랜잭션이 찍고, 대체 발송 처리가 커밋될 때 지운다.
     * NULL = 처리할 것 없음.
     */
    fallbackPendingAt: timestamp('fallback_pending_at', { withTimezone: true }),

    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    campaignContactUnique: unique('sms_recipients_campaign_contact_unique').on(
      table.campaignId,
      table.contactTargetId,
    ),
    solapiMessageIdUnique: uniqueIndex('sms_recipients_solapi_msg_idx')
      .on(table.solapiMessageId)
      .where(sql`${table.solapiMessageId} IS NOT NULL`),
    campaignStatusIdx: index('sms_recipients_campaign_status_idx').on(table.campaignId, table.status),
    batchIdx: index('sms_recipients_batch_idx').on(table.batchId),
    contactCreatedIdx: index('sms_recipients_contact_created_idx').on(
      table.contactTargetId,
      table.createdAt,
    ),
    // 이 설문에서 그 번호로 간 가장 최근 문자 — 「없는 번호」 판정이 읽는다.
    phoneBlindCreatedIdx: index('sms_recipients_phone_blind_created_idx')
      .on(table.phoneBlindIndex, table.createdAt)
      .where(sql`${table.phoneBlindIndex} IS NOT NULL`),
    fallbackPendingIdx: index('sms_recipients_fallback_pending_idx')
      .on(table.fallbackPendingAt)
      .where(sql`${table.fallbackPendingAt} IS NOT NULL`),
    statusCheck: check(
      'sms_recipients_status_check',
      sql`${table.status} IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped_unsubscribed')`,
    ),
    failureCategoryCheck: check(
      'sms_recipients_failure_category_check',
      sql`${table.failureCategory} IS NULL OR ${table.failureCategory} IN ('dead_number', 'timeout', 'optout', 'platform', 'unknown')`,
    ),
    deliveryChannelCheck: check(
      'sms_recipients_delivery_channel_check',
      sql`${table.deliveryChannel} IS NULL OR ${table.deliveryChannel} IN ('rcs', 'lms')`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────────
// sms_optout_numbers — 문자 수신거부 번호(0183). 번호 단위 · 전사 공통이라 설문 FK 가 없다.
// 대조는 blind index(유일)로 한다 — contact_pii · sms_recipients 와 같은 휴대폰 정규화.
// 번호 평문은 없다. 설문의 개인정보 보관기한과 무관하게 기한 없이 둔다(거부 의사는 설문이 끝나도 지킨다).
// ─────────────────────────────────────────────────────────────────────────────

export const smsOptoutNumbers = pgTable(
  'sms_optout_numbers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 숫자만 남긴 휴대폰 번호의 blind index — 같은 번호는 한 행 */
    phoneBlindIndex: text('phone_blind_index').notNull(),
    /** 번호(숫자만)의 암호문 */
    phoneCipher: text('phone_cipher').notNull(),
    /** 화면에 보이는 가린 표시 — `010-****-5678` */
    phoneMask: text('phone_mask').notNull(),
    /** 들어온 길 — 처음 넣은 쪽이 남는다(뒤에 다른 길로 또 와도 바꾸지 않는다) */
    source: text('source').$type<SmsOptoutSource>().notNull(),
    /** 등록일 — 솔라피 080 은 그쪽의 등록 시각, 나머지는 넣은 시각 */
    registeredAt: timestamp('registered_at', { withTimezone: true }).defaultNow().notNull(),
    /** 등록자 — 엑셀 들여오기를 한 사람. 잡 · 발송 결과가 넣은 행은 NULL */
    registeredBy: uuid('registered_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    phoneBlindUnique: unique('sms_optout_numbers_phone_blind_unique').on(table.phoneBlindIndex),
    registeredIdx: index('sms_optout_numbers_registered_idx').on(table.registeredAt, table.id),
    sourceCheck: check(
      'sms_optout_numbers_source_check',
      sql`${table.source} IN ('import', 'solapi_080', 'send_result')`,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────────
// sms_settings · sms_team_sender_numbers — 문자 발신번호(0187). CONTEXT.md 「문자 발신번호」.
// 회차를 만들 때 설문의 지금 팀의 번호 → 대표 발신번호 순으로 골라 sms_campaigns.sender_number_snapshot 에
// 적는다(판정은 lib/sms/sender-number). 번호는 숫자만. 쓰는 길은 sms.senders.setDefault · setTeam 둘뿐 —
// 둘 다 저장 전에 솔라피 목록과 대조한다(DB 는 「솔라피에 등록된 번호」를 막지 못한다).
// ─────────────────────────────────────────────────────────────────────────────

/** 문자 설정 한 줄 — `id` 는 늘 true 라 행이 둘이 될 수 없다. 행이 없으면 대표 발신번호가 없다. */
export const smsSettings = pgTable(
  'sms_settings',
  {
    id: boolean('id').primaryKey().default(true),
    /** 대표 발신번호 — 숫자만 */
    defaultSenderNumber: text('default_sender_number').notNull(),
    /** 마지막으로 바꾼 슈퍼어드민(기록용, FK 없음) */
    updatedBy: uuid('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    singleRow: check('sms_settings_single_row', sql`${table.id}`),
    numberCheck: check(
      'sms_settings_default_sender_number_check',
      sql`${table.defaultSenderNumber} ~ '^[0-9]{8,12}$'`,
    ),
  }),
);

/** 팀 발신번호 — 팀마다 하나(팀 id 가 기본 키). 지우면 그 팀은 대표 발신번호로. 팀끼리 같은 번호 허용. */
export const smsTeamSenderNumbers = pgTable(
  'sms_team_sender_numbers',
  {
    teamId: uuid('team_id')
      .primaryKey()
      .references(() => teams.id, { onDelete: 'cascade' }),
    /** 숫자만 */
    senderNumber: text('sender_number').notNull(),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    numberCheck: check(
      'sms_team_sender_numbers_sender_number_check',
      sql`${table.senderNumber} ~ '^[0-9]{8,12}$'`,
    ),
  }),
);

export const smsCampaignsRelations = relations(smsCampaigns, ({ one, many }) => ({
  survey: one(surveys, {
    fields: [smsCampaigns.surveyId],
    references: [surveys.id],
  }),
  template: one(smsTemplates, {
    fields: [smsCampaigns.smsTemplateId],
    references: [smsTemplates.id],
  }),
  batches: many(smsSendBatches),
  recipients: many(smsRecipients),
}));

export const smsSendBatchesRelations = relations(smsSendBatches, ({ one, many }) => ({
  campaign: one(smsCampaigns, {
    fields: [smsSendBatches.campaignId],
    references: [smsCampaigns.id],
  }),
  recipients: many(smsRecipients),
}));

export const smsRecipientsRelations = relations(smsRecipients, ({ one }) => ({
  campaign: one(smsCampaigns, {
    fields: [smsRecipients.campaignId],
    references: [smsCampaigns.id],
  }),
  batch: one(smsSendBatches, {
    fields: [smsRecipients.batchId],
    references: [smsSendBatches.id],
  }),
  contactTarget: one(contactTargets, {
    fields: [smsRecipients.contactTargetId],
    references: [contactTargets.id],
  }),
}));

export type SmsTemplate = typeof smsTemplates.$inferSelect;
export type NewSmsTemplate = typeof smsTemplates.$inferInsert;
export type SmsCampaign = typeof smsCampaigns.$inferSelect;
export type NewSmsCampaign = typeof smsCampaigns.$inferInsert;
export type SmsSendBatch = typeof smsSendBatches.$inferSelect;
export type NewSmsSendBatch = typeof smsSendBatches.$inferInsert;
export type SmsRecipient = typeof smsRecipients.$inferSelect;
export type NewSmsRecipient = typeof smsRecipients.$inferInsert;
export type SmsOptoutNumber = typeof smsOptoutNumbers.$inferSelect;
export type NewSmsOptoutNumber = typeof smsOptoutNumbers.$inferInsert;
