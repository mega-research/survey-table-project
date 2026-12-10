/**
 * 명단 업로드가 새로 만드는 기본 스킴의 「문자」 열 — 실 DB (PRD 「이 PRD 가 정한 것」 8).
 * 새로 만드는 기본 스킴에는 보이는 상태로 넣는다(기존 설문은 읽을 때 숨긴 상태로 끼운다 — 정규화 단위 테스트).
 *
 * 실행: RUN_REALDB=1 DATABASE_URL=<전용 DB> pnpm exec vitest run <이 파일>. 일반 pnpm test 에서는 스킵된다.
 */
import ExcelJS from 'exceljs';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('@/lib/auth/external-viewer', () => ({ isExternalViewer: () => Promise.resolve(false) }));

import { db } from '@/db';
import { surveys } from '@/db/schema';
import { ingestContactUpload } from '@/server/contacts/services/contact-uploads';

const dbUrl = process.env['DATABASE_URL'] ?? '';
const isLocalDb = dbUrl.includes('127.0.0.1') || dbUrl.includes('localhost');
const run = process.env['RUN_REALDB'] === '1' && isLocalDb ? describe : describe.skip;

run('명단 업로드 기본 스킴의 「문자」 열 (실 DB)', () => {
  let surveyId = '';

  afterAll(async () => {
    if (surveyId) await db.delete(surveys).where(eq(surveys.id, surveyId));
  });

  it('새 스킴에 「링크 클릭」 다음 보이는 상태로 들어간다', async () => {
    const [survey] = await db
      .insert(surveys)
      .values({ title: '문자-열-업로드-테스트' })
      .returning({ id: surveys.id });
    surveyId = survey!.id;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['회사']);
    ws.addRow(['A']);
    const file = new File([await wb.xlsx.writeBuffer()], 'contacts.xlsx');

    await ingestContactUpload({
      surveyId,
      file,
      mapping: { systemFields: {}, selectedAttrsKeys: ['회사'], headerRow: 1, sheetName: 'Sheet1' },
    });

    const [row] = await db
      .select({ scheme: surveys.contactColumns })
      .from(surveys)
      .where(eq(surveys.id, surveyId));
    const columns = [...(row?.scheme?.columns ?? [])].sort((a, b) => a.order - b.order);
    expect(columns.map((c) => c.source)).toEqual([
      'system.resid',
      'attrs.회사',
      'system.contact_result',
      'system.email_count',
      'system.link_click',
      'system.sms_status',
      'system.web',
      'system.contact_owner',
    ]);
    const sms = columns.find((c) => c.source === 'system.sms_status');
    expect(sms).toMatchObject({ key: 'sms_status', label: '문자' });
    expect(sms?.hidden ?? false).toBe(false);
  });
});
