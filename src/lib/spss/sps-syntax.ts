import { VariableMeasure, VariableType } from 'sav-writer';

import type { SPSSExportColumn } from '@/lib/analytics/spss-excel-export';
import { resolveSpssDisplayFormat } from '@/lib/spss/export-metadata';
import type { SpssUserMissing } from '@/lib/spss/mean-excluded-codes';
import { buildMrsetEntries, collectMrsetEntries } from '@/lib/spss/mrsets-syntax';
import { toSavVariable } from '@/lib/spss/sav-builder';
import { assertValidSpssVarNames } from '@/lib/spss/variable-name-guard';
import type { Question } from '@/types/survey';

/**
 * SPSS 변수 사전 문법(.sps) — 엑셀 Raw Data 를 SPSS 로 읽은 데이터에 돌려 `.sav` 와 같은 상태로 만든다.
 *
 * 실무는 `.sav` 를 바로 열지 않고 엑셀을 내려받아 에디팅한 뒤 SPSS 로 읽는다. 엑셀에는 코드값과 머리글뿐이라
 * 변수 라벨·값 라벨·결측·측정수준은 이 문법이 채운다. 값은 `.sav` 와 한 출처다 — 변수마다 `toSavVariable` 을
 * 그대로 불러 문법으로 옮길 뿐이다. 복수응답 세트(MRSETS)는 `.sav` 에 쓸 수 없어 여기만 있다.
 *
 * 명령은 문항마다 따로 둔다. 엑셀에서 열을 지우거나 이름을 바꾸면 SPSS 는 그 변수를 가리키는 명령을 통째로
 * 실패시키므로, 한 명령에 여러 문항을 묶으면 지운 열 하나가 다른 문항 라벨까지 날린다. 세트도 하나씩 낸다.
 *
 * 한 줄은 256자를 넘기지 않는다(SPSS 문법 규칙 — INCLUDE·배치 실행은 넘는 글자를 자른다). 변수 목록은 접고,
 * 라벨은 SPSS 상한(변수 라벨 255바이트·값 라벨 120바이트)에서 자른다.
 */

const LINE_LIMIT = 200;
/** 라벨이 든 줄의 상한 — 이스케이프·따옴표·명령 종결 마침표까지 다 붙인 물리적 줄 길이 */
const HARD_LINE_LIMIT = 250;
const VARIABLE_LABEL_BYTES = 255;
const VALUE_LABEL_BYTES = 120;
const TITLE_COMMENT_CHARS = 60;

function clipBytes(text: string, limit: number): string {
  let out = text;
  while (Buffer.byteLength(out, 'utf8') > limit) out = out.slice(0, -1);
  return out;
}

/** 문법 문자열 리터럴 — 줄바꿈을 접고 작은따옴표를 겹친다 */
function quote(text: string, byteLimit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return `'${clipBytes(flat, byteLimit).replace(/'/g, "''")}'`;
}

/**
 * `앞머리'라벨'` 한 줄 — 라벨을 SPSS 바이트 상한에서 자른 뒤, 이스케이프한 줄 전체(끝 마침표 자리 포함)가
 * 상한을 넘으면 더 자른다. 영문 긴 제목·작은따옴표가 많은 라벨에서 닫는 따옴표가 잘리지 않게.
 */
function quotedLine(prefix: string, text: string, byteLimit: number): string {
  let flat = clipBytes(text.replace(/\s+/g, ' ').trim(), byteLimit);
  for (;;) {
    const line = `${prefix}'${flat.replace(/'/g, "''")}'`;
    if (line.length + 1 <= HARD_LINE_LIMIT || flat.length === 0) return line;
    flat = flat.slice(0, -1);
  }
}

/** 이름 목록을 줄 상한 안에서 접는다. 첫 줄은 head 로 시작하고 이어지는 줄은 들여 쓴다. */
function wrapNames(head: string, names: readonly string[]): string[] {
  const lines: string[] = [];
  let line = head;
  for (const name of names) {
    if (line.length + 1 + name.length > LINE_LIMIT && line.trim() !== head.trim()) {
      lines.push(line);
      line = `  ${name}`;
    } else {
      line = line.length === 0 ? name : `${line} ${name}`;
    }
  }
  lines.push(line);
  return lines;
}

/** `HEAD 이름들 꼬리.` — 한 줄에 들어가면 한 줄, 넘치면 이름을 접고 꼬리를 마지막 줄 뒤에 붙인다 */
function listCommand(head: string, names: readonly string[], tail: string): string[] {
  const single = `${head} ${names.join(' ')} ${tail}`;
  if (single.length <= LINE_LIMIT) return [`${single}.`];
  return terminate([...wrapNames(head, names), `  ${tail}`]);
}

