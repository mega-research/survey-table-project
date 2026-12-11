/**
 * 솔라피 API 응답 픽스처 — 게이트웨이 계약 테스트(`server/sms/services/gateway-solapi.test.ts`)의 재료.
 *
 * **전부 문서 기준 — 실측 전이다.** 계정 없이 solapi.com/developers 의 요청 · 응답 모양과 공식 SDK
 * (github.com/solapi/solapi-nodejs) 의 응답 스키마로 만들었다. 계정이 열리면 실제 응답으로 하나씩
 * 바꾸고 그 픽스처의 `basis` 를 `SOLAPI_FIXTURE_BASIS_MEASURED` 로 고친다 — 표시가 남은 픽스처가
 * 아직 문서로만 맞춘 것이다(조사 문서 `.scratch/sms-channel/research/solapi-api.md` 끝 「계정이
 * 생기면 실측할 것」).
 *
 * 번호는 전부 가짜(`010-0000-NNNN`)이고 id 는 문서 예시의 모양만 따랐다.
 */

export const SOLAPI_FIXTURE_BASIS_DOC = '문서 기준 — 실측 전';
export const SOLAPI_FIXTURE_BASIS_MEASURED = '실측';

export interface SolapiFixture<T = unknown> {
  /** 이 픽스처가 무엇에 기대는가 — 실측으로 바꾸면 `SOLAPI_FIXTURE_BASIS_MEASURED` */
  basis: typeof SOLAPI_FIXTURE_BASIS_DOC | typeof SOLAPI_FIXTURE_BASIS_MEASURED;
  /** 모양의 출처(문서 쪽 주소) */
  source: string;
  /** HTTP 상태 */
  status: number;
  /** 응답 본문 */
  body: T;
}

function doc<T>(source: string, status: number, body: T): SolapiFixture<T> {
  return { basis: SOLAPI_FIXTURE_BASIS_DOC, source, status, body };
}

export const FIXTURE_SENDER_NUMBER = '0200000000';
export const FIXTURE_GROUP_ID = 'G4V20261110120000FIXTUREGROUP001';
export const FIXTURE_RECIPIENT_A = '11111111-1111-4111-8111-111111111111';
export const FIXTURE_RECIPIENT_B = '22222222-2222-4222-8222-222222222222';
export const FIXTURE_RECIPIENT_C = '33333333-3333-4333-8333-333333333333';
export const FIXTURE_MESSAGE_A = 'M4V20261110120001FIXTUREMESSAGE0A';
export const FIXTURE_MESSAGE_B = 'M4V20261110120001FIXTUREMESSAGE0B';
export const FIXTURE_MESSAGE_C = 'M4V20261110120001FIXTUREMESSAGE0C';

/** 그룹 객체 — 만들기 · 발송 · 조회가 같은 모양을 돌려준다. */
function groupObject(over: Record<string, unknown> = {}) {
  return {
    groupId: FIXTURE_GROUP_ID,
    accountId: '24010100001234',
    apiVersion: '4',
    serviceMethod: 'MT',
    status: 'PENDING',
    sdkVersion: null,
    osPlatform: null,
    strict: false,
    prepaid: true,
    allowDuplicates: true,
    isRefunded: false,
    flagUpdated: false,
    customFields: {},
    hint: null,
    masterAccountId: null,
    dateSent: null,
    scheduledDate: null,
    dateCompleted: null,
    dateCreated: '2026-11-10T03:00:00.000Z',
    dateUpdated: '2026-11-10T03:00:00.000Z',
    count: {
      total: 0,
      sentTotal: 0,
      sentFailed: 0,
      sentSuccess: 0,
      sentPending: 0,
      sentReplacement: 0,
      refund: 0,
      registeredFailed: 0,
      registeredSuccess: 0,
    },
    countForCharge: { lms: { '82': 0 }, rcs_lms: { '82': 0 } },
    balance: { requested: 0, replacement: 0, additional: 0, refund: 0, sum: 0 },
    point: { requested: 0, replacement: 0, additional: 0, refund: 0, sum: 0 },
    app: { appId: null, version: null, profit: {} },
    log: [{ createAt: '2026-11-10T03:00:00.000Z', message: '메시지 그룹이 생성되었습니다.' }],
    price: { '82': { lms: 50 } },
    ...over,
  };
}

const GROUP_DOC = 'https://solapi.com/developers/api/msg-groups';

