'use client';

import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as z from 'zod';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { client } from '@/shared/lib/rpc';

export interface MetaFieldValues {
  name: string;
  subject: string;
  fromLocal: string;
  fromName: string;
  replyTo: string;
}

interface Props {
  surveyId: string;
  values: MetaFieldValues;
  onChange: (next: MetaFieldValues) => void;
  fromDomain: string;
}

export function MetaFields({ surveyId, values, onChange, fromDomain }: Props) {
  const set = <K extends keyof MetaFieldValues>(key: K, v: MetaFieldValues[K]) => {
    onChange({ ...values, [key]: v });
  };

  return (
    <div className="space-y-5">
      <Field label="템플릿 이름" required>
        <Input
          value={values.name}
          onChange={(e) => set('name', e.target.value)}
          placeholder="예: 한국전시산업진흥회 초대 메일"
          maxLength={100}
        />
      </Field>

      <Field label="메일 제목" required>
        <Input
          value={values.subject}
          onChange={(e) => set('subject', e.target.value)}
          placeholder="예: 해외전시회 지원사업 성과조사 안내"
          maxLength={255}
        />
      </Field>

      <Field label="보낸이 표시명" required>
        <Input
          value={values.fromName}
          onChange={(e) => set('fromName', e.target.value)}
          placeholder="예: 한국전시산업진흥회"
          maxLength={100}
        />
      </Field>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <Field label="보낸이 계정" required>
          <div className="flex items-stretch">
            <Input
              value={values.fromLocal}
              onChange={(e) => set('fromLocal', e.target.value)}
              placeholder="survey"
              maxLength={64}
              className="rounded-r-none"
            />
            <span className="flex items-center rounded-r-md border border-l-0 border-gray-200 bg-gray-50 px-3 text-sm text-gray-500">
              @{fromDomain}
            </span>
          </div>
        </Field>

        <ReplyToField
          surveyId={surveyId}
          value={values.replyTo}
          onChange={(v) => set('replyTo', v)}
        />
      </div>
    </div>
  );
}

/** 계정 확인 결과별 알림 — 저장은 막지 않는다. 등록된 활성 계정이면 null. */
export function replyToNotice(status: 'registered' | 'inactive' | 'unregistered'): string | null {
  if (status === 'inactive') {
    return '확인 필요: 활성 상태가 아닌(퇴사 등) 직원 계정의 메일입니다. 답장을 받을 사람이 맞는지 확인해 주세요. 맞으면 그대로 저장해도 됩니다.';
  }
  if (status === 'unregistered') {
    return '확인 필요: 시스템에 등록된 직원 계정의 메일이 아닙니다. 오타가 없는지 확인해 주세요. 맞으면 그대로 저장해도 됩니다.';
  }
  return null;
}

/**
 * 「답장 받을 메일」 — 적은 주소가 직원 계정 주소가 아니면 아래에 확인 알림을 띄운다(오타 방지, 저장은 막지 않음).
 * 확인은 칸을 벗어난 뒤에만 한다 — 입력 중인 주소마다 묻지 않는다. 처음 열 때 이미 적혀 있던 주소는 바로 확인한다
 * (예전에 저장한 오타도 드러나게). 칸을 다시 고치기 시작하면 확인한 주소와 달라지므로 알림을 내린다.
 */
function ReplyToField({
  surveyId,
  value,
  onChange,
}: {
  surveyId: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const noticeId = `${inputId}-notice`;
  const [checkedAddress, setCheckedAddress] = useState(() => value.trim());
  const address = checkedAddress.toLowerCase();
  const checkable = address.length > 0 && z.email().safeParse(address).success;

  const { data } = useQuery({
    queryKey: ['mail-reply-to-account', surveyId, address],
    queryFn: () => client.mail.templates.checkReplyTo({ surveyId, address }),
    enabled: checkable,
    staleTime: 5 * 60_000,
  });

  const current = value.trim().toLowerCase() === address;
  const notice = checkable && current && data ? replyToNotice(data.status) : null;

  return (
    <div className="space-y-2">
      <Label htmlFor={inputId} className="text-sm font-medium text-gray-900">
        답장 받을 메일
      </Label>
      <Input
        id={inputId}
        type="email"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => setCheckedAddress(e.target.value.trim())}
        placeholder="비워 두면 설문 소유자"
        aria-describedby={notice ? `${hintId} ${noticeId}` : hintId}
      />
      <p id={hintId} className="text-xs text-gray-500">
        비워 두면 발송 시점의 설문 소유자 이메일로 회신됩니다
      </p>
      {/* 알림은 칸을 벗어난 뒤에 나타나므로 포커스가 다른 곳에 있다 — 늘 있는 live region 이 읽어 준다. */}
      <p id={noticeId} role="status" className="text-xs text-amber-700 empty:hidden">
        {notice}
      </p>
    </div>
  );
}

function Field({
  label,
  required,
  hint,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label className="text-sm font-medium text-gray-900">
        {label}
        {required && <span className="ml-0.5 text-red-500">*</span>}
      </Label>
      {children}
      {hint && <p className="text-xs text-gray-500">{hint}</p>}
    </div>
  );
}
