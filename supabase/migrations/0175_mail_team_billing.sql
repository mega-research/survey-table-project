-- 0175: 메일 비용 팀별 정산 — 팀 · 설문→팀 연결 · 팀 몫 · 정산 확정. (2026-11-27)
--
-- 결제 주기의 초과 비용을 몫을 넘긴 팀끼리 넘긴 양의 비율로 나눈다(ADR 0045,
-- .scratch/mail-team-billing/PRD.md, CONTEXT.md 「팀 몫」·「팀별 정산」).
--
-- billing_teams            정산 전용 팀. 지우지 않고 보관한다(archived_at). 이름은 보관된 팀과도 겹치지 않는다.
-- billing_team_surveys     설문 → 팀. 줄이 없으면 미배정. staging 승격 때 surveys.team_id 로 갈아탄다.
-- billing_team_shares      요금제 기간마다 팀 몫. 합 = 그 기간의 included_emails 는 앱(몫 저장 한 경로)이
--                          기간 행을 잠그고 검사한다 — 여러 행의 합이라 CHECK 로 못 건다.
-- mail_billing_settlements 정산 확정 한 번 = 한 줄. 취소는 지우지 않고 cancelled_* 를 채운다.
--                          살아 있는 확정은 주기당 하나(부분 유일 인덱스 — 동시 확정을 DB 가 막는다).
--   _teams / _surveys      확정 때의 팀별·설문별 숫자. 이름은 사본이라 팀·설문이 바뀌어도 숫자가 남는다.
--
-- 마이그레이션은 팀을 만들지 않는다 — 담당자가 화면에서 만들고 설문을 붙인다.
-- 앱 배포 전에 적용한다 — 새 앱이 읽는다. 새 표뿐이라 구버전 앱에 영향이 없어 단일 단계다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0136·0142·0152·0170 관례).

BEGIN;

CREATE TABLE IF NOT EXISTS public.billing_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_teams_name_unique UNIQUE (name),
  CONSTRAINT billing_teams_name_not_blank CHECK (length(btrim(name)) > 0)
);

CREATE TABLE IF NOT EXISTS public.billing_team_surveys (
  survey_id uuid PRIMARY KEY REFERENCES public.surveys(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.billing_teams(id) ON DELETE RESTRICT,
  assigned_by uuid,
  assigned_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS billing_team_surveys_team_idx
  ON public.billing_team_surveys (team_id);

CREATE TABLE IF NOT EXISTS public.billing_team_shares (
  period_id uuid NOT NULL REFERENCES public.mail_billing_periods(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.billing_teams(id) ON DELETE RESTRICT,
  share_emails integer NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (period_id, team_id),
  CONSTRAINT billing_team_shares_non_negative CHECK (share_emails >= 0)
);

CREATE TABLE IF NOT EXISTS public.mail_billing_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_start timestamptz NOT NULL,
  cycle_end timestamptz NOT NULL,
  plan_label text NOT NULL,
  monthly_fee_krw integer NOT NULL,
  included_emails integer NOT NULL,
  overage_per_1k_krw integer NOT NULL,
  total_billable integer NOT NULL,
  overage_count integer NOT NULL,
  overage_bundles integer NOT NULL,
  overage_cost_krw integer NOT NULL,
  common_overage_cost_krw integer NOT NULL,
  confirmed_by uuid NOT NULL,
  confirmed_by_email text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by uuid,
  cancelled_by_email text,
  cancelled_at timestamptz,
  CONSTRAINT mail_billing_settlements_cycle_order CHECK (cycle_end > cycle_start),
  CONSTRAINT mail_billing_settlements_cancel_pair
    CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS mail_billing_settlements_active_cycle_idx
  ON public.mail_billing_settlements (cycle_start)
  WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS public.mail_billing_settlement_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES public.mail_billing_settlements(id) ON DELETE CASCADE,
  -- NULL = 미배정 줄. 팀은 지워지지 않으므로 RESTRICT.
  team_id uuid REFERENCES public.billing_teams(id) ON DELETE RESTRICT,
  team_name text NOT NULL,
  share_emails integer NOT NULL,
  sent_count integer NOT NULL,
  over_share_count integer NOT NULL,
  cost_krw integer NOT NULL
);

CREATE INDEX IF NOT EXISTS mail_billing_settlement_teams_settlement_idx
  ON public.mail_billing_settlement_teams (settlement_id);

CREATE TABLE IF NOT EXISTS public.mail_billing_settlement_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id uuid NOT NULL REFERENCES public.mail_billing_settlements(id) ON DELETE CASCADE,
  -- NULL = 받은 메일·회신 전달 줄, 또는 확정 뒤 지운 설문.
  survey_id uuid REFERENCES public.surveys(id) ON DELETE SET NULL,
  survey_title text NOT NULL,
  team_id uuid REFERENCES public.billing_teams(id) ON DELETE RESTRICT,
  team_name text,
  bulk_count integer NOT NULL,
  single_count integer NOT NULL,
  fallback_count integer NOT NULL
);

CREATE INDEX IF NOT EXISTS mail_billing_settlement_surveys_settlement_idx
  ON public.mail_billing_settlement_surveys (settlement_id);

ALTER TABLE public.billing_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_team_surveys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_team_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_billing_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_billing_settlement_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_billing_settlement_surveys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.billing_teams FROM anon, authenticated;
REVOKE ALL ON TABLE public.billing_team_surveys FROM anon, authenticated;
REVOKE ALL ON TABLE public.billing_team_shares FROM anon, authenticated;
REVOKE ALL ON TABLE public.mail_billing_settlements FROM anon, authenticated;
REVOKE ALL ON TABLE public.mail_billing_settlement_teams FROM anon, authenticated;
REVOKE ALL ON TABLE public.mail_billing_settlement_surveys FROM anon, authenticated;

COMMIT;
