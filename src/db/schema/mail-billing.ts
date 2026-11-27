import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { surveys } from './surveys';

/**
 * Resend 메일 발송 비용 정산 — 요금제+결제일 시계열.
 *
 * 각 행은 "start_date(포함) 이후 시작하는 사이클에 이 요금제가 적용" 을 의미한다.
 * 결제일·월정액·초과단가·포함량까지 시계열로 보존해 과거 사이클 정합성을 유지.
 *
 * 청구 카운트는 webhook 으로 적재된 mail_recipients.status (sent 이상)에서 산정한다.
 * Resend API 폴링은 사용하지 않는다 (webhook 이 단일 진실원).
 *
 * 정책:
 *  - start_date.day === billing_day_of_month 가 일관되도록 폼 단에서 강제.
 *  - 가장 최근 행만 삭제 허용 (과거 사이클 정합성 보호).
 *  - 행 UPDATE 는 note 만 허용 (다른 필드 수정은 새 행 등록).
 */
export const mailBillingPeriods = pgTable('mail_billing_periods', {
  id: uuid('id').primaryKey().defaultRandom(),
  startDate: date('start_date', { mode: 'string' }).notNull().unique(),
  billingDayOfMonth: integer('billing_day_of_month').notNull(),
  planLabel: text('plan_label').notNull(),
  monthlyFeeKrw: integer('monthly_fee_krw').notNull(),
  includedEmails: integer('included_emails').notNull(),
  overagePer1kKrw: integer('overage_per_1k_krw').notNull(),
  note: text('note'),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type MailBillingPeriod = typeof mailBillingPeriods.$inferSelect;
export type NewMailBillingPeriod = typeof mailBillingPeriods.$inferInsert;

// ─────────────────────────────────────────────────────────────────────────────
// 팀별 정산 (0175 — ADR 0045, CONTEXT.md 「팀 몫」·「팀별 정산」).
// 운영(main)에 팀 개념이 없어 정산 전용 팀·연결표를 둔다. staging 승격 때 surveys.team_id 로 갈아탄다.
// ─────────────────────────────────────────────────────────────────────────────

/** 정산 전용 팀 — 지우지 않고 보관한다. 이름은 보관된 팀과도 겹치지 않는다. */
export const billingTeams = pgTable(
  'billing_teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    nameUnique: unique('billing_teams_name_unique').on(table.name),
    nameNotBlank: check('billing_teams_name_not_blank', sql`length(btrim(${table.name})) > 0`),
  }),
);

/** 설문 → 팀. 줄이 없는 설문은 미배정이다. */
export const billingTeamSurveys = pgTable(
  'billing_team_surveys',
  {
    surveyId: uuid('survey_id')
      .primaryKey()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => billingTeams.id, { onDelete: 'restrict' }),
    assignedBy: uuid('assigned_by'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    teamIdx: index('billing_team_surveys_team_idx').on(table.teamId),
  }),
);

/**
 * 요금제 기간마다 팀 몫. 합 = 그 기간의 includedEmails 는 DB 가 막지 않는다 —
 * 쓰기 경로(몫 저장)가 기간 행을 잠그고 검사한다.
 */
export const billingTeamShares = pgTable(
  'billing_team_shares',
  {
    periodId: uuid('period_id')
      .notNull()
      .references(() => mailBillingPeriods.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => billingTeams.id, { onDelete: 'restrict' }),
    shareEmails: integer('share_emails').notNull(),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.periodId, table.teamId] }),
    nonNegative: check('billing_team_shares_non_negative', sql`${table.shareEmails} >= 0`),
  }),
);

/** 정산 확정 한 번 = 한 줄. 취소는 지우지 않고 cancelled_* 를 채운다. 살아 있는 확정은 주기당 하나. */
export const mailBillingSettlements = pgTable(
  'mail_billing_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    cycleStart: timestamp('cycle_start', { withTimezone: true }).notNull(),
    cycleEnd: timestamp('cycle_end', { withTimezone: true }).notNull(),
    planLabel: text('plan_label').notNull(),
    monthlyFeeKrw: integer('monthly_fee_krw').notNull(),
    includedEmails: integer('included_emails').notNull(),
    overagePer1kKrw: integer('overage_per_1k_krw').notNull(),
    totalBillable: integer('total_billable').notNull(),
    overageCount: integer('overage_count').notNull(),
    overageBundles: integer('overage_bundles').notNull(),
    overageCostKrw: integer('overage_cost_krw').notNull(),
    commonOverageCostKrw: integer('common_overage_cost_krw').notNull(),
    confirmedBy: uuid('confirmed_by').notNull(),
    confirmedByEmail: text('confirmed_by_email'),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }).defaultNow().notNull(),
    cancelledBy: uuid('cancelled_by'),
    cancelledByEmail: text('cancelled_by_email'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (table) => ({
    activeCycleIdx: uniqueIndex('mail_billing_settlements_active_cycle_idx')
      .on(table.cycleStart)
      .where(sql`${table.cancelledAt} IS NULL`),
    cycleOrder: check('mail_billing_settlements_cycle_order', sql`${table.cycleEnd} > ${table.cycleStart}`),
    cancelPair: check(
      'mail_billing_settlements_cancel_pair',
      sql`(${table.cancelledAt} IS NULL) = (${table.cancelledBy} IS NULL)`,
    ),
  }),
);

/** 확정 때의 팀별 숫자. teamId NULL = 미배정 줄. */
export const mailBillingSettlementTeams = pgTable(
  'mail_billing_settlement_teams',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => mailBillingSettlements.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => billingTeams.id, { onDelete: 'restrict' }),
    teamName: text('team_name').notNull(),
    shareEmails: integer('share_emails').notNull(),
    sentCount: integer('sent_count').notNull(),
    overShareCount: integer('over_share_count').notNull(),
    costKrw: integer('cost_krw').notNull(),
  },
  (table) => ({
    settlementIdx: index('mail_billing_settlement_teams_settlement_idx').on(table.settlementId),
  }),
);

/** 확정 때의 설문별 통수. surveyId NULL = 받은 메일·회신 전달 줄, 또는 확정 뒤 지운 설문. */
export const mailBillingSettlementSurveys = pgTable(
  'mail_billing_settlement_surveys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    settlementId: uuid('settlement_id')
      .notNull()
      .references(() => mailBillingSettlements.id, { onDelete: 'cascade' }),
    surveyId: uuid('survey_id').references(() => surveys.id, { onDelete: 'set null' }),
    surveyTitle: text('survey_title').notNull(),
    teamId: uuid('team_id').references(() => billingTeams.id, { onDelete: 'restrict' }),
    teamName: text('team_name'),
    bulkCount: integer('bulk_count').notNull(),
    singleCount: integer('single_count').notNull(),
    fallbackCount: integer('fallback_count').notNull(),
  },
  (table) => ({
    settlementIdx: index('mail_billing_settlement_surveys_settlement_idx').on(table.settlementId),
  }),
);

export type BillingTeam = typeof billingTeams.$inferSelect;
export type MailBillingSettlement = typeof mailBillingSettlements.$inferSelect;