/** `POST /messages/v4/groups` */
export const groupCreated = doc(
  'https://solapi.com/developers/api/msg-groups-createMessageGroup',
  200,
  groupObject(),
);

/** `PUT /messages/v4/groups/:groupId/messages` — 둘 받아들이고 하나는 접수 단계에서 거부 */
export const messagesAdded = doc('https://solapi.com/developers/api/msg-groups-addGroupMessages', 200, {
  errorCount: 1,
  resultList: [
    {
      to: '01000000001',
      from: FIXTURE_SENDER_NUMBER,
      type: 'LMS',
      country: '82',
      messageId: FIXTURE_MESSAGE_A,
      statusCode: '2000',
      statusMessage: '정상 접수(이통사로 접수 예정) ',
      accountId: '24010100001234',
      customFields: { recipientId: FIXTURE_RECIPIENT_A },
    },
    {
      to: '01000000002',
      from: FIXTURE_SENDER_NUMBER,
      type: 'LMS',
      country: '82',
      messageId: FIXTURE_MESSAGE_B,
      statusCode: '2000',
      statusMessage: '정상 접수(이통사로 접수 예정) ',
      accountId: '24010100001234',
      customFields: { recipientId: FIXTURE_RECIPIENT_B },
    },
    {
      to: '01000000003',
      from: FIXTURE_SENDER_NUMBER,
      type: 'LMS',
      country: '82',
      messageId: FIXTURE_MESSAGE_C,
      statusCode: '1062',
      statusMessage: '발신번호 미등록',
      accountId: '24010100001234',
      customFields: { recipientId: FIXTURE_RECIPIENT_C },
    },
  ],
});

/**
 * 같은 응답인데 `customFields` 가 없다 — 문서의 응답 필드 목록에는 `customFields` 가 없고 SDK 스키마는
 * 선택 필드로 둔다. 어느 쪽이 실제인지는 실측 전이다.
 */
export const messagesAddedWithoutCustomFields = doc(
  'https://solapi.com/developers/api/msg-groups-addGroupMessages',
  200,
  {
    errorCount: 0,
    resultList: messagesAdded.body.resultList.slice(0, 2).map((row) => {
      const { customFields: _customFields, ...rest } = row;
      return rest;
    }),
  },
);

/** `POST /messages/v4/groups/:groupId/send` — 발송 요청이 받아들여진 그룹 */
export const groupSent = doc(
  'https://solapi.com/developers/api/msg-groups-sendGroupMessage',
  200,
  groupObject({
    status: 'SENDING',
    dateSent: '2026-11-10T03:00:05.000Z',
    count: {
      total: 2,
      sentTotal: 0,
      sentFailed: 0,
      sentSuccess: 0,
      sentPending: 2,
      sentReplacement: 0,
      refund: 0,
      registeredFailed: 1,
      registeredSuccess: 2,
    },
    countForCharge: { lms: { '82': 2 }, rcs_lms: { '82': 0 } },
    balance: { requested: 100, replacement: 0, additional: 0, refund: 0, sum: 100 },
  }),
);

/** `GET /messages/v4/groups/:groupId` — 아직 발송 전 */
export const groupPending = doc(GROUP_DOC, 200, groupObject());

/** `GET /messages/v4/groups/:groupId` — 끝난 그룹. 캐시 90원 + 포인트 45원이 나갔다 */
export const groupCompleted = doc(
  GROUP_DOC,
  200,
  groupObject({
    status: 'COMPLETE',
    dateSent: '2026-11-10T03:00:05.000Z',
    dateCompleted: '2026-11-10T03:05:00.000Z',
    count: {
      total: 3,
      sentTotal: 3,
      sentFailed: 1,
      sentSuccess: 2,
      sentPending: 0,
      sentReplacement: 0,
      refund: 1,
      registeredFailed: 0,
      registeredSuccess: 3,
    },
    balance: { requested: 135, replacement: 0, additional: 0, refund: 45, sum: 90 },
    point: { requested: 45, replacement: 0, additional: 0, refund: 0, sum: 45 },
  }),
);

/** 접수 실패로 남은 그룹 — 발송 요청이 받아들여지지 않았다 */
export const groupFailed = doc(GROUP_DOC, 200, groupObject({ status: 'FAILED' }));

