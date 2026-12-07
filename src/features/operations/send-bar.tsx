'use client';

import { Button } from '@/components/ui/button';

interface Props {
  /** 지금 고른 인원 */
  count: number;
  onSend: () => void;
  disabled: boolean;
}

/**
 * 단체 발송 화면 바닥의 발송 줄 — 메일 · 문자 단체 발송이 같이 쓴다. 「발송 시작」은 확인 창을 연다.
 * 줄 너비는 위 카드들과 같은 칸에 맞춘다 — 음수 여백으로 카드보다 넓히지 않는다(2026-12-07).
 */
export function SendBar({ count, onSend, disabled }: Props) {
  return (
    <div className="sticky bottom-0 z-10 border-t border-slate-200 bg-white/80 px-6 py-4 backdrop-blur">
      <div className="flex items-center justify-between gap-4">
        <div className="text-sm text-slate-600">
          <span className="font-semibold text-blue-600">{count.toLocaleString('ko-KR')}명</span>{' '}
          발송 예정
        </div>
        <Button onClick={onSend} disabled={disabled}>
          발송 시작
        </Button>
      </div>
    </div>
  );
}
