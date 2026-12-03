import 'server-only';

import { and, desc, eq, gte, isNotNull, isNull, max, sql } from 'drizzle-orm';

import { db } from '@/db';
import { surveys, users } from '@/db/schema';
import { mailCampaigns, mailRecipients, mailTemplates } from '@/db/schema/mail';
import { splitEmailAddresses } from '@/lib/mail/split-email-addresses';

import { collectReplyAddresses } from '../domain/reply-forward';

/**
 * 회신 주소 조회 (DB 읽기 전용) — 회신 전달이 「어느 회신 주소로 넘길지」를 찾는 자리.
 *
 * 전달 주소는 여기서 읽은 값, 곧 우리 DB 에 적힌 회신 주소에서만 나온다. 받은 메일의 어떤 값도
 * 전달 주소가 되지 않는다(릴레이 악용 방지) — 새 조회를 더할 때도 이 성질을 지킬 것.
 *
 * **회신 주소 칸을 비워 둔 회차·템플릿도 후보를 낸다.** 비운 회차는 발송할 때 설문 소유자 이메일이
 * 메일의 회신 주소로 들어간다(`reply-to` 의 `resolveSendReplyTo`). 그 값은 회차가 아니라 수신자의
 * 발송 스냅샷(`send_payload_snapshot.replyTo`)에 남으므로 거기서 읽는다 — 응답자가 실제로 받은 메일의
 * 회신 주소다. 비운 템플릿은 테스트 발송이 같은 함수로 「지금 소유자」를 넣으므로 그 설문의 현재 소유자
 * 이메일을 읽는다. 이 둘을 읽지 않으면 비운 회차에 보낸 사람 주소로 온 답장이 소유자에게 가지 않고,
 * 같은 계정의 다른 설문 회신 주소로 새거나 「쓴 적 없는 계정」으로 버려진다(2026-12-03).
 */

/**
 * 수신자 한 줄이 실제로 받은 메일의 회신 주소 — 회차에 적힌 값, 비었으면 발송 스냅샷의 값.
 * 아직 보내지 않은 수신자는 스냅샷이 없어 회차 값만 남는다.
 */
const recipientReplyToSql = sql<string | null>`coalesce(
  nullif(btrim(${mailCampaigns.replyToSnapshot}), ''),
  nullif(btrim(${mailRecipients.sendPayloadSnapshot} ->> 'replyTo'), '')
)`;

/** 회차의 회신 주소 칸이 비었는가. */
const campaignReplyToBlankSql = sql`nullif(btrim(${mailCampaigns.replyToSnapshot}), '') is null`;

/**
 * 주소를 찾은 방법 — 응답자 주소가 걸린 발송 회차의 회신 주소 / 그 계정의 발송 회차 회신 주소 전부 /
 * 그 계정을 쓰는 템플릿의 회신 주소.
 */
export type ReplyAddressSource = 'respondent' | 'campaign' | 'template';

export interface AccountReplyAddresses {
  /** null = 쓴 적 없는 보낸이 계정(전달 주소 없음). */
  source: Exclude<ReplyAddressSource, 'respondent'> | null;
  /** 전달 주소 후보 — 최근 것부터, 대소문자 무시 중복 없이, 발송 전용 도메인 주소 제외. */
  addresses: string[];
}

export interface RespondentReplyAddress {
  /** null = 그 계정의 수신자 기록에 응답자 주소가 없다(호출부가 계정 기준으로 물러난다). */
  source: 'respondent' | null;
  /** 응답자 주소에 가장 최근에 보낸 발송 회차의 회신 주소 — 한 회차의 것만. */
  addresses: string[];
}

/** 응답자 주소 후보 수신자를 한 번에 읽는 줄 수. */
const RESPONDENT_PAGE_SIZE = 200;
/** 후보를 읽는 쪽 수 상한 — 넘으면 못 찾은 것으로 보고 계정 기준으로 물러난다. */
const RESPONDENT_MAX_PAGES = 25;

