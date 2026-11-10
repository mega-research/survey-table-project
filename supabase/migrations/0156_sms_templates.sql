-- 0156: 문자 템플릿 — 설문의 문자(LMS · RCS) 템플릿. (2026-11-10)
--
-- 문자 발송은 메일 표를 같이 쓰지 않고 전용 표를 둔다(ADR-0037). 이 표가 그 첫 조각이다
-- (.scratch/sms-channel/PRD.md 「모델과 스키마」). 글자뿐이다 — 이름 · 제목 · 본문 · 버튼 이름.
-- 개인 링크 줄과 「무료수신거부」 문구는 저장하지 않는다(발송 때 시스템이 붙인다).
-- variables_used 는 제목 · 본문에 쓰인 명단 토큰 키(JSONB 배열), deleted_at 은 소프트 삭제.
-- 제목 40byte · 최종 본문 2,000byte(EUC-KR) 한도와 링크 토큰 금지는 DB 가 아니라 저장 검증
-- (src/lib/sms/template-validation.ts) 한 곳이 막는다 — EUC-KR 바이트는 SQL CHECK 로 셀 수 없다.
--
-- 앱 배포 전에 적용한다 — 새 앱이 읽고 쓴다. 새 표라 구버전 앱에 영향이 없어 단일 단계다.
-- 접근은 서버(service role) 전용 — RLS 활성 + anon/authenticated 권한 회수(0136·0142·0152 관례).

BEGIN;

CREATE TABLE IF NOT EXISTS public.sms_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  survey_id uuid NOT NULL REFERENCES public.surveys(id) ON DELETE CASCADE,
  name text NOT NULL,
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  button_label text NOT NULL DEFAULT '설문하러 가기',
  variables_used jsonb NOT NULL DEFAULT '[]'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sms_templates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sms_templates FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS sms_templates_survey_updated_idx
  ON public.sms_templates (survey_id, updated_at);

COMMIT;
