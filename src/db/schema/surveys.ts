// 표·열 설명과 함정: ./surveys.md — 이 파일의 표·열을 더하거나 바꾸기 전에 읽는다.
import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import type { ContactColumnScheme, ContactResultCode } from '@/shared/contracts/contacts';
import type { PriorAnswerImportConfig } from '@/shared/contracts/contacts';
import type { ProfileColumnScheme, ProgressColumnScheme } from '@/shared/contracts/operations';
import type { QuotaConfig } from '@/shared/contracts/quota';
import type {
  GroupNameDesign,
  LocalizedSurveyTexts,
  QuestionData,
  SurveyEndRedirects,
  SurveyResponseHeaderConfig,
  SurveyVersionFingerprints,
  SurveyVersionSnapshot,
} from '@/shared/contracts/survey';
import type {
  PageVisit,
  ResponseEditChange,
  ResponseStatus,
} from '@/shared/contracts/survey-response';
import type {
  SurveyAssignmentStatus,
  SurveyOwnershipAction,
  SurveyOwnershipEventMetadata,
  SurveyOwnershipStatus,
  SurveyVisibility,
} from '@/shared/contracts/workspace';
import {
  MOBILE_PIECE_COLUMNS_PER_VIEW_MAX,
  MOBILE_PIECE_COLUMNS_PER_VIEW_MIN,
  MOBILE_TABLE_DISPLAY_MODES,
} from '@/types/mobile-table-display';
import { SCALE_SLIDER_DIRECTIONS } from '@/types/scale-slider';
import type {
  ChoiceGroup,
  DynamicRowGroupConfig,
  HeaderCell,
  MaxSelectionsSource,
  NumberFormat,
  QuestionConditionGroup,
  QuestionOption,
  RankingConfig,
  RowRepeatConfig,
  SelectLevel,
  StagedRowsConfig,
  SumConstraint,
  SurveyLookup,
  TableCell,
  TableColumn,
  TableRow,
  TableValidationRule,
  TextValidation,
} from '@/types/survey';

import { users } from './auth';
import { surveyGroups, teams } from './workspace';

