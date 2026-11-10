-- 0159: 문자 수신거부 번호 — 전사 공통 목록. (2026-11-10)
--
-- 문자를 받지 않겠다고 한 휴대폰 번호를 모아 모든 설문의 문자 발송에서 뺀다
-- (.scratch/sms-channel/PRD.md 「문자 수신거부 번호」, CONTEXT.md 「문자 수신거부 번호」).
-- 번호 단위 · 전사 공통이라 설문 FK 가 없다. 메일 수신거부(contact_targets.unsubscribed_at)와 섞지 않는다.
--
--   phone_blind_index  숫자만 남긴 휴대폰 번호의 blind index — contact_pii · sms_recipients 와 같은 해시라
--                      평문 없이 대조한다. 유일 제약이 「같은 번호는 한 행」을 막는 자리다
--                      (엑셀 다시 올리기 · 080 목록 다시 가져오기 · 발송 결과가 동시에 넣어도 한 행).
--   phone_cipher       번호의 암호문. 평문 열은 없다.
--   phone_mask         화면에 보이는 가린 표시(010-****-5678).
--   source             들어온 길 — import(엑셀 들여오기) · solapi_080(솔라피 080 목록) · send_result(발송 결과).
--   registered_at      등록일. 솔라피 080 은 그쪽의 등록 시각.
--   registered_by      엑셀 들여오기를 한 사람. 잡 · 발송 결과가 넣은 행은 NULL.
--
-- 설문의 개인정보 보관기한(pii_retention_until)과 무관하게 기한 없이 둔다 — 거부 의사는 설문이
-- 끝나도 지켜야 한다. 파기 스윕은 이 표를 돌지 않는다. 해제는 관리자가 목록에서 지울 때만.
--
-- source CHECK 는 사본이 셋이다 — 이 파일 · 스키마 check()(src/db/schema/sms.ts) · 어휘 배열
-- (src/shared/contracts/sms.ts smsOptoutSourceValues).
--
-- 앱 배포 전에 적용한다 — 새 앱의 번호 판정 · 발송 직전 재확인이 이 표를 읽는다. 새 표라 구버전
-- 앱에 영향이 없어 단일 단계다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0156 · 0158 관례).

BEGIN;

CREATE TABLE IF NOT EXISTS public.sms_optout_numbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_blind_index text NOT NULL,
  phone_cipher text NOT NULL,
  phone_mask text NOT NULL,
  source text NOT NULL,
  registered_at timestamptz NOT NULL DEFAULT now(),
  registered_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sms_optout_numbers_phone_blind_unique UNIQUE (phone_blind_index),
  CONSTRAINT sms_optout_numbers_source_check
    CHECK (source IN ('import', 'solapi_080', 'send_result'))
);

ALTER TABLE public.sms_optout_numbers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_optout_numbers FROM anon, authenticated;

-- 목록은 등록일 최신순으로 쪽을 나눠 읽는다
CREATE INDEX IF NOT EXISTS sms_optout_numbers_registered_idx
  ON public.sms_optout_numbers (registered_at, id);

COMMIT;
