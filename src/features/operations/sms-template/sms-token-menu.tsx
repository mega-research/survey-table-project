'use client';

import { useState } from 'react';

import { Tag } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { VariableDef } from '@/shared/contracts/template-variables';

interface Props {
  /** 일반 명단 열만 — 링크 토큰과 개인정보 열은 문자 본문에 쓸 수 없다 */
  catalog: VariableDef[];
  onPick: (key: string) => void;
}

/** 본문에 넣을 명단 토큰 고르기. 메일 편집기의 변수 메뉴와 같은 목록 문법이다. */
export function SmsTokenMenu({ catalog, onPick }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs">
          <Tag className="h-3.5 w-3.5" aria-hidden />
          명단 값 넣기
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] p-0" align="end">
        <Command>
          <CommandInput placeholder="명단 열 검색..." />
          <CommandList className="max-h-[280px]">
            <CommandEmpty>일치하는 열이 없습니다.</CommandEmpty>
            {catalog.length > 0 && (
              <CommandGroup heading="명단 열">
                {catalog.map((v) => (
                  <CommandItem
                    key={v.key}
                    value={`${v.key} ${v.label}`}
                    onSelect={() => {
                      onPick(v.key);
                      setOpen(false);
                    }}
                  >
                    <span className="font-mono text-xs text-amber-700">{`{{${v.key}}}`}</span>
                    <span className="ml-2 text-xs text-gray-500">{v.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {catalog.length === 0 && (
              <div className="p-4 text-center text-xs text-gray-500">
                이 설문에 등록된 명단 열이 없습니다.
                <br />
                <span className="text-gray-400">조사 대상 업로드를 먼저 해 주세요.</span>
              </div>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