// 설문 테이블
export const surveys = pgTable(
  'surveys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    /**
     * 카드 제목 (0140) — 설문 목록 카드·운영 콘솔 머리에 보이는 관리용 이름. 응답자는 보지 않는다.
     * NULL 이면 설문지 제목(title)을 쓴다(`surveyCardTitle`). 빈 문자열은 CHECK 가 막는다.
     */
    cardTitle: text('card_title'),
    description: text('description'),
    slug: text('slug').unique(),
    privateToken: uuid('private_token').defaultRandom(),
    // 공개 읽기전용 미리보기 전용 토큰 — privateToken(응답 크레덴셜)과 분리해 발급.
    // /preview/[token] 라우트만 조회한다 — /survey/[id] 응답 경로에서는 매칭하지 않는다(0069 마이그레이션).
    previewToken: uuid('preview_token').defaultRandom(),

    // 설정
    isPublic: boolean('is_public').default(true).notNull(),
    allowMultipleResponses: boolean('allow_multiple_responses').default(false).notNull(),
    showProgressBar: boolean('show_progress_bar').default(true).notNull(),
    shuffleQuestions: boolean('shuffle_questions').default(false).notNull(),
    requireLogin: boolean('require_login').default(false).notNull(),
    endDate: timestamp('end_date', { withTimezone: true }),
    // 개인정보 보관기한 — 해당일 포함 보유, KST 익일 0시 timestamp 로 저장. 경과 시 pg_cron 파기 (ADR-0012)
    piiRetentionUntil: timestamp('pii_retention_until', { withTimezone: true }),
    // 쓰지 않는 컬럼 — 아무 코드도 읽거나 쓰지 않는다. 설문 전체 완료 수의 목표는 쿼터 플랜의
    // 「완료」 조건(quota_config.totalTarget, CONTEXT.md 「완료 조건」)이다. 컬럼 제거는 별도 마이그레이션.
    maxResponses: integer('max_responses'),
    thankYouMessage: text('thank_you_message').default('응답해주셔서 감사합니다!').notNull(),
    // 자격미달 종료 문구 — NULL/빈 값이면 thankYouMessage 로 폴백 (0110, CONTEXT.md 「자격미달 종료 문구」)
    screenedOutMessage: text('screened_out_message'),
    // 언어별 설문 글자 — 제목·설명·완료·자격미달의 다른 언어판, NULL = 한국어만 (0145, CONTEXT.md 「다국어 설문」)
    localizedMessages: jsonb('localized_messages').$type<LocalizedSurveyTexts>(),

    // 응답 페이지 헤더 프리셋 (0041 마이그레이션) — NULL = 기본형 폴백
    responseHeader: jsonb('response_header').$type<SurveyResponseHeaderConfig>(),

    // 컨택리스트 표시 컬럼 스킴 (slice 3 — 0014 마이그레이션)
    contactColumns: jsonb('contact_columns').$type<ContactColumnScheme>(),
    testContactColumns: jsonb('test_contact_columns').$type<ContactColumnScheme>(),

    // 설문에 복사된 LUT 사본 목록 — 외부 LUT 룩업 비교용 (T3 마이그레이션)
    lookups: jsonb('lookups').$type<SurveyLookup[]>().default([]).notNull(),

    // 결과코드 사용자 정의 (NULL = DEFAULT_RESULT_CODES 폴백, slice 3 — 0016 마이그레이션)
    contactResultCodes: jsonb('contact_result_codes').$type<ContactResultCode[]>(),

    // 진척률 표 표시 컬럼 픽커 (NULL = 4개 고정 컬럼만, slice 4 — 0017 마이그레이션)
    progressColumns: jsonb('progress_columns').$type<ProgressColumnScheme>(),

    // 응답 내역 표시 컬럼 픽커 (NULL = 기본 스킴, 0074 마이그레이션)
    profileColumns: jsonb('profile_columns').$type<ProfileColumnScheme>(),

    // 쿼터 플랜 (NULL = 쿼터 없음, 스냅샷 밖 라이브 편집 — 0045 마이그레이션)
    quotaConfig: jsonb('quota_config').$type<QuotaConfig>(),

    // 운영 제어 — 스냅샷 밖 라이브 컬럼 (quotaConfig 와 동일하게 publish 없이 즉시 반영)
    isPaused: boolean('is_paused').default(false).notNull(),
    pausedMessage: text('paused_message'),
    testModeEnabled: boolean('test_mode_enabled').default(false).notNull(),
    testToken: text('test_token'),

    // 추적조사 회차 라벨 — 응답 화면의 이월 응답 문구에 쓰는 지난 회차 이름
    // (예: 2025년 조사). NULL 이면 기본 문구. 스냅샷 밖 라이브 컬럼 (0094 마이그레이션)
    priorWaveLabel: text('prior_wave_label'),

    // 문항별 변동 확인 사용 여부 (추적조사). false 면 이월 값을 표시되는 문항의 답으로
    // 미리 깔고 응답자가 고치면 덮어쓴다. true 면 잠긴 표시 + 문항별 확인 + _CHG 변수.
    // 스냅샷 밖 라이브 컬럼 (0101 마이그레이션)
    changeConfirmEnabled: boolean('change_confirm_enabled').default(false).notNull(),

    // 종료 후 이동 주소 (패널 연동) — 완료·자격미달·쿼터 마감별 주소. NULL/키 없음이면 종료 화면.
    // 스냅샷 밖 라이브 컬럼 (0138 마이그레이션)
    endRedirects: jsonb('end_redirects').$type<SurveyEndRedirects>(),

    // 추적조사 이월 응답 임포트 확정 설정 — 블록↔문항 매핑과 값 대응.
    // 재업로드가 정상 경로라 확정을 보관해 재사용한다. 스냅샷 밖 라이브 컬럼 (0096 마이그레이션)
    priorAnswerImportConfig: jsonb('prior_answer_import_config').$type<PriorAnswerImportConfig>(),

    // 컨택 attrs 토큰 — invite token 강제 (0022 마이그레이션)
    requireInviteToken: boolean('require_invite_token').default(false).notNull(),

    // 화면 너비 — 응답 페이지 컨테이너 항상 넓게(max-w-7xl) 강제 (0063 마이그레이션)
    forceWideLayout: boolean('force_wide_layout').default(false).notNull(),

    // 버전 관리
    // 'draft' | 'published' | 'closed'. CHECK 없는 text 컬럼이고 어휘는 계약
    // (`surveyStatusValues`)이 쥔다.
    //  - published → 발행(`publishSurvey`)이 쓴다. 종료된 설문을 다시 발행하면 종료가 풀린다.
    //  - closed → 설문 종료(ADR-0030, `operations.control.setClosed`). **새 응답만** 닫고 외부
    //    링크를 닫는다. 중단(isPaused)과 독립인 축이며 버전 행은 건드리지 않는다 — 그래서
    //    「발행된 적 있는가」는 이 컬럼이 아니라 currentVersionId 로 묻는다.
    status: text('status').notNull().default('draft'),
    currentVersionId: uuid('current_version_id'), // 현재 활성 배포 버전
    // 지금 테스트 버전 (0141) — 테스트 링크·대상자·관리자 미리보기가 보는 저장본 스냅샷.
    // survey_versions.status = 'test' 행. 저장본이 바뀌면 새 행을 가리킨다(server/survey-builder/services/test-version).
    testVersionId: uuid('test_version_id'),

    // soft delete
    deletedAt: timestamp('deleted_at', { withTimezone: true }),

    contactEmail: text('contact_email'),

    // 워크스페이스 귀속 (0116 마이그레이션, 역할 모델 v2 티켓 07)
    //
    // 설문은 팀에 속하고 팀원은 자기 팀 설문만 본다(ADR-0006·0008). 팀을 아직 못 정한
    // 설문은 가짜 기본 팀에 넣지 않고 teamId=NULL + assignmentStatus='assignment_pending'
    // 으로 세운다 — 그 상태에서는 슈퍼어드민만 닿을 수 있고 재배치 센터(티켓 14)가 팀을
    // 정해준다. 둘의 정합은 DB CHECK 가 강제한다.
    teamId: uuid('team_id').references(() => teams.id, { onDelete: 'restrict' }),
    visibility: text('visibility').$type<SurveyVisibility>().notNull().default('team'),
    // ownerUserId·createdBy 는 앱이 채우는 값이라 2단계 배포다(주의사항 8) — 0116 는
    // nullable 로 추가하고 백필만 한다. SET NOT NULL 은 앱 배포 후(티켓 29).
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'restrict' }),
    // 소속 그룹 (NULL = 미분류, 0117). 그룹은 정리용 묶음이라 접근 판정에 쓰이지 않는다.
    // 그룹 삭제는 이 값을 NULL 로 되돌릴 뿐 설문을 지우지 않는다(ON DELETE SET NULL).
    surveyGroupId: uuid('survey_group_id').references(() => surveyGroups.id, {
      onDelete: 'set null',
    }),
    ownershipStatus: text('ownership_status')
      .$type<SurveyOwnershipStatus>()
      .notNull()
      .default('normal'),
    assignmentStatus: text('assignment_status')
      .$type<SurveyAssignmentStatus>()
      .notNull()
      .default('assignment_pending'),

    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // 0069 마이그레이션의 surveys_preview_token_unique 와 이름을 맞춘다. nullable 컬럼이라
    // NULL 행은 제약에서 제외(다중 NULL 허용) — contact_targets.invite_code(0054)와 동일 패턴.
    unique('surveys_preview_token_unique').on(table.previewToken),
    // 배치 상태와 팀은 한 몸이다 — 한쪽만 바꾸는 쓰기를 DB 가 거부한다.
    check(
      'surveys_assignment_check',
      sql`(${table.assignmentStatus} = 'assigned' AND ${table.teamId} IS NOT NULL)
        OR (${table.assignmentStatus} = 'assignment_pending' AND ${table.teamId} IS NULL)`,
    ),
  ],
);

