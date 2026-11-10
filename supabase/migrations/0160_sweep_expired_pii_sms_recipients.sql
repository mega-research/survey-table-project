-- 0160: 파기 스윕이 문자 수신자의 번호까지 돈다. (2026-11-10)
--
-- 설문의 개인정보 보관기한(pii_retention_until)이 지나면 그 설문 문자 수신자 기록(sms_recipients, 0158)의
-- 번호 세 열을 파기한다 — phone_cipher · phone_mask 는 응답 파기와 같은 표식 '[개인정보 파기됨]' 으로,
-- phone_blind_index 는 NULL 로(대조용 해시도 번호에서 나온 값이라 남기지 않는다). 보낸 본문 · 상태 ·
-- 결과 · 번호를 꺼낸 열 이름 · 시각은 남는다. 앱은 표식을 「파기됨」으로 보인다(lib/sms/phone-redaction).
--
-- 범위:
--   - 설문은 회차(sms_campaigns.survey_id)로 찾는다 — 조사 대상이 지워진 수신자(contact_target_id NULL)도 탄다.
--   - 테스트 파티션의 회차 · 가짜 발송 회차 · 휴지통에 든 설문(deleted_at)도 탄다(0050 과 같은 범위).
--   - 수신자의 상태를 가리지 않는다. 아직 나가지 않은 수신자가 파기되면 발송 단계가 암호문을 풀지 못해
--     「번호를 읽지 못함」 실패로 닫는다 — 표식이 번호 자리로 발송 서비스에 넘어가지 않는다.
--   - 문자 수신거부 번호 목록(sms_optout_numbers)은 대상이 아니다. 거부 의사는 설문이 끝나도 지켜야 해서
--     일부러 기한 없이 둔다 — 이 함수에 그 표를 더하지 말 것.
--
-- 멱등: 세 열이 이미 파기 상태인 줄은 WHERE 가 걸러 다시 쓰지 않는다.
--
-- 배포 순서: **앱 배포 전**에 적용한다(0158 뒤). 함수에 단계가 하나 늘 뿐이라 옛 앱에 영향이 없고,
-- 새 앱은 표식을 읽을 줄 안다. pg_cron 잡(sweep-expired-pii)은 함수명을 호출하므로 재스케줄 불필요.
--
-- 1) · 2) 는 0143 의 본문 그대로다. SQL 함수는 만들 때 본문을 검사하므로 sms_recipients · sms_campaigns 가
-- 먼저 있어야 한다 — manual-migrations.json 에서 0158 뒤에 둔다.

BEGIN;

CREATE OR REPLACE FUNCTION sweep_expired_pii() RETURNS void AS $$
  -- 1) 응답 원본: 최상위 string 암호문 + 한 단계 객체(표 답변) 안의 string 암호문을 마커로 치환 (0085)
  UPDATE survey_responses sr
  SET question_responses = (
    SELECT COALESCE(
      jsonb_object_agg(
        e.key,
        CASE
          WHEN jsonb_typeof(e.value) = 'string'
           AND (e.value #>> '{}') ~ '^v[0-9]+:'
          THEN to_jsonb('[개인정보 파기됨]'::text)
          WHEN jsonb_typeof(e.value) = 'object'
          THEN (
            SELECT COALESCE(
              jsonb_object_agg(
                c.key,
                CASE
                  WHEN jsonb_typeof(c.value) = 'string'
                   AND (c.value #>> '{}') ~ '^v[0-9]+:'
                  THEN to_jsonb('[개인정보 파기됨]'::text)
                  ELSE c.value
                END
              ),
              '{}'::jsonb
            )
            FROM jsonb_each(e.value) AS c(key, value)
          )
          ELSE e.value
        END
      ),
      '{}'::jsonb
    )
    FROM jsonb_each(sr.question_responses) AS e(key, value)
  )
  FROM surveys s
  WHERE sr.survey_id = s.id
    AND s.pii_retention_until IS NOT NULL
    AND s.pii_retention_until < now()
    AND sr.question_responses IS NOT NULL
    AND jsonb_typeof(sr.question_responses) = 'object'
    AND EXISTS (
      SELECT 1
      FROM jsonb_each(sr.question_responses) AS e2(key, value)
      WHERE (jsonb_typeof(e2.value) = 'string' AND (e2.value #>> '{}') ~ '^v[0-9]+:')
         OR (jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS c2(key, value)
              WHERE jsonb_typeof(c2.value) = 'string'
                AND (c2.value #>> '{}') ~ '^v[0-9]+:'
            ))
    );

  -- 2) 이월 응답(추적조사): 1) 과 같은 규칙을 contact_prior_answers.answers 에 적용 (0095).
  --    보관기한은 조사 대상이 속한 설문의 것을 따른다.
  UPDATE contact_prior_answers cpa
  SET answers = (
    SELECT COALESCE(
      jsonb_object_agg(
        e.key,
        CASE
          WHEN jsonb_typeof(e.value) = 'string'
           AND (e.value #>> '{}') ~ '^v[0-9]+:'
          THEN to_jsonb('[개인정보 파기됨]'::text)
          WHEN jsonb_typeof(e.value) = 'object'
          THEN (
            SELECT COALESCE(
              jsonb_object_agg(
                c.key,
                CASE
                  WHEN jsonb_typeof(c.value) = 'string'
                   AND (c.value #>> '{}') ~ '^v[0-9]+:'
                  THEN to_jsonb('[개인정보 파기됨]'::text)
                  ELSE c.value
                END
              ),
              '{}'::jsonb
            )
            FROM jsonb_each(e.value) AS c(key, value)
          )
          ELSE e.value
        END
      ),
      '{}'::jsonb
    )
    FROM jsonb_each(cpa.answers) AS e(key, value)
  ),
  updated_at = now()
  FROM contact_targets ct
  JOIN surveys s ON s.id = ct.survey_id
  WHERE cpa.contact_target_id = ct.id
    AND s.pii_retention_until IS NOT NULL
    AND s.pii_retention_until < now()
    AND cpa.answers IS NOT NULL
    AND jsonb_typeof(cpa.answers) = 'object'
    AND EXISTS (
      SELECT 1
      FROM jsonb_each(cpa.answers) AS e2(key, value)
      WHERE (jsonb_typeof(e2.value) = 'string' AND (e2.value #>> '{}') ~ '^v[0-9]+:')
         OR (jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS c2(key, value)
              WHERE jsonb_typeof(c2.value) = 'string'
                AND (c2.value #>> '{}') ~ '^v[0-9]+:'
            ))
    );

  -- 3) 문자 수신자(0160): 번호 암호문 · 가린 표시는 마커로, blind index 는 NULL 로.
  --    보관기한은 수신자가 속한 문자 회차의 설문 것을 따른다. 보낸 본문 · 상태 · 결과는 건드리지 않는다.
  UPDATE sms_recipients r
  SET phone_cipher = '[개인정보 파기됨]',
      phone_blind_index = NULL,
      phone_mask = '[개인정보 파기됨]'
  FROM sms_campaigns c
  JOIN surveys s ON s.id = c.survey_id
  WHERE r.campaign_id = c.id
    AND s.pii_retention_until IS NOT NULL
    AND s.pii_retention_until < now()
    AND (
      r.phone_cipher <> '[개인정보 파기됨]'
      OR r.phone_mask <> '[개인정보 파기됨]'
      OR r.phone_blind_index IS NOT NULL
    );
$$ LANGUAGE sql;

COMMIT;