/** 마지막 줄 끝에 마침표 — 명령 종결 */
function terminate(lines: string[]): string[] {
  const last = lines.length - 1;
  return lines.map((line, i) => (i === last ? `${line}.` : line));
}

function valueLiteral(value: string | number): string {
  return typeof value === 'number' ? String(value) : quote(value, VALUE_LABEL_BYTES);
}

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 같은 열쇠를 가진 변수끼리 순서를 지켜 묶는다 */
function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === null) continue;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return [...groups];
}

const LEVEL_KEYWORD: Partial<Record<VariableMeasure, string>> = {
  [VariableMeasure.Nominal]: 'NOMINAL',
  [VariableMeasure.Ordinal]: 'ORDINAL',
  [VariableMeasure.Continuous]: 'SCALE',
};

interface VarInfo {
  name: string;
  label: string;
  numeric: boolean;
  valueLabels: Array<{ value: string | number; label: string }> | undefined;
  missing: SpssUserMissing | undefined;
  level: string | undefined;
  format: string | undefined;
}

function questionBlock(
  question: Question | undefined,
  infos: VarInfo[],
): string[] {
  // 명령 묶음 — 여러 줄 명령(변수 라벨·값 라벨 하나하나)은 따로, 한 줄 명령(결측·측정수준·표시 형식)은 한 묶음.
  // 묶음 사이에 빈 줄을 하나 둬 명령 경계가 마침표를 찾지 않아도 보이게 한다
  const sections: string[][] = [];
  const code = question?.questionCode?.trim();
  const title = stripHtml(question?.title ?? '').slice(0, TITLE_COMMENT_CHARS);
  // 제목이 원문 번호로 시작하면(「A2-1. …」) 문항코드를 또 붙이지 않는다
  const titled = code && !title.replace(/-/g, '_').startsWith(code) ? `${code}. ${title}` : title || code || '';
  // 주석은 줄 끝 마침표로 끝난다 — 한 줄로 두고 끝에만 마침표
  sections.push([
    `* ${titled.replace(/\.+$/, '')}.`,
    ...terminate([
      'VARIABLE LABELS',
      ...infos.map((v, i) =>
        quotedLine(`  ${i === 0 ? '' : '/'}${v.name} `, v.label, VARIABLE_LABEL_BYTES),
      ),
    ]),
  ]);

  const labelled = groupBy(infos, (v) =>
    v.valueLabels && v.valueLabels.length > 0 ? JSON.stringify(v.valueLabels) : null,
  );
  for (const [, vars] of labelled) {
    const labels = vars[0]!.valueLabels!;
    sections.push(
      terminate([
        ...wrapNames(
          'VALUE LABELS',
          vars.map((v) => v.name),
        ),
        ...labels.map((l) => quotedLine(`  ${valueLiteral(l.value)} `, l.label, VALUE_LABEL_BYTES)),
      ]),
    );
  }

  const lines: string[] = [];
  const missing = groupBy(infos, (v) => {
    if (!v.numeric || !v.missing) return null;
    if ('values' in v.missing) return `(${v.missing.values.join(', ')})`;
    const range = `${v.missing.low} THRU ${v.missing.high}`;
    return v.missing.value !== undefined ? `(${range}, ${v.missing.value})` : `(${range})`;
  });
  for (const [spec, vars] of missing)
    lines.push(...listCommand('MISSING VALUES', vars.map((v) => v.name), spec));

  const levels = groupBy(infos, (v) => (v.numeric && v.level ? v.level : null));
  for (const [level, vars] of levels)
    lines.push(...listCommand('VARIABLE LEVEL', vars.map((v) => v.name), `(${level})`));

  const formats = groupBy(infos, (v) => v.format ?? null);
  for (const [format, vars] of formats)
    lines.push(...listCommand('FORMATS', vars.map((v) => v.name), `(${format})`));
  if (lines.length > 0) sections.push(lines);

  return sections.flatMap((section, i) => (i === 0 ? section : ['', ...section]));
}

/**
 * 보기 소스 표의 선택 칸 — Raw 에는 보기 키(`option.value`)가 그대로 나간다(`buildDataRow`). 라벨도 키로 단다.
 * 키가 모두 숫자면 숫자 변수(variable-meta)라 숫자로, 아니면 글자로 — SPSS 는 변수 형식과 다른 값을 받지 않는다.
 */
function choiceTableCellLabels(col: SPSSExportColumn, numeric: boolean): VarInfo['valueLabels'] {
  const labels = (col.cellOptions ?? []).flatMap((option) => {
    const key = String(option.value ?? '').trim();
    if (!key) return [];
    return [{ value: numeric ? Number(key) : key, label: (option.label ?? '').trim() || key }];
  });
  return labels.length > 0 ? labels : undefined;
}

/**
 * 문항별 변수 사전 + 복수응답 세트. 변수가 하나도 없으면 null.
 * 변수명은 엑셀 Raw Data 3행과 같은 `spssVarName` 이다.
 */
