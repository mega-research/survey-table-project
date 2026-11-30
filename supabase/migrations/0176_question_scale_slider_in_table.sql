-- 표 안 슬라이더 (2026-11-30, PRD .scratch/scale-slider-in-table, CONTEXT.md 「표 안 슬라이더」) — 척도 슬라이더가 켜진
-- 표를 넓은 화면(PC · 패드)에서 행 단위 배치로 바꾸지 않고 원본 표 그대로 그리게 하는 문항 단위 표현 설정.
-- 표 구조·응답값은 바꾸지 않는다.
--   scale_slider_in_table  true = 넓은 화면은 원본 표(격자)이고 슬라이더 행의 척도 칸만 트랙으로, 좁은 화면은
--                                 슬라이더 자리에 척도 막대로 그린다. false = 지금의 행 단위 슬라이더(기존 문항 전부).
-- 슬라이더를 켜는 설정(questions.scale_slider · choice_groups JSONB 의 scaleSlider)은 그대로다 — 이 컬럼은
-- 「켜진 슬라이더를 표 안에 그릴지」만 정하고, 슬라이더로 그려지는 행이 없는 표에서는 읽히지 않는다.
--
-- 어휘가 없는 불리언이라 CHECK 는 없다. 스키마(src/db/schema/surveys.ts)와의 대조는
-- tests/repo/scale-slider-in-table-column.test.ts 가 한다.
--
-- DB 기본값(false)이 있어 구버전 앱 INSERT 가 깨지지 않는다 — 단일 단계 배포.
-- 앱 배포 전에 적용한다 — 새 앱이 이 컬럼을 읽고 쓴다.
SET LOCAL lock_timeout = '3s';

ALTER TABLE questions
  ADD COLUMN IF NOT EXISTS scale_slider_in_table boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN questions.scale_slider_in_table IS
  '표 안 슬라이더. true = 척도 슬라이더가 켜진 표를 넓은 화면에서 원본 표로 두고 척도 칸만 트랙으로, 좁은 화면은 척도 막대로 그린다.';