/** 조회 응답의 메시지 한 건 */
function storedMessage(over: Record<string, unknown>) {
  return {
    groupId: FIXTURE_GROUP_ID,
    accountId: '24010100001234',
    from: FIXTURE_SENDER_NUMBER,
    text: '안내 본문',
    subject: '안내 제목',
    country: '82',
    imageId: null,
    status: 'COMPLETE',
    reason: null,
    networkCode: null,
    networkName: 'ETC',
    replacement: false,
    replacements: [],
    autoTypeDetect: false,
    unavailableSenderNumber: false,
    resendCount: 0,
    queues: [],
    currentQueue: null,
    dateProcessed: '2026-11-10T03:00:08.000Z',
    dateReported: '2026-11-10T03:00:09.000Z',
    dateReceived: '2026-11-10T03:00:10.000Z',
    dateCreated: '2026-11-10T03:00:06.000Z',
    dateUpdated: '2026-11-10T03:00:10.000Z',
    log: [],
    kakaoOptions: null,
    naverOptions: null,
    rcsOptions: null,
    ...over,
  };
}

const LIST_DOC = 'https://solapi.com/developers/api/msg-groups-getGroupMessageList';

/** `GET /messages/v4/groups/:groupId/messages` — 발송 전 그룹(넣은 메시지 확인). 다음 쪽이 있다 */
export const groupMessagesFirstPage = doc(LIST_DOC, 200, {
  startKey: null,
  nextKey: FIXTURE_MESSAGE_B,
  limit: 500,
  messageList: {
    [FIXTURE_MESSAGE_A]: storedMessage({
      messageId: FIXTURE_MESSAGE_A,
      to: '01000000001',
      type: 'LMS',
      status: 'PENDING',
      statusCode: '2000',
      customFields: { recipientId: FIXTURE_RECIPIENT_A },
    }),
  },
});

/** 다음 쪽 — 마지막 쪽은 `nextKey` 가 없다 */
export const groupMessagesLastPage = doc(LIST_DOC, 200, {
  startKey: FIXTURE_MESSAGE_B,
  limit: 500,
  messageList: {
    [FIXTURE_MESSAGE_B]: storedMessage({
      messageId: FIXTURE_MESSAGE_B,
      to: '01000000002',
      type: 'LMS',
      status: 'PENDING',
      statusCode: '2000',
      customFields: { recipientId: FIXTURE_RECIPIENT_B },
    }),
  },
});

/**
 * 결과가 나온 그룹 — 받은 방식 정규화의 재료.
 *  - LMS 로 보내 받음 · RCS LMS 로 보내 RCS 로 받음 · RCS LMS 로 보냈으나 LMS 로 대체돼 받음(`replacement`)
 *  - `replacement` 가 0/1 로 오는 경우(SDK 가 정규화하는 모양) · 없는 번호 실패 · 아직 결과 없음
 *  - 우리 식별자가 없는 메시지(콘솔에서 손으로 넣은 것 등)
 * 대체 발송된 메시지가 원래 메시지와 같은 레코드인지는 문서에 없다(실측 항목 1).
 */
export const groupMessagesSettled = doc(LIST_DOC, 200, {
  startKey: null,
  nextKey: null,
  limit: 500,
  messageList: {
    M4VLMSDELIVERED: storedMessage({
      messageId: 'M4VLMSDELIVERED',
      to: '01000000001',
      type: 'LMS',
      statusCode: '4000',
      customFields: { recipientId: FIXTURE_RECIPIENT_A },
    }),
    M4VRCSDELIVERED: storedMessage({
      messageId: 'M4VRCSDELIVERED',
      to: '01000000002',
      type: 'RCS_LMS',
      statusCode: '4000',
      rcsOptions: { brandId: 'BRFIXTURE', disableSms: false },
      customFields: { recipientId: FIXTURE_RECIPIENT_B },
    }),
    M4VRCSREPLACED: storedMessage({
      messageId: 'M4VRCSREPLACED',
      to: '01000000005',
      type: 'RCS_LMS',
      statusCode: '4000',
      replacement: true,
      customFields: { recipientId: FIXTURE_RECIPIENT_C },
    }),
    M4VRCSREPLACEDNUM: storedMessage({
      messageId: 'M4VRCSREPLACEDNUM',
      to: '01000000006',
      type: 'RCS_LMS',
      statusCode: '4000',
      replacement: 1,
      customFields: { recipientId: '44444444-4444-4444-8444-444444444444' },
    }),
    M4VRCSNOTREPLACEDNUM: storedMessage({
      messageId: 'M4VRCSNOTREPLACEDNUM',
      to: '01000000007',
      type: 'RCS_LMS',
      statusCode: '4000',
      replacement: 0,
      customFields: { recipientId: '55555555-5555-4555-8555-555555555555' },
    }),
    M4VDEADNUMBER: storedMessage({
      messageId: 'M4VDEADNUMBER',
      to: '01000000003',
      type: 'LMS',
      statusCode: '3032',
      reason: '미가입자',
      customFields: { recipientId: '66666666-6666-4666-8666-666666666666' },
    }),
    M4VPENDING: storedMessage({
      messageId: 'M4VPENDING',
      to: '01000000004',
      type: 'LMS',
      status: 'SENDING',
      statusCode: '3000',
      customFields: { recipientId: '77777777-7777-4777-8777-777777777777' },
    }),
    M4VNOCODE: storedMessage({
      messageId: 'M4VNOCODE',
      to: '01000000008',
      type: null,
      status: 'PENDING',
      statusCode: null,
      customFields: { recipientId: '88888888-8888-4888-8888-888888888888' },
    }),
    M4VFOREIGN: storedMessage({
      messageId: 'M4VFOREIGN',
      to: '01000000009',
      type: 'LMS',
      statusCode: '4000',
      customFields: {},
    }),
  },
});

