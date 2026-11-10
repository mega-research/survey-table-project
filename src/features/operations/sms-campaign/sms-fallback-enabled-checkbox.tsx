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
 * 「1순위 실패 시 다음 순위로 보내기」 — 문자 회차의 스위치(sms_campaigns.fallback_enabled).
 * 메일의 같은 체크박스(`mail-campaign/fallback-enabled-checkbox`)와 뼈대 · 이름이 같고 설명만 문자의
 * 말이다. 끄면 그 회차는 없는 번호로 확정돼도 문자 발송 순서의 다음 번호로 한 통 더 보내지 않는다.
 * 기본은 호출부가 켜 둔다.
 */
export function SmsFallbackEnabledCheckbox({ checked, onCheckedChange, disabled = false }: Props) {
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
          없는 번호로 확정되면 문자 발송 순서의 다음 휴대폰 번호로 한 통을 더 보냅니다.
        </p>
      </div>
    </div>
  );
}
