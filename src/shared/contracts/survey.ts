// 설문 구조 JSONB 계약 — surveys.response_header·group_name_design, survey_versions.snapshot, 보관함 질문 문서.
// DB 스키마($type<>)·서버·UI 가 공유하는 어휘 — 런타임 의존 없음(리터럴 상수 제외).
import type { MobileTableDisplayMode } from '@/types/mobile-table-display';
import type { ScaleSliderDirection } from '@/types/scale-slider';
import type {
  HeaderCell,
  InputType,
  NumberFormat,
  QuestionConditionGroup,
  QuestionOption,
  RankingConfig,
  SelectLevel,
  SumConstraint,
  SurveyLookup,
  TableColumn,
  TableRow,
  TableValidationRule,
  TextValidation,
  MaxSelectionsSource,
} from '@/types/survey';
import type { TranslatedSurveyLocale } from '@/types/survey-locale';

import type { SurveyAnchorSnapshot } from './survey-document';

/**
 * 언어별 설문 글자 (CONTEXT.md 「다국어 설문」) — 제목·설명·완료 문구·자격미달 문구의 다른 언어판.
 * 한국어는 기존 칸(title·description·thank_you_message·screened_out_message)이고 여기는 그 밖의 언어만
 * 담는다. 빈 칸은 한국어로 폴백한다. surveys.localized_messages(0145)·발행 스냅샷 settings.
 */
export interface LocalizedSurveyText {
  title?: string;
  description?: string;
  thankYou?: string;
  screenedOut?: string;
}

export type LocalizedSurveyTexts = Partial<Record<TranslatedSurveyLocale, LocalizedSurveyText>>;

// 버전 스냅샷 타입
/** 테스트 버전 행의 `survey_versions.status` 값 (0141). 버전 목록 · 배포 번호 · 정리에서 뺀다. */
export const TEST_VERSION_STATUS = 'test';

/** 설문이 가리키는 두 버전 — 현재 배포본과 지금 테스트 버전(0141). */
export interface VersionPins {
  currentVersionId: string | null;
  testVersionId: string | null;
}

/**
 * 테스트 응답과 실응답이 각자 보는 버전 — 테스트 응답은 지금 테스트 버전(CONTEXT.md 「테스트 버전」,
 * 아직 없으면 배포본), 실응답은 현재 배포본. 응답 생성 · 테스트 대상자 회차 · 재개 이관 · 관리자 응답
 * 수정 · 응답자 명단 값 · 테스트 파티션 집계가 같은 규칙을 쓴다 — 테스트는 테스트 버전에만 있다.
 */
export function pinnedVersionId(pins: VersionPins, isTest: boolean): string | null {
  return (isTest ? (pins.testVersionId ?? pins.currentVersionId) : pins.currentVersionId) ?? null;
}

/**
 * 테스트 버전 지문 (`survey_versions.fingerprints`, 0141) — 스냅샷 전체 리비전과 문항·그룹 지문(순서 제외).
 * 계산은 lib/survey/test-version-fingerprint. snapshot 을 비워도 남겨 다음 테스트 버전과 비교한다.
 */
export interface SurveyVersionFingerprints {
  revision: string;
  questions: Record<string, string>;
  groups: Record<string, string>;
}

export interface SurveyVersionSnapshot {
  title: string;
  description?: string;
  questions: QuestionData[];
  groups: QuestionGroupData[];
  settings: {
    isPublic: boolean;
    allowMultipleResponses: boolean;
    showProgressBar: boolean;
    shuffleQuestions: boolean;
    requireLogin: boolean;
    endDate?: string;
    maxResponses?: number;
    thankYouMessage: string;
    /** 자격미달 종료 문구 — 발행 시점 freeze. 이 필드 도입 이전 발행본은 undefined = 폴백 */
    screenedOutMessage?: string | null;
    /** 언어별 설문 글자 — 발행 시점 freeze (0145). 이 필드 도입 이전 발행본은 undefined = 한국어만 */
    localizedMessages?: LocalizedSurveyTexts | null;
    requireInviteToken?: boolean;
    forceWideLayout?: boolean;
    responseHeader?: SurveyResponseHeaderConfig;
  };
  /**
   * 설문에 복사된 LUT 사본. T17 이후 publish 본에만 있고 이전 본은 undefined —
   * 읽는 쪽은 surveys.lookups 로 폴백한다.
   */
  lookups?: SurveyLookup[];
  /**
   * 발행 시점에 얼린 영역 앵커 (ADR 0020). 조사표 **파일 참조는 여기 없다** — 라이브다.
   * 앵커가 라이브면 분할 시작점이 진행 중인 응답의 발밑에서 움직인다.
   * 이 형식을 쓰지 않는 설문과 이 필드 도입 이전 발행본은 undefined.
   */
  anchors?: SurveyAnchorSnapshot[];
}

