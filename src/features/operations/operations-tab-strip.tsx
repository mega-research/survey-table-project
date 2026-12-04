'use client';

import { createContext, useContext } from 'react';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { LinkPendingIndicator } from '@/components/loading/link-pending-indicator';
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuList,
  NavigationMenuTrigger,
} from '@/components/ui/navigation-menu';
import { cn } from '@/lib/utils';
import type { SurveyCapability } from '@/shared/contracts/workspace';

import { mailCostPath, smsOptoutPath, operationsPaths } from '@/utils/operations-paths';

interface OperationsTabStripProps {
  /** 이 콘솔의 주소 접두 — 내부는 `/surveys/<id>/operations`, 외주 실사 링크는 자기 트리(ADR-0026). */
  basePath: string;
  /**
   * 이 주체가 이 설문에서 할 수 있는 일 — 탭 노출의 정본이다.
   *
   * 각 탭의 요구는 그 탭이 여는 leaf 페이지의 관문과 **같아야** 한다. 갈리면 「메뉴엔 있는데
   * 누르면 404」가 된다 — 예전 `isGuest` 불리언 아래에서 팀 공개 설문의 팀원이 실제로
   * 그랬다(응답 내역·조사 대상·메일 탭이 보이는데 전부 not_found).
   */
  capabilities: ReadonlySet<SurveyCapability>;
  /**
   * 내부 전용 자리를 그릴 것인가 — 문항 수요·비용 정산.
   *
   * 쿼터는 두 셸에 다 서되 **여는 화면이 다르다**: 내부는 플랜 편집 + 현황판, 링크 셸은
   * 읽기 전용 현황판 하나다(이름도 「쿼터 현황」으로 갈린다). 주소는 같은 조각(`/quota`)이고
   * 어느 화면인지는 각 트리의 page 가 정한다.
   *
   * capability 로 물을 수 없는 **다른 축**이다: 그 화면들은 설문 단위 권한이 아니라 내부 계정
   * 여부(`requireAdminPage`)가 지키고, 외주 링크 주체는 `operations.view` 를 갖고도 거기
   * 닿지 못한다. 「무엇을 할 수 있는가」와 「어느 셸에 있는가」를 갈라 두는 것이 불리언
   * 하나로 둘을 겸하던 자리의 교훈이다.
   */
  internalShell?: boolean;
  /** 조사표가 붙은 설문인가 — 문항 수요 탭은 이때만 낸다. */
  hasSurveyDocument?: boolean;
  /**
   * 보여 줄 쿼터가 있는 설문인가 — **링크 셸의 「쿼터 현황」 탭만** 이 값을 본다.
   *
   * 링크 셸의 쿼터는 읽기 전용 현황판이라 쿼터가 없는 설문에서는 빈 안내뿐이다. 그런 탭을
   * 세워 두지 않는다. 내부 셸은 이 값과 무관하게 언제나 그린다 — 거기가 쿼터를 **만드는**
   * 자리라 없을 때 감추면 만들 길이 사라진다. 기본값이 true 인 것도 그래서다(주지 않으면
   * 종전대로 선다).
   */
  hasQuota?: boolean;
}

/**
 * 현황 콘솔 상단 탭 스트립.
 *
 * - "실사 현황" trigger hover/click → `응답 현황` / `응답 내역` / `척도 평균`(게스트 제외) 드롭다운
 * - "진척 보고" 는 단일 페이지 링크 (`/operations/report`)
 * - "조사 대상" trigger hover/click → `조사 대상 목록` / `조사 대상 업로드` / `컬럼 설정` / `결과코드 설정` / `컨택원 관리`(contacts.manage) 드롭다운
 * - "메일" trigger → `템플릿` / `단체 발송` / `비용 정산` 드롭다운 (수신거부자는 단체 발송 페이지 하단 세그먼트)
 * - "쿼터" 는 단일 페이지 링크 (`/operations/quota`) — 링크 셸에서는 「쿼터 현황」(읽기 전용 현황판)이고
 *   쿼터가 없는 설문에서는 서지 않는다
 * - "문자" trigger → `템플릿` / `단체 발송` / `문자 수신거부` 드롭다운 — 내부 셸 + 메일 탭과 같은 칸(`mail.view`)
 * - "문항 수요" 는 조사표가 붙은 설문에서만 나타난다 — 다른 설문에서는 쓸 일이 없는 탭이다
 * - shadcn NavigationMenu primitive 가 hover/click/키보드 표준을 처리하며
 *   Trigger 의 ChevronDown 이 내장돼 있어 caret 마크업은 별도로 그리지 않는다.
 */