/**
 * 응답자 주소 기준 전달 주소 — 같은 보낸이 계정이 설문마다 다른 회신 주소를 쓸 때 한 곳만 고른다.
 *
 * 그 계정의 발송 회차(단체·단건·대체 발송·테스트 회차, 보관된 회차, 실/테스트 파티션 전부, 기간 제한 없음) 수신자
 * 가운데 발송 스냅샷 주소에 응답자 주소가 들어 있는 것을 최근에 보낸 순으로 훑어, 처음 걸린 수신자가 받은 회신 주소를
 * 돌려준다 — 회차의 회신 주소, 비었으면 그 수신자의 발송 스냅샷 회신 주소(소유자 이메일). 둘 다 없거나 발송 전용
 * 도메인뿐인 수신자는 건너뛰고 다음으로 최근 것을 본다.
 *
 * 비교는 두 단계다. SQL 은 후보를 좁히기만 한다(공백을 지운 스냅샷에 응답자 주소가 글자 그대로 들어 있는가 —
 * 부분 문자열도 걸린다). 판정은 발송 때와 같은 주소 나누기 규칙으로 칸을 나눠 **주소 하나하나와 정확히**(대소문자 무시)
 * 한다 — 그래서 `kim@x.com` 이 `akim@x.com` 수신자에 걸리지 않는다. 주소 나누기 규칙을 SQL 로 옮기지 말 것.
 *
 * @param senderAccount 보낸이 계정 — 대소문자 무시.
 * @param respondentAddress 답장을 보낸 주소. 여기서 읽는 재료일 뿐 전달 주소가 되지 않는다.
 */
export async function findReplyAddressByRespondent(
  senderAccount: string,
  respondentAddress: string,
  options: { sendDomain: string },
): Promise<RespondentReplyAddress> {
  const notFound: RespondentReplyAddress = { source: null, addresses: [] };
  const account = senderAccount.trim().toLowerCase();
  const respondent = respondentAddress.trim().toLowerCase();
  if (!account || !respondent.includes('@')) return notFound;

  for (let page = 0; page < RESPONDENT_MAX_PAGES; page += 1) {
    const rows = await db
      .select({ email: mailRecipients.emailSnapshot, replyTo: recipientReplyToSql })
      .from(mailRecipients)
      .innerJoin(mailCampaigns, eq(mailRecipients.campaignId, mailCampaigns.id))
      .where(
        and(
          sql`lower(${mailCampaigns.fromLocalSnapshot}) = ${account}`,
          sql`${recipientReplyToSql} is not null`,
          // LIKE 가 아니라 strpos — 주소에 흔한 `_`·`%` 가 와일드카드로 읽히지 않는다.
          sql`strpos(regexp_replace(lower(${mailRecipients.emailSnapshot}), '\\s+', '', 'g'), ${respondent}) > 0`,
        ),
      )
      // 보낸 수신자가 먼저(보낸 시각 최근순), 아직 안 보낸 수신자는 그 뒤(만든 시각 최근순).
      .orderBy(
        sql`${mailRecipients.sentAt} desc nulls last`,
        desc(mailRecipients.createdAt),
        desc(mailRecipients.id),
      )
      .limit(RESPONDENT_PAGE_SIZE)
      .offset(page * RESPONDENT_PAGE_SIZE);

    for (const row of rows) {
      const sentTo = splitEmailAddresses(row.email ?? '');
      if (!sentTo.some((address) => address.toLowerCase() === respondent)) continue;
      const addresses = collectReplyAddresses([row.replyTo], options.sendDomain);
      if (addresses.length > 0) return { source: 'respondent', addresses };
    }
    if (rows.length < RESPONDENT_PAGE_SIZE) break;
  }
  return notFound;
}

/** 계정 기준으로 볼 발송 회차의 기간. */
const ACCOUNT_LOOKBACK_YEARS = 1;
/** 서로 다른 회신 주소 값을 읽는 상한 — 한 통의 수신자 상한(50)보다 넉넉히 읽고 규칙이 자른다. */
const DISTINCT_REPLY_LIMIT = 200;

/**
 * 보낸이 계정 기준 전달 주소 — 발송 회차의 회신 주소 ∪ 템플릿의 회신 주소.
 *
 * 그 계정으로 최근 1년 안에 만든 발송 회차(단체·단건·대체 발송·테스트 회차, 보관된 회차, 실/테스트 파티션 전부)의
 * 회신 주소 스냅샷(비운 회차는 수신자들이 받은 발송 스냅샷의 회신 주소)에, 그 계정을 쓰는 삭제되지 않은 템플릿의
 * 회신 주소(비웠으면 그 설문의 지금 소유자 이메일)를 합친다(중복 없이, 회차 것이 앞).
 * 회차가 있다고 템플릿을 건너뛰지 않는다 — 같은 계정으로 새 설문의 템플릿을 만들어 「테스트 발송」만 한 단계에서는
 * 그 회신 주소가 어느 회차에도 없어, 답장이 옛 설문 담당자에게만 가고 새 담당자는 받지 못한다.
 * 발송 전용 도메인의 주소는 후보가 아니다 — 소유자가 없는 설문의 발송은 보낸 사람 주소를 회신 주소로 썼다.
 *
 * `source` 는 회차의 회신 주소가 하나라도 있으면 `campaign`, 템플릿에서만 나왔으면 `template` 이다.
 *
 * @param senderAccount 보낸이 계정 — 소문자로 넘길 것(대소문자 무시 비교).
 */
