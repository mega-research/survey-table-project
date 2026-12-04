-- 큰 회차끼리 발송 속도 나눠 쓰기 (2026-12-02, PRD .scratch/mail-dispatch-fair-share)
--   dispatch_heartbeat_at  큰 회차 발송 작업이 묶음을 보내는 동안 2초마다 now() 로 찍는 표시.
--                          최근 60초 안에 찍힌 회차 수로 Resend 예산(초당 8건)을 나눈다. 회차가 끝나면 NULL 로 지운다.
-- 힌트일 뿐이다 — 틀려도 발송 속도만 잠깐 어긋나고, 중복 발송은 수신자 lease·멱등 키가 막는다.
--
-- nullable · 기본값 없음 — 옛 앱 INSERT 가 깨지지 않는다. 단일 단계 배포.
-- 앱 배포 전에 적용한다 — 새 앱이 이 컬럼을 읽고 쓴다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE mail_campaigns
  ADD COLUMN IF NOT EXISTS dispatch_heartbeat_at timestamptz;

COMMENT ON COLUMN mail_campaigns.dispatch_heartbeat_at IS
  '큰 회차 발송 중 표시(2초마다 갱신, 끝나면 NULL). 최근 60초 안인 회차 수로 발송 속도를 나눈다.';
