-- 0182: 문자 회차 · 발송 묶음 · 문자 수신자 — 문자 발송의 뼈대 표 셋. (2026-11-10)
--
-- 문자 발송은 메일 표를 같이 쓰지 않고 전용 표를 둔다(ADR-0037, .scratch/sms-channel/PRD.md
-- 「모델과 스키마」). 채널과 무관한 열(kind · parent_campaign_id · source_recipient_id ·
-- fallback_pending_at · invite_token_snapshot · is_test · run_number …)은 메일 표와 이름 · 뜻이 같다.
--
--   sms_campaigns     문자 회차. 단체(1~) · 단건(1000001~) · 대체(2000001~) — 번호는 문자 안에서 따로 센다.
--   sms_send_batches  발송 묶음 = 솔라피 그룹 하나. 그룹은 발송이 한 번만 허용돼 중복 발송을 막는다.
--   sms_recipients    문자 수신자. 번호는 암호문 · blind index · 가린 표시 · 명단 열 키만(평문 열 없음).
--
-- 뒤 조각이 쓸 열까지 이 파일에서 만든다 — 솔라피 상태코드 원본 · 실패 분류 · 받은 방식(결과) ·
-- fallback_pending_at · fallback_enabled · 대체 회차 부분 유일(다음 순위로 보내기) · 비용 열.
-- 어휘 CHECK 는 사본이 셋이다 — 이 파일 · 스키마 check()(src/db/schema/sms.ts) · 어휘 배열
-- (src/shared/contracts/sms.ts). 값을 늘리면 새 마이그레이션에서 CHECK 를 갈아 끼우고 셋을 함께 고친다.
--
-- client_request_id 는 PRD 의 열 목록에 없던 것이다 — 발송 버튼 연타 · 끊긴 통신 뒤 재시도에
-- 회차가 둘 생기지 않게 DB 가 막는 자리(설문 안 유일).
--
-- 앱 배포 전에 적용한다 — 새 앱이 읽고 쓴다. 새 표 · 새 함수라 구버전 앱에 영향이 없어 단일 단계다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0136·0142·0152·0180 관례).

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1) sms_campaigns
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.sms_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL REFERENCES public.surveys(id) ON DELETE CASCADE,
  sms_template_id uuid REFERENCES public.sms_templates(id) ON DELETE SET NULL,
  run_number integer NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  kind text NOT NULL DEFAULT 'bulk',
  parent_campaign_id uuid REFERENCES public.sms_campaigns(id) ON DELETE SET NULL,
  client_request_id uuid,
  title_snapshot text NOT NULL,
  body_snapshot text NOT NULL,
  button_label_snapshot text NOT NULL,
  sender_number_snapshot text NOT NULL DEFAULT '',
  filter_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  fallback_enabled boolean NOT NULL DEFAULT true,
  simulated boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'queued',
  reject_reason text,
  recipient_count integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  delivered_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  skipped_unsubscribed_count integer NOT NULL DEFAULT 0,
  delivered_rcs_count integer NOT NULL DEFAULT 0,
  delivered_lms_count integer NOT NULL DEFAULT 0,
  estimated_cost integer,
  actual_cost integer,
  cost_confirmed_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_campaigns_survey_scope_run_unique UNIQUE (survey_id, is_test, run_number),
  CONSTRAINT sms_campaigns_kind_check CHECK (kind IN ('bulk', 'single', 'fallback')),
  CONSTRAINT sms_campaigns_status_check
    CHECK (status IN ('queued', 'sending', 'completed', 'rejected', 'cancelled'))
);

ALTER TABLE public.sms_campaigns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_campaigns FROM anon, authenticated;

-- 대체 회차는 부모당 하나
CREATE UNIQUE INDEX IF NOT EXISTS sms_campaigns_fallback_parent_unique
  ON public.sms_campaigns (parent_campaign_id)
  WHERE kind = 'fallback' AND parent_campaign_id IS NOT NULL;

-- 같은 만들기 요청은 회차 하나
CREATE UNIQUE INDEX IF NOT EXISTS sms_campaigns_client_request_unique
  ON public.sms_campaigns (survey_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sms_campaigns_survey_created_idx
  ON public.sms_campaigns (survey_id, is_test, created_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2) sms_send_batches
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.sms_send_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.sms_campaigns(id) ON DELETE CASCADE,
  solapi_group_id text,
  stage text NOT NULL DEFAULT 'created',
  reject_reason text,
  charged_amount integer,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_send_batches_stage_check
    CHECK (stage IN ('created', 'messages_added', 'sent', 'rejected'))
);

