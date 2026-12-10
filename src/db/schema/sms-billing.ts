// 표·열 설명과 함정: src/server/sms/AGENTS.md 「최근 문자 상태 · 문자 달 정산」 — 이 파일의 표·열을 더하거나 바꾸기 전에 읽는다.
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { surveys } from './surveys';
import { teams } from './workspace';

// ─────────────────────────────────────────────────────────────────────────────
// 문자 달 정산 확정 (0186 — ADR-0048, CONTEXT.md 「문자 달 정산」).
// 메일 확정 표(mail-billing.ts)는 요금제 · 몫 열이라 같이 쓰지 않는다. 흐름은 메일을 따른다 —
// 살아 있는 확정은 달마다 하나 · 취소는 지우지 않고 cancelled_* 를 채운다 · 가장 최근 확정만 취소.
// ─────────────────────────────────────────────────────────────────────────────

/** 달 하나의 확정 한 줄. monthStart = 한국 시간 그달 1일 0시, monthEnd = 다음 달 1일 0시(들지 않는다). */
export const smsBillingSettlements = pgTable(
  'sms_billing_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    monthStart: timestamp('month_start', { withTimezone: true }).notNull(),
    monthEnd: timestamp('month_end', { withTimezone: true }).notNull(),
    totalSent: integer('total_sent').notNull(),
    totalCostKrw: integer('total_cost_krw').notNull(),
    confirmedBy: uuid('confirmed_by').notNull(),
    confirmedByEmail: text('confirmed_by_email'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).defaultNow().notNull(),
    cancelledBy: uuid('cancelled_by'),
    cancelledByEmail: text('cancelled_by_email'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (table) => ({
    activeMonthIdx: uniqueIndex('sms_billing_settlements_active_month_idx')
      .on(table.monthStart)
      .where(sql`${table.cancelledAt} IS NULL`),
    monthOrder: check('sms_billing_settlements_month_order', sql`${table.monthEnd} > ${table.monthStart}`),
    cancelPair: check(
      'sms_billing_settlements_cancel_pair',
      sql`(${table.cancelledAt} IS NULL) = (${table.cancelledBy} IS NULL) AND (${table.cancelledAt} IS NOT NULL OR ${table.cancelledByEmail} IS NULL)`,
    ),
  }),
);

/** 확정 때의 팀별 숫자. teamId NULL = 미배정 줄. */
export const smsBillingSettlementTeams = pgTable(
  'sms_billing_settlement_teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => smsBillingSettlements.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'restrict' }),
    teamName: text('team_name').notNull(),
    sent: integer('sent').notNull(),
    deliveredRcs: integer('delivered_rcs').notNull(),
    deliveredLms: integer('delivered_lms').notNull(),
    failed: integer('failed').notNull(),
    testSent: integer('test_sent').notNull(),
    costKrw: integer('cost_krw').notNull(),
  },
  (table) => ({
    settlementIdx: index('sms_billing_settlement_teams_settlement_idx').on(table.settlementId),
  }),
);

/** 확정 때의 설문별 숫자. surveyId NULL = 확정 뒤 지운 설문, teamId · teamName NULL = 미배정. */
export const smsBillingSettlementSurveys = pgTable(
  'sms_billing_settlement_surveys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => smsBillingSettlements.id, { onDelete: 'cascade' }),
    surveyId: uuid('survey_id').references(() => surveys.id, { onDelete: 'set null' }),
    surveyTitle: text('survey_title').notNull(),
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'restrict' }),
    teamName: text('team_name'),
    bulkCount: integer('bulk_count').notNull(),
    singleCount: integer('single_count').notNull(),
    fallbackCount: integer('fallback_count').notNull(),
    testCount: integer('test_count').notNull(),
    failedCount: integer('failed_count').notNull(),
    /** 실패 중 환급 없는 것(스팸 3054) — 엑셀 「그중 과금 실패」 */
    chargedFailedCount: integer('charged_failed_count').notNull(),
    costKrw: integer('cost_krw').notNull(),
  },
  (table) => ({
    settlementIdx: index('sms_billing_settlement_surveys_settlement_idx').on(table.settlementId),
  }),
);

export type SmsBillingSettlement = typeof smsBillingSettlements.$inferSelect;
