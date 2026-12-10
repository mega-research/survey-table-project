-- 0185: 나간 문자가 없이 끝난 옛 문자 회차의 실제 비용을 0원으로 확정한다. (2026-12-10)
--
-- 문자 회차의 실제 비용은 발송 묶음의 과금 합으로 확정되는데(server/sms/services/campaign-cost), 전원이
-- 발송 직전에 건너뛰어졌거나 접수 실패로 닫힌 회차는 과금이 없어 확정될 길이 없었다 — 실제로는 0원인데
-- 회차 목록 · 상세에 예상 비용이 「잠정」으로 영영 남았다(.scratch/sms-display-and-billing 결정 Q15).
-- 새 앱은 회차가 끝나는 전이에서 같은 조건으로 0원을 찍는다(server/sms/services/charge-state 의
-- confirmSmsCampaignZeroCostIfUnsent). 이 파일은 그 전에 이미 끝난 회차를 한 번 채운다.
--
-- 조건(앱과 같다): 가짜 회차가 아니고 · 끝났고(완료 · 접수 실패 · 취소) · 아직 확정되지 않았고 ·
-- 그 회차의 수신자 중 실제로 나간 문자(sent_at)가 한 통도 없다. 확정 시각은 회차가 끝난 시각(없으면
-- 마지막으로 바뀐 시각)이다 — 지금 시각을 쓰지 않아 몇 번 돌려도 같은 값이고, 두 번째부터는
-- cost_confirmed_at IS NULL 이 걸러 0행이다. 빈 DB 재생에서도 0행이다.
--
-- 배포: **앱 배포 뒤**에 적용한다 — 옛 앱은 0원을 찍지 않으므로 앞에 적용하면 그사이 끝난 회차가 빠진다.
-- 다시 돌려도 안전하다(조건 UPDATE).
UPDATE sms_campaigns AS c
SET actual_cost = 0,
    cost_confirmed_at = COALESCE(c.completed_at, c.updated_at)
WHERE c.simulated = false
  AND c.status IN ('completed', 'rejected', 'cancelled')
  AND c.cost_confirmed_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM sms_recipients AS r
     WHERE r.campaign_id = c.id
       AND r.sent_at IS NOT NULL
  );