export function generateSpssSyntax(
  columns: SPSSExportColumn[],
  questions: Question[],
): string | null {
  if (columns.length === 0) return null;
  // 잘못되거나 겹친 변수명으로 사전을 내면 엑셀에서 SPSS 가 바꾼 이름과 어긋난다 — .sav 와 같은 검사(라우트가 400)
  assertValidSpssVarNames(columns);
  const questionMap = new Map(questions.map((q) => [q.id, q]));

  // 복수응답 변수의 값 라벨은 .sav 의 「선택」 대신 보기 글자로 — 세트 하나짜리(보기 하나짜리 체크 칸)도 같다
  const mrValueLabels = new Map<string, Array<{ value: number; label: string }>>();
  for (const entry of collectMrsetEntries(columns, questions))
    for (const name of entry.variables)
      if (entry.categories.length > 0) mrValueLabels.set(name, entry.categories);

  const infos = columns.map((col): VarInfo & { questionId: string } => {
    const question = questionMap.get(col.questionId);
    const v = toSavVariable(col, question, 0, col.spssVarName, (id) => questionMap.get(id));
    // 값은 .sav 가 아니라 Raw 엑셀의 값을 설명해야 한다. 둘이 다른 곳이 둘 있다.
    //  - 안내문 동의: Raw 는 글자 「동의」, .sav 만 숫자 1 로 바꾼다(buildSavRecords) — 엑셀에서 읽으면 문자 변수다.
    //  - 보기 소스 표의 선택 칸: Raw 값은 보기 키다 — 라벨도 키로 단다(키가 글자면 문자 변수).
    const rawIsText = col.type === 'notice-agree';
    const numeric = v.type === VariableType.Numeric && !rawIsText;
    const format = resolveSpssDisplayFormat(col, question);
    const valueLabels = rawIsText
      ? undefined
      : col.type === 'choice-table-cell'
        ? col.tableCellType === 'checkbox'
          ? undefined
          : choiceTableCellLabels(col, numeric)
        : !numeric
          ? (v.valueLabels ?? []).some((l) => typeof l.value === 'number')
            ? undefined
            : v.valueLabels
          : (mrValueLabels.get(col.spssVarName) ?? v.valueLabels);
    return {
      questionId: col.questionId,
      name: col.spssVarName,
      label: v.label,
      numeric,
      valueLabels,
      missing: numeric ? v.missing : undefined,
      level: numeric && v.measure !== undefined ? LEVEL_KEYWORD[v.measure] : undefined,
      format: numeric && (format.startsWith('COMMA') || format.startsWith('PCT')) ? format : undefined,
    };
  });

  // 문항 단위 묶음 — 한 문항의 변수는 이웃해 나간다(표 안 보기 그룹은 첫 칸 자리에 모인다)
  const blocks: string[][] = [];
  let current: typeof infos = [];
  for (const info of infos) {
    if (current.length > 0 && current[0]!.questionId !== info.questionId) {
      blocks.push(questionBlock(questionMap.get(current[0]!.questionId), current));
      current = [];
    }
    current.push(info);
  }
  if (current.length > 0) blocks.push(questionBlock(questionMap.get(current[0]!.questionId), current));

  const sets = buildMrsetEntries(columns, questions).map((entry) => {
    const group = quotedLine(`  /MCGROUP NAME=$${entry.name} LABEL=`, entry.label, VARIABLE_LABEL_BYTES);
    const single = `${group} VARIABLES=${entry.variables.join(' ')}`;
    if (single.length <= LINE_LIMIT) return ['MRSETS', `${single}.`];
    return terminate([
      'MRSETS',
      group,
      ...wrapNames('  VARIABLES=', entry.variables).map((line, i) =>
        i === 0 ? line.replace('  VARIABLES= ', '  VARIABLES=') : `  ${line}`,
      ),
    ]);
  });

  return [
    '* SPSS 변수 사전 - 엑셀 Raw Data 를 SPSS 로 읽은 뒤(머리글 1·2행을 지우고 3행을 변수 이름으로) 실행한다.',
    '* .sav 를 내려받아 열었다면 라벨·결측은 이미 들어 있고 복수응답 세트만 새로 생긴다.',
    '* 명령은 문항마다 따로 있다 - 엑셀에서 지운 열이 있으면 그 문항의 명령만 오류가 난다.',
    '',
    // 문항 안에도 명령 사이 빈 줄이 있으므로 문항 사이는 빈 줄 둘
    ...blocks.flatMap((block, i) => (i === 0 ? block : ['', '', ...block])),
    '',
    ...(sets.length > 0
      ? ['', '* 복수응답 세트.', ...sets.flatMap((set) => [...set, ''])]
      : []),
  ].join('\n');
}
