import Link from 'next/link';

import { mailCostPath, smsCostPath } from '@/utils/operations-paths';

export type BillingChannel = 'mail' | 'sms';

interface Props {
  active: BillingChannel;
}

const TABS: { channel: BillingChannel; label: string; href: () => string }[] = [
  { channel: 'mail', label: '메일', href: mailCostPath },
  { channel: 'sms', label: '문자', href: () => smsCostPath() },
];

/**
 * 「발송 비용 정산」의 메일 | 문자 탭 — 주소가 곧 탭 상태라(`?channel=sms`, 없으면 메일) 탭 위젯이 아니라
 * 페이지 이동 링크다. 지금 탭은 `aria-current="page"` 로 알리고, 글자색에 더해 밑줄로도 가른다(색만으로 가르지 않는다).
 * 밑줄은 크기를 바꾸지 않는 테두리 가상 요소라 고른 탭이 바뀌어도 글자가 흔들리지 않는다.
 */
export function BillingChannelTabs({ active }: Props) {
  return (
    <nav aria-label="발송 채널" className="mx-auto max-w-7xl px-6">
      <ul className="flex gap-1">
        {TABS.map((tab) => (
          <li key={tab.channel}>
            <Link
              href={tab.href()}
              aria-current={tab.channel === active ? 'page' : undefined}
              className="relative block px-3 py-2.5 text-sm font-medium text-gray-500 transition-colors after:absolute after:inset-x-0 after:-bottom-px after:border-b-2 after:border-transparent after:content-[''] hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-blue-500 aria-[current=page]:text-blue-600 aria-[current=page]:after:border-blue-500"
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