export function OperationsTabStrip({
  basePath,
  capabilities,
  internalShell = true,
  hasSurveyDocument = false,
  hasQuota = true,
}: OperationsTabStripProps) {
  const pathname = usePathname() ?? '';
  const paths = operationsPaths(basePath);
  const can = (capability: SurveyCapability) => capabilities.has(capability);

  // 요구 capability 는 leaf 페이지의 관문에서 그대로 옮긴 것이다 — 진척 보고가
  // operations.view 가 아니라 contacts.view 인 것이 특히 헷갈리는 자리다.
  const canOverview = can('operations.view');
  const canProfiles = can('responses.view');
  const canContacts = can('contacts.view');
  const canManageContacts = can('contacts.manage');
  // 외주 담당 범위 — 링크를 발급하는 사람의 일이다(ADR-0035). 컨택원을 나눌 수 있는 사내 실사원은
  // contacts.manage 는 있어도 survey.manageAccess 가 없어 이 탭을 보지 않는다. 링크 주체에게는 없는 칸이다.
  const canManageShares = can('survey.manageAccess');
  const canMail = can('mail.view');
  const overviewHref = paths.overview;
  const profilesHref = paths.profiles;
  const isOverviewActive = pathname.startsWith(overviewHref);
  const isProfilesActive = pathname.startsWith(profilesHref);
  const scaleMeanHref = paths.scaleMean;
  const isScaleMeanActive = pathname.startsWith(scaleMeanHref);
  const isFieldworkActive = isOverviewActive || isProfilesActive || isScaleMeanActive;

  const contactsHref = paths.contacts;
  const contactsUploadHref = paths.contactsUpload;
  const contactsColumnsHref = paths.contactsColumns;
  const contactsResultCodesHref = paths.contactsResultCodes;
  const contactsAssignmentsHref = paths.contactsAssignments;
  const contactsSharesHref = paths.contactsShares;
  const isContactsRootActive =
    pathname === contactsHref ||
    (pathname.startsWith(`${contactsHref}/`) &&
     !pathname.startsWith(contactsUploadHref) &&
     !pathname.startsWith(contactsColumnsHref) &&
     !pathname.startsWith(contactsResultCodesHref) &&
     !pathname.startsWith(contactsAssignmentsHref) &&
     !pathname.startsWith(contactsSharesHref));
  const isContactsUploadActive = pathname.startsWith(contactsUploadHref);
  const isContactsColumnsActive = pathname.startsWith(contactsColumnsHref);
  const isContactsResultCodesActive = pathname.startsWith(contactsResultCodesHref);
  const isContactsAssignmentsActive = pathname.startsWith(contactsAssignmentsHref);
  const isContactsSharesActive = pathname.startsWith(contactsSharesHref);
  const isContactsActive =
    isContactsRootActive ||
    isContactsUploadActive ||
    isContactsColumnsActive ||
    isContactsResultCodesActive ||
    isContactsAssignmentsActive ||
    isContactsSharesActive;

  const mailCampaignsHref = paths.mailCampaigns;
  const mailTemplatesHref = paths.mailTemplates;
  // 비용 정산은 인스턴스 전체 단위라 글로벌 페이지로 라우팅.
  const mailCostHref = mailCostPath();
  const isMailCampaignsActive = pathname.startsWith(mailCampaignsHref);
  const isMailTemplatesActive = pathname.startsWith(mailTemplatesHref);
  const isMailActive = isMailCampaignsActive || isMailTemplatesActive;

  // 문자는 메일 탭의 칸을 함께 쓴다(2026-12-04) — 보기 mail.view · 쓰기 mail.send. 내부 셸에만 선다(링크 트리에 화면이 없다).
  const canSms = internalShell && canMail;
  const isSmsTemplatesActive = pathname.startsWith(paths.smsTemplates);
  const isSmsCampaignsActive = pathname.startsWith(paths.smsCampaigns);
  const isSmsActive = pathname.startsWith(paths.sms);

  const reportHref = paths.report;
  const isReportActive = pathname.startsWith(reportHref);

  const quotaHref = paths.quota;
  const isQuotaActive = pathname.startsWith(quotaHref);

  const demandHref = paths.demand;
  const isDemandActive = pathname.startsWith(demandHref);

  return (
    <InternalShellContext.Provider value={internalShell}>
    <div className="border-b border-gray-200 bg-white">
      <NavigationMenu className="mx-auto max-w-7xl justify-start px-6">
        <NavigationMenuList
          aria-label="현황 콘솔 메뉴"
          className="justify-start gap-1"
        >
          {(canOverview || canProfiles) && (
          <NavigationMenuItem>
            <NavigationMenuTrigger
              className={cn(
                'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors hover:bg-transparent data-[popup-open]:bg-transparent',
                isFieldworkActive
                  ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900',
              )}
            >
              실사 현황
            </NavigationMenuTrigger>
            <NavigationMenuContent className="min-w-[180px] p-1">
              {canOverview && (
                <SubLink href={overviewHref} active={isOverviewActive}>
                  응답 현황
                </SubLink>
              )}
              {canProfiles && (
                <SubLink href={profilesHref} active={isProfilesActive}>
                  응답 내역
                </SubLink>
              )}
              {/* 척도 평균은 내부 담당자용 집계 — 내부 콘솔에만 있다(쿼터·문항 수요와 같은 축) */}
              {internalShell && canOverview && (
                <SubLink href={scaleMeanHref} active={isScaleMeanActive}>
                  척도 평균
                </SubLink>
              )}
            </NavigationMenuContent>
          </NavigationMenuItem>
          )}

          {canContacts && (
          <NavigationMenuItem>
            <Link
              href={reportHref}
              aria-current={isReportActive ? 'page' : undefined}
              className={cn(
                'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors',
                isReportActive
                  ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900',
              )}
            >
              진척 보고
              {internalShell && <LinkPendingIndicator className="text-blue-600" />}
            </Link>
          </NavigationMenuItem>
          )}

          {(canContacts || canManageContacts) && (
          <NavigationMenuItem>
            <NavigationMenuTrigger
              className={cn(
                'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors hover:bg-transparent data-[popup-open]:bg-transparent',
                isContactsActive
                  ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900',
              )}
            >
              조사 대상
            </NavigationMenuTrigger>
            <NavigationMenuContent className="min-w-[180px] p-1">
              {canContacts && (
                <SubLink href={contactsHref} active={isContactsRootActive}>
                  조사 대상 목록
                </SubLink>
              )}
              {canManageContacts && (
                <>
                  <SubLink href={contactsUploadHref} active={isContactsUploadActive}>
                    조사 대상 업로드
                  </SubLink>
                  <SubLink href={contactsColumnsHref} active={isContactsColumnsActive}>
                    컬럼 설정
                  </SubLink>
                  <SubLink href={contactsResultCodesHref} active={isContactsResultCodesActive}>
                    결과코드 설정
                  </SubLink>
                  {/* 컨택원은 내부 실사 운영 도구 — contacts.manage 는 내부 계정만 가진다 */}
                  <SubLink href={contactsAssignmentsHref} active={isContactsAssignmentsActive}>
                    컨택원 관리
                  </SubLink>
                </>
              )}
              {canManageShares && (
                <SubLink href={contactsSharesHref} active={isContactsSharesActive}>
                  외주 담당 범위
                </SubLink>
              )}
            </NavigationMenuContent>
          </NavigationMenuItem>
          )}

          {canMail && (
          <NavigationMenuItem>
            <NavigationMenuTrigger
              className={cn(
                'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors hover:bg-transparent data-[popup-open]:bg-transparent',
                isMailActive
                  ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900',
              )}
            >
              메일
            </NavigationMenuTrigger>
            <NavigationMenuContent className="min-w-[180px] p-1">
              <SubLink href={mailTemplatesHref} active={isMailTemplatesActive}>
                템플릿
              </SubLink>
              <SubLink href={mailCampaignsHref} active={isMailCampaignsActive}>
                단체 발송
              </SubLink>
              {internalShell && (
                <SubLink href={mailCostHref} active={false}>
                  비용 정산
                </SubLink>
              )}
            </NavigationMenuContent>
          </NavigationMenuItem>
          )}

          {canSms && (
          <NavigationMenuItem>
            <NavigationMenuTrigger
              className={cn(
                'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors hover:bg-transparent data-[popup-open]:bg-transparent',
                isSmsActive
                  ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                  : 'border-transparent text-slate-500 hover:text-slate-900',
              )}
            >
              문자
            </NavigationMenuTrigger>
            <NavigationMenuContent className="min-w-[180px] p-1">
              <SubLink href={paths.smsTemplates} active={isSmsTemplatesActive}>
                템플릿
              </SubLink>
              <SubLink href={paths.smsCampaigns} active={isSmsCampaignsActive}>
                단체 발송
              </SubLink>
              {/* 문자 수신거부 번호는 전사 공통이라 설문 밖 내부 페이지로 간다. */}
              <SubLink href={smsOptoutPath()} active={false}>
                문자 수신거부
              </SubLink>
            </NavigationMenuContent>
          </NavigationMenuItem>
          )}

          {internalShell && canOverview && hasSurveyDocument && (
            <NavigationMenuItem>
              <Link
                href={demandHref}
                aria-current={isDemandActive ? 'page' : undefined}
                className={cn(
                  'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors',
                  isDemandActive
                    ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                    : 'border-transparent text-slate-500 hover:text-slate-900',
                )}
              >
                문항 수요
                <LinkPendingIndicator className="text-blue-600" />
              </Link>
            </NavigationMenuItem>
          )}

          {canOverview && (internalShell || hasQuota) && (
            <NavigationMenuItem>
              <Link
                href={quotaHref}
                aria-current={isQuotaActive ? 'page' : undefined}
                className={cn(
                  'flex h-auto items-center gap-1 rounded-none border-b-2 bg-transparent px-4 py-3 text-sm transition-colors',
                  isQuotaActive
                    ? 'border-blue-600 font-semibold text-blue-600 hover:text-blue-600'
                    : 'border-transparent text-slate-500 hover:text-slate-900',
                )}
              >
                {internalShell ? '쿼터' : '쿼터 현황'}
                {internalShell && <LinkPendingIndicator className="text-blue-600" />}
              </Link>
            </NavigationMenuItem>
          )}
        </NavigationMenuList>
      </NavigationMenu>
    </div>
    </InternalShellContext.Provider>
  );
}

interface SubLinkProps {
  href: string;
  active: boolean;
  children: React.ReactNode;
}

/**
 * 펼침 메뉴 안의 탭 링크. 누른 자리 표시(A안)는 내부 콘솔에서만 — 외부 링크 콘솔(`/fw`)은 이번 범위 밖이라 그대로다
 * (화면 사이 이동 로딩 그릴링 Q1). 메뉴가 닫혀 표시가 안 보여도 본문 뼈대(operations 로딩 경계)가 진행을 알린다.
 */
function SubLink({ href, active, children }: SubLinkProps) {
  const internalShell = useContext(InternalShellContext);
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex items-center justify-between gap-2 rounded px-3 py-2 text-sm',
        active ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-700 hover:bg-slate-50',
      )}
    >
      {children}
      {internalShell && <LinkPendingIndicator className="text-blue-600" />}
    </Link>
  );
}

/** 이 탭 줄이 내부 콘솔에 서 있는가 — 펼침 메뉴 속 링크까지 prop 을 일일이 내리지 않으려고. */
const InternalShellContext = createContext(false);

