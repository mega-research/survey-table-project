'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';

import { DEFAULT_SURVEY_LOCALE, type SurveyLocale } from '@/types/survey-locale';
import { systemText } from '@/utils/system-strings';

interface MobileBottomNavProps {
  /** 버튼 글자의 언어 — 다국어 설문의 현재 언어(미정이면 호출부가 한국어로 넘긴다). */
  locale?: SurveyLocale;
  keyboardOpen: boolean;
  currentStepNumber: number;
  totalStepCount: number;
  hasPrevious: boolean;
  isLastStep: boolean;
  isSubmitting: boolean;
  submitLabel?: string;
  submittingLabel?: string;
  onPrevious: () => void;
  onNext: () => void;
  /**
   * 「이전」만 — 「언어 변경」으로 온 언어 페이지(PRD 「언어 선택 페이지」). 보기를 누르면
   * 넘어가므로 「다음」과 쪽수가 없고, 돌아갈 곳만 남긴다.
   */
  previousOnly?: boolean;
  /** 버튼 줄 위에 붙는 안내 — 마지막 쪽의 제출 자리 상자(응답 유실 방지 1단계). 평소에는 빈 알림 칸만 그린다. */
  notice?: React.ReactNode;
}

const primaryButtonCls =
  'flex items-center gap-1 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 active:scale-[0.98] disabled:pointer-events-none disabled:bg-gray-200 disabled:text-gray-400';

/**
 * 모바일 고정 하단 네비게이션 바.
 *
 * - 모든 스텝 종류 공통 (그룹형·테이블 모두 동일 동작).
 * - 키보드 열리면 DOM 유지한 채 `translate-y-full`로 슬라이드 다운 → 상태 오판되어도 즉시 복귀.
 * - MobileTableStepper의 row 내부 네비와 병존 (행 이동 vs 스텝 이동 역할 분리).
 */
export function MobileBottomNav({
  locale = DEFAULT_SURVEY_LOCALE,
  keyboardOpen,
  currentStepNumber,
  totalStepCount,
  hasPrevious,
  isLastStep,
  isSubmitting,
  submitLabel,
  submittingLabel,
  onPrevious,
  onNext,
  previousOnly = false,
  notice,
}: MobileBottomNavProps) {
  const nextLabel = systemText('nav.next', locale);
  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-50 border-t border-gray-200 bg-white shadow-[0_-2px_10px_rgba(0,0,0,0.05)] transition-transform duration-200 md:hidden ${
        keyboardOpen ? 'translate-y-full' : 'translate-y-0'
      }`}
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      {notice}
      <div className="flex items-center justify-between px-4 py-3">
        <button
          onClick={onPrevious}
          disabled={!hasPrevious}
          className="flex items-center gap-1 rounded-lg px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100 active:scale-[0.98] disabled:pointer-events-none disabled:text-gray-300"
        >
          <ChevronLeft className="h-4 w-4" />
          {systemText('nav.previous', locale)}
        </button>

        {previousOnly ? null : (
          <>
            {/* 쪽수만 — 필수 미충족 안내는 문항 아래 검증 안내가 맡는다(하단 바의 「필수 질문」
            소표시는 2026-09-15 에 뺐다: 어느 문항인지 알려주지 않는 중복 신호였다). */}
            <span className="text-sm font-medium text-gray-900">
              {currentStepNumber || 1} / {Math.max(totalStepCount, 1)}
            </span>

            {isLastStep ? (
              <button onClick={onNext} disabled={isSubmitting} className={primaryButtonCls}>
                {isSubmitting
                  ? (submittingLabel ?? systemText('nav.submitting', locale))
                  : (submitLabel ?? nextLabel)}
                {!isSubmitting && <ChevronRight className="h-4 w-4" />}
              </button>
            ) : (
              <button onClick={onNext} disabled={isSubmitting} className={primaryButtonCls}>
                {nextLabel}
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
