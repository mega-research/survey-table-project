import { relations } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { surveys } from './surveys';

// ─────────────────────────────────────────────────────────────────────────────
// 문자 발송 — 메일 표를 같이 쓰지 않는 전용 표(ADR-0037). 채널과 무관한 열은 메일 표와 이름 · 뜻이 같다.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * sms_templates — 설문의 문자 템플릿(0156). 글자뿐이다 — 제목 · 본문 · 버튼 이름.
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

export type SmsTemplate = typeof smsTemplates.$inferSelect;
export type NewSmsTemplate = typeof smsTemplates.$inferInsert;
