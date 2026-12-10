-- 0186: 문자 달 정산 확정 — 확정 · 팀별 · 설문별 표. (2026-12-10)
--
-- 슈퍼어드민이 끝난 달(한국 시간 달력 월)을 확정하면 그 달의 팀별 · 설문별 숫자를 여기에 굳힌다
-- (ADR-0048, CONTEXT.md 「문자 달 정산」, .scratch/sms-display-and-billing/PRD.md §3 · §5). 메일 확정 표(0175)는
-- 요금제 · 몫 열이라 같이 쓰지 않는다 — 흐름(부분 유일 · 취소는 지우지 않음 · 가장 최근만 취소)은 메일을 따른다.
--
-- sms_billing_settlements          달 하나의 확정 한 줄. 취소는 지우지 않고 cancelled_* 를 채운다.
--                                  살아 있는 확정은 달마다 하나(부분 유일 인덱스 — 동시 확정을 DB 가 막는다).
--   _teams                         확정 때의 팀별 숫자. team_id NULL = 미배정 줄(팀 없는 설문).
--   _surveys                       확정 때의 설문별 숫자. 제목 · 팀 이름은 사본이라 설문을 지우거나 팀을 바꿔도 남는다.
--
-- 앱 배포 전에 적용한다 — 새 앱이 읽는다. 새 표뿐이라 구버전 앱에 영향이 없어 단일 단계다. 빈 DB 에서도 재생된다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0175 와 같다).

BEGIN;

CREATE TABLE IF NOT EXISTS public.sms_billing_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 한국 시간 그달 1일 0시 · 다음 달 1일 0시(이 시각은 들지 않는다)
  month_start timestamptz NOT NULL,
  month_end timestamptz NOT NULL,
  total_sent integer NOT NULL,
  total_cost_krw integer NOT NULL,
  confirmed_by uuid NOT NULL,
  confirmed_by_email text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by uuid,
  cancelled_by_email text,
  cancelled_at timestamptz,
  CONSTRAINT sms_billing_settlements_month_order CHECK (month_end > month_start),
  -- 취소 세 열은 함께 비거나 함께 찬다 — 취소한 사람의 이메일은 계정에 없을 수 있어 「취소 안 됨이면 비어 있다」만 건다.
  CONSTRAINT sms_billing_settlements_cancel_pair CHECK (
    (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NOT NULL OR cancelled_by_email IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS sms_billing_settlements_active_month_idx
  ON public.sms_billing_settlements (month_start)
  WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.sms_billing_settlement_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES public.sms_billing_settlements(id) ON DELETE CASCADE,
  -- NULL = 미배정 줄. 팀은 지워지지 않으므로 RESTRICT(메일과 같다).
  team_id uuid REFERENCES public.teams(id) ON DELETE RESTRICT,
  team_name text NOT NULL,
  sent integer NOT NULL,
  delivered_rcs integer NOT NULL,
  delivered_lms integer NOT NULL,
  failed integer NOT NULL,
  test_sent integer NOT NULL,
  cost_krw integer NOT NULL
);

CREATE INDEX IF NOT EXISTS sms_billing_settlement_teams_settlement_idx
  ON public.sms_billing_settlement_teams (settlement_id);

CREATE TABLE IF NOT EXISTS public.sms_billing_settlement_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES public.sms_billing_settlements(id) ON DELETE CASCADE,
  -- NULL = 확정 뒤 지운 설문(제목은 survey_title 사본으로 남는다).
  survey_id uuid REFERENCES public.surveys(id) ON DELETE SET NULL,
  survey_title text NOT NULL,
  -- NULL = 미배정(확정 때 팀 없는 설문).
  team_id uuid REFERENCES public.teams(id) ON DELETE RESTRICT,
  team_name text,
  bulk_count integer NOT NULL,
  single_count integer NOT NULL,
  fallback_count integer NOT NULL,
  test_count integer NOT NULL,
  failed_count integer NOT NULL,
  -- 실패 중 솔라피가 환급하지 않는 것(스팸 3054) — 엑셀 설문별 시트의 「그중 과금 실패」
  charged_failed_count integer NOT NULL,
  cost_krw integer NOT NULL
);

CREATE INDEX IF NOT EXISTS sms_billing_settlement_surveys_settlement_idx
  ON public.sms_billing_settlement_surveys (settlement_id);

ALTER TABLE public.sms_billing_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_billing_settlement_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_billing_settlement_surveys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.sms_billing_settlements FROM anon, authenticated;
REVOKE ALL ON TABLE public.sms_billing_settlement_teams FROM anon, authenticated;
REVOKE ALL ON TABLE public.sms_billing_settlement_surveys FROM anon, authenticated;

COMMIT;
