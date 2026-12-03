-- 0179: 파기 스윕이 기타·상세 기재 사이드카(__optTexts__) 안의 개인정보 칸 암호문도 파기한다. (2026-12-03)
--
-- 보기형 표(radio·checkbox 를 표로 그린 문항)의 입력 칸 값은 문항 답이 아니라 응답 루트의
-- __optTexts__[문항 id][칸 id] 에 실린다. 그 칸에 개인정보 암호화를 켜면 앱이 이제 그 값을 암호문으로
-- 저장한다(같은 날 앱 변경 — 전에는 평문이었다). 이 스윕은 최상위 값과 한 단계(표 칸)까지만 보므로
-- 사이드카 안(두 단계 아래)의 암호문을 남겼다 — 그 깊이 하나를 더한다. 나머지 본문은 0143 그대로.
--
-- 사이드카 안에서는 암호문을 접두사(v1:)가 아니라 전체 모양(키 버전 + base64 40자 이상)으로 가른다 — 기타 기재는 응답자가 적는 글이라
-- 「v2: 기존 포장」 같은 평문이 흔하다(앱의 isServerCiphertext 와 같은 규칙).
--
-- 배포 전후: 무관하다. 함수 교체뿐이고 앱이 이 함수를 부르지 않는다(pg_cron). 2026-12-03 운영 실측으로
-- 그런 칸을 가진 문항은 0건(현재 문항·모든 발행 버전)이라 이미 저장된 평문을 옮길 일도 없다.

BEGIN;

CREATE OR REPLACE FUNCTION sweep_expired_pii() RETURNS void AS $$
  -- 1) 응답 원본: 최상위 string 암호문 + 한 단계 객체(표 답변) 안의 string 암호문을 마커로 치환 (0085) + 기타·상세 기재 사이드카 안의 칸 암호문(0179)
  UPDATE survey_responses sr
  SET question_responses = (
    SELECT COALESCE(
      jsonb_object_agg(
        e.key,
        CASE
          WHEN jsonb_typeof(e.value) = 'string'
           AND (e.value #>> '{}') ~ '^v[0-9]+:'
          THEN to_jsonb('[개인정보 파기됨]'::text)
          WHEN e.key = '__optTexts__' AND jsonb_typeof(e.value) = 'object'
          THEN (
            SELECT COALESCE(
              jsonb_object_agg(
                o.key,
                CASE
                  WHEN jsonb_typeof(o.value) = 'string'
                   AND (o.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
                  THEN to_jsonb('[개인정보 파기됨]'::text)
                  WHEN jsonb_typeof(o.value) = 'object'
                  THEN (
                    SELECT COALESCE(
                      jsonb_object_agg(
                        c.key,
                        CASE
                          WHEN jsonb_typeof(c.value) = 'string'
                           AND (c.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
                          THEN to_jsonb('[개인정보 파기됨]'::text)
                          ELSE c.value
                        END
                      ),
                      '{}'::jsonb
                    )
                    FROM jsonb_each(o.value) AS c(key, value)
                  )
                  ELSE o.value
                END
              ),
              '{}'::jsonb
            )
            FROM jsonb_each(e.value) AS o(key, value)
          )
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
         OR (e2.key <> '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS c2(key, value)
              WHERE jsonb_typeof(c2.value) = 'string'
                AND (c2.value #>> '{}') ~ '^v[0-9]+:'
            ))
         OR (e2.key = '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS o4(key, value)
              WHERE jsonb_typeof(o4.value) = 'string'
                AND (o4.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
            ))
         OR (e2.key = '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS o2(key, value),
                   jsonb_each(CASE WHEN jsonb_typeof(o2.value) = 'object' THEN o2.value ELSE '{}'::jsonb END)
                     AS c3(key, value)
              WHERE jsonb_typeof(c3.value) = 'string'
                AND (c3.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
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
          WHEN e.key = '__optTexts__' AND jsonb_typeof(e.value) = 'object'
          THEN (
            SELECT COALESCE(
              jsonb_object_agg(
                o.key,
                CASE
                  WHEN jsonb_typeof(o.value) = 'string'
                   AND (o.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
                  THEN to_jsonb('[개인정보 파기됨]'::text)
                  WHEN jsonb_typeof(o.value) = 'object'
                  THEN (
                    SELECT COALESCE(
                      jsonb_object_agg(
                        c.key,
                        CASE
                          WHEN jsonb_typeof(c.value) = 'string'
                           AND (c.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
                          THEN to_jsonb('[개인정보 파기됨]'::text)
                          ELSE c.value
                        END
                      ),
                      '{}'::jsonb
                    )
                    FROM jsonb_each(o.value) AS c(key, value)
                  )
                  ELSE o.value
                END
              ),
              '{}'::jsonb
            )
            FROM jsonb_each(e.value) AS o(key, value)
          )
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
         OR (e2.key <> '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS c2(key, value)
              WHERE jsonb_typeof(c2.value) = 'string'
                AND (c2.value #>> '{}') ~ '^v[0-9]+:'
            ))
         OR (e2.key = '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS o4(key, value)
              WHERE jsonb_typeof(o4.value) = 'string'
                AND (o4.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
            ))
         OR (e2.key = '__optTexts__' AND jsonb_typeof(e2.value) = 'object' AND EXISTS (
              SELECT 1
              FROM jsonb_each(e2.value) AS o2(key, value),
                   jsonb_each(CASE WHEN jsonb_typeof(o2.value) = 'object' THEN o2.value ELSE '{}'::jsonb END)
                     AS c3(key, value)
              WHERE jsonb_typeof(c3.value) = 'string'
                AND (c3.value #>> '{}') ~ '^v[0-9]+:[A-Za-z0-9+/]{38,}={0,2}$'
            ))
    );
$$ LANGUAGE sql;

COMMIT;