/** `GET /quota/v1/me` — 문서의 필드는 한도(`quota`)뿐이고 「남은 건수」 필드가 없다 */
export const quota = doc('https://solapi.com/developers/api/quota-getQuota', 200, {
  accountId: '24010100001234',
  autoAdjustment: false,
  quota: 1000,
  min: 50,
  max: 100000,
  overseasQuota: 100,
  dateCreated: '2026-11-01T00:00:00.000Z',
  dateUpdated: '2026-11-10T00:00:00.000Z',
});

/** `GET /cash/v1/balance` */
export const balance = doc('https://solapi.com/developers/api/getBalance', 200, {
  accountId: '24010100001234',
  balance: 240000,
  point: 300,
  minimumCash: 10000,
  rechargeTo: 50000,
  autoRecharge: 0,
  lowBalanceAlert: {
    notificationBalance: '0',
    currentBalance: null,
    balances: [200],
    channels: ['SMS'],
    enabled: true,
  },
  balanceOnly: 150000,
  deposit: 100000,
});

const PRICING_DOC = 'https://solapi.com/developers/api/pricing-getMessagePricing';

/** `GET /pricing/v1/messaging?countryId=82` — RCS 단가가 설정되지 않은 계정 */
export const pricing = doc(PRICING_DOC, 200, {
  countryId: '82',
  countryName: 'Korea, South',
  serviceMethod: 'MT',
  sms: 20,
  lms: 50,
  mms: 200,
  ata: 19,
  cta: 13,
  cti: 20,
  dateCreated: '2026-01-15T09:00:00.000Z',
  dateUpdated: '2026-06-01T12:00:00.000Z',
});

/** RCS 단가가 설정된 계정 — `rcs_sms` · `rcs_lms` 는 「설정된 경우에만」 온다 */
export const pricingWithRcs = doc(PRICING_DOC, 200, { ...pricing.body, rcs_sms: 20, rcs_lms: 50 });

const BLACK_DOC = 'https://solapi.com/developers/api/kisa-getBlacks';

/**
 * `GET /iam/v1/black?type=DENIAL&senderNumber=…` 첫 쪽. 우리 발신번호의 080 항목 둘에, 걸러져야 할
 * 항목 둘(다른 발신번호 · 스팸 신고)을 섞었다 — 서버가 조건을 무시하고 돌려줘도 우리 목록에 넣지 않는다.
 */
export const blackListFirstPage = doc(BLACK_DOC, 200, {
  startKey: null,
  nextKey: 'IM01BL2611101400000000nextpage',
  limit: 500,
  blackList: [
    {
      handleKey: 'IM01BL2611101400000000aaaaaaaa',
      type: 'DENIAL',
      senderNumber: FIXTURE_SENDER_NUMBER,
      recipientNumber: '01000000011',
      dateCreated: '2026-11-09T05:00:00.000Z',
      dateUpdated: '2026-11-09T05:00:00.000Z',
    },
    {
      handleKey: 'IM01BL2611101400000000bbbbbbbb',
      type: 'DENIAL',
      senderNumber: '0299999999',
      recipientNumber: '01000000012',
      dateCreated: '2026-11-09T06:00:00.000Z',
      dateUpdated: '2026-11-09T06:00:00.000Z',
    },
    {
      handleKey: 'IM01BL2611101400000000cccccccc',
      type: 'SPAM',
      senderNumber: FIXTURE_SENDER_NUMBER,
      recipientNumber: '01000000013',
      dateCreated: '2026-11-09T07:00:00.000Z',
      dateUpdated: '2026-11-09T07:00:00.000Z',
    },
    {
      handleKey: 'IM01BL2611101400000000dddddddd',
      type: 'DENIAL',
      senderNumber: '02-0000-0000',
      recipientNumber: '010-0000-0014',
      dateCreated: '2026-11-09T08:00:00.000Z',
      dateUpdated: '2026-11-09T08:00:00.000Z',
    },
  ],
});

