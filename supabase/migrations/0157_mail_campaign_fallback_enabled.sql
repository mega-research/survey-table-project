-- 메일 회차의 「다음 순위로 보내기」 스위치 (2026-11-10, ADR-0037).
--
-- 회차마다 「1순위 실패 시 다음 순위로 보내기」를 켜고 끈다. 끈 회차는 수신자가 반송·거부돼도
-- 처리 대기 표식(mail_recipients.fallback_pending_at, 0137)을 남기지 않아 대체 발송(0135)이 나가지 않는다.
-- 반송·거부 결과는 며칠 뒤에 오므로 발송 요청의 옵션이 아니라 회차의 열로 둔다. 대체 회차는 부모 값을 물려받는다.
--
-- 앱 배포 전에 적용한다 — 새 앱이 이 열을 읽고 쓴다. NOT NULL 이지만 DEFAULT true 가 있어 옛 앱의
-- INSERT 가 깨지지 않고(단일 단계 배포), 기존 행도 전부 켜짐으로 채워져 지금 동작 그대로다.
-- RLS·정책·권한은 건드리지 않는다(기존 표에 열만 더한다).

ALTER TABLE public.mail_campaigns
  ADD COLUMN IF NOT EXISTS fallback_enabled boolean NOT NULL DEFAULT true;
