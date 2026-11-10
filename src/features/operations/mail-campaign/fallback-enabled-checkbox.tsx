'use client';

import { useId } from 'react';

import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

interface Props {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

/**
 * 「1순위 실패 시 다음 순위로 보내기」 — 메일 단체 발송 확인 창과 단건 발송 창이 같이 쓴다.
 * 끄면 그 회차는 반송·거부가 나도 발송 주소 순서의 다음 이메일로 한 통 더 보내지 않는다
 * (mail_campaigns.fallback_enabled). 기본은 호출부가 켜 둔다 — 건드리지 않으면 지금까지와 같다.
 */
export function FallbackEnabledCheckbox({ checked, onCheckedChange, disabled = false }: Props) {
  const id = useId();
  const descriptionId = `${id}-description`;
  return (
    <div className="flex items-start gap-2">
      {/* 여러 줄 라벨이라 체크박스는 첫 줄(20px 줄 높이) 가운데에 맞춘다 */}
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
        disabled={disabled}
        aria-describedby={descriptionId}
      />
      <div className="space-y-0.5">
        <Label htmlFor={id} className="cursor-pointer leading-5">
          1순위 실패 시 다음 순위로 보내기
        </Label>
        <p id={descriptionId} className="text-xs leading-5 text-slate-500">
          반송되거나 주소가 거부되면 발송 주소 순서의 다음 이메일로 한 통을 더 보냅니다.
        </p>
      </div>
    </div>
  );
}
