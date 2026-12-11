-- 0187: 문자 발신번호 — 대표 발신번호 · 팀 발신번호. (2026-12-11)
--
-- 문자 회차의 발신번호를 env(SOLAPI_SENDER_NUMBER) 하나가 아니라 DB 로 정한다
-- (.scratch/sms-team-sender/PRD.md, CONTEXT.md 「문자 발신번호」). 회차를 만들 때 설문의 지금 팀의
-- 번호 → 대표 발신번호 순으로 골라 sms_campaigns.sender_number_snapshot 에 적는다(그 열은 그대로).
--
--   sms_settings              문자 설정 한 줄 — id 는 늘 true(CHECK)라 행이 둘이 될 수 없다.
--     default_sender_number   대표 발신번호. 행이 없으면 대표 발신번호가 없는 것이다.
--   sms_team_sender_numbers   팀마다 하나 — team_id 가 기본 키. 번호를 지우면 행을 지운다(대표로).
--                             팀끼리 같은 번호를 써도 된다(유일 제약 없음). 팀 표(teams)에 두지 않는 까닭은
--                             번호 저장이 솔라피 확인(문자 도메인)과 한 자리에 있어야 해서다(ADR-0037 의 결).
--   *_sender_number           숫자만(하이픈 없이) 8~12자리 — 화면은 서식을 입혀 그린다.
--   updated_by                마지막으로 바꾼 슈퍼어드민(앱 users.id) — 기록용, FK 없음(sms_optout_numbers.registered_by 관례).
--
-- 번호가 솔라피에 등록된 번호인가는 DB 가 막지 못한다 — 쓰는 길은 sms.senders.setDefault · setTeam 둘뿐이고
-- 둘 다 저장 전에 솔라피 목록과 대조한다. 변경 이력은 남기지 않는다(실제로 나간 번호는 회차마다 적혀 있다).
--
-- 데이터를 넣지 않는다 — 대표 발신번호는 환경마다 손으로 한 줄 넣는다(.scratch/sms-team-sender/DEPLOY.md).
-- 앱 배포 전에 적용한다 — 새 앱이 회차를 만들 때 읽는다. 새 표라 구버전 앱에 영향이 없어 단일 단계다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0180 · 0182 · 0183 관례).

BEGIN;

CREATE TABLE IF NOT EXISTS public.sms_settings (
  id boolean PRIMARY KEY DEFAULT true,
  default_sender_number text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_settings_single_row CHECK (id),
  CONSTRAINT sms_settings_default_sender_number_check
    CHECK (default_sender_number ~ '^[0-9]{8,12}$')
);

ALTER TABLE public.sms_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_settings FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.sms_team_sender_numbers (
  team_id uuid PRIMARY KEY REFERENCES public.teams(id) ON DELETE CASCADE,
  sender_number text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_team_sender_numbers_sender_number_check
    CHECK (sender_number ~ '^[0-9]{8,12}$')
);

ALTER TABLE public.sms_team_sender_numbers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_team_sender_numbers FROM anon, authenticated;

COMMIT;
