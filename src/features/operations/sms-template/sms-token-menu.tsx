'use client';

import { useState } from 'react';

import { Tag } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@/components/ui/combobox';
import type { VariableDef } from '@/shared/contracts/template-variables';

interface Props {
  /** 일반 명단 열만 — 링크 토큰과 개인정보 열은 문자 본문에 쓸 수 없다 */
  catalog: VariableDef[];
  onPick: (key: string) => void;
}

/**
 * 본문에 넣을 명단 토큰 고르기. 메일 편집기의 변수 메뉴(`rich-text-editor/popover-variable-menu`)와 같은
 * 공식 Combobox 이고 모양만 이 화면의 버튼이다. 고르면 끼워 넣고 닫으므로 선택 상태를 남기지 않는다(value 는 늘 null).
 */
export function SmsTokenMenu({ catalog, onPick }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Combobox<VariableDef>
      items={catalog}
      value={null}
      onValueChange={(v) => {
        if (!v) return;
        onPick(v.key);
        setOpen(false);
      }}
      itemToStringLabel={(v) => `${v.key} ${v.label}`}
      open={open}
      onOpenChange={setOpen}
    >
      {/* combobox 역할은 안의 글자로 이름이 서지 않는다 — 화면 읽기 프로그램에 같은 이름을 준다 */}
      <ComboboxTrigger
        aria-label="명단 값 넣기"
        render={<Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" />}
      >
        <Tag className="mr-1 h-3.5 w-3.5" aria-hidden />
        명단 값 넣기
      </ComboboxTrigger>
      <ComboboxContent className="w-[280px]">
        <ComboboxInput showTrigger={false} placeholder="명단 열 검색..." />
        {catalog.length > 0 && <ComboboxEmpty>일치하는 열이 없습니다.</ComboboxEmpty>}
        <ComboboxList className="max-h-[280px]">
          {(v: VariableDef) => (
            <ComboboxItem key={v.key} value={v}>
              <span className="font-mono text-xs text-amber-700">{`{{${v.key}}}`}</span>
              <span className="ml-2 text-xs text-gray-500">{v.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
        {catalog.length === 0 && (
          <div className="p-4 text-center text-xs text-gray-500">
            이 설문에 등록된 명단 열이 없습니다.
            <br />
            <span className="text-gray-400">조사 대상 업로드를 먼저 해 주세요.</span>
          </div>
        )}
      </ComboboxContent>
    </Combobox>
  );
}
