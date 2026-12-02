-- 0178: 외주 실사 링크가 추가한 조사 대상 귀속 — 이 대상·이 업로드를 어느 링크가 넣었는가. (2026-12-02)
--
-- 외주 링크에 「한 명 추가」와 「추가 업로드」가 열렸다(contacts.append, ADR-0027 덧붙임). 일괄 쓰기는
-- 「대상 정보 수정 현황」에 남지 않으므로, 외주가 넣은 대상을 나중에 골라 볼 수 있게 **옆 칸**을 둔다
-- (0127 과 같은 방식 — 외주에게는 계정이 없다).
--   contact_targets.added_by_link_id   한 명 추가·추가 업로드로 이 대상을 만든 링크
--   contact_uploads.fieldwork_link_id  이 업로드를 올린 링크
--
-- NULL 이 「링크가 아닌 경로」(연구원 업로드·추가, 이월 임포트)다. 링크는 하드 삭제되지 않고 종료(closed_at)로
-- 닫히므로 기록이 남은 링크를 지우는 것은 막는다 — 다만 0127 의 RESTRICT 가 아니라 기본값(NO ACTION)이다.
-- 설문을 지우면 링크와 대상이 함께 CASCADE 로 지워지는데, RESTRICT 는 행마다 즉시 검사해 링크가 먼저 지워지는
-- 순서에서 실패한다. NO ACTION 은 문장 끝에 검사해 같은 문장에서 함께 지워지는 대상을 기다린다.
-- 부분 인덱스는 「그 링크가 넣은 것」만 묻기 때문이다.
--
-- nullable · 기본값 없음 — 옛 앱 INSERT 가 깨지지 않는다. 단일 단계 배포, 앱 배포 전에 적용한다.
-- 멱등 (IF NOT EXISTS / DO 블록) — 빈 DB 재생과 재적용 양쪽 안전.
SET LOCAL lock_timeout = '3s';

ALTER TABLE contact_targets
  ADD COLUMN IF NOT EXISTS added_by_link_id uuid;

ALTER TABLE contact_uploads
  ADD COLUMN IF NOT EXISTS fieldwork_link_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'contact_targets_added_by_link_id_fkey'
      AND conrelid = 'contact_targets'::regclass
  ) THEN
    ALTER TABLE contact_targets ADD CONSTRAINT contact_targets_added_by_link_id_fkey
      FOREIGN KEY (added_by_link_id) REFERENCES survey_access_links (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'contact_uploads_fieldwork_link_id_fkey'
      AND conrelid = 'contact_uploads'::regclass
  ) THEN
    ALTER TABLE contact_uploads ADD CONSTRAINT contact_uploads_fieldwork_link_id_fkey
      FOREIGN KEY (fieldwork_link_id) REFERENCES survey_access_links (id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS contact_targets_added_by_link_idx
  ON contact_targets (added_by_link_id)
  WHERE added_by_link_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS contact_uploads_fieldwork_link_idx
  ON contact_uploads (fieldwork_link_id)
  WHERE fieldwork_link_id IS NOT NULL;

COMMENT ON COLUMN contact_targets.added_by_link_id IS
  '이 조사 대상을 한 명 추가·추가 업로드로 만든 외주 실사 링크(0178). NULL 이면 링크가 아닌 경로.';
COMMENT ON COLUMN contact_uploads.fieldwork_link_id IS
  '이 업로드를 올린 외주 실사 링크(0178). NULL 이면 연구원 업로드.';