/**
 * 설문 소유 팀·소유자 이동 감사 (append-only, 0118 — 티켓 14).
 *
 * 해산은 `surveys.team_id` 를 NULL 로 내리므로 설문 행만 봐서는 **출신 팀**을 알 수 없고,
 * 팀 쪽 감사(dissolve)는 규모만 적을 뿐 어느 설문인지 적지 않는다. 배치 대기 설문이 어디서
 * 왔는지 아는 유일한 경로가 이 테이블이다(.pen FLOW 8-4 의 「현재 소유 팀 · 해산됨」).
 *
 * survey_id 만 CASCADE 다 — 현행 설문 삭제가 하드 삭제라 RESTRICT 로 걸면 감사 행 하나가
 * 설문 삭제를 영구히 막는다. 사람·팀은 하드 삭제되지 않으므로 RESTRICT 로 계보를 지킨다.
 */
export const surveyOwnershipEvents = pgTable(
  'survey_ownership_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    action: text('action').$type<SurveyOwnershipAction>().notNull(),
    fromOwnerId: uuid('from_owner_id').references(() => users.id, { onDelete: 'restrict' }),
    toOwnerId: uuid('to_owner_id').references(() => users.id, { onDelete: 'restrict' }),
    fromTeamId: uuid('from_team_id').references(() => teams.id, { onDelete: 'restrict' }),
    toTeamId: uuid('to_team_id').references(() => teams.id, { onDelete: 'restrict' }),
    changedBy: uuid('changed_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    metadata: jsonb('metadata').$type<SurveyOwnershipEventMetadata>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('survey_ownership_events_survey_idx').on(table.surveyId, table.createdAt)],
);

// 질문 그룹 테이블
export const questionGroups = pgTable('question_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  surveyId: uuid('survey_id')
    .notNull()
    .references(() => surveys.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  order: integer('order').notNull().default(0),
  parentGroupId: uuid('parent_group_id'),
  color: text('color'),
  collapsed: boolean('collapsed').default(false),
  hideName: boolean('hide_name').default(false), // 응답 페이지에서 그룹 이름(배지/소제목) 숨김 여부
  nameDesign: jsonb('name_design').$type<GroupNameDesign>(), // 루트 그룹 이름 배지 디자인 (미설정 시 기본 배지)
  displayCondition: jsonb('display_condition').$type<QuestionConditionGroup>(),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 질문 테이블
export const questions = pgTable(
  'questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    groupId: uuid('group_id').references(() => questionGroups.id, { onDelete: 'set null' }),

    type: text('type').notNull(), // QuestionType 9종 — 런타임 SoT 는 @/types/question-types 의 QUESTION_TYPES
    title: text('title').notNull(),
    description: text('description'),
    required: boolean('required').default(false).notNull(),
    requiredMessage: text('required_message'), // 필수 미응답 안내 문구 — null 이면 기본 문구
    order: integer('order').notNull().default(0),

    // 옵션들 (radio, checkbox, select용) - JSON으로 저장
    options: jsonb('options').$type<QuestionOption[]>(),

    // 다단계 select용
    selectLevels: jsonb('select_levels').$type<SelectLevel[]>(),

    // 테이블 관련
    tableTitle: text('table_title'),
    tableColumns: jsonb('table_columns').$type<TableColumn[]>(),
    tableRowsData: jsonb('table_rows_data').$type<TableRow[]>(),
    tableHeaderGrid: jsonb('table_header_grid').$type<HeaderCell[][]>(),

    // 레거시 — 질문 레벨 미디어는 어디서도 읽고 쓰지 않는다(Question 타입에서 제거됨, 실DB 값 0건 확인).
    // 컬럼 자체는 비파괴 원칙으로 잔존. drop 은 별도 마이그레이션 결정 사안이며,
    // drop 시 scripts/restore-survey-from-backup.ts(gitignored)가 이 두 컬럼에 기입하므로 동시 수정 필요.
    imageUrl: text('image_url'),
    videoUrl: text('video_url'),

    // 기타 옵션
    allowOtherOption: boolean('allow_other_option').default(false),
    // 옵션 리스트 레이아웃 (undefined/1=세로, 0=가로, N≥2=N열 그리드)
    optionsColumns: integer('options_columns'),
    // 옵션 그룹 블록 정렬 (null=left, 가로/세로 배치에서만 유효)
    optionsAlign: text('options_align', { enum: ['left', 'center', 'right'] }),
    // 모바일 옵션 배치 명시 override (null=자동 휴리스틱, 0=가로, 1=세로, N≥2=그리드)
    mobileOptionsColumns: integer('mobile_options_columns'),

    // 체크박스 선택 개수 제한 (checkbox 타입 전용)
    minSelections: integer('min_selections'),
    maxSelections: integer('max_selections'),
    // 최대 선택 개수를 다른 문항 응답에서 가져온다 {questionId, unlimitedFrom} — NULL = 고정값만 (0130)
    maxSelectionsSource: jsonb('max_selections_source').$type<MaxSelectionsSource>(),

    // 순위형(ranking) 타입 전용 설정
    rankingConfig: jsonb('ranking_config').$type<RankingConfig>(),

    // 테이블 레벨 옵션 그룹 정의 (보기 셀 묶음 - SPSS 그룹 변수/MRSET 단위)
    choiceGroups: jsonb('choice_groups').$type<ChoiceGroup[]>(),

    // 공지사항용
    noticeContent: text('notice_content'),
    // 공지 패널 배경색 — NULL=기본 파랑 패널(현행), 'none'=무색(패널 제거), '#rrggbb'=커스텀
    noticeBgColor: text('notice_bg_color'),
    requiresAcknowledgment: boolean('requires_acknowledgment').default(false),

    // 단답형(text) 타입용
    placeholder: text('placeholder'),

    // 단답형 prefill 템플릿 — 0022 마이그레이션. {{attrs_key}} 포함 가능.
    defaultValueTemplate: text('default_value_template'),

    // 단답형 숫자 입력 모드 — 0030 마이그레이션
    inputType: text('input_type'), // InputType (@/types/input-type) — enum/CHECK 없는 열린 컬럼
    emptyDefault: doublePrecision('empty_default'), // 숫자 모드 초기값
    // 단답형 숫자 모드 표시 포맷·범위 (콤마/단위/min/max/소수 자릿수)
    numberFormat: jsonb('number_format').$type<NumberFormat>(),
    // 단답형·장문형 응답 품질 검사 {minLength, rejectMeaningless} — NULL = 검사 없음 (0109)
    textValidation: jsonb('text_validation').$type<TextValidation>(),
    // 단답형·장문형 입력칸 줄 수(1~20, NULL=유형 기본)·입력한 만큼 높이 늘리기 (0124)
    inputRows: smallint('input_rows'),
    inputAutoGrow: boolean('input_auto_grow'),
    // 문항 제목 서식본 — 정본은 평문 title (0125)
    titleHtml: text('title_html'),
    // 문항 접어 두기 버튼 글자 (0154). NULL·공백 = 꺼짐(기존 화면), 글자가 있으면 응답 화면에서 그 버튼을 눌러야 문항이 펼쳐진다
    collapseButtonLabel: text('collapse_button_label'),
    // 접어 둔 문항을 페이지에서 바로 앞 문항의 설명 밑에 붙인다 (0155). 버튼 글자가 있을 때만 의미가 있다
    collapseAttachToPrevious: boolean('collapse_attach_previous').notNull().default(false),
    // 문항 사이의 중복 불가 묶음 이름 (0171). NULL·공백 = 없음. 같은 이름의 단일 선택 문항끼리 같은 보기를 못 고른다
    distinctGroup: text('distinct_group'),
    // 문항의 슬라이더 방향 (0173). NULL = 꺼짐. 값이 있으면 척도 슬라이더로 그리고 그 값이 긍정 방향이다.
    // 보통 라디오 문항과 묶음 없는 보기 소스 표만 읽는다 — 묶음이 있는 표는 묶음(choice_groups) 설정만 본다.
    // { enum } 은 타입 전용이라 아래 check() 와 마이그레이션 CHECK 가 따로 있다 (어휘 @/types/scale-slider)
    scaleSlider: text('scale_slider', { enum: SCALE_SLIDER_DIRECTIONS }),
    // 표 안 슬라이더 (0176). false = 꺼짐(기존 문항 전부). true 면 척도 슬라이더가 켜진 표를 넓은 화면에서 원본
    // 표로 두고 척도 칸만 트랙으로, 좁은 화면은 척도 막대로 그린다. 표를 그리는 문항(표 · 표가 있는 라디오·
    // 체크박스)이 읽고, 슬라이더로 그려지는 행이 없으면 아무 일도 없다. 끄기는 false 다(null 없음)
    scaleSliderInTable: boolean('scale_slider_in_table').notNull().default(false),

    // 단답형·장문형 개인정보 암호화 토글 — 응답값을 encryptPii 암호문으로 저장 (ADR-0012)
    piiEncrypted: boolean('pii_encrypted').default(false).notNull(),

    // SPSS 변수명 관련
    questionCode: text('question_code'), // SPSS 변수명 (예: "Q1", "Q2M1")
    isCustomSpssVarName: boolean('is_custom_spss_var_name').default(false), // 수동 편집 여부
    exportLabel: text('export_label'), // 엑셀 헤더 라벨
    spssVarType: text('spss_var_type'), // SPSS 변수 타입 오버라이드 ('Numeric' | 'String' | 'Date' | 'DateTime')
    spssMeasure: text('spss_measure'), // SPSS 측정 수준 오버라이드 ('Nominal' | 'Ordinal' | 'Continuous')

    // 열 라벨 숨기기 (테이블 타입 전용)
    hideColumnLabels: boolean('hide_column_labels').default(false),

    // 좌측 고정 열 개수 (표를 그리는 문항 전용). NULL = 자동 판정, 0~3 = 명시 지정
    stickyColumnCount: smallint('sticky_column_count'),

    // 화면 폭에 맞춰 표 줄이기 (표를 그리는 문항 전용, 0146). false = 지정 px 고정(기존), true = 패드 폭(768~1023px)에서 비율로 줄임
    fitTableToWidth: boolean('fit_table_to_width').notNull().default(false),

    // 평균 산출 (척도 평균, 0147). true = 운영 콘솔 척도 평균 표에 이 문항의 단일값 변수가 줄로 나온다.
    // 응답 화면과 무관하고, 집계는 발행 스냅샷이 아니라 지금 빌더 구조로 읽는다(내보내기와 같은 기준).
    scaleMeanEnabled: boolean('scale_mean_enabled').notNull().default(false),

    // 테이블 문항 내보내기 셀 순서 — 'row-first'(기본, null 동일) | 'column-first'
    exportCellOrder: text('export_cell_order').$type<'row-first' | 'column-first'>(),

    // 응답 인용 — 앞 질문의 응답을 뒤 질문 본문에 {{{이름}}} 으로 끼워넣는 기능
    answerQuoteEnabled: boolean('answer_quote_enabled'),
    answerQuoteName: text('answer_quote_name'),
    answerQuoteText: text('answer_quote_text'), // 단답형 전용. 옵션·셀 문구는 JSONB 안

    // 모바일에서도 원본 표 레이아웃(가로 스크롤)으로 표시 — 카드/스테퍼 전환 안 함
    // (테이블 타입 + 설명 테이블 소스 radio/checkbox 전용)
    mobileOriginalTable: boolean('mobile_original_table').default(false),
    mobileTableDisplayMode: text('mobile_table_display_mode', {
      enum: MOBILE_TABLE_DISPLAY_MODES,
    }).default('auto'),
    mobileDrilldownOmitLeadingColumns: integer('mobile_drilldown_omit_leading_columns').default(1),
    mobileDrilldownRepeatHeaderStartRow: integer(
      'mobile_drilldown_repeat_header_start_row',
    ).default(0),
    mobileDrilldownRepeatHeaderEndRow: integer('mobile_drilldown_repeat_header_end_row').default(0),
    // 조각 좌우 반전 · 조각 한 화면 칸 수 (0174) — 좁은 화면의 원본 표 조각에만 적용하는 표현 설정.
    // 반전 false·칸 수 NULL = 꺼짐(기존 문항 전부). 칸 수 범위는 @/types/mobile-table-display 가 SSOT.
    mobileDrilldownReverseColumns: boolean('mobile_drilldown_reverse_columns')
      .notNull()
      .default(false),
    mobileDrilldownColumnsPerView: integer('mobile_drilldown_columns_per_view'),
    // 「항목 단위 카드」 블록 시작 열 (1부터). NULL = 블록 없음 (0131)
    mobileItemCardBlockColumns: jsonb('mobile_item_card_block_columns').$type<number[]>(),

    // 응답 페이지에서 질문 제목 숨기기 (기본 false = 표시)
    hideTitle: boolean('hide_title').default(false),

    // 응답 페이지 수동 페이지 구분점 — true면 이 질문 앞에서 새 페이지 시작
    pageBreakBefore: boolean('page_break_before').default(false),

    // 검증 규칙 및 조건부 표시
    tableValidationRules: jsonb('table_validation_rules').$type<TableValidationRule[]>(),
    dynamicRowConfigs: jsonb('dynamic_row_config').$type<DynamicRowGroupConfig[]>(),
    // 행 반복 설정 (테이블 타입 전용) — 응답자가 + 로 행 묶음을 늘린다.
    // 펼쳐진 행 자체는 table_rows_data 에 눌러앉고, 이 컬럼은 템플릿 지정과 상한만 쥔다.
    rowRepeatConfig: jsonb('row_repeat_config').$type<RowRepeatConfig>(),
    // 행 차례로 열기 (0132) — 저작된 행 묶음의 가시성 설정. 구조는 건드리지 않는다 (ADR 0028)
    stagedRowsConfig: jsonb('staged_rows_config').$type<StagedRowsConfig>(),
    displayCondition: jsonb('display_condition').$type<QuestionConditionGroup>(),
    priorAnswerCondition: jsonb('prior_answer_condition').$type<QuestionConditionGroup>(),
    priorAnswerDisabled: boolean('prior_answer_disabled'),
    // 숫자 셀 합계 제약 (테이블 타입 전용, 차단형 검증 — tableValidationRules 와 별개)
    sumConstraints: jsonb('sum_constraints').$type<SumConstraint[]>(),

    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'questions_mobile_table_display_mode_check',
      sql`${table.mobileTableDisplayMode} in ('auto', 'drilldown-original-row', 'row-wise-original', 'row-wise-scale', 'row-cards', 'row-group-cards', 'axis-cards', 'item-cards', 'original')`,
    ),
    check(
      'questions_scale_slider_check',
      sql`${table.scaleSlider} is null or ${table.scaleSlider} in ('positive-right', 'positive-left')`,
    ),
    check(
      'questions_mobile_drilldown_columns_per_view_check',
      sql`${table.mobileDrilldownColumnsPerView} is null or (${table.mobileDrilldownColumnsPerView} >= ${sql.raw(String(MOBILE_PIECE_COLUMNS_PER_VIEW_MIN))} and ${table.mobileDrilldownColumnsPerView} <= ${sql.raw(String(MOBILE_PIECE_COLUMNS_PER_VIEW_MAX))})`,
    ),
    check(
      'questions_input_rows_range',
      sql`${table.inputRows} is null or (${table.inputRows} >= 1 and ${table.inputRows} <= 20)`,
    ),
    check(
      'questions_sticky_column_count_range',
      sql`${table.stickyColumnCount} is null or (${table.stickyColumnCount} >= 0 and ${table.stickyColumnCount} <= 3)`,
    ),
  ],
);

// 설문 응답 테이블
export const surveyResponses = pgTable(
  'survey_responses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),

    // 응답 데이터 (질문ID -> 응답값 매핑)
    questionResponses: jsonb('question_responses').notNull().$type<Record<string, unknown>>(),

    isCompleted: boolean('is_completed').default(false).notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),

    // 메타데이터
    userAgent: text('user_agent'),
    sessionId: text('session_id'),
    // 중복 감지 신호 (2026-05-27 추가)
    ipHash: text('ip_hash'),
    fpHash: text('fp_hash'),
    deviceId: text('device_id'),
    // 테스트 모드 세션이 생성한 응답 — 통계·쿼터·중복대조·export 모수에서 제외
    isTest: boolean('is_test').default(false).notNull(),
    // 미래 soft delete hook
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    // 어드민 수정 시각 (응답자 본인 흐름과 구분). NULL = 미수정.
    lastEditedAt: timestamp('last_edited_at', { withTimezone: true }),
    metadata: jsonb('metadata').$type<{
      exposedQuestionIds?: string[];
      exposedRowIds?: string[]; // 테이블 질문의 노출된 행 ID들
      [key: string]: unknown;
    }>(),

    // 버전 연결
    versionId: uuid('version_id'),

    // 운영 현황 콘솔용 추적 컬럼
    // 'in_progress' | 'completed' | 'screened_out' | 'quotaful_out' | 'bad' | 'drop'
    // — 어휘·열림/종결 술어 SSOT 는 @/shared/contracts/survey-response (responseStatusValues)
    status: text('status').$type<ResponseStatus>().notNull().default('in_progress'),
    platform: text('platform'), // 'desktop' | 'mobile' | 'tablet'
    browser: text('browser'),
    currentStepId: text('current_step_id'), // 'group:{uuid}' | 'table:{uuid}'
    pageVisits: jsonb('page_visits').default([]).$type<PageVisit[]>(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).defaultNow().notNull(),
    totalSeconds: integer('total_seconds'),

    // 컨택 매칭 (slice 3 — 0014 마이그레이션)
    // FK 는 0014 마이그레이션의 ALTER TABLE 로 생성됨 (순환 참조 회피).
    // drizzle 에서 .references() 추가하지 말 것 — contacts.ts 와 순환 import 발생.
    contactTargetId: uuid('contact_target_id'),

    // 대리 응답 귀속 — 이 응답을 대신 입력한 실사 계정 (0122, 티켓 27).
    // **NULL 이 응답자 직접 응답이다.** 실사가 조사 대상 화면의 「응답 대행」으로 들어온
    // 세션에서만 채워지며, 그 판정은 pub 경로가 아니라 서버가 세션·초대 토큰·capability 를
    // 함께 보고 한다(server/fieldwork-proxy). 화면이 보내는 값이 아니라 위조할 수 없다.
    // FK 는 0122 마이그레이션이 만든다 — auth.ts 와 순환 import 를 피한다.
    fieldworkUserId: uuid('fieldwork_user_id'),

    // 이 응답을 대신 입력한 **외주 실사 링크** — 위 계정 칸과 배타다 (0127, ADR-0026).
    // 계정이 없는 주체라 `fieldwork_user_id` 에 채울 값이 없다. 채우는 것은 대리 응답
    // 경로(티켓 09)이고, 여기서도 화면이 보내는 값이 아니라 서버가 세션·초대 토큰을 함께
    // 보고 정한다. FK 와 배타 CHECK 는 0127 마이그레이션이 만든다.
    fieldworkLinkId: uuid('fieldwork_link_id'),

    // 응답 진행률 0~100. completed=100, 그 외=계산값, 첫 답변 전=NULL
    progressPct: smallint('progress_pct'),

    // 응답자별 visible step 진척 (분기/표시조건 반영). 운영 콘솔 진행중 배지 "26/28" 표기용.
    // 응답 페이지가 첫 답변/step 이동 시 저장 (클라 계산값). 첫 답변 전·구 데이터·admin-edit=NULL.
    visibleStepIndex: smallint('visible_step_index'), // 현재 visible step 위치 (1-based)
    visibleStepTotal: smallint('visible_step_total'), // 현재까지 입력 기준 총 visible step 수

    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    // 동일 (surveyId, sessionId) 의 동시 INSERT race 차단용. session_id IS NULL 행은
    // PG 의 UNIQUE-NULL 의미상 다중 허용 (의도).
    surveySessionUnique: unique('survey_responses_survey_session_unique').on(
      table.surveyId,
      table.sessionId,
    ),
    // 한 컨택에 미완료·미삭제 응답은 하나만 (0014, 술어는 0076 에서 deleted_at 인지로 교체).
    // 선언이 없으면 drizzle-kit push 로 만든 테스트 DB 에 제약이 빠져 realdb 검증이 무력화된다.
    activeResponsePerContact: uniqueIndex('idx_active_response_per_contact')
      .on(table.contactTargetId)
      .where(
        sql`${table.isCompleted} = false AND ${table.contactTargetId} IS NOT NULL AND ${table.deletedAt} IS NULL`,
      ),
    // 테스트 파티션에서 한 컨택의 미삭제 응답은 하나만 (0057)
    testTargetActiveUnique: uniqueIndex('survey_responses_test_target_active_unique')
      .on(table.contactTargetId)
      .where(
        sql`${table.isTest} = true AND ${table.contactTargetId} IS NOT NULL AND ${table.deletedAt} IS NULL`,
      ),
  }),
);