export async function loadAccountReplyAddresses(
  senderAccount: string,
  options: { sendDomain: string; now?: Date },
): Promise<AccountReplyAddresses> {
  const account = senderAccount.trim().toLowerCase();
  if (!account) return { source: null, addresses: [] };

  const since = new Date(options.now ?? new Date());
  since.setFullYear(since.getFullYear() - ACCOUNT_LOOKBACK_YEARS);

  const campaignLastAt = max(mailCampaigns.createdAt);
  const campaignRows = await db
    .select({ replyTo: mailCampaigns.replyToSnapshot, lastAt: campaignLastAt })
    .from(mailCampaigns)
    .where(
      and(
        sql`lower(${mailCampaigns.fromLocalSnapshot}) = ${account}`,
        gte(mailCampaigns.createdAt, since),
        isNotNull(mailCampaigns.replyToSnapshot),
        sql`btrim(${mailCampaigns.replyToSnapshot}) <> ''`,
      ),
    )
    .groupBy(mailCampaigns.replyToSnapshot)
    .orderBy(desc(campaignLastAt))
    .limit(DISTINCT_REPLY_LIMIT);

  // 회신 주소를 비운 회차 — 수신자가 실제로 받은 회신 주소(발송 스냅샷). 보낸 수신자만 값이 있다.
  // 수신자는 (campaign_id, …) 유일 인덱스의 앞 칸으로 찾으므로 비운 회차의 수신자만 읽는다.
  const blankLastAt = max(mailCampaigns.createdAt);
  const blankReplyTo = sql<string | null>`nullif(btrim(${mailRecipients.sendPayloadSnapshot} ->> 'replyTo'), '')`;
  const blankCampaignRows = await db
    .select({ replyTo: blankReplyTo, lastAt: blankLastAt })
    .from(mailRecipients)
    .innerJoin(mailCampaigns, eq(mailRecipients.campaignId, mailCampaigns.id))
    .where(
      and(
        sql`lower(${mailCampaigns.fromLocalSnapshot}) = ${account}`,
        gte(mailCampaigns.createdAt, since),
        campaignReplyToBlankSql,
        sql`${blankReplyTo} is not null`,
      ),
    )
    .groupBy(blankReplyTo)
    .orderBy(desc(blankLastAt))
    .limit(DISTINCT_REPLY_LIMIT);

  // 템플릿 — 회신 주소를 비웠으면 그 설문의 지금 소유자 이메일(테스트 발송이 넣는 값과 같다).
  const templateReplyTo = sql<string | null>`coalesce(
    nullif(btrim(${mailTemplates.replyTo}), ''),
    nullif(btrim(${users.email}), '')
  )`;
  const templateLastAt = max(mailTemplates.updatedAt);
  const templateRows = await db
    .select({ replyTo: templateReplyTo })
    .from(mailTemplates)
    .leftJoin(surveys, eq(surveys.id, mailTemplates.surveyId))
    .leftJoin(users, eq(users.id, surveys.ownerUserId))
    .where(
      and(
        sql`lower(${mailTemplates.fromLocal}) = ${account}`,
        isNull(mailTemplates.deletedAt),
        sql`${templateReplyTo} is not null`,
      ),
    )
    .groupBy(templateReplyTo)
    .orderBy(desc(templateLastAt))
    .limit(DISTINCT_REPLY_LIMIT);

  // 적힌 회신 주소와 비운 회차의 발송 값을 최근 회차 순으로 한 줄에 세운다.
  const campaignReplies = [...campaignRows, ...blankCampaignRows]
    .sort((a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0))
    .map((row) => row.replyTo);

  const fromCampaigns = collectReplyAddresses(campaignReplies, options.sendDomain);
  // 회차 것을 앞에 두고 한 번에 정리한다 — 대소문자만 다른 주소는 먼저 온(회차) 표기가 남는다.
  const addresses = collectReplyAddresses(
    [...campaignReplies, ...templateRows.map((row) => row.replyTo)],
    options.sendDomain,
  );
  if (addresses.length === 0) return { source: null, addresses: [] };
  return { source: fromCampaigns.length > 0 ? 'campaign' : 'template', addresses };
}