ALTER TABLE public.sms_send_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_send_batches FROM anon, authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS sms_send_batches_solapi_group_unique
  ON public.sms_send_batches (solapi_group_id)
  WHERE solapi_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sms_send_batches_campaign_idx
  ON public.sms_send_batches (campaign_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3) sms_recipients
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.sms_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.sms_campaigns(id) ON DELETE CASCADE,
  batch_id uuid REFERENCES public.sms_send_batches(id) ON DELETE SET NULL,
  contact_target_id uuid REFERENCES public.contact_targets(id) ON DELETE SET NULL,
  source_recipient_id uuid REFERENCES public.sms_recipients(id) ON DELETE SET NULL,
  invite_token_snapshot uuid,
  phone_cipher text NOT NULL,
  phone_blind_index text,
  phone_mask text NOT NULL,
  phone_column_key text NOT NULL,
  sent_title text NOT NULL,
  sent_body text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  solapi_message_id text,
  status_code text,
  failure_category text,
  delivery_channel text,
  error_reason text,
  fallback_pending_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_recipients_campaign_contact_unique UNIQUE (campaign_id, contact_target_id),
  CONSTRAINT sms_recipients_status_check
    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped_unsubscribed')),
  CONSTRAINT sms_recipients_failure_category_check
    CHECK (failure_category IS NULL
      OR failure_category IN ('dead_number', 'timeout', 'optout', 'platform', 'unknown')),
  CONSTRAINT sms_recipients_delivery_channel_check
    CHECK (delivery_channel IS NULL OR delivery_channel IN ('rcs', 'lms'))
);

ALTER TABLE public.sms_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_recipients FROM anon, authenticated;

-- 솔라피 메시지 id 는 결과 짝짓기 키 — 중복 매칭 차단
CREATE UNIQUE INDEX IF NOT EXISTS sms_recipients_solapi_msg_idx
  ON public.sms_recipients (solapi_message_id)
  WHERE solapi_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS sms_recipients_campaign_status_idx
  ON public.sms_recipients (campaign_id, status);

CREATE INDEX IF NOT EXISTS sms_recipients_batch_idx
  ON public.sms_recipients (batch_id);

CREATE INDEX IF NOT EXISTS sms_recipients_contact_created_idx
  ON public.sms_recipients (contact_target_id, created_at);

-- 이 설문에서 그 번호로 간 가장 최근 문자(없는 번호 판정)
CREATE INDEX IF NOT EXISTS sms_recipients_phone_blind_created_idx
  ON public.sms_recipients (phone_blind_index, created_at)
  WHERE phone_blind_index IS NOT NULL;

CREATE INDEX IF NOT EXISTS sms_recipients_fallback_pending_idx
  ON public.sms_recipients (fallback_pending_at)
  WHERE fallback_pending_at IS NOT NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4) 문자 회차 발번 — 종류마다 대역을 가른다(단체 1~ · 단건 1000001~ · 대체 2000001~).
--    메일 발번과 같은 모양(설문+파티션 advisory lock)이되 잠금 키에 'sms:' 를 붙여 메일 발번과
--    서로 기다리지 않는다. 종류 셋을 한 함수로 받아 뒤 조각(단건 · 대체)이 함수를 더 만들지 않는다.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.next_sms_campaign_run_number(
  p_survey_id uuid,
  p_is_test boolean DEFAULT false,
  p_kind text DEFAULT 'bulk'
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_floor integer;
  v_next integer;
BEGIN
  v_floor := CASE p_kind
    WHEN 'bulk' THEN 0
    WHEN 'single' THEN 1000000
    WHEN 'fallback' THEN 2000000
    ELSE NULL
  END;
  IF v_floor IS NULL THEN
    RAISE EXCEPTION 'next_sms_campaign_run_number: unknown kind %', p_kind;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('sms:' || p_survey_id::text || ':' || p_is_test::text, 0)
  );
  SELECT GREATEST(COALESCE(MAX(run_number), 0), v_floor) + 1 INTO v_next FROM sms_campaigns
   WHERE survey_id = p_survey_id AND is_test = p_is_test AND kind = p_kind;
  RETURN v_next;
END;
$function$;

-- 0081 과 같은 방침 — 앱은 postgres 롤로만 부른다. PUBLIC 기본 EXECUTE 를 회수한다.
REVOKE EXECUTE ON FUNCTION public.next_sms_campaign_run_number(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated;

COMMIT;