/**
 * 루트 질문 그룹 이름 배지 디자인 설정 (응답 페이지). 미설정/누락 시 기본 라이트 블루 배지로 폴백.
 * 복합 디자인 설정은 단일 JSONB 로 묶는다(responseHeader 선례).
 */
/**
 * 종료 후 이동 주소 (surveys.end_redirects, 0138) — 패널 연동. 응답이 그 결과로 끝나면 우리 종료
 * 화면 대신 이 주소로 보낸다. 키가 없으면 종전대로 종료 화면. 스냅샷 밖 라이브 값이다.
 * 정규화(http(s) 만 남김)는 lib/survey/end-redirect 의 normalizeEndRedirects.
 */
export interface SurveyEndRedirects {
  completed?: string;
  screenedOut?: string;
  quotaClosed?: string;
  /**
   * 이어 넘길 값 — 응답자가 들어온 링크의 이 이름들의 쿼리 값을 종료 주소에 그대로 붙이고
   * 응답 행 metadata.entryParams 에 기록한다(리멤버 `euid`). 정규화는 normalizePassParamNames.
   */
  passParams?: string[];
}

export interface GroupNameDesign {
  fullWidth?: boolean; // true 면 카드 콘텐츠 영역 전체 너비(w-full), 기본 false = 컨텐츠 크기(w-fit)
  bgColor?: string; // 배경색 hex (미설정 시 bg-blue-50)
  textColor?: string; // 폰트색 hex (미설정 시 text-blue-700)
}

export type ResponseHeaderLogoSize = 'sm' | 'md' | 'lg';

export type ResponseHeaderTitleSize = 'auto' | 'md' | 'lg';

export type ResponseHeaderNoticeWidth = 'sm' | 'md' | 'lg';

export type ResponseHeaderTitleAlign = 'left' | 'center' | 'right';

export type ResponseHeaderLogoAlign = 'top' | 'center' | 'bottom';

// ── composed(v2) 응답 헤더 — 블록 조합형 ────────────────────────────────────
// plain/logo-title/official-band 는 레거시 저장 형태로 유지되고, 읽기 시
// normalizeResponseHeaderConfig 가 composed 로 마이그레이션한다.
export type ResponseHeaderBlockSize = 'sm' | 'md' | 'lg';

/** left/center/right = 블록 행(stacked)·inline 셀, title-left/right = 제목 밴드 안, above/below = 한줄형 문구 전용 */
export type ResponseHeaderBlockPos =
  'left' | 'center' | 'right' | 'title-left' | 'title-right' | 'above' | 'below';

/** 이미지 선: none = 없음, line = 이미지 테두리, wrap = 컨테이너 박스 */
export type ResponseHeaderImageFrame = 'none' | 'line' | 'wrap';

export type ResponseHeaderNoticeFormat = 'box' | 'line';

export type ResponseHeaderVAlign = 'top' | 'center' | 'bottom';

export type ResponseHeaderBandStyle = 'band' | 'boxed' | 'rule' | 'plain';

/** 모바일 렌더 모드 — 마지막 적용 프리셋이 겸한다 */
export type ResponseHeaderMobileStyle = 'gov' | 'band' | 'title';

export type ResponseHeaderLayout = 'stacked' | 'inline';

// interface 는 암묵 인덱스 시그니처가 없어 JSONB 패스스루 타입({ [key: string]: unknown })에
// 대입 불가하므로 type alias 로 선언한다 (promote 등 소비처 호환)
type ResponseHeaderBlockBase = {
  id: string; // generateId() — 질문·옵션 id 와 동일 관례. 마이그레이션 산출 블록만 결정적 id
  pos: ResponseHeaderBlockPos;
  size: ResponseHeaderBlockSize;
};

export type ResponseHeaderBlock =
  | (ResponseHeaderBlockBase & {
      type: 'mark'; // 국가통계 마크 — 업로드형 (번들 에셋 없음)
      imageUrl: string; // 미업로드 시 빈 문자열(자리표시자 렌더)
      altText?: string;

      frame?: ResponseHeaderImageFrame;
    })
  | (ResponseHeaderBlockBase & {
      type: 'logo';
      imageUrl: string;
      altText?: string;
      frame?: ResponseHeaderImageFrame;
    })
  | (ResponseHeaderBlockBase & {
      type: 'notice'; // OO법 문구
      format: ResponseHeaderNoticeFormat;
      title: string; // 박스형 상단 검정 바 제목
      boxBody: string; // 박스형 본문
      lineBody: string; // 한줄형 본문 (모바일 밴드 모드 전환 시에도 사용)
      alignBox?: ResponseHeaderTitleAlign;
      alignLine?: ResponseHeaderTitleAlign;
      fontSize?: number | null; // 직접 지정 px(9~28), null/미설정 = 자동
    });

/**
 * 블록 행의 가로 배분. 기본 'group' 은 좌·중·우 세 칸에 묶어 놓는 지금 방식이고,
 * 'between'·'evenly' 는 세 칸을 합쳐 한 줄에 고르게 편다 — 로고 넷을 나란히 놓을 때
 * 좌 칸에 다 몰아넣으면 오른쪽이 통째로 빈다.
 */