/** 마지막 쪽 */
export const blackListLastPage = doc(BLACK_DOC, 200, {
  startKey: 'IM01BL2611101400000000nextpage',
  nextKey: null,
  limit: 500,
  blackList: [
    {
      handleKey: 'IM01BL2611101400000000eeeeeeee',
      type: 'DENIAL',
      senderNumber: FIXTURE_SENDER_NUMBER,
      recipientNumber: '01000000015',
      dateCreated: '2026-11-10T01:00:00.000Z',
      dateUpdated: '2026-11-10T01:00:00.000Z',
    },
  ],
});

const SENDERID_DOC = 'https://solapi.com/developers/api/managementSenderid-getSenderids';

/**
 * `GET /senderid/v1/numbers` — 계정에 등록된 발신번호 전부(삭제한 번호 제외). ACTIVE 하나 · 만료 하나 ·
 * 문서에 없는 상태 하나 · 만료일이 없는(null) ACTIVE 하나. `limit` 의 「기본값 5」는 2026-11 한도 개편 전
 * 문서가 남은 것으로 보인다 — 읽지 않는다.
 */
export const senderIdList = doc(SENDERID_DOC, 200, {
  accountId: '24010100001234',
  limit: 5,
  senderIds: [
    {
      handleKey: 'SI01FIXTURE0000000000000000001',
      phoneNumber: FIXTURE_SENDER_NUMBER,
      status: 'ACTIVE',
      method: 'DOCUMENT',
      expireAt: '2028-12-07T00:00:00.000Z',
      necessaryMeasures: [],
      consignment: false,
      dateCreated: '2026-12-07T00:00:00.000Z',
      dateUpdated: '2026-12-07T00:00:00.000Z',
    },
    {
      handleKey: 'SI01FIXTURE0000000000000000002',
      phoneNumber: '02-0000-2260',
      status: 'EXPIRED',
      method: 'DOCUMENT',
      expireAt: '2026-12-01T00:00:00.000Z',
      necessaryMeasures: [],
      consignment: false,
      dateCreated: '2024-12-01T00:00:00.000Z',
      dateUpdated: '2026-12-01T00:00:00.000Z',
    },
    {
      handleKey: 'SI01FIXTURE0000000000000000003',
      phoneNumber: '0200002270',
      status: 'SOMETHING_NEW',
      method: 'SELF-CERT',
      expireAt: '2027-06-01T00:00:00.000Z',
      necessaryMeasures: [],
      consignment: false,
      dateCreated: '2026-06-01T00:00:00.000Z',
      dateUpdated: '2026-06-01T00:00:00.000Z',
    },
    {
      handleKey: 'SI01FIXTURE0000000000000000004',
      phoneNumber: '01000002280',
      status: 'ACTIVE',
      method: 'ADMIN',
      expireAt: null,
      necessaryMeasures: [],
      consignment: false,
      dateCreated: '2026-06-01T00:00:00.000Z',
      dateUpdated: '2026-06-01T00:00:00.000Z',
    },
  ],
  limitationDocuments: [],
  dateCreated: '2026-01-01T00:00:00.000Z',
  dateUpdated: '2026-12-07T00:00:00.000Z',
});

// ─────────────────────────────────────────────────────────────────────────────
// 오류 응답 — 본문은 `{ errorCode, errorMessage }`(SDK `ErrorResponse`). HTTP 상태는 인증 · 429 만
// 문서에 있고 나머지는 문서에 없어 짐작이다.
// ─────────────────────────────────────────────────────────────────────────────

const AUTH_DOC = 'https://solapi.com/developers/api/authentication-api-key';
const GROUP_ERROR_DOC = 'https://solapi.com/developers/api/msg-groups-groupError';

function errorBody(errorCode: string, errorMessage: string) {
  return { errorCode, errorMessage };
}

