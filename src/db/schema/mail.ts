// 표·열 설명과 함정: ./mail.md — 이 파일의 표·열을 더하거나 바꾸기 전에 읽는다.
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
  CampaignFilterSnapshot,
  MailAttachment,
  MailCampaignKind,
  MailCampaignStatus,
  MailLinkKind,
  MailRecipientSendPayloadSnapshot,
  MailRecipientStatus,
} from '@/shared/contracts/mail';

import { contactTargets } from './contacts';
import { surveys } from './surveys';

export const mailTemplates = pgTable('mail_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  surveyId: uuid('survey_id')
    .notNull()
    .references(() => surveys.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  subject: text('subject').notNull().default(''),
  bodyHtml: text('body_html').notNull().default(''),
  fromLocal: text('from_local').notNull().default(''),
  fromName: text('from_name').notNull().default(''),
  replyTo: text('reply_to'),
  attachments: jsonb('attachments').notNull().default([]).$type<MailAttachment[]>(),
  variablesUsed: jsonb('variables_used').notNull().default([]).$type<string[]>(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const mailTemplatesRelations = relations(mailTemplates, ({ one, many }) => ({
  survey: one(surveys, {
    fields: [mailTemplates.surveyId],
    references: [surveys.id],
  }),
  campaigns: many(mailCampaigns),
}));

// ─────────────────────────────────────────────────────────────────────────────
// mail_campaigns — 단체 발송 회차. status 전이: draft → queued → sending → completed/partial/cancelled
// 카운터 컬럼은 webhook handler 가 atomic delta 로 갱신 (트리거 미사용).
// ─────────────────────────────────────────────────────────────────────────────

// kind 어휘의 SoT 는 계약(@/shared/contracts/mail). 스키마는 $type<> 로 참조하고 다시 내보낸다.
export type { MailCampaignKind };

export const mailCampaigns = pgTable(
  'mail_campaigns',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    mailTemplateId: uuid('mail_template_id').references(() => mailTemplates.id, {
      onDelete: 'set null',
    }),
    runNumber: integer('run_number').notNull(),
    isTest: boolean('is_test').notNull().default(false),
    title: text('title').notNull(),
    kind: text('kind').$type<MailCampaignKind>().notNull().default('bulk'),
    /** 대체 발송(kind='fallback')의 부모 회차 — 부모마다 대체 회차는 하나(0135 부분 유일 인덱스). */
    parentCampaignId: uuid('parent_campaign_id').references((): AnyPgColumn => mailCampaigns.id, {
      onDelete: 'set null',
    }),

    // 발송 시점 스냅샷
    subjectSnapshot: text('subject_snapshot').notNull(),
    bodyHtmlSnapshot: text('body_html_snapshot').notNull(),
    fromLocalSnapshot: text('from_local_snapshot').notNull(),
    fromNameSnapshot: text('from_name_snapshot').notNull(),
    replyToSnapshot: text('reply_to_snapshot'),
    attachmentsSnapshot: jsonb('attachments_snapshot')
      .notNull()
      .default([])
      .$type<MailAttachment[]>(),
    filterSnapshot: jsonb('filter_snapshot').notNull().default({}).$type<CampaignFilterSnapshot>(),

    createdBy: uuid('created_by'),
    // 이 단건 메일을 보낸 **외주 실사 링크** — 위 계정 칸과 배타다 (0133, ADR-0027).
    // 계정이 없는 주체라 created_by 에 채울 값이 없다. 저장만 하고 화면에는 표시하지 않는다.
    // FK 와 배타 CHECK 는 0133 마이그레이션이 만든다.
    fieldworkLinkId: uuid('fieldwork_link_id'),
    status: text('status').$type<MailCampaignStatus>().notNull().default('draft'),
    /**
     * 다음 순위로 보내기 (0157) — 꺼진 회차는 수신자가 반송·거부돼도 처리 대기 표식을 남기지 않아
     * 대체 발송이 나가지 않는다. 대체 회차는 부모 값을 물려받는다. 기본 켜짐(기존 회차 그대로).
     */
    fallbackEnabled: boolean('fallback_enabled').notNull().default(true),

    // 카운터 캐시
    recipientCount: integer('recipient_count').notNull().default(0),
    queuedCount: integer('queued_count').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    deliveredCount: integer('delivered_count').notNull().default(0),
    openedCount: integer('opened_count').notNull().default(0),
    bouncedCount: integer('bounced_count').notNull().default(0),
    complainedCount: integer('complained_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedUnsubscribedCount: integer('skipped_unsubscribed_count').notNull().default(0),

    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * 큰 회차 발송 작업이 묶음을 보내는 동안 2초마다 찍는 표시(0177) — 최근 60초 안인 회차 수로
     * 초당 발송 예산을 나눈다. 끝나면 NULL. 힌트일 뿐 발송 정합성은 수신자 lease 가 쥔다.
     */
    dispatchHeartbeatAt: timestamp('dispatch_heartbeat_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    surveyScopeRunUnique: unique('mail_campaigns_survey_scope_run_unique').on(
      table.surveyId,
      table.isTest,
      table.runNumber,
    ),
    fallbackParentUnique: uniqueIndex('mail_campaigns_fallback_parent_unique')
      .on(table.parentCampaignId)
      .where(sql`${table.kind} = 'fallback' AND ${table.parentCampaignId} IS NOT NULL`),
  }),
);

export const mailCampaignsRelations = relations(mailCampaigns, ({ one, many }) => ({
  survey: one(surveys, {
    fields: [mailCampaigns.surveyId],
    references: [surveys.id],
  }),
  template: one(mailTemplates, {
    fields: [mailCampaigns.mailTemplateId],
    references: [mailTemplates.id],
  }),
  recipients: many(mailRecipients),
}));

// ─────────────────────────────────────────────────────────────────────────────
// mail_recipients — 수신자별 status + Resend message id 매핑.
// status 전이: queued → sending → sent → delivered → opened
//   또는 → bounced/complained/failed (terminal), 또는 → skipped_unsubscribed (insert 시점)
// ─────────────────────────────────────────────────────────────────────────────

export const mailRecipients = pgTable(
  'mail_recipients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => mailCampaigns.id, { onDelete: 'cascade' }),
    contactTargetId: uuid('contact_target_id').references(() => contactTargets.id, {
      onDelete: 'set null',
    }),
    emailSnapshot: text('email_snapshot'),
    /** 이 수신자 주소를 꺼낸 명단 이메일 열(contact_pii.column_key). 0135 이전 행은 NULL. */
    emailColumnKey: text('email_column_key'),
    /** 대체 발송 수신자면 실패·반송된 출처 수신자. */
    sourceRecipientId: uuid('source_recipient_id').references((): AnyPgColumn => mailRecipients.id, {
      onDelete: 'set null',
    }),
    inviteTokenSnapshot: uuid('invite_token_snapshot'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * 대체 발송 처리 대기 (0137) — 반송·거부로 바뀌는 트랜잭션이 찍고, 대체 발송 처리가 커밋될 때 지운다.
     * 오래 남은 행은 정기 점검이 다시 처리한다(campaign-fallback). NULL = 처리할 것 없음.
     */
    fallbackPendingAt: timestamp('fallback_pending_at', { withTimezone: true }),

    status: text('status').$type<MailRecipientStatus>().notNull().default('queued'),
    resendMessageId: text('resend_message_id'),
    errorReason: text('error_reason'),
    sendAttemptedAt: timestamp('send_attempted_at', { withTimezone: true }),
    sendLeaseToken: uuid('send_lease_token'),
    sendLeaseExpiresAt: timestamp('send_lease_expires_at', { withTimezone: true }),
    sendPayloadSnapshot: jsonb('send_payload_snapshot').$type<MailRecipientSendPayloadSnapshot>(),

    sentAt: timestamp('sent_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    bouncedAt: timestamp('bounced_at', { withTimezone: true }),
    complainedAt: timestamp('complained_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    campaignContactUnique: unique('mail_recipients_campaign_contact_unique').on(
      table.campaignId,
      table.contactTargetId,
    ),
    // Resend message id 는 webhook 매칭 키 — 중복 매칭 차단 (0020).
    // 프로덕션에만 있던 것을 2026-08-19 스키마로 승격.
    resendMessageIdUnique: uniqueIndex('mail_recipients_resend_msg_idx')
      .on(table.resendMessageId)
      .where(sql`${table.resendMessageId} IS NOT NULL`),
    fallbackPendingIdx: index('mail_recipients_fallback_pending_idx')
      .on(table.fallbackPendingAt)
      .where(sql`${table.fallbackPendingAt} IS NOT NULL`),
  }),
);

export const mailRecipientsRelations = relations(mailRecipients, ({ one }) => ({
  campaign: one(mailCampaigns, {
    fields: [mailRecipients.campaignId],
    references: [mailCampaigns.id],
  }),
  contactTarget: one(contactTargets, {
    fields: [mailRecipients.contactTargetId],
    references: [contactTargets.id],
  }),
}));

// ─────────────────────────────────────────────────────────────────────────────
// mail_link_clicks — 수신자가 메일 본문의 링크를 누른 기록 (0170, CONTEXT.md 「링크 클릭」, ADR 0042).
// 수신 상태와 별도다 — 한 수신자가 여러 링크를 여러 번 누르고 클릭마다 한 줄이다.
// 회차·조사 대상은 수신자 행을 거쳐 읽는다(사본 열 없음).
// ─────────────────────────────────────────────────────────────────────────────

export const mailLinkClicks = pgTable(
  'mail_link_clicks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    recipientId: uuid('recipient_id')
      .notNull()
      .references(() => mailRecipients.id, { onDelete: 'cascade' }),
    linkKind: text('link_kind').$type<MailLinkKind>().notNull(),
    /** 그 밖의 링크(other)만 담는다 — 설문·수신거부 주소에는 그 사람 전용 토큰이 들어 있다. */
    linkUrl: text('link_url'),
    clickedAt: timestamp('clicked_at', { withTimezone: true }).notNull(),
    /** 응답(survey_responses.ip_hash)과 같은 식의 해시. IP 원문은 저장하지 않는다. */
    ipHash: text('ip_hash'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    kindCheck: check(
      'mail_link_clicks_kind_check',
      sql`${table.linkKind} IN ('survey', 'unsubscribe', 'other')`,
    ),
    urlOnlyOtherCheck: check(
      'mail_link_clicks_url_only_other_check',
      sql`(${table.linkKind} = 'other') = (${table.linkUrl} IS NOT NULL)`,
    ),
    recipientKindIdx: index('mail_link_clicks_recipient_kind_idx').on(
      table.recipientId,
      table.linkKind,
    ),
  }),
);

// ─────────────────────────────────────────────────────────────────────────────
// webhook_events — Resend webhook idempotency dedupe. id = svix-id (header).
// event_type 은 알림 종류 그대로다. 회신 전달(email.received)만 결과를 갈라 적는다 —
// REPLY_FORWARD_EVENT_TYPE (server/mail/domain/reply-forward).
// ─────────────────────────────────────────────────────────────────────────────

export const webhookEvents = pgTable('webhook_events', {
  id: text('id').primaryKey(),
  source: text('source').notNull().default('resend'),
  eventType: text('event_type'),
  receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
});

// 타입 export
export type MailTemplate = typeof mailTemplates.$inferSelect;
export type NewMailTemplate = typeof mailTemplates.$inferInsert;
export type MailCampaign = typeof mailCampaigns.$inferSelect;
export type NewMailCampaign = typeof mailCampaigns.$inferInsert;
export type MailRecipient = typeof mailRecipients.$inferSelect;
export type NewMailRecipient = typeof mailRecipients.$inferInsert;
export type MailLinkClick = typeof mailLinkClicks.$inferSelect;
export type NewMailLinkClick = typeof mailLinkClicks.$inferInsert;
export type WebhookEvent = typeof webhookEvents.$inferSelect;
export type NewWebhookEvent = typeof webhookEvents.$inferInsert;