export type ResponseHeaderRowSpread = 'group' | 'between' | 'evenly';

export type SurveyResponseHeaderConfig =
  | {
      style: 'plain';

      titleSize: ResponseHeaderTitleSize;
      titleAlign?: ResponseHeaderTitleAlign;
    }
  | {
      style: 'logo-title';
      titleSize: ResponseHeaderTitleSize;
      titleAlign?: ResponseHeaderTitleAlign;
      logo: {
        imageUrl: string;
        altText?: string;
        size: ResponseHeaderLogoSize;
      };
      logoTitle: {
        logoPosition: 'left' | 'right';
      };
    }
  | {
      style: 'official-band';
      titleSize: ResponseHeaderTitleSize;
      titleAlign?: ResponseHeaderTitleAlign;
      logo: {
        imageUrl: string;
        altText?: string;
        size: ResponseHeaderLogoSize;
      };
      officialBand: {
        arrangement: 'stat-left-logo-right' | 'logo-left-stat-right';
        logoAlign?: ResponseHeaderLogoAlign;
        statisticNotice: {
          title: string;
          body: string;
          width: ResponseHeaderNoticeWidth;
        };
      };
    }
  | {
      style: 'composed';
      mobileStyle?: ResponseHeaderMobileStyle;
      layout?: ResponseHeaderLayout;
      rowSpread?: ResponseHeaderRowSpread;
      blocks?: ResponseHeaderBlock[];
      subtitle?: string;
      titleAlign?: ResponseHeaderTitleAlign; // 밴드 내 제목 배치
      titleTextAlign?: ResponseHeaderTitleAlign; // 제목 텍스트 정렬
      titleVAlign?: ResponseHeaderVAlign; // 세로 위치(inline 배치에서 의미)
      titleScale?: ResponseHeaderBlockSize;
      titlePx?: number | null; // 직접 지정(14~72), 지정 시 자동 축소 미적용
      vAlignLogo?: ResponseHeaderVAlign; // stacked 블록 행 이미지 세로 정렬
      vAlignNotice?: ResponseHeaderVAlign; // stacked 블록 행 문구 세로 정렬
      bandStyle?: ResponseHeaderBandStyle;
      bandBg?: string; // 모든 밴드 스타일에서 배경으로 칠함, 기본 #ffffff
    };

export interface QuestionGroupData {
  id: string;
  surveyId: string;
  name: string;
  description?: string;
  order: number;
  parentGroupId?: string;
  color?: string;
  collapsed?: boolean;
  hideName?: boolean;
  nameDesign?: GroupNameDesign;
  displayCondition?: QuestionConditionGroup;
}

// 보관함용 질문 데이터
export interface QuestionData {
  id: string;
  type: string;
  title: string;
  description?: string;
  required: boolean;
  groupId?: string;
  options?: QuestionOption[];
  selectLevels?: SelectLevel[];
  tableTitle?: string;
  tableColumns?: TableColumn[];
  tableRowsData?: TableRow[];
  tableHeaderGrid?: HeaderCell[][];
  order: number;
  allowOtherOption?: boolean;
  optionsColumns?: number;
  optionsAlign?: 'left' | 'center' | 'right';
  mobileOptionsColumns?: number | null;
  minSelections?: number;
  maxSelections?: number;
  maxSelectionsSource?: MaxSelectionsSource | null;
  noticeContent?: string;
  requiresAcknowledgment?: boolean;
  placeholder?: string;
  tableValidationRules?: TableValidationRule[];
  hideColumnLabels?: boolean;
  stickyColumnCount?: number | null;
  fitTableToWidth?: boolean;
  mobileOriginalTable?: boolean;
  mobileTableDisplayMode?: MobileTableDisplayMode;
  mobileDrilldownOmitLeadingColumns?: number;
  mobileDrilldownRepeatHeaderStartRow?: number | null;
  mobileDrilldownRepeatHeaderEndRow?: number | null;
  mobileDrilldownReverseColumns?: boolean;
  mobileDrilldownColumnsPerView?: number | null;
  mobileItemCardBlockColumns?: number[] | null;
  hideTitle?: boolean;
  pageBreakBefore?: boolean;
  displayCondition?: QuestionConditionGroup;
  rankingConfig?: RankingConfig;
  defaultValueTemplate?: string | null;
  inputType?: InputType;
  emptyDefault?: number;
  piiEncrypted?: boolean;
  numberFormat?: NumberFormat | null;
  textValidation?: TextValidation | null;
  inputRows?: number | null;
  inputAutoGrow?: boolean | null;
  titleHtml?: string | null;
  collapseButtonLabel?: string | null;
  collapseAttachToPrevious?: boolean;
  distinctGroup?: string | null;
  scaleSlider?: ScaleSliderDirection | null;
  scaleSliderInTable?: boolean;
  sumConstraints?: SumConstraint[] | null;
}