export const errorInvalidApiKey = doc(AUTH_DOC, 403, errorBody('InvalidAPIKey', '유효하지 않은 API Key 입니다.'));
export const errorSignatureDoesNotMatch = doc(
  AUTH_DOC,
  403,
  errorBody('SignatureDoesNotMatch', '생성한 Signature 가 일치하지 않습니다.'),
);
export const errorRequestTimeTooSkewed = doc(
  AUTH_DOC,
  403,
  errorBody('RequestTimeTooSkewed', '요청 시각이 서버 시각과 15분 넘게 차이 납니다.'),
);
export const errorDuplicatedSignature = doc(
  AUTH_DOC,
  403,
  errorBody('DuplicatedSignature', '이미 사용된 Signature 입니다.'),
);
/** 30일 동안 쓰지 않아 꺼진 키(2026-11-04 공지) — 400 으로 온다고 공지에 적혀 있다 */
export const errorInactiveApiKey = doc(
  'https://solapi.com/notices/20261104-183655',
  400,
  errorBody('InactiveApiKey', '비활성화된 API Key 입니다.'),
);

/** 429 — 이 응답만 본문의 글자 키가 `message` 다(사용량 제한 문서) */
export const errorTooManyRequests = doc('https://solapi.com/developers/api/rateLimit', 429, {
  errorCode: 'TooManyRequests',
  message: '잦은 호출로 제한되었습니다.',
});

/** 잔액 부족 — 오류 이름은 SDK · 문서 예시의 `NotEnoughBalance`, HTTP 상태는 짐작 */
export const errorNotEnoughBalance = doc(
  'https://solapi.com/developers/api/messages',
  402,
  errorBody('NotEnoughBalance', '잔액이 부족합니다.'),
);

/** 하루 발송 한도 초과 — 그룹 전체가 접수 실패한다. HTTP 상태는 짐작 */
export const errorQuotaExceeded = doc(
  GROUP_ERROR_DOC,
  400,
  errorBody('QuotaExceeded', '일일 발송 한도를 초과했습니다.'),
);

export const errorAlreadySent = doc(GROUP_ERROR_DOC, 400, errorBody('AlreadySent', '이미 발송된 그룹입니다.'));
export const errorGroupInProcessing = doc(
  GROUP_ERROR_DOC,
  400,
  errorBody('GroupInProcessing', '그룹이 이미 발송 중이거나 처리 중입니다.'),
);
export const errorInvalidGroupStatus = doc(
  GROUP_ERROR_DOC,
  400,
  errorBody('InvalidGroupStatus', '현재 그룹 상태에서는 할 수 없는 작업입니다.'),
);

/**
 * 요청 형식 오류 — 서버가 본문에 받은 번호를 되적어 보내는 경우를 흉내 냈다. 이 글자가 우리 오류 ·
 * 로그에 실리면 안 된다.
 */
export const errorValidationEchoingNumber = doc(
  'https://solapi.com/developers/api/messages',
  400,
  errorBody('ValidationError', '"to" 01000000001 is not allowed'),
);

export const errorServiceUnavailable = doc(
  'https://solapi.com/developers/api/start',
  503,
  errorBody('ServiceUnavailable', '서비스를 일시적으로 사용할 수 없습니다.'),
);

export const errorInternal = doc(
  'https://solapi.com/developers/api/start',
  500,
  errorBody('InternalError', '서버 오류'),
);

/** 계약 테스트가 쓰는 픽스처 전부 — 「표시가 빠진 픽스처가 없다」를 한 번에 본다. */
export const ALL_SOLAPI_FIXTURES: Record<string, SolapiFixture> = {
  groupCreated,
  messagesAdded,
  messagesAddedWithoutCustomFields,
  groupSent,
  groupPending,
  groupCompleted,
  groupFailed,
  groupMessagesFirstPage,
  groupMessagesLastPage,
  groupMessagesSettled,
  quota,
  balance,
  pricing,
  pricingWithRcs,
  blackListFirstPage,
  blackListLastPage,
  senderIdList,
  errorInvalidApiKey,
  errorSignatureDoesNotMatch,
  errorRequestTimeTooSkewed,
  errorDuplicatedSignature,
  errorInactiveApiKey,
  errorTooManyRequests,
  errorNotEnoughBalance,
  errorQuotaExceeded,
  errorAlreadySent,
  errorGroupInProcessing,
  errorInvalidGroupStatus,
  errorValidationEchoingNumber,
  errorServiceUnavailable,
  errorInternal,
};