export const testResponseAttemptStatusValues = ['active', 'superseded'] as const;
export type TestResponseAttemptStatus = (typeof testResponseAttemptStatusValues)[number];

export const testResponseAttempts = pgTable(
  'test_response_attempts',
  {
    id: uuid('id').primaryKey(),
    responseId: uuid('response_id')
      .notNull()
      .references(() => surveyResponses.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').notNull(),
    status: text('status').$type<TestResponseAttemptStatus>().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (table) => ({
    activeResponseUnique: uniqueIndex('test_response_attempts_active_response_unique')
      .on(table.responseId)
      .where(sql`${table.status} = 'active'`),
  }),
);

// 설문 버전 스냅샷 테이블
export const surveyVersions = pgTable(
  'survey_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),

    versionNumber: integer('version_number').notNull(),
    // 'published' | 'superseded' | 'test'. 'closed' 는 여기서도 **미구현 어휘**다(쓰는 경로 없음).
    // 'test' 는 테스트 버전(0141) — version_number 가 음수이고 배포 목록·번호·정리에서 뺀다.
    status: text('status').notNull().default('published'),

    // 배포 시점의 전체 설문 구조 (불변 — 수정 금지).
    // NULL = 버전 보존 정책으로 정리됨 (2026-07-31 spec). 읽는 쪽은 NULL 을 다뤄야 한다.
    snapshot: jsonb('snapshot').$type<SurveyVersionSnapshot>(),

    // 테스트 버전 지문 { revision, questions, groups } (0141) — snapshot 을 비워도 남긴다. 배포 버전은 NULL.
    fingerprints: jsonb('fingerprints').$type<SurveyVersionFingerprints>(),

    changeNote: text('change_note'),
    publishedAt: timestamp('published_at', { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),

    // 보존 정책으로 snapshot 을 비운 시각. NULL = 정리되지 않음.
    prunedAt: timestamp('pruned_at', { withTimezone: true }),

    // soft delete
    deletedAt: timestamp('deleted_at', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    // 설문당 버전 번호 유일 (0004). 프로덕션에만 있던 것을 2026-08-19 스키마로 승격.
    surveyVersionUnique: uniqueIndex('idx_survey_versions_survey_version').on(
      table.surveyId,
      table.versionNumber,
    ),
  }),
);

// 관리자 응답 수정 audit 이력 (단건 편집 수정/편집 현황 카드용).
// survey_responses 1:N. 관리자 saveAdminEdit 1회당 행 1개.
// 초기화(action:'reset') 마커는 응답 물리 삭제와 함께 남기므로 responseId 가
// null 이고 contactTargetId 로만 연결된다 (0072).
export const responseEditLogs = pgTable('response_edit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  responseId: uuid('response_id').references(() => surveyResponses.id, {
    onDelete: 'cascade',
  }),
  // FK 는 순환 import 회피로 마이그레이션 ALTER 로만 생성 (contact_targets cascade)
  contactTargetId: uuid('contact_target_id'),
  action: text('action').$type<'edit' | 'reset' | 'reedit_allow'>().notNull().default('edit'),
  surveyId: uuid('survey_id')
    .notNull()
    .references(() => surveys.id, { onDelete: 'cascade' }),
  // 수정한 관리자. authed 보장이나 방어적으로 nullable.
  editedBy: text('edited_by'),
  // 스냅샷 — 계정 삭제돼도 누구였는지 보존.
  editorEmail: text('editor_email'),
  // 이 수정을 한 **외주 실사 링크** — edited_by 와 배타다 (0133, ADR-0027). 편집 이력 화면은
  // 이 칸이 채워진 행을 「외주」로 읽는다. FK 와 배타 CHECK 는 0133 마이그레이션이 만든다.
  fieldworkLinkId: uuid('fieldwork_link_id'),
  changedQuestions: jsonb('changed_questions').$type<ResponseEditChange[]>().notNull().default([]),
  changedCount: integer('changed_count').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 이관 이력 — 배포 응답 하나가 버전을 옮겨 갈 때마다 한 줄 (CONTEXT.md 「이관 이력」, 0142).
// 응답자 재개 이관(`lifecycle.ts`)·관리자 수정 이관(`response-edit.ts`)이 이관과 같은 트랜잭션에서 쓴다. 실응답만 남긴다.
// 답 두 벌은 암호문을 표식으로 바꾼 사본이다(withoutEncryptedAnswers) — 파기 스윕 대상이 아니다.
// 가리키는 버전의 스냅샷은 정리하지 않는다(version-retention).
export const responseMigrationHistory = pgTable(
  'response_migration_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    responseId: uuid('response_id')
      .notNull()
      .references(() => surveyResponses.id, { onDelete: 'cascade' }),
    surveyId: uuid('survey_id')
      .notNull()
      .references(() => surveys.id, { onDelete: 'cascade' }),
    fromVersionId: uuid('from_version_id').references(() => surveyVersions.id, {
      onDelete: 'set null',
    }),
    // 옛 관리자 수정 백업(adminEditRollback)에서 옮긴 줄은 옮겨 간 버전을 모른다 — NULL.
    toVersionId: uuid('to_version_id').references(() => surveyVersions.id, {
      onDelete: 'set null',
    }),
    answersBefore: jsonb('answers_before').$type<Record<string, unknown>>().notNull(),
    // 옮긴 직후의 답. 옛 백업에서 옮긴 줄은 NULL.
    answersAfter: jsonb('answers_after').$type<Record<string, unknown>>(),
    actor: text('actor').$type<'respondent' | 'admin'>().notNull(),
    editedBy: text('edited_by'),
    editorEmail: text('editor_email'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('response_migration_history_actor_check', sql`${table.actor} in ('respondent', 'admin')`),
  ],
);

// 질문 보관함 테이블
export const savedQuestions = pgTable('saved_questions', {
  id: uuid('id').primaryKey().defaultRandom(),

  // 질문 데이터
  question: jsonb('question').notNull().$type<QuestionData>(),

  // 메타데이터
  name: text('name').notNull(),
  description: text('description'),
  tags: jsonb('tags').$type<string[]>().default([]),
  category: text('category').notNull(),
  usageCount: integer('usage_count').default(0).notNull(),
  isPreset: boolean('is_preset').default(false).notNull(),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// LUT 보관함 테이블
export const savedLookups = pgTable('saved_lookups', {
  id: uuid('id').primaryKey().defaultRandom(),

  // 메타데이터
  name: text('name').notNull(),
  description: text('description'),
  tags: jsonb('tags').$type<string[]>().default([]).notNull(),
  category: text('category').notNull(),

  // LUT 데이터 — 키/값 구분은 조건 에디터에서만 한다. LUT 는 컬럼 + 행만 보유.
  columns: jsonb('columns').$type<string[]>().notNull(),
  rows: jsonb('rows').$type<Array<Record<string, string | number>>>().default([]).notNull(),

  usageCount: integer('usage_count').default(0).notNull(),
  isPreset: boolean('is_preset').default(false).notNull(),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type SavedLookupRow = typeof savedLookups.$inferSelect;
export type NewSavedLookupRow = typeof savedLookups.$inferInsert;

// 셀 보관함 테이블
export const savedCells = pgTable('saved_cells', {
  id: uuid('id').primaryKey().defaultRandom(),

  // 셀 데이터 (위치/이미지 정보 제거됨)
  cell: jsonb('cell').notNull().$type<TableCell>(),

  // 메타데이터
  name: text('name').notNull(),
  cellType: text('cell_type').notNull(), // 'text'|'checkbox'|'radio'|'select'|'input'|'video'
  usageCount: integer('usage_count').default(0).notNull(),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 질문 카테고리 테이블
export const questionCategories = pgTable('question_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  color: text('color').notNull(),
  icon: text('icon'),
  order: integer('order').notNull().default(0),

  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// ========================
// Relations 정의
// ========================

export const surveysRelations = relations(surveys, ({ many }) => ({
  questions: many(questions),
  groups: many(questionGroups),
  responses: many(surveyResponses),
  versions: many(surveyVersions),
}));

export const questionsRelations = relations(questions, ({ one }) => ({
  survey: one(surveys, {
    fields: [questions.surveyId],
    references: [surveys.id],
  }),
  group: one(questionGroups, {
    fields: [questions.groupId],
    references: [questionGroups.id],
  }),
}));

export const questionGroupsRelations = relations(questionGroups, ({ one, many }) => ({
  survey: one(surveys, {
    fields: [questionGroups.surveyId],
    references: [surveys.id],
  }),
  parentGroup: one(questionGroups, {
    fields: [questionGroups.parentGroupId],
    references: [questionGroups.id],
    relationName: 'childGroups',
  }),
  childGroups: many(questionGroups, {
    relationName: 'childGroups',
  }),
  questions: many(questions),
}));

export const surveyResponsesRelations = relations(surveyResponses, ({ one }) => ({
  survey: one(surveys, {
    fields: [surveyResponses.surveyId],
    references: [surveys.id],
  }),
  version: one(surveyVersions, {
    fields: [surveyResponses.versionId],
    references: [surveyVersions.id],
  }),
}));

export const surveyVersionsRelations = relations(surveyVersions, ({ one, many }) => ({
  survey: one(surveys, {
    fields: [surveyVersions.surveyId],
    references: [surveys.id],
  }),
  responses: many(surveyResponses),
}));

// ========================
// 타입 추론 (Drizzle)
// ========================
export type Survey = typeof surveys.$inferSelect;
export type NewSurvey = typeof surveys.$inferInsert;

export type QuestionGroup = typeof questionGroups.$inferSelect;
export type NewQuestionGroup = typeof questionGroups.$inferInsert;

export type Question = typeof questions.$inferSelect;
export type NewQuestion = typeof questions.$inferInsert;

export type SurveyResponse = typeof surveyResponses.$inferSelect;
export type NewSurveyResponse = typeof surveyResponses.$inferInsert;
export type TestResponseAttempt = typeof testResponseAttempts.$inferSelect;
export type NewTestResponseAttempt = typeof testResponseAttempts.$inferInsert;

export type SavedQuestion = typeof savedQuestions.$inferSelect;
export type NewSavedQuestion = typeof savedQuestions.$inferInsert;

export type SavedCellRow = typeof savedCells.$inferSelect;
export type NewSavedCell = typeof savedCells.$inferInsert;

export type QuestionCategory = typeof questionCategories.$inferSelect;
export type NewQuestionCategory = typeof questionCategories.$inferInsert;

export type SurveyVersion = typeof surveyVersions.$inferSelect;
export type NewSurveyVersion = typeof surveyVersions.$inferInsert;


export type ResponseEditLog = typeof responseEditLogs.$inferSelect;
export type NewResponseEditLog = typeof responseEditLogs.$inferInsert;
